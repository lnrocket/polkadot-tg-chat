import type { Hex } from "../core/format.ts";

export interface Account {
  name: string;
  /** 32 bytes only this account can produce, the same on every device. All vault keys come from it. */
  secret: Uint8Array;
}

/** The network gave no answer. That is not the same as "there is nothing". */
export class NoAnswerError extends Error {}

/**
 * Everything the vault needs from the outside world. The vault encrypts before it calls any of
 * these, so an implementation never sees a document, a name or a key.
 */
export interface Platform {
  readonly kind: "host" | "demo";
  signIn(): Promise<Account>;
  /** Store public bytes under the blake2b-256 hash of their content. */
  putBlob(bytes: Uint8Array): Promise<Hex>;
  /** `null` when the network no longer has it, or did not deliver it in time. */
  getBlob(key: Hex): Promise<Uint8Array | null>;
  /** Replace this account's small public note on a topic. */
  publish(topic: string, text: string): Promise<void>;
  /** All live notes on a topic, from anyone. Throws `NoAnswerError` if the network did not answer. */
  read(topic: string): Promise<string[]>;
  /** Small values kept on this device. */
  load(key: string): Promise<string | null>;
  save(key: string, value: string): Promise<void>;
}
