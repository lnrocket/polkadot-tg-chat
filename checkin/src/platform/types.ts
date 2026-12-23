export interface Account {
  name: string;
  /** 32 bytes only this account can produce, the same on every device. All keys come from it. */
  secret: Uint8Array;
}

/** The network gave no answer. That is not the same as "there is no check-in". */
export class NoAnswerError extends Error {}

/** Everything the app needs from the outside world. Check-ins are encrypted before they get here. */
export interface Platform {
  readonly kind: "host" | "demo";
  signIn(): Promise<Account>;
  /**
   * Replaces this account's public note on a topic. Resolves only once the network took it,
   * with the time (ms) until which it stays available.
   */
  publish(topic: string, bytes: Uint8Array): Promise<number>;
  /** All live notes on a topic, from anyone. Throws `NoAnswerError` if the network did not answer. */
  read(topic: string): Promise<Uint8Array[]>;
  /** Small values kept on this device. */
  load(key: string): Promise<string | null>;
  save(key: string, value: string): Promise<void>;
}
