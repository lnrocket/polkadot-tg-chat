import { blobKey, type Hex } from "../core/format.ts";
import { fromBase64, toBase64 } from "../core/keys.ts";
import type { Account, Platform } from "./types.ts";

/**
 * Plain browser, no Polkadot: everything stays in this browser's IndexedDB.
 * Open ?demo=anna and ?demo=ben in two tabs to play both sides of sharing.
 */
export class DemoPlatform implements Platform {
  readonly kind = "demo";
  private readonly user: string;
  private db: Promise<IDBDatabase> | null = null;

  constructor(user: string) { this.user = user || "anna"; }

  async signIn(): Promise<Account> {
    const key = `demo-secret/${this.user}`;
    let secret = await this.get(key);
    if (!secret) {
      secret = toBase64(crypto.getRandomValues(new Uint8Array(32)));
      await this.set(key, secret);
    }
    return { name: this.user[0].toUpperCase() + this.user.slice(1), secret: fromBase64(secret) };
  }

  async putBlob(bytes: Uint8Array): Promise<Hex> {
    const key = blobKey(bytes);
    await this.set(`blob/${key}`, bytes);
    return key;
  }
  async getBlob(key: Hex) { return (await this.get<Uint8Array>(`blob/${key}`)) ?? null; }
  async publish(topic: string, text: string) { await this.set(`note/${topic}`, text); }
  async read(topic: string) { const note = await this.get(`note/${topic}`); return note ? [note] : []; }
  async load(key: string) { return (await this.get(`local/${this.user}/${key}`)) ?? null; }
  async save(key: string, value: string) { await this.set(`local/${this.user}/${key}`, value); }

  private open(): Promise<IDBDatabase> {
    return (this.db ??= new Promise((resolve, reject) => {
      const req = indexedDB.open("family-vault-demo", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("kv");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }));
  }
  private async run<T>(mode: IDBTransactionMode, job: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const req = job(db.transaction("kv", mode).objectStore("kv"));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  private get<T = string>(key: string): Promise<T | undefined> { return this.run("readonly", (s) => s.get(key)); }
  private async set(key: string, value: unknown): Promise<void> { await this.run("readwrite", (s) => s.put(value, key)); }
}
