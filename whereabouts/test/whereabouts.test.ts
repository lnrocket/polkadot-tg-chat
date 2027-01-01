import assert from "node:assert/strict";
import { test } from "node:test";
import { bytesToHex, utf8ToBytes } from "@parity/product-sdk-crypto";
import { BEACON_BYTES, openSlot, sealBeacon } from "../src/core/beacon.ts";
import { Circles, KEEP_MS } from "../src/core/circles.ts";
import { approximate, direction, distance, metres, offset } from "../src/core/geo.ts";
import { MAX_MEMBERS, readInvitation, writeInvitation, type CircleInfo } from "../src/core/invitation.ts";
import { decodeCode, encodeCode, keysFromSecret } from "../src/core/keys.ts";
import type { Note, Platform } from "../src/platform/types.ts";

/** One shared network that keeps the newest note of every device, as the Statement Store does per channel. */
class Net {
  notes = new Map<number, Note>();
  offline = false;
  sent = 0;
  device(n: number, local = new Map<string, string>()): Platform {
    const net = this;
    return {
      kind: "demo",
      signIn: () => Promise.reject(new Error("unused")),
      async publish(note) { if (net.offline) throw new Error("offline"); net.sent++; net.notes.set(n, note); },
      watch: () => () => {}, locate: () => () => {}, allowDomain: async () => true,
      async load(key) { return local.get(key) ?? null; },
      async save(key, value) { local.set(key, value); },
    };
  }
}
const secret = (n: number) => new Uint8Array(32).fill(n);
const LISBON = { lat: 38.7139, lon: -9.1394 };

async function setup() {
  const net = new Net();
  const clock = { t: 1_800_000_000_000 };
  const person = (name: string, n: number, local?: Map<string, string>) => new Circles(net.device(n, local), { name, secret: secret(n) }, () => clock.t);
  const anna = person("Anna", 1), ben = person("Ben", 2), eve = person("Eve", 3);
  const { id } = await anna.create("Family", "Anna");
  await anna.addMember(id, "Ben", `Here is my code:\n${ben.code}`);
  await ben.join(`Join us!\n\n${anna.invitation(id)}`);
  const fix = (who: Circles, place = LISBON) => who.setFix({ ...place, accuracy: 12, at: clock.t });
  const look = (who: Circles, n?: number) => { for (const [k, note] of net.notes) if (n === undefined || k === n) who.receive(who.topics(), note); };
  const sees = (who: Circles, other: Circles) => who.where(who.find(id), other.keys.id);
  return { net, clock, person, anna, ben, eve, id, fix, look, sees };
}

test("a circle member sees the position, somebody else sees nothing", async () => {
  const { net, anna, ben, eve, id, fix, look, sees } = await setup();
  await eve.create("Other", "Eve");
  fix(anna);
  await anna.start(id, 60, false);
  look(ben); look(eve);
  const where = sees(ben, anna);
  assert.ok(where.kind === "here" && distance(where.fix, LISBON) < 0.1 && where.fix.accuracy === 12);
  assert.throws(() => eve.find(id));
  const note = net.notes.get(1)!;
  for (let slot = 0; slot < 4; slot++) assert.equal(openSlot({ id, key: secret(9) }, anna.keys.id, note.data, slot), null);
});

test("every note looks the same: size, topics, and no trace of who sent it", async () => {
  const { net, anna, id, fix } = await setup();
  fix(anna);
  await anna.start(id, 60, false);
  const on = net.notes.get(1)!;
  await anna.stop(id);
  const off = net.notes.get(1)!;
  for (const note of [on, off]) {
    assert.equal(note.data.length, BEACON_BYTES);
    assert.ok(note.data.length <= 490);
    assert.equal(new Set(note.topics).size, 4);
    const seen = bytesToHex(note.data) + note.topics.join();
    for (const word of [anna.keys.id, id, bytesToHex(utf8ToBytes("Anna"))]) assert.ok(!seen.includes(word));
  }
});

test("topics change every day, and a position sent before midnight is still found after it", async () => {
  const { clock, anna, ben, id, fix, look, sees } = await setup();
  clock.t = Math.ceil(clock.t / 86_400_000) * 86_400_000 - 60_000;
  fix(anna);
  await anna.start(id, 60, false);
  const before = [...ben.topics().keys()];
  clock.t += 120_000;
  look(ben);
  assert.equal(sees(ben, anna).kind, "here");
  clock.t += 2 * 86_400_000;
  assert.ok(![...ben.topics().keys()].some((t) => before.includes(t)));
});

test("sharing ends by itself, without any message from the sender", async () => {
  const { clock, anna, ben, id, fix, look, sees } = await setup();
  fix(anna);
  await anna.start(id, 15, false);
  look(ben);
  clock.t += 15 * 60_000;
  assert.equal(sees(ben, anna).kind, "off");
  assert.equal(anna.sharing.length, 0);
});

test("a phone that went silent disappears after an hour, even in an 8 hour share", async () => {
  const { clock, anna, ben, id, fix, look, sees } = await setup();
  fix(anna);
  await anna.start(id, 480, false);
  look(ben);
  clock.t += KEEP_MS - 1000;
  assert.equal(sees(ben, anna).kind, "here");
  clock.t += 2000;
  assert.equal(sees(ben, anna).kind, "off");
});

test("stop hides the position at once, and is tried again after a failure", async () => {
  const { net, clock, anna, ben, id, fix, look, sees } = await setup();
  fix(anna);
  await anna.start(id, 60, false);
  look(ben);
  net.offline = true;
  clock.t += 1000;
  await assert.rejects(anna.stop(id), /offline/);
  assert.equal(anna.sharing.length, 0);
  assert.ok(anna.busy);
  net.offline = false;
  await anna.send();
  look(ben);
  assert.equal(sees(ben, anna).kind, "off");
  assert.ok(!anna.busy);
  const { sent } = net;
  await anna.send();
  assert.equal(net.sent, sent, "nothing is sent while not sharing");
});

test("a stop that did not go out before the app closed goes out on the next start", async () => {
  const { net, clock, person, id, ben, look, sees } = await setup();
  const local = new Map<string, string>();
  const anna = person("Anna", 1, local);
  const other = await anna.create("Two", "Anna");
  await anna.addMember(other.id, "Ben", ben.code);
  await ben.join(anna.invitation(other.id));
  anna.setFix({ ...LISBON, accuracy: 5, at: clock.t });
  await anna.start(other.id, 60, false);
  look(ben);
  net.offline = true;
  clock.t += 1000;
  await assert.rejects(anna.stop(other.id));
  net.offline = false;
  const again = person("Anna", 1, local);
  await again.open();
  assert.ok(again.busy);
  await again.send();
  look(ben);
  assert.equal(ben.where(ben.find(other.id), anna.keys.id).kind, "off");
  assert.equal(sees(ben, anna).kind, "off");
  assert.ok(id);
});

test("a share that the network refused is not shown as sharing", async () => {
  const { net, anna, id, fix } = await setup();
  fix(anna);
  net.offline = true;
  await assert.rejects(anna.start(id, 60, false), /offline/);
  assert.equal(anna.sharing.length, 0);
  await assert.rejects(new Circles(net.device(7), { name: "X", secret: secret(7) }).start(id, 60, false), /no longer/);
});

test("family sees the exact spot while friends see only the area", async () => {
  const { anna, ben, eve, id, fix, look, sees } = await setup();
  const friends = await anna.create("Friends", "Anna");
  await anna.addMember(friends.id, "Eve", eve.code);
  await eve.join(anna.invitation(friends.id));
  fix(anna);
  await anna.start(id, 60, false);
  await anna.start(friends.id, 60, true);
  look(ben); look(eve);
  const exact = sees(ben, anna), rough = eve.where(eve.find(friends.id), anna.keys.id);
  assert.ok(exact.kind === "here" && distance(exact.fix, LISBON) < 0.1);
  assert.ok(rough.kind === "here" && rough.approximate && rough.fix.accuracy >= 800);
  assert.ok(distance(rough.fix, LISBON) > 10 && distance(rough.fix, LISBON) < 800);
});

test("the rough position is the same anywhere in its square, and its circle always contains the real one", () => {
  const at = 0, accuracy = 10;
  const a = approximate({ lat: 52.3712, lon: 4.8911, accuracy, at }), b = approximate({ lat: 52.3779, lon: 4.8951, accuracy, at });
  assert.deepEqual(a, b);
  for (let i = 0; i < 2000; i++) {
    const place = { lat: -80 + ((i * 7.919) % 160), lon: -180 + ((i * 13.577) % 360) };
    const rough = approximate({ ...place, accuracy, at });
    assert.ok(distance(rough, place) <= rough.accuracy, JSON.stringify(place));
  }
});

test("old, changed and forged notes are ignored", async () => {
  const { net, clock, anna, ben, eve, id, fix, look, sees } = await setup();
  await anna.addMember(id, "Eve", eve.code);
  for (const p of [ben, eve]) await p.join(anna.invitation(id));
  fix(anna);
  await anna.start(id, 60, false);
  const old = net.notes.get(1)!;
  clock.t += 60_000;
  const moved = offset(LISBON, 500, 90);
  fix(anna, moved);
  await anna.send();
  look(ben);
  ben.receive(ben.topics(), old);
  const changed = { topics: old.topics, data: old.data.map((b) => b ^ 1) };
  assert.equal(ben.receive(ben.topics(), changed), false);
  const where = sees(ben, anna);
  assert.ok(where.kind === "here" && distance(where.fix, moved) < 0.1);

  // Eve is in the circle and has its key, but cannot speak for Anna.
  const circle = eve.find(id);
  const forged = sealBeacon({ ...eve.keys, id: anna.keys.id }, [{ circle, report: { rev: 9, sentAt: clock.t + 1, here: null } }]);
  assert.equal(ben.receive(ben.topics(), forged), false);
  assert.equal(sees(ben, anna).kind, "here");
});

test("a removed person cannot open anything sent afterwards", async () => {
  const { clock, anna, ben, eve, id, fix, look, sees } = await setup();
  await anna.addMember(id, "Eve", eve.code);
  for (const p of [ben, eve]) await p.join(anna.invitation(id));
  fix(anna);
  await anna.start(id, 60, false);
  look(eve);
  const stale = sees(eve, anna);
  clock.t += 1000;
  await anna.removeMember(id, eve.keys.id);
  clock.t += 30_000;
  fix(anna, offset(LISBON, 900, 0));
  await anna.send();
  look(eve);
  assert.deepEqual(sees(eve, anna), stale);
  const update = anna.invitation(id);
  await assert.rejects(eve.join(update), /not for your account/);
  await ben.join(update);
  look(ben);
  assert.equal(sees(ben, anna).kind, "here");
  assert.deepEqual(ben.find(id).members.map((m) => m.name), ["Anna", "Ben"]);
});

test("members with an old list are told that somebody joined", async () => {
  const { anna, ben, eve, id, fix, look } = await setup();
  const first = anna.invitation(id);
  await anna.addMember(id, "Eve", eve.code);
  fix(anna);
  await anna.start(id, 60, false);
  look(ben);
  assert.ok(ben.isOutdated(ben.find(id)));
  await ben.join(anna.invitation(id));
  assert.ok(!ben.isOutdated(ben.find(id)));
  await assert.rejects(ben.join(first), /older/);
});

test("an invitation works only for its members, and only from the organiser", async () => {
  const { anna, ben, eve, id } = await setup();
  const invitation = anna.invitation(id);
  await assert.rejects(eve.join(invitation), /not for your account/);
  assert.throws(() => ben.invitation(id), /Only the organiser/);
  await assert.rejects(ben.join(invitation.slice(0, -40)), /incomplete/);
  await assert.rejects(ben.join(ben.code), /person's code/);
  assert.throws(() => decodeCode(invitation), /That is an invitation/);
  // Ben takes over the circle id with himself as organiser.
  const { key, ...rest } = ben.find(id);
  const stolen: CircleInfo = { ...rest, key, rev: 99, members: [{ id: ben.keys.id, box: ben.keys.box.publicKey, name: "Ben" }, rest.members[0]] };
  await assert.rejects(anna.join(writeInvitation(ben.keys, stolen)), /not from the organiser/);
});

test("the largest invitation fits in one Telegram message and survives line breaks", () => {
  const keys = Array.from({ length: MAX_MEMBERS }, (_, i) => keysFromSecret(secret(i + 1)));
  const circle: CircleInfo = { id: "ab".repeat(16), rev: 3, name: "x".repeat(30), key: secret(99), members: keys.map((k) => ({ id: k.id, box: k.box.publicKey, name: "y".repeat(30) })) };
  const text = writeInvitation(keys[0], circle);
  assert.ok(text.length < 3_900, `${text.length} characters`);
  assert.deepEqual(readInvitation(keys[15], `Hi!\n${text.replace(/(.{60})/g, "$1\n")}\nSee you.`), circle);
});

test("only somebody with the account can read what is kept on the device", async () => {
  const { net, person, clock, ben } = await setup();
  const local = new Map<string, string>();
  const anna = person("Anna", 1, local);
  const { id } = await anna.create("Family", "Anna");
  await anna.addMember(id, "Ben", ben.code);
  anna.setFix({ ...LISBON, accuracy: 5, at: clock.t });
  await anna.start(id, 60, false);
  const stored = [...local.values()].join();
  assert.ok(!/Family|Ben|38\.7/.test(stored));
  const again = person("Anna", 1, local);
  await again.open();
  assert.deepEqual(again.find(id), anna.find(id));
  assert.equal(again.sharing.length, 1);
  assert.ok(net.sent);
});

test("a position from a clock that is far ahead is not shown as a place", async () => {
  const { clock, anna, ben, id, fix, look, sees } = await setup();
  clock.t += 20 * 60_000;
  fix(anna);
  await anna.start(id, 60, false);
  look(ben);
  clock.t -= 20 * 60_000;
  assert.equal(sees(ben, anna).kind, "clock");
});

test("codes reject typos, and distances read naturally", async () => {
  const { anna, ben, id } = await setup();
  const { code } = anna;
  assert.throws(() => decodeCode(code.slice(0, 20) + (code[20] === "A" ? "B" : "A") + code.slice(21)), /typo/);
  assert.equal(encodeCode(decodeCode(code)), code);
  assert.equal(anna.numberWith(anna.find(id).members[1]), ben.numberWith(ben.find(id).members[0]));
  assert.equal(metres(3), "10 m");
  assert.equal(metres(1234), "1.2 km");
  assert.equal(direction(LISBON, offset(LISBON, 400, 91)), "east");
  assert.ok(Math.abs(distance(LISBON, offset(LISBON, 400, 91)) - 400) < 0.5);
  // Across the date line.
  assert.equal(direction({ lat: 0, lon: 179.9 }, { lat: 0, lon: -179.9 }), "east");
});
