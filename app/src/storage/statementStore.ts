import {
  APP_TOPIC, ROOM, MESSAGE_TTL_SECONDS, parseChatMessage, parseHead, parsePage,
  type ArchivedMessage, type ChatMessage, type HistoryHead,
} from "@chat/shared";
import type { BackendHandlers, ChatBackend, Identity } from "./types";

/**
 * Live messages: Polkadot Statement Store (People chain), through the Host API.
 * History: pages archived on the Bulletin chain by the bridge, announced by a
 * "head" statement signed by the bridge key (VITE_ARCHIVER_KEY).
 *
 * Runs only inside a Polkadot host (Polkadot Web at dot.li, Desktop, or the app).
 */
export class StatementStoreBackend implements ChatBackend {
  readonly label = "Statement Store";
  private client: import("@parity/product-sdk-statement-store").StatementStoreClient | null = null;
  private app: import("@parity/product-sdk").App | null = null;
  private handlers!: BackendHandlers;
  private head: HistoryHead | null = null;
  private nextPage: `0x${string}` | null = null;
  private loadedFirstPage = false;
  private readonly archiverKey: string;

  constructor(archiverKey: string | undefined) {
    this.archiverKey = (archiverKey ?? "").toLowerCase();
  }

  async start(handlers: BackendHandlers): Promise<void> {
    this.handlers = handlers;
    handlers.onStatus("connecting to Statement Store…");
    this.client = await this.connectClient();
    handlers.onStatus("live");
    this.startAutoRefresh();
  }

  /** A fresh client + subscription. The host replays everything it still holds, so nothing is missed. */
  private async connectClient() {
    const { StatementStoreClient } = await import("@parity/product-sdk-statement-store");
    const client = new StatementStoreClient({ appName: APP_TOPIC, defaultTtlSeconds: MESSAGE_TTL_SECONDS });
    await client.connect({ mode: "host" });
    client.subscribe<unknown>((st) => {
      const signer = (st.signerHex ?? "").toLowerCase();
      const head = parseHead(st.data);
      if (head) {
        if (this.archiverKey && signer === this.archiverKey) this.onHead(head);
        return;
      }
      const msg = parseChatMessage(st.data);
      // The UI de-duplicates by message id, so replays are harmless.
      if (msg && signer) this.handlers.onMessage({ ...msg, s: signer });
    }, { topic2: ROOM });
    return client;
  }

  private refreshing = false;
  /** Re-subscribe so a dropped or stale subscription can't leave the page silent. */
  async refresh() {
    if (this.refreshing) return;
    this.refreshing = true;
    try {
      const fresh = await this.connectClient();
      const old = this.client;
      this.client = fresh;
      old?.destroy();
      this.handlers.onStatus("live");
    } catch (e) {
      this.handlers.onStatus("reconnecting…");
      console.warn("Statement Store refresh failed", e);
    } finally {
      this.refreshing = false;
    }
  }

  private startAutoRefresh() {
    const REFRESH_MS = 20_000;
    setInterval(() => { if (document.visibilityState === "visible") void this.refresh(); }, REFRESH_MS);
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") void this.refresh(); });
    window.addEventListener("online", () => void this.refresh());
  }

  private onHead(head: HistoryHead) {
    if (this.head && head.ts <= this.head.ts) return;
    const first = !this.head;
    this.head = head;
    if (first) {
      this.nextPage = head.k;
      // Show the newest archived page straight away so new visitors see context.
      void this.loadOlder().then((msgs) => msgs.forEach((m) => this.handlers.onMessage(m)));
    }
  }

  hasOlder(): boolean {
    return this.nextPage !== null && this.loadedFirstPage;
  }

  async loadOlder(): Promise<ArchivedMessage[]> {
    const key = this.nextPage;
    if (!key) return [];
    const { getPreimageManager } = await import("@parity/product-sdk-host");
    const pm = await getPreimageManager();
    if (!pm) return [];
    const bytes = await new Promise<Uint8Array | null>((resolve) => {
      const timer = setTimeout(() => { sub.unsubscribe(); resolve(null); }, 15_000);
      const sub = pm.lookup(key, (value) => {
        if (value === null) return; // not found yet, keep waiting until timeout
        clearTimeout(timer);
        sub.unsubscribe();
        resolve(value);
      });
    });
    if (!bytes) {
      // Bulletin keeps data ~2 weeks; older pages are gone, so stop walking back.
      this.nextPage = null;
      this.loadedFirstPage = true;
      this.handlers.onStatus("live · older history expired (kept ~2 weeks)");
      this.handlers.onHistoryAvailable();
      return [];
    }
    let page;
    try {
      page = parsePage(JSON.parse(new TextDecoder().decode(bytes)));
    } catch {
      page = null;
    }
    this.nextPage = page?.prev ?? null;
    this.loadedFirstPage = true;
    this.handlers.onHistoryAvailable();
    return page?.msgs ?? [];
  }

  async signIn(): Promise<Identity> {
    const { createApp } = await import("@parity/product-sdk");
    this.app ??= await createApp({ logLevel: "warn", cloudStorage: false });
    // Login itself is done by the host (paired Polkadot app). This asks the host
    // for this product's account; the user approves on their phone.
    const { accounts } = await this.app.wallet.connect();
    const account = accounts[0];
    if (!account) {
      throw new Error("Sign in to Polkadot first: click the thin bar at the top of the page, choose Sign in, scan the QR with the Polkadot app, then try again.");
    }

    // Posting needs a Statement Store allowance for this product (RFC-0010).
    const { requestResourceAllocation } = await import("@parity/product-sdk-host");
    const res = await requestResourceAllocation([{ tag: "StatementStoreAllowance" }]);
    if (!res.ok) throw new Error(`Could not get a posting allowance: ${String(res.error)}`);
    if (res.value[0] !== "Allocated") {
      throw new Error(`Posting allowance was ${res.value[0] === "Rejected" ? "declined" : "not available"}.`);
    }
    return { name: account.name ?? "", address: account.address };
  }

  async post(message: ChatMessage): Promise<void> {
    if (!this.client) throw new Error("Not connected yet.");
    const result = await this.client.publish(message, { topic2: ROOM, ttlSeconds: MESSAGE_TTL_SECONDS });
    if (!result.ok) throw new Error(result.error.message);
  }
}
