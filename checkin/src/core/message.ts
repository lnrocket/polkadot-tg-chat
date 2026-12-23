import { concatBytes, deriveKey, hexToBytes, nacl, randomBytes, utf8ToBytes } from "@parity/product-sdk-crypto";
import { SALT, type Keys, type PersonCode } from "./keys.ts";

/**
 * One check-in, packed to fit a single 512-byte Statement Store statement:
 *
 *   version 1 | time 8 | nonce 24 | 8 slots of 32 | locked note 137 | signature 64  = 490 bytes
 *
 * The note is locked with a fresh key. Each slot holds that key, locked for one relative. Unused
 * slots are random bytes and the note is padded, so every check-in looks the same from outside:
 * nobody can see who it is for, how many people get it, or whether it has a note.
 */
export const MAX_PEOPLE = 8;
export const MAX_NOTE_BYTES = 120;
export const MESSAGE_BYTES = 490;

const VERSION = 1;
const SEED = 16;
const SLOT = SEED + nacl.secretbox.overheadLength;
const NONCE_AT = 9;
const SLOTS_AT = NONCE_AT + 24;
const NOTE_AT = SLOTS_AT + MAX_PEOPLE * SLOT;
const SIGNATURE_AT = MESSAGE_BYTES - 64;

export interface CheckIn {
  /** When it was sent, by the sender's clock (ms). Also the version: a higher one is newer. */
  at: number;
  note: string;
}

export const noteBytes = (note: string) => utf8ToBytes(note).length;

const signed = (body: Uint8Array) => concatBytes(utf8ToBytes("im-safe/check-in/v1|"), body);
const noteKey = (seed: Uint8Array) => deriveKey(seed, SALT, "note");
/** Differs per direction, so nobody can send your own slots back to you. */
const slotKey = (mine: Keys, theirBox: Uint8Array, senderId: string) =>
  deriveKey(nacl.box.before(theirBox, mine.box.secretKey), SALT, `slot|${senderId}`);

export function sealCheckIn(keys: Keys, checkIn: CheckIn, to: PersonCode[]): Uint8Array {
  if (to.length > MAX_PEOPLE) throw new Error(`A check-in can go to at most ${MAX_PEOPLE} people.`);
  const text = utf8ToBytes(checkIn.note);
  if (text.length > MAX_NOTE_BYTES) throw new Error("That note is too long. Make it a little shorter.");

  const out = randomBytes(MESSAGE_BYTES);
  out[0] = VERSION;
  new DataView(out.buffer, out.byteOffset).setBigUint64(1, BigInt(checkIn.at));
  const nonce = out.slice(NONCE_AT, SLOTS_AT);

  const seed = randomBytes(SEED);
  const free = Array.from({ length: MAX_PEOPLE }, (_, i) => i);
  for (const person of to) {
    const [slot] = free.splice(randomBytes(1)[0] % free.length, 1);
    out.set(nacl.secretbox(seed, nonce, slotKey(keys, person.box, keys.id)), SLOTS_AT + slot * SLOT);
  }
  const padded = new Uint8Array(1 + MAX_NOTE_BYTES);
  padded[0] = text.length;
  padded.set(text, 1);
  out.set(nacl.secretbox(padded, nonce, noteKey(seed)), NOTE_AT);
  out.set(nacl.sign.detached(signed(out.slice(0, SIGNATURE_AT)), keys.sign.secretKey), SIGNATURE_AT);
  return out;
}

/** Time of a check-in, or `null` when `id` did not sign it. Anyone can publish on anyone's topic. */
export function verifiedTime(id: string, bytes: Uint8Array): number | null {
  if (bytes.length !== MESSAGE_BYTES || bytes[0] !== VERSION) return null;
  if (!nacl.sign.detached.verify(signed(bytes.slice(0, SIGNATURE_AT)), bytes.slice(SIGNATURE_AT), hexToBytes(id))) return null;
  const at = Number(new DataView(bytes.buffer, bytes.byteOffset).getBigUint64(1));
  return Number.isSafeInteger(at) && at <= 8.64e15 ? at : null;
}

/** Opens a check-in from `from`. `null` when it is forged or not meant for this account. */
export function openCheckIn(keys: Keys, from: PersonCode, bytes: Uint8Array): CheckIn | null {
  const at = verifiedTime(from.id, bytes);
  if (at === null) return null;
  const nonce = bytes.slice(NONCE_AT, SLOTS_AT);
  const key = slotKey(keys, from.box, from.id);
  for (let i = 0; i < MAX_PEOPLE; i++) {
    const seed = nacl.secretbox.open(bytes.slice(SLOTS_AT + i * SLOT, SLOTS_AT + (i + 1) * SLOT), nonce, key);
    if (!seed) continue;
    const padded = nacl.secretbox.open(bytes.slice(NOTE_AT, SIGNATURE_AT), nonce, noteKey(seed));
    if (!padded || padded[0] > MAX_NOTE_BYTES) return null;
    return { at, note: new TextDecoder().decode(padded.slice(1, 1 + padded[0])) };
  }
  return null;
}
