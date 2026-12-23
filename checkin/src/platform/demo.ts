import { fromBase64, toBase64 } from "../core/keys.ts";
import type { Account, Platform } from "./types.ts";

/**
 * Plain browser, no Polkadot: everything stays in this browser's localStorage.
 * Open ?demo=anna and ?demo=ben in two tabs to play both sides.
 */
export class DemoPlatform implements Platform {
  readonly kind = "demo";
  private readonly user: string;

  constructor(user: string) { this.user = user || "anna"; }

  async signIn(): Promise<Account> {
    let secret = await this.load("secret");
    if (!secret) {
      secret = toBase64(crypto.getRandomValues(new Uint8Array(32)));
      await this.save("secret", secret);
    }
    return { name: this.user[0].toUpperCase() + this.user.slice(1), secret: fromBase64(secret) };
  }

  async publish(topic: string, bytes: Uint8Array): Promise<number> {
    localStorage.setItem(`im-safe-demo/note/${topic}`, toBase64(bytes));
    return Date.now() + 14 * 86_400_000;
  }
  async read(topic: string): Promise<Uint8Array[]> {
    const note = localStorage.getItem(`im-safe-demo/note/${topic}`);
    return note ? [fromBase64(note)] : [];
  }
  async load(key: string) { return localStorage.getItem(`im-safe-demo/local/${this.user}/${key}`); }
  async save(key: string, value: string) { localStorage.setItem(`im-safe-demo/local/${this.user}/${key}`, value); }
}
