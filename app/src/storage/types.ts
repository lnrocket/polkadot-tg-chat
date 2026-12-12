import type { ArchivedMessage, ChatMessage } from "@chat/shared";

/**
 * The swappable storage layer. The UI only talks to this interface, so the backend
 * can move from the Statement Store to e.g. system.remark + an indexer without UI changes.
 */
export interface ChatBackend {
  /** Short label shown in the header, e.g. "Statement Store" or "demo". */
  readonly label: string;
  /** Start streaming messages. Reading must work without signing in. */
  start(handlers: BackendHandlers): Promise<void>;
  /** Sign in with the Polkadot app. Resolves with the user's display identity. */
  signIn(): Promise<Identity>;
  /** Publish one message. Throws with a user-readable message on failure. */
  post(message: ChatMessage): Promise<void>;
  /** Older history (from Bulletin). Returns [] when there is nothing older. */
  loadOlder(): Promise<ArchivedMessage[]>;
  hasOlder(): boolean;
}

export interface BackendHandlers {
  onMessage(message: ArchivedMessage): void;
  onStatus(text: string): void;
  /** Fires when older history becomes available. */
  onHistoryAvailable(): void;
}

export interface Identity {
  name: string;
  address: string;
}
