import { blake2b256, bytesToHex, concatBytes, deriveKey, hexToBytes, nacl, randomBytes, utf8ToBytes } from "@parity/product-sdk-crypto";
import type { Fix } from "./geo.ts";
import { SALT, type Keys } from "./keys.ts";

/**
 * One beacon is one statement on the Statement Store (at most 512 bytes), good for up to four circles:
 *
 *   nonce 24 | 4 slots of 112  = 472 bytes, plus 4 topics
 *
 * Slot n belongs to topic n. It is locked with the circle's key and signed inside the lock. Free
 * slots and their topics are random bytes, so from outside every beacon looks the same: nobody can
 * see who it is from, which circles it is for, or whether it says "here I am" or "I stopped".
 */
export const SLOTS = 4;
export const BEACON_BYTES = 472;
const SLOT = 112;
const BODY = 32;
const DAY = 86_400_000;

export interface Report {
  /** Member list version of the sender, so others notice that theirs is out of date. */
  rev: number;
  /** When it was sent, by the sender's clock (ms). A higher one is newer. */
  sentAt: number;
  /** `null` when the sender stopped sharing. */
  here: { fix: Fix; until: number; approximate: boolean } | null;
}

export interface CircleKey { id: string; key: Uint8Array }

export const dayOf = (now: number) => Math.floor(now / DAY);

/** Where one member's beacons for one circle are found. Changes daily and means nothing to outsiders. */
export const topicFor = (circle: CircleKey, member: string, day: number) =>
  bytesToHex(blake2b256(concatBytes(deriveKey(circle.key, SALT, "topic"), utf8ToBytes(`${member}|${day}`))));

const slotKey = (circle: CircleKey, member: string) => deriveKey(circle.key, SALT, `slot|${member}`);
const signed = (circle: CircleKey, body: Uint8Array) => concatBytes(utf8ToBytes(`whereabouts/beacon/v1|${circle.id}|`), body);

function pack({ rev, sentAt, here }: Report): Uint8Array {
  const body = new Uint8Array(BODY);
  const view = new DataView(body.buffer);
  view.setUint16(0, rev);
  view.setUint16(2, Math.floor(sentAt / 2 ** 32));
  view.setUint32(4, sentAt % 2 ** 32);
  if (here) {
    const u16 = (n: number) => Math.max(0, Math.min(65_535, Math.round(n)));
    view.setUint8(8, here.approximate ? 3 : 1);
    view.setUint16(9, u16((sentAt - here.fix.at) / 1000));
    view.setUint16(11, u16((here.until - sentAt) / 1000));
    view.setUint16(13, u16(here.fix.accuracy));
    view.setInt32(15, Math.round(here.fix.lat * 1e7));
    view.setInt32(19, Math.round(here.fix.lon * 1e7));
  }
  return body;
}

function unpack(body: Uint8Array): Report {
  const view = new DataView(body.buffer, body.byteOffset);
  const sentAt = view.getUint16(2) * 2 ** 32 + view.getUint32(4);
  const flags = view.getUint8(8);
  return { rev: view.getUint16(0), sentAt, here: flags & 1 ? {
    approximate: !!(flags & 2),
    until: sentAt + view.getUint16(11) * 1000,
    fix: { at: sentAt - view.getUint16(9) * 1000, accuracy: view.getUint16(13), lat: view.getInt32(15) / 1e7, lon: view.getInt32(19) / 1e7 },
  } : null };
}

export function sealBeacon(keys: Keys, reports: { circle: CircleKey; report: Report }[]): { topics: string[]; data: Uint8Array } {
  if (reports.length > SLOTS) throw new Error(`You can share with up to ${SLOTS} circles at once.`);
  const data = randomBytes(BEACON_BYTES);
  const nonce = data.slice(0, 24);
  const topics = Array.from({ length: SLOTS }, () => bytesToHex(randomBytes(32)));
  const free = topics.map((_, i) => i);
  for (const { circle, report } of reports) {
    const [slot] = free.splice(randomBytes(1)[0] % free.length, 1);
    const body = pack(report);
    const signature = nacl.sign.detached(signed(circle, body), keys.sign.secretKey);
    topics[slot] = topicFor(circle, keys.id, dayOf(report.sentAt));
    data.set(nacl.secretbox(concatBytes(body, signature), nonce, slotKey(circle, keys.id)), 24 + slot * SLOT);
  }
  return { topics, data };
}

/** Opens one slot. `null` when `member` did not write it: anyone can publish on any topic. */
export function openSlot(circle: CircleKey, member: string, data: Uint8Array, slot: number): Report | null {
  if (data.length !== BEACON_BYTES || slot < 0 || slot >= SLOTS) return null;
  const opened = nacl.secretbox.open(data.slice(24 + slot * SLOT, 24 + (slot + 1) * SLOT), data.slice(0, 24), slotKey(circle, member));
  if (!opened) return null;
  const body = opened.slice(0, BODY);
  if (!nacl.sign.detached.verify(signed(circle, body), opened.slice(BODY), hexToBytes(member))) return null;
  const report = unpack(body);
  const fix = report.here?.fix;
  return fix && (Math.abs(fix.lat) > 90 || Math.abs(fix.lon) > 180) ? null : report;
}
