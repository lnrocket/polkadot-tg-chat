import type { Fix } from "../core/geo.ts";

export interface Account {
  name: string;
  /** 32 bytes only this account can produce, the same on every device. All keys come from it. */
  secret: Uint8Array;
}

/** What goes over the network: four topics (hex) and a locked payload. */
export interface Note { topics: string[]; data: Uint8Array }

/** Everything the app needs from the outside world. Positions are encrypted before they get here. */
export interface Platform {
  readonly kind: "host" | "demo";
  signIn(): Promise<Account>;
  /** Replaces this account's previous note. Resolves once the network took it. */
  publish(note: Note): Promise<void>;
  /** Delivers notes on any of these topics, those already there first. `onAnswer` says whether the network answers. */
  watch(topics: string[], onNote: (note: Note) => void, onAnswer: (ok: boolean) => void): () => void;
  /** Follows this device's position. Asks the user for permission if needed. */
  locate(onFix: (fix: Fix) => void, onProblem: (message: string) => void): () => void;
  /** Whether the app may load map pieces from this domain. */
  allowDomain(domain: string): Promise<boolean>;
  /** Small values kept on this device. */
  load(key: string): Promise<string | null>;
  save(key: string, value: string): Promise<void>;
}
