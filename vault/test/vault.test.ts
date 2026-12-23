import assert from "node:assert/strict";
import { test } from "node:test";
import { randomBytes, sealedBoxDecrypt, utf8ToBytes } from "@parity/product-sdk-crypto";
import { PART_BYTES, blobKey, readHead, signHead, unlockFile, type Hex } from "../src/core/format.ts";
import { checkWords, decodeCode, fromBase64, keysFromSecret } from "../src/core/keys.ts";
import { REFRESH_AFTER_MS, Vault } from "../src/core/vault.ts";
import { NoAnswerError, type Platform } from "../src/platform/types.ts";

/** One shared network; each device has its own local storage. */
class Net {
  blobs = new Map<Hex, Uint8Array>();
  notes = new Map<string, string[]>();
  failPuts = false;
  offline = false;
  device(): Platform {
    const net = this;
    const local = new Map<string, string>();
    return {
      kind: "demo",
      signIn: () => Promise.reject(new Error("unused")),
      async putBlob(bytes) { if (net.failPuts) throw new Error("no allowance"); const k = blobKey(bytes); net.blobs.set(k, bytes); return k; },
      async getBlob(key) { return net.blobs.get(key) ?? null; },
      async publish(topic, text) { net.notes.set(topic, [text]); },
      async read(topic) { if (net.offline) throw new NoAnswerError("offline"); return net.notes.get(topic) ?? []; },
      async load(key) { return local.get(key) ?? null; },
      async save(key, value) { local.set(key, value); },
    };
  }
}

const secret = (n: number) => new Uint8Array(32).fill(n);
const passport = utf8ToBytes("PASSPORT-NL-SPECIMEN ".repeat(50));

async function family() {
  const net = new Net();
  const clock = { t: Date.now() };
  const make = async (name: string, n: number) => {
    const v = new Vault(net.device(), { name, secret: secret(n) }, () => clock.t);
    assert.equal(await v.open(), false);
    await v.create();
    return v;
  };
  const anna = await make("Anna Vermeulen", 1), ben = await make("Ben", 2), eve = await make("Eve", 3);
  await anna.addContact("Ben Vermeulen", `Hi, paste this: ${ben.code}`);
  await ben.addContact("Anna", anna.code);
  await eve.addContact("Anna", anna.code);
  const file = await anna.addFile({ name: "passport.pdf", type: "application/pdf", category: "id", bytes: passport });
  return { net, clock, anna, ben, eve, file };
}

test("share, read, remove access", async () => {
  const { net, anna, ben, eve, file } = await family();
  assert.equal((await ben.sharedWithMe())[0].view, null, "nothing is shared by default");

  await anna.share(file.id, ben.keys.id);
  const got = (await ben.sharedWithMe())[0].view!;
  assert.equal(got.from, "Anna Vermeulen");
  assert.deepEqual(await ben.readFile(got.files[0]), passport);
  assert.equal((await eve.sharedWithMe())[0].view, null, "a third person sees nothing");

  const oldKey = got.files[0].key;
  assert.deepEqual(await anna.unshare(file.id, ben.keys.id), { relocked: true });
  assert.equal((await ben.sharedWithMe())[0].view, null);
  const now = anna.files[0];
  assert.notEqual(now.key, oldKey);
  assert.throws(() => unlockFile(now.parts.map((k) => net.blobs.get(k)!), oldKey), "the kept key does not open the new copy");
  assert.deepEqual(await anna.readFile(now), passport, "the owner still can");
});

test("nothing readable reaches the network", async () => {
  const { net, anna, ben, file } = await family();
  await anna.share(file.id, ben.keys.id);
  const all = [...net.blobs.values()].map((b) => Buffer.from(b).toString("latin1")).join() + [...net.notes.values()].join();
  // Long words only: a short one like "Ben" turns up in random base64 by chance.
  for (const word of ["PASSPORT", "passport", "Vermeulen", file.key, "application/pdf"]) assert.ok(!all.includes(word), word);
});

test("if re-locking fails, access is still gone and maintain finishes the job", async () => {
  const { net, anna, ben, file } = await family();
  await anna.share(file.id, ben.keys.id);
  // Let the first commit through, then run out of allowance.
  const platform = (anna as unknown as { platform: Platform }).platform;
  const real = platform.putBlob.bind(platform);
  let puts = 0;
  platform.putBlob = (b) => (++puts > 1 ? Promise.reject(new Error("no allowance")) : real(b));
  assert.deepEqual(await anna.unshare(file.id, ben.keys.id), { relocked: false });
  assert.equal((await ben.sharedWithMe())[0].view, null);
  platform.putBlob = real;
  assert.deepEqual(await anna.maintain(), []);
  assert.notEqual(anna.files[0].key, file.key);
  assert.equal(anna.files[0].relock, undefined);
});

test("the same account opens its vault on a new device, and devices see each other's changes", async () => {
  const { net, clock, anna, file } = await family();
  const phone = new Vault(net.device(), { name: "Anna", secret: secret(1) }, () => clock.t);
  assert.equal(await phone.open(), true);
  assert.equal(phone.files[0].id, file.id);
  await phone.addFile({ name: "b.txt", type: "text/plain", category: "other", bytes: utf8ToBytes("b") });
  await anna.addFile({ name: "c.txt", type: "text/plain", category: "other", bytes: utf8ToBytes("c") });
  assert.deepEqual(anna.files.map((f) => f.name), ["passport.pdf", "b.txt", "c.txt"]);
});

test("a network that does not answer is never mistaken for an empty vault", async () => {
  const { net, clock } = await family();
  net.offline = true;
  const phone = new Vault(net.device(), { name: "Anna", secret: secret(1) }, () => clock.t);
  await assert.rejects(phone.open(), /offline/);
});

test("the device copy restores the vault when the network has forgotten it", async () => {
  const net = new Net();
  const device = net.device();
  const a = new Vault(device, { name: "Anna", secret: secret(1) });
  await a.open(); await a.create();
  await a.addFile({ name: "x", type: "", category: "other", bytes: passport });
  net.notes.clear();
  const again = new Vault(device, { name: "Anna", secret: secret(1) });
  assert.equal(await again.open(), true);
  assert.equal(again.files.length, 1);
});

test("files are stored again before they expire", async () => {
  const { clock, anna, file } = await family();
  clock.t += REFRESH_AFTER_MS + 1;
  assert.deepEqual(await anna.maintain(), []);
  assert.notDeepEqual(anna.files[0].parts, file.parts);
  assert.equal(anna.files[0].storedAt, clock.t);
});

test("a vault without files is renewed too", async () => {
  const { net, clock, ben } = await family();
  const topic = `vault/${ben.keys.id}`;
  const before = net.notes.get(topic)![0];
  await ben.maintain();
  assert.equal(net.notes.get(topic)![0], before, "not before it is due");
  clock.t += REFRESH_AFTER_MS + 1000;
  await ben.maintain();
  assert.notEqual(net.notes.get(topic)![0], before);
});

test("forged and replayed pointers are ignored", async () => {
  const { net, anna, ben, eve, file } = await family();
  const topic = `vault/${anna.keys.id}`;
  await anna.share(file.id, ben.keys.id);
  await ben.sharedWithMe();
  const whileShared = net.notes.get(topic)![0];
  await anna.unshare(file.id, ben.keys.id);
  assert.equal((await ben.sharedWithMe())[0].view, null);

  net.notes.set(topic, [whileShared]);
  const replay = (await ben.sharedWithMe())[0];
  assert.equal(replay.view, null);
  assert.ok(replay.problem);

  const forged = signHead(eve.keys, { key: `0x${"ab".repeat(32)}`, seq: Date.now() + 1e6 });
  assert.equal(readHead(anna.keys.id, forged), null);
  assert.equal(readHead(anna.keys.id, "nonsense"), null);
});

test("an attacker cannot pass off someone else's slot as their own share", async () => {
  const { net, anna, ben, eve, file } = await family();
  await anna.share(file.id, ben.keys.id);
  await ben.addContact("Eve", eve.code);
  const annaHead = readHead(anna.keys.id, net.notes.get(`vault/${anna.keys.id}`)![0])!;
  net.notes.set(`vault/${eve.keys.id}`, [signHead(eve.keys, annaHead)]);
  const fromEve = (await ben.sharedWithMe()).find((s) => s.contact.label === "Eve")!;
  assert.equal(fromEve.view, null);
});

test("large files are split into pieces and come back whole", async () => {
  const { anna } = await family();
  const big = new Uint8Array(PART_BYTES * 2 + 123).map((_, i) => i * 31);
  const file = await anna.addFile({ name: "scan.jpg", type: "image/jpeg", category: "id", bytes: big });
  assert.equal(file.parts.length, 3);
  assert.deepEqual(await anna.readFile(file), big);
});

test("vault codes survive messengers and catch typos", async () => {
  const keys = keysFromSecret(randomBytes(32));
  const { anna, ben } = await family();
  assert.equal(decodeCode(anna.code).id, anna.keys.id);
  assert.equal(decodeCode(anna.code.slice(0, 40) + "\n" + anna.code.slice(40)).id, anna.keys.id);
  const swapped = anna.code.slice(0, 20) + (anna.code[20] === "A" ? "B" : "A") + anna.code.slice(21);
  assert.throws(() => decodeCode(swapped), /typo/);
  assert.throws(() => decodeCode("hello"), /No vault code/);
  await assert.rejects(anna.addContact("Me", anna.code), /your own code/);
  await assert.rejects(anna.addContact("Ben again", ben.code), /already added/);
  assert.equal(checkWords(anna.keys.id, ben.keys.id), checkWords(ben.keys.id, anna.keys.id));
  assert.throws(() => sealedBoxDecrypt(fromBase64("AAAA"), keys.box.secretKey));
});
