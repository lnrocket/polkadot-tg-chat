import { bytesToHex, concatBytes, deriveKey, hexToBytes, nacl, randomBytes, utf8ToBytes } from "@parity/product-sdk-crypto";
import { fromUrl64, SALT, toUrl64, type Keys, type PersonCode } from "./keys.ts";

/** Keeps the whole invitation under the 4096 characters a Telegram message can hold. */
export const MAX_MEMBERS = 16;
export const MAX_NAME_BYTES = 40;

export interface Member extends PersonCode { name: string }

/** A group of people who can see each other. The first member is the organiser. */
export interface CircleInfo {
  id: string;
  /** Goes up with every change to the members. */
  rev: number;
  name: string;
  /** Opens the positions. Replaced when somebody is removed. */
  key: Uint8Array;
  members: Member[];
}

const VERSION = 1;
const LOCKED_KEY = 32 + nacl.secretbox.overheadLength;
const HEAD = 1 + 32 + 24 + 1;

const signed = (key: Uint8Array, details: Uint8Array) => concatBytes(utf8ToBytes("whereabouts/invitation/v1|"), key, details);
const lockFor = (shared: Uint8Array) => deriveKey(shared, SALT, "invitation");
const detailsKey = (key: Uint8Array) => deriveKey(key, SALT, "details");

function text(value: string): Uint8Array {
  const bytes = utf8ToBytes(value);
  if (!bytes.length || bytes.length > MAX_NAME_BYTES) throw new Error("That name is too long. Make it a little shorter.");
  return concatBytes(Uint8Array.of(bytes.length), bytes);
}

/**
 * One text for everybody in the circle. The circle's key is locked separately for each member, so
 * somebody else who gets hold of the text learns only how many people are in it.
 *
 *   version 1 | one-time public key 32 | nonce 24 | count 1 | locked key 48 x count | locked details
 */
export function writeInvitation(keys: Keys, circle: CircleInfo): string {
  if (circle.members[0].id !== keys.id) throw new Error("Only the organiser can invite people.");
  const rev = new Uint8Array(2);
  new DataView(rev.buffer).setUint16(0, circle.rev);
  const details = concatBytes(hexToBytes(circle.id), rev, text(circle.name),
    ...circle.members.map((m) => concatBytes(hexToBytes(m.id), m.box, text(m.name))));
  const once = nacl.box.keyPair();
  const nonce = randomBytes(24);
  const locked = circle.members.map((m) => nacl.secretbox(circle.key, nonce, lockFor(nacl.box.before(m.box, once.secretKey))));
  const signature = nacl.sign.detached(signed(circle.key, details), keys.sign.secretKey);
  return `join1-${toUrl64(concatBytes(
    Uint8Array.of(VERSION), once.publicKey, nonce, Uint8Array.of(locked.length), ...locked,
    nacl.secretbox(concatBytes(signature, details), nonce, detailsKey(circle.key))))}.`;
}

const DAMAGED = "That invitation is incomplete. Copy the whole message and paste it again.";

/** Finds an invitation anywhere in pasted text and opens it with this account's key. */
export function readInvitation(keys: Keys, pasted: string): CircleInfo {
  // The closing dot shows that the end was not cut off.
  const match = pasted.replace(/\s+/g, "").match(/join1-([A-Za-z0-9_-]+)(\.)?/);
  if (!match) {
    throw new Error(/me1-/.test(pasted)
      ? "That is a person's code, not an invitation. The organiser adds it to the circle and sends back an invitation."
      : "No invitation found. It starts with “join1-”.");
  }
  if (!match[2]) throw new Error(DAMAGED);
  let data: Uint8Array;
  try { data = fromUrl64(match[1]); } catch { throw new Error(DAMAGED); }
  if (data[0] !== VERSION) throw new Error("This invitation needs a newer version of the app. Reload the page.");
  const count = data[HEAD - 1];
  const end = HEAD + count * LOCKED_KEY;
  if (count < 1 || count > MAX_MEMBERS || data.length <= end) throw new Error(DAMAGED);

  const nonce = data.slice(33, 57);
  const lock = lockFor(nacl.box.before(data.slice(1, 33), keys.box.secretKey));
  for (let i = 0; i < count; i++) {
    const key = nacl.secretbox.open(data.slice(HEAD + i * LOCKED_KEY, HEAD + (i + 1) * LOCKED_KEY), nonce, lock);
    if (!key) continue;
    const opened = nacl.secretbox.open(data.slice(end), nonce, detailsKey(key));
    if (!opened) throw new Error(DAMAGED);
    const circle = readDetails(key, opened.slice(64), count);
    if (!nacl.sign.detached.verify(signed(key, opened.slice(64)), opened.slice(0, 64), hexToBytes(circle.members[0].id))) {
      throw new Error("This invitation was not signed by the organiser, so it was not used.");
    }
    if (!circle.members.some((m) => m.id === keys.id)) throw new Error(DAMAGED);
    return circle;
  }
  throw new Error("This invitation is not for your account. Send the organiser your code and ask for a new one.");
}

function readDetails(key: Uint8Array, details: Uint8Array, count: number): CircleInfo {
  let at = 0;
  const take = (n: number) => {
    if (at + n > details.length) throw new Error(DAMAGED);
    return details.slice(at, (at += n));
  };
  const word = () => new TextDecoder().decode(take(take(1)[0]));
  const id = bytesToHex(take(16));
  const [hi, lo] = take(2);
  const name = word();
  const members = Array.from({ length: count }, () => ({ id: bytesToHex(take(32)), box: take(32), name: word() }));
  return { id, rev: hi * 256 + lo, name, key, members };
}
