import { xchachaDecryptText, xchachaEncryptText } from "@parity/product-sdk-crypto";
import { NoAnswerError, type Platform } from "../platform/types.ts";
import {
  MAX_FILE_BYTES, blobKey, lockFile, newId, openOwnEnvelope, openSharedEnvelope, readHead, sealEnvelope, signHead, unlockFile,
  type Category, type Contact, type Head, type Hex, type Index, type OwnFile, type SharedView, type StoredFile,
} from "./format.ts";
import { decodeCode, encodeCode, fromBase64, keysFromSecret, toBase64, type Keys } from "./keys.ts";

const DAY = 86_400_000;
/** Store files again well before Bulletin's two weeks are over. */
export const REFRESH_AFTER_MS = 4 * DAY;

export interface SharedFrom {
  contact: Contact;
  view: SharedView | null;
  /** Set when this person's vault could not be read right now; `view` is then the last known one. */
  problem?: string;
}

interface Saved { seq: number; index: Index }

const topicOf = (id: string) => `vault/${id}`;
const copy = <T>(value: T): T => structuredClone(value);

export class Vault {
  readonly keys: Keys;
  readonly name: string;
  private readonly platform: Platform;
  private readonly now: () => number;
  private state: Saved | null = null;
  private seen: Record<string, number> = {};
  private lastViews = new Map<string, { seq: number; view: SharedView | null }>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(platform: Platform, account: { name: string; secret: Uint8Array }, now: () => number = Date.now) {
    this.platform = platform;
    this.name = account.name;
    this.keys = keysFromSecret(account.secret);
    this.now = now;
  }

  get code(): string { return encodeCode({ id: this.keys.id, box: this.keys.box.publicKey }); }
  get files(): readonly OwnFile[] { return this.state?.index.files ?? []; }
  get contacts(): readonly Contact[] { return this.state?.index.contacts ?? []; }

  /**
   * Finds this account's vault. Returns false when neither the network nor this device has one,
   * and throws `NoAnswerError` when the network could not say.
   * The caller must then ask before calling `create`, because a new vault replaces an unseen old one.
   */
  async open(): Promise<boolean> {
    const seen = await this.platform.load(`seen/${this.keys.id}`);
    if (seen) this.seen = JSON.parse(seen);
    const cached = await this.platform.load(`index/${this.keys.id}`);
    if (cached) {
      const { c, n } = JSON.parse(cached);
      this.state = JSON.parse(xchachaDecryptText(fromBase64(c), this.keys.cache, fromBase64(n)));
    }
    try {
      await this.pull();
    } catch (e) {
      if (!this.state) throw e; // offline is fine as long as this device knows the vault
    }
    return this.state !== null;
  }

  async create(): Promise<void> {
    if (this.state) return;
    await this.enqueue(async () => { await this.commit({ files: [], contacts: [] }); });
  }

  async addFile(input: { name: string; type: string; category: Category; bytes: Uint8Array }): Promise<OwnFile> {
    if (input.bytes.length > MAX_FILE_BYTES) throw new Error("This file is over 10 MB. Try a smaller scan or photo.");
    if (!input.bytes.length) throw new Error("This file is empty.");
    const stored = await this.store(input.bytes);
    const file: OwnFile = {
      id: newId(), name: input.name, type: input.type, size: input.bytes.length, category: input.category,
      addedAt: this.now(), sharedWith: [], ...stored,
    };
    await this.change((index) => { index.files.push(file); });
    return file;
  }

  async deleteFile(fileId: string): Promise<void> {
    await this.change((index) => { index.files = index.files.filter((f) => f.id !== fileId); });
  }

  async addContact(label: string, codeText: string): Promise<Contact> {
    const code = decodeCode(codeText);
    if (code.id === this.keys.id) throw new Error("That is your own code. Paste the code the other person sent you.");
    const contact: Contact = { id: code.id, box: toBase64(code.box), label: label.trim() };
    if (!contact.label) throw new Error("Give this person a name.");
    await this.change((index) => {
      if (index.contacts.some((c) => c.id === contact.id)) throw new Error("You already added this person.");
      index.contacts.push(contact);
    });
    return contact;
  }

  async removeContact(contactId: string): Promise<void> {
    await this.change((index) => {
      index.contacts = index.contacts.filter((c) => c.id !== contactId);
      for (const f of index.files) dropAccess(f, contactId);
    });
    await this.maintain();
  }

  async share(fileId: string, contactId: string): Promise<void> {
    await this.change((index) => {
      const file = find(index, fileId);
      if (!index.contacts.some((c) => c.id === contactId)) throw new Error("Add this person first.");
      if (!file.sharedWith.includes(contactId)) file.sharedWith.push(contactId);
    });
  }

  /**
   * Ends access in two steps. First the person's slot loses the file, which works at once.
   * Then the file is locked with a new key and stored again, so a key they kept is useless once
   * the old copy expires. If the second step fails it is retried by `maintain`.
   */
  async unshare(fileId: string, contactId: string): Promise<{ relocked: boolean }> {
    await this.change((index) => dropAccess(find(index, fileId), contactId));
    await this.maintain();
    return { relocked: !this.files.find((f) => f.id === fileId)?.relock };
  }

  /** Re-locks files after access was removed and re-stores files before they expire. Returns the failures. */
  async maintain(): Promise<string[]> {
    const failed: string[] = [];
    const due = this.files.filter((f) => f.relock || this.now() - f.storedAt > REFRESH_AFTER_MS);
    for (const { id } of due) {
      try {
        const before = this.files.find((f) => f.id === id);
        if (!before) continue;
        const stored = await this.store(await this.readFile(before));
        await this.change((index) => {
          const file = index.files.find((f) => f.id === id);
          if (!file) return;
          // Nobody has seen the new key yet, so this also covers anyone removed during the upload.
          Object.assign(file, stored);
          delete file.relock;
        });
      } catch {
        const name = this.files.find((f) => f.id === id)?.name;
        if (name) failed.push(name);
      }
    }
    // The table of contents expires too, also when there was no file to renew.
    if (this.state && this.now() - this.state.seq > REFRESH_AFTER_MS) await this.change(() => {}).catch(() => failed.push("your list of documents"));
    return failed;
  }

  async readFile(file: StoredFile): Promise<Uint8Array> {
    const parts = await Promise.all(file.parts.map(async (key) => {
      const bytes = await this.platform.getBlob(key);
      if (!bytes) throw new Error("The network could not deliver this document. It may have expired, or try again in a minute.");
      if (blobKey(bytes) !== key) throw new Error("This document was changed on the way and was not opened.");
      return bytes;
    }));
    return unlockFile(parts, file.key);
  }

  /** Reads what every contact currently shares with this account. */
  async sharedWithMe(): Promise<SharedFrom[]> {
    const seenBefore = JSON.stringify(this.seen);
    const result = await Promise.all(this.contacts.map(async (contact): Promise<SharedFrom> => {
      const last = this.lastViews.get(contact.id);
      try {
        const head = await this.latestHead(contact.id);
        if (!head) return { contact, view: null };
        // An old signed head can be replayed by anyone. Never go back to one from before a removal.
        if (head.seq < (this.seen[contact.id] ?? 0)) return { contact, view: last?.view ?? null, problem: "Waiting for the newest version." };
        if (last?.seq === head.seq) return { contact, view: last.view };
        const bytes = await this.platform.getBlob(head.key);
        if (!bytes) return { contact, view: last?.view ?? null, problem: "Could not load the newest version yet." };
        const view = openSharedEnvelope(this.keys, contact.id, head, bytes);
        this.lastViews.set(contact.id, { seq: head.seq, view });
        this.seen[contact.id] = head.seq;
        return { contact, view };
      } catch (e) {
        return { contact, view: last?.view ?? null, problem: e instanceof Error ? e.message : String(e) };
      }
    }));
    const seenNow = JSON.stringify(this.seen);
    if (seenNow !== seenBefore) await this.platform.save(`seen/${this.keys.id}`, seenNow);
    return result;
  }

  /** Picks up changes made by this account on another device. */
  async sync(): Promise<void> { await this.enqueue(() => this.pull()); }

  // ---- internals -----------------------------------------------------------

  private async store(plain: Uint8Array): Promise<Pick<OwnFile, "key" | "parts" | "storedAt">> {
    const { key, parts } = lockFile(plain);
    const keys: Hex[] = [];
    for (const part of parts) keys.push(await this.platform.putBlob(part));
    return { key, parts: keys, storedAt: this.now() };
  }

  private async latestHead(id: string): Promise<Head | null> {
    let best: Head | null = null;
    for (const text of await this.platform.read(topicOf(id))) {
      const head = readHead(id, text);
      if (head && (!best || head.seq > best.seq)) best = head;
    }
    return best;
  }

  private async pull(): Promise<void> {
    const head = await this.latestHead(this.keys.id);
    if (!head || (this.state && head.seq <= this.state.seq)) return;
    const bytes = await this.platform.getBlob(head.key);
    if (!bytes) throw new Error("Your vault was found, but its contents could not be loaded. Try again in a minute.");
    this.state = { seq: head.seq, index: openOwnEnvelope(this.keys, head, bytes) };
    await this.remember();
  }

  /** Applies one change on top of the newest version, one at a time. */
  private change(edit: (index: Index) => void): Promise<void> {
    return this.enqueue(async () => {
      if (!this.state) throw new Error("Open your vault first.");
      await this.pull().catch((e) => { if (!(e instanceof NoAnswerError)) throw e; });
      const index = copy(this.state.index);
      edit(index);
      await this.commit(index);
    });
  }

  private async commit(index: Index): Promise<void> {
    const seq = Math.max(this.now(), (this.state?.seq ?? 0) + 1);
    const envelope = sealEnvelope(this.keys, seq, index, this.name);
    const key = await this.platform.putBlob(envelope);
    if (key !== blobKey(envelope)) throw new Error("The network stored something else than was sent.");
    await this.platform.publish(topicOf(this.keys.id), signHead(this.keys, { key, seq }));
    this.state = { seq, index };
    await this.remember();
  }

  private async remember(): Promise<void> {
    const { ciphertext, nonce } = xchachaEncryptText(JSON.stringify(this.state), this.keys.cache);
    await this.platform.save(`index/${this.keys.id}`, JSON.stringify({ c: toBase64(ciphertext), n: toBase64(nonce) }));
  }

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const run = this.queue.then(job, job);
    this.queue = run.catch(() => undefined);
    return run;
  }
}

function find(index: Index, fileId: string): OwnFile {
  const file = index.files.find((f) => f.id === fileId);
  if (!file) throw new Error("This document is no longer in your vault.");
  return file;
}

function dropAccess(file: OwnFile, contactId: string): void {
  if (!file.sharedWith.includes(contactId)) return;
  file.sharedWith = file.sharedWith.filter((id) => id !== contactId);
  file.relock = true;
}
