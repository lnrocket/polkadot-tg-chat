import {
  blake2b256, bytesToHex, nacl, randomBytes, sealedBoxDecrypt, sealedBoxEncrypt, utf8ToBytes,
  xchachaDecryptPacked, xchachaEncryptPacked,
} from "@parity/product-sdk-crypto";
import { fromBase64, toBase64, type Keys } from "./keys.ts";

export type Hex = `0x${string}`;

export type Category = "id" | "insurance" | "will" | "home" | "health" | "other";

export interface StoredFile {
  id: string;
  name: string;
  type: string;
  size: number;
  category: Category;
  addedAt: number;
  /** Key of this file only. Changes whenever someone loses access. */
  key: string;
  /** Bulletin keys of the encrypted pieces, in order. */
  parts: Hex[];
}

export interface OwnFile extends StoredFile {
  /** When the encrypted pieces were last stored. Bulletin drops them about two weeks later. */
  storedAt: number;
  sharedWith: string[];
  /** Someone lost access and the file still has to be locked with a new key. */
  relock?: boolean;
}

export interface Contact {
  id: string;
  box: string;
  label: string;
}

/** The owner's private table of contents. */
export interface Index {
  files: OwnFile[];
  contacts: Contact[];
}

/** What one other person gets to see. */
export interface SharedView {
  from: string;
  files: StoredFile[];
}

/** Public pointer to the newest envelope of a vault, signed by the vault's owner. */
export interface Head {
  key: Hex;
  seq: number;
}

/** Plenty for a scan or a phone photo; larger files would use up the storage allowance. */
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
/** Bulletin takes at most 2 MiB per transaction. */
export const PART_BYTES = 1_500_000;

export const blobKey = (bytes: Uint8Array): Hex => `0x${bytesToHex(blake2b256(bytes))}`;
export const newId = () => bytesToHex(randomBytes(8));

// ---- Files -----------------------------------------------------------------

export function lockFile(plain: Uint8Array): { key: string; parts: Uint8Array[] } {
  const key = randomBytes(32);
  const sealed = xchachaEncryptPacked(plain, key);
  const parts: Uint8Array[] = [];
  for (let i = 0; i < sealed.length; i += PART_BYTES) parts.push(sealed.slice(i, i + PART_BYTES));
  return { key: toBase64(key), parts };
}

export function unlockFile(parts: Uint8Array[], key: string): Uint8Array {
  const sealed = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { sealed.set(p, at); at += p.length; }
  return xchachaDecryptPacked(sealed, fromBase64(key));
}

// ---- Head ------------------------------------------------------------------

const headMessage = (id: string, head: Head) => utf8ToBytes(`family-vault/head/v1|${id}|${head.key}|${head.seq}`);

export function signHead(keys: Keys, head: Head): string {
  const sig = nacl.sign.detached(headMessage(keys.id, head), keys.sign.secretKey);
  return JSON.stringify({ v: 1, k: head.key, n: head.seq, s: toBase64(sig) });
}

/** Anyone can publish on a vault's topic, so only a head signed by the owner counts. */
export function readHead(id: string, text: string): Head | null {
  try {
    const raw = JSON.parse(text);
    if (raw?.v !== 1 || !/^0x[0-9a-f]{64}$/.test(raw.k) || !Number.isSafeInteger(raw.n)) return null;
    const head: Head = { key: raw.k, seq: raw.n };
    const publicKey = Uint8Array.from(id.match(/../g)!, (h) => parseInt(h, 16));
    return nacl.sign.detached.verify(headMessage(id, head), fromBase64(raw.s), publicKey) ? head : null;
  } catch {
    return null;
  }
}

// ---- Envelope --------------------------------------------------------------

/**
 * One public blob holding a sealed slot for the owner and one for each person with access.
 * Slots do not say who they are for, and are padded so their size gives little away.
 */
const PAD = 1024;

type SlotBody =
  | { v: 1; kind: "own"; owner: string; seq: number; index: Index }
  | { v: 1; kind: "shared"; owner: string; seq: number; view: SharedView };

function sealSlot(body: SlotBody, to: Uint8Array): string {
  const json = utf8ToBytes(JSON.stringify(body));
  const padded = new Uint8Array(Math.ceil(json.length / PAD) * PAD).fill(0x20);
  padded.set(json);
  return toBase64(sealedBoxEncrypt(padded, to));
}

export function sealEnvelope(keys: Keys, seq: number, index: Index, myName: string): Uint8Array {
  const slots = [sealSlot({ v: 1, kind: "own", owner: keys.id, seq, index }, keys.box.publicKey)];
  for (const contact of index.contacts) {
    const files = index.files
      .filter((f) => f.sharedWith.includes(contact.id))
      .map(({ id, name, type, size, category, addedAt, key, parts }) => ({ id, name, type, size, category, addedAt, key, parts }));
    if (!files.length) continue;
    slots.push(sealSlot({ v: 1, kind: "shared", owner: keys.id, seq, view: { from: myName, files } }, fromBase64(contact.box)));
  }
  return utf8ToBytes(JSON.stringify({ v: 1, slots }));
}

/** Opens the slot meant for `keys`. `null` means the owner shares nothing with this person. */
function openSlot(keys: Keys, owner: string, head: Head, bytes: Uint8Array): SlotBody | null {
  if (blobKey(bytes) !== head.key) throw new Error("The vault data does not match its signed address.");
  const envelope = JSON.parse(new TextDecoder().decode(bytes));
  for (const slot of envelope.slots as string[]) {
    let body: SlotBody;
    try {
      body = JSON.parse(new TextDecoder().decode(sealedBoxDecrypt(fromBase64(slot), keys.box.secretKey)));
    } catch {
      continue; // someone else's slot
    }
    // Stops one person re-publishing a slot they copied from another vault or an older version.
    if (body.v === 1 && body.owner === owner && body.seq === head.seq) return body;
  }
  return null;
}

export function openOwnEnvelope(keys: Keys, head: Head, bytes: Uint8Array): Index {
  const body = openSlot(keys, keys.id, head, bytes);
  if (body?.kind !== "own") throw new Error("This vault could not be opened with your account.");
  return body.index;
}

export function openSharedEnvelope(keys: Keys, owner: string, head: Head, bytes: Uint8Array): SharedView | null {
  const body = openSlot(keys, owner, head, bytes);
  return body?.kind === "shared" ? body.view : null;
}
