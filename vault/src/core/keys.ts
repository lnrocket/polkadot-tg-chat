import { bytesToHex, blake2b256, deriveKey, hexToBytes, nacl, utf8ToBytes } from "@parity/product-sdk-crypto";

/** Everything a person's vault needs, derived from one secret that only their Polkadot account can produce. */
export interface Keys {
  /** Public id of the vault: hex of the signing public key. */
  id: string;
  sign: { publicKey: Uint8Array; secretKey: Uint8Array };
  box: { publicKey: Uint8Array; secretKey: Uint8Array };
  /** Symmetric key for the copy of the index kept on this device. */
  cache: Uint8Array;
}

const SALT = "family-vault/v1";

export function keysFromSecret(secret: Uint8Array): Keys {
  if (secret.length < 32) throw new Error("The account secret is too short.");
  const sign = nacl.sign.keyPair.fromSeed(deriveKey(secret, SALT, "sign"));
  const box = nacl.box.keyPair.fromSecretKey(deriveKey(secret, SALT, "box"));
  return { id: bytesToHex(sign.publicKey), sign, box, cache: deriveKey(secret, SALT, "cache") };
}

export function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromBase64(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

/** The public half of a person's keys. Safe to send over any messenger. */
export interface VaultCode {
  id: string;
  box: Uint8Array;
}

const CODE_PREFIX = "vault1-";
const checksum = (body: Uint8Array) => blake2b256(body).slice(0, 4);

export function encodeCode(code: VaultCode): string {
  const body = new Uint8Array(68);
  body.set(hexToBytes(code.id), 0);
  body.set(code.box, 32);
  body.set(checksum(body.slice(0, 64)), 64);
  return CODE_PREFIX + toBase64(body).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Finds a code anywhere in pasted text, so people can paste the whole invitation message. */
export function decodeCode(text: string): VaultCode {
  // Messengers may wrap the code over several lines, so also try without whitespace.
  for (const candidate of [text, text.replace(/\s+/g, "")]) {
    const match = candidate.match(/vault1-([A-Za-z0-9_-]{91})/);
    if (!match) continue;
    const body = fromBase64(match[1].replace(/-/g, "+").replace(/_/g, "/") + "=");
    if (bytesToHex(checksum(body.slice(0, 64))) === bytesToHex(body.slice(64))) {
      return { id: bytesToHex(body.slice(0, 32)), box: body.slice(32, 64) };
    }
    throw new Error("That vault code has a typo in it. Copy it again and paste the whole code.");
  }
  throw new Error("No vault code found. It starts with “vault1-”.");
}

/** Short code two people can compare out loud to be sure the codes were not swapped on the way. */
export function checkWords(a: string, b: string): string {
  const digest = blake2b256(utf8ToBytes([a, b].sort().join("|")));
  const n = new DataView(digest.buffer, digest.byteOffset).getUint32(0) % 1_000_000;
  return String(n).padStart(6, "0").replace(/(...)(...)/, "$1 $2");
}
