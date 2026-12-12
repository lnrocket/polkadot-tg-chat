import { newId, type ArchivedMessage, type ChatMessage } from "@chat/shared";
import type { BackendHandlers, ChatBackend, Identity } from "./types";

/**
 * Local demo backend for a plain browser (outside a Polkadot host).
 * Messages are shared between tabs of the same browser with BroadcastChannel and
 * kept in localStorage. Nothing goes on chain. Use it to try the UI.
 */
export class DemoBackend implements ChatBackend {
  readonly label = "demo (no chain)";
  private channel = new BroadcastChannel("polkadot-tg-chat-demo");
  private handlers!: BackendHandlers;
  private me = sessionStorage.getItem("demo-key") ?? `0xdemo${newId().replace(/[^a-z0-9]/gi, "").toLowerCase()}`;

  async start(handlers: BackendHandlers): Promise<void> {
    this.handlers = handlers;
    sessionStorage.setItem("demo-key", this.me);
    for (const m of this.read()) handlers.onMessage(m);
    this.channel.onmessage = (e) => handlers.onMessage(e.data as ArchivedMessage);
    handlers.onStatus("demo mode · open inside Polkadot Web for the real thing");
  }

  async signIn(): Promise<Identity> {
    const name = prompt("Demo sign-in. In the real app this is your Polkadot app account.\n\nDisplay name:", "") ?? "";
    if (!name.trim()) throw new Error("Sign-in cancelled.");
    return { name: name.trim(), address: this.me };
  }

  async post(message: ChatMessage): Promise<void> {
    const archived: ArchivedMessage = { ...message, s: this.me };
    const all = [...this.read(), archived].slice(-200);
    localStorage.setItem("demo-messages", JSON.stringify(all));
    this.channel.postMessage(archived);
    this.handlers.onMessage(archived);
  }

  async loadOlder(): Promise<ArchivedMessage[]> {
    return [];
  }

  hasOlder(): boolean {
    return false;
  }

  private read(): ArchivedMessage[] {
    try {
      const stored = JSON.parse(localStorage.getItem("demo-messages") ?? "null");
      if (Array.isArray(stored)) return stored;
    } catch { /* ignore */ }
    const now = Date.now();
    return [
      { v: 1, t: "msg", id: "seed000001", n: "Polkadot Chat", x: "Welcome! Anyone can read this chat. Sign in with the Polkadot app to post.", ts: now - 120_000, s: "0xbridge00000000" },
      { v: 1, t: "msg", id: "seed000002", n: "Polkadot Chat", x: "Every message is also posted to our Telegram group.", ts: now - 60_000, s: "0xbridge00000000" },
    ];
  }
}
