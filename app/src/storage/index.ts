import type { ChatBackend } from "./types";

export type { ChatBackend, BackendHandlers, Identity } from "./types";

/**
 * Picks the backend. Inside a Polkadot host we use the Statement Store; in a plain
 * browser (or with ?demo) we fall back to the local demo backend.
 *
 * To swap storage (e.g. system.remark on Polkadot Hub + an indexer), add a class
 * implementing ChatBackend and return it here.
 */
export async function pickBackend(): Promise<ChatBackend> {
  const params = new URLSearchParams(location.search);
  if (!params.has("demo")) {
    try {
      const { isInsideContainer } = await import("@parity/product-sdk-host");
      if (await isInsideContainer()) {
        const { StatementStoreBackend } = await import("./statementStore");
        return new StatementStoreBackend(import.meta.env.VITE_ARCHIVER_KEY);
      }
    } catch (e) {
      console.warn("Host detection failed, using demo backend", e);
    }
  }
  const { DemoBackend } = await import("./demo");
  return new DemoBackend();
}
