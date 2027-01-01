import { blake2b256, bytesToHex, deriveKey, hexToBytes, nacl, utf8ToBytes } from "@parity/product-sdk-crypto";

/** Everything a person needs, derived from one secret that only their Polkadot account can produce. */
export interface Keys {
  /** Public id: hex of the signing public key. */
  id: string;
  sign: { publicKey: Uint8Array; secretKey: Uint8Array };
  box: { publicKey: Uint8Array; secretKey: Uint8Array };
  /** Locks what is kept on this device. */
  local: Uint8Array;
}

export const SALT = "whereabouts/v1";

export function keysFromSecret(secret: Uint8Array): Keys {
  if (secret.length < 32) throw new Error("The account secret is too short.");
  const sign = nacl.sign.keyPair.fromSeed(deriveKey(secret, SALT, "sign"));
  const box = nacl.box.keyPair.fromSecretKey(deriveKey(secret, SALT, "box"));
  return { id: bytesToHex(sign.publicKey), sign, box, local: deriveKey(secret, SALT, "local") };
}

export function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

export function fromBase64(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

export const toUrl64 = (bytes: Uint8Array) => toBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const fromUrl64 = (text: string) => fromBase64(text.replace(/-/g, "+").replace(/_/g, "/"));

/** The public half of a person's keys. It opens nothing, so it is safe to send over any messenger. */
export interface PersonCode {
  id: string;
  box: Uint8Array;
}

const checksum = (body: Uint8Array) => blake2b256(body).slice(0, 4);

export function encodeCode(code: PersonCode): string {
  const body = new Uint8Array(68);
  body.set(hexToBytes(code.id), 0);
  body.set(code.box, 32);
  body.set(checksum(body.slice(0, 64)), 64);
  return `me1-${toUrl64(body)}`;
}

/** Finds a code anywhere in pasted text, so people can paste the whole message. */
export function decodeCode(text: string): PersonCode {
  // Messengers may wrap the code over several lines, so also try without whitespace.
  for (const candidate of [text, text.replace(/\s+/g, "")]) {
    const match = candidate.match(/me1-([A-Za-z0-9_-]{91})/);
    if (!match) continue;
    const body = fromUrl64(match[1]);
    if (bytesToHex(checksum(body.slice(0, 64))) === bytesToHex(body.slice(64))) {
      return { id: bytesToHex(body.slice(0, 32)), box: body.slice(32, 64) };
    }
    throw new Error("That code has a typo in it. Copy it again and paste the whole code.");
  }
  if (/join1-/.test(text)) throw new Error("That is an invitation. Close this and choose Join a circle.");
  throw new Error("No code found. It starts with “me1-”.");
}

/** Number two people can compare out loud to be sure the codes were not swapped on the way. */
export function checkNumber(a: PersonCode, b: PersonCode): string {
  const digest = blake2b256(utf8ToBytes([encodeCode(a), encodeCode(b)].sort().join("|")));
  const n = new DataView(digest.buffer, digest.byteOffset).getUint32(0) % 1_000_000;
  return String(n).padStart(6, "0").replace(/(...)(...)/, "$1 $2");
}
