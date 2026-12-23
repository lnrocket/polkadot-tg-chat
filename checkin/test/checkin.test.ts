import assert from "node:assert/strict";
import { test } from "node:test";
import { bytesToHex, utf8ToBytes } from "@parity/product-sdk-crypto";
import { Circle } from "../src/core/circle.ts";
import { decodeCode, encodeCode, keysFromSecret } from "../src/core/keys.ts";
import { MAX_NOTE_BYTES, MAX_PEOPLE, MESSAGE_BYTES, openCheckIn, sealCheckIn, verifiedTime } from "../src/core/message.ts";
import { ago } from "../src/core/time.ts";
import { NoAnswerError, type Platform } from "../src/platform/types.ts";

/** One shared network; each device has its own local storage. */
class Net {
  notes = new Map<string, Uint8Array[]>();
  offline = false;
  device(): Platform {
    const net = this;
    const local = new Map<string, string>();
    return {
      kind: "demo",
      signIn: () => Promise.reject(new Error("unused")),
      async publish(topic, bytes) { if (net.offline) throw new Error("offline"); net.notes.set(topic, [bytes]); return 9e12; },
      async read(topic) { if (net.offline) throw new NoAnswerError("offline"); return net.notes.get(topic) ?? []; },
      async load(key) { return local.get(key) ?? null; },
      async save(key, value) { local.set(key, value); },
    };
  }
  get only() { return [...this.notes.values()][0]; }
}

const account = (name: string, n: number) => ({ name, secret: new Uint8Array(32).fill(n) });
const person = (n: number) => { const k = keysFromSecret(new Uint8Array(32).fill(n)); return { keys: k, code: { id: k.id, box: k.box.publicKey } }; };

async function family() {
  const net = new Net();
  const clock = { t: 1_800_000_000_000 };
  const annaDevice = net.device(), benDevice = net.device();
  const anna = new Circle(annaDevice, account("Anna", 1), () => clock.t);
  const ben = new Circle(benDevice, account("Ben", 2), () => clock.t);
  const eve = new Circle(net.device(), account("Eve", 3), () => clock.t);
  await anna.addPerson("Ben", `Hi! Paste this:\n${ben.code}`);
  await ben.addPerson("Anna", anna.code);
  await eve.addPerson("Anna", anna.code);
  return { net, clock, anna, ben, eve, annaDevice, benDevice };
}

test("a chosen relative sees the check-in, someone else with the code does not", async () => {
  const { anna, ben, eve, clock } = await family();
  await anna.checkIn("  Все добре  ");
  await ben.refresh();
  await eve.refresh();
  assert.deepEqual(ben.people[0].last, { at: clock.t, note: "Все добре" });
  assert.equal(eve.people[0].last, undefined);
});

test("every check-in has the same size and hides the note", () => {
  const anna = person(1), all = Array.from({ length: MAX_PEOPLE }, (_, i) => person(i + 2));
  const small = sealCheckIn(anna.keys, { at: 1, note: "" }, [all[0].code]);
  const note = "x".repeat(MAX_NOTE_BYTES);
  const large = sealCheckIn(anna.keys, { at: 2, note }, all.map((p) => p.code));
  assert.equal(small.length, MESSAGE_BYTES);
  assert.equal(large.length, MESSAGE_BYTES);
  assert.ok(MESSAGE_BYTES <= 512);
  assert.ok(!bytesToHex(large).includes(bytesToHex(utf8ToBytes("xxxx"))));
  for (const p of all) assert.equal(openCheckIn(p.keys, anna.code, large)?.note, note);
});

test("limits on people and note length are enforced", async () => {
  const { anna } = await family();
  const me = person(1);
  assert.throws(() => sealCheckIn(me.keys, { at: 1, note: "я".repeat(61) }, [person(2).code]), /too long/);
  for (let i = 10; i < 17; i++) await anna.addPerson(`P${i}`, encodeCode(person(i).code));
  await assert.rejects(anna.addPerson("One more", encodeCode(person(20).code)), /up to 8/);
});

test("forged, changed and replayed check-ins are ignored", async () => {
  const { net, anna, ben, clock } = await family();
  const [annaTopic] = (await anna.checkIn("first"), [...net.notes.keys()]);
  const old = net.only[0];
  clock.t += 60_000;
  await anna.checkIn("second");
  const current = net.only[0];
  await ben.refresh();

  const eve = person(3);
  const forged = sealCheckIn(eve.keys, { at: clock.t + 1000, note: "all fine" }, [person(2).code]);
  const later = current.slice();
  later[8] ^= 1; // the time field
  assert.equal(verifiedTime(person(1).keys.id, later), null);
  net.notes.set(annaTopic, [forged, later, old, new Uint8Array(3)]);
  await ben.refresh();
  assert.equal(ben.people[0].last?.note, "second");
});

test("someone taken off the list keeps the old check-in and gets no new one", async () => {
  const { anna, ben, clock } = await family();
  await anna.addPerson("Olha", encodeCode(person(9).code));
  await anna.checkIn("one");
  await ben.refresh();
  await anna.setSees(ben.keys.id, false);
  clock.t += 1000;
  await anna.checkIn("two");
  await ben.refresh();
  assert.equal(ben.people[0].last?.note, "one");
  await anna.removePerson(ben.keys.id);
  assert.deepEqual(anna.people.map((p) => p.label), ["Olha"]);
});

test("a check-in that was not accepted is never recorded as sent", async () => {
  const { net, anna } = await family();
  net.offline = true;
  await assert.rejects(anna.checkIn("hello"), /offline/);
  assert.equal(anna.mine, null);
});

test("no answer is reported, and the last known check-in stays", async () => {
  const { net, anna, ben, benDevice } = await family();
  await anna.checkIn("ok");
  assert.equal((await ben.refresh()).size, 0);
  net.offline = true;
  const again = new Circle(benDevice, account("Ben", 2));
  await again.open();
  assert.ok((await again.refresh()).has(anna.keys.id));
  assert.equal(again.people[0].last?.note, "ok");
});

test("a check-in from another device is noticed, and nothing readable is kept locally", async () => {
  const { net, anna, clock, annaDevice } = await family();
  await anna.checkIn("private words");
  const stored = await annaDevice.load(`circle/${anna.keys.id}`);
  assert.ok(stored && !stored.includes("private") && !stored.includes("Ben"));
  const tablet = new Circle(net.device(), account("Anna", 1), () => clock.t);
  await tablet.open();
  await tablet.refresh();
  assert.deepEqual(tablet.mine, { at: clock.t });
});

test("nobody to tell is an error, not a silent success", async () => {
  await assert.rejects(new Circle(new Net().device(), account("Anna", 1)).checkIn(), /Add someone first/);
});

test("codes survive line breaks, reject typos and give both sides one check number", async () => {
  const { anna, ben } = await family();
  const code = anna.code;
  assert.equal(decodeCode(`${code.slice(0, 40)}\n${code.slice(40)}`).id, anna.keys.id);
  assert.throws(() => decodeCode(code.slice(0, 20) + (code[20] === "A" ? "B" : "A") + code.slice(21)), /typo/);
  assert.throws(() => decodeCode("hello"), /safe1-/);
  assert.equal(anna.numberWith(anna.people[0]), ben.numberWith(ben.people[0]));
});

test("times read naturally and a clock that is ahead is not trusted", () => {
  const now = 1_800_000_000_000;
  assert.equal(ago(now - 30_000, now), "just now");
  assert.equal(ago(now - 60_000, now), "1 minute ago");
  assert.equal(ago(now - 47 * 3_600_000, now), "1 day ago");
  assert.equal(ago(now + 3_600_000, now), null);
});
