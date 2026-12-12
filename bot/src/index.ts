/**
 * Telegram bridge + history archiver.
 *
 * 1. Pairs with the Polkadot app (QR in the terminal) using the Product SDK terminal adapter.
 * 2. Subscribes to the chat's Statement Store topic on the People chain.
 * 3. Validates and rate-limits each message, then forwards it to a Telegram group
 *    with a promo line ("Sent via the Polkadot app · Join WUD chat · only real ones").
 * 4. Archives accepted messages in pages on the Bulletin chain and announces the newest
 *    page with a "head" statement so the web chat can show history.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  APP_TOPIC, ROOM, HEAD_CHANNEL, SpamGuard, formatForTelegram, parseChatMessage, shortKey,
  type ArchivedMessage, type HistoryHead, type HistoryPage,
} from "@chat/shared";
import { createChannel, createTopic, topicToHex } from "@parity/product-sdk-statement-store";
import {
  createTerminalAdapter, getStatementStoreProver, renderQrCode, requestResourceAllocation,
  submitPreimage, submitStatement, type Statement,
} from "@parity/product-sdk-terminal";
import { TelegramSender } from "./telegram.ts";

const here = dirname(fileURLToPath(import.meta.url));
const envFile = join(here, "..", ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

const env = (k: string, d = "") => process.env[k]?.trim() || d;
const DRY_RUN = env("DRY_RUN") === "1";
const config = {
  token: env("TELEGRAM_BOT_TOKEN"),
  chatId: env("TELEGRAM_CHAT_ID"),
  promo: { chatUrl: env("CHAT_URL", "https://example.dot.li"), appUrl: env("POLKADOT_APP_URL", "https://polkadot.com/") },
  appId: env("BRIDGE_APP_ID", "polkadot-tg-chat-bridge.dot"),
  network: env("NETWORK", "paseo-next-v2"),
  blockLinks: env("BLOCK_LINKS", "1") === "1",
  blocked: env("BLOCKED_SIGNERS").split(",").map((s) => s.trim()).filter(Boolean),
  archiveEvery: Number(env("ARCHIVE_EVERY_MESSAGES", "25")),
  archiveMinutes: Number(env("ARCHIVE_EVERY_MINUTES", "10")),
};
if (!DRY_RUN && (!config.token || !config.chatId)) {
  console.error("Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in bot/.env (or run with DRY_RUN=1).");
  process.exit(1);
}

// ---- persisted state ---------------------------------------------------------------
interface State {
  seen: Record<string, number>;
  head: `0x${string}` | null;
  count: number;
  pending: ArchivedMessage[];
  bridgeKey: string | null;
}
const stateDir = join(here, "..", "state");
const stateFile = join(stateDir, `${config.network}.json`);
mkdirSync(stateDir, { recursive: true });
const state: State = existsSync(stateFile)
  ? JSON.parse(readFileSync(stateFile, "utf8"))
  : { seen: {}, head: null, count: 0, pending: [], bridgeKey: null };
const save = () => writeFileSync(stateFile, JSON.stringify(state, null, 1));

// ---- helpers -------------------------------------------------------------------------
const hex = (b: Uint8Array) => `0x${Buffer.from(b).toString("hex")}` as const;
const unhex = (h: string) => new Uint8Array(Buffer.from(h.replace(/^0x/, ""), "hex"));
const appTopic = topicToHex(createTopic(APP_TOPIC)) as `0x${string}`;
const roomTopic = topicToHex(createTopic(ROOM)) as `0x${string}`;
const headChannel = topicToHex(createChannel(HEAD_CHANNEL)) as `0x${string}`;
let seq = 0;
/** Public key behind a statement proof (sr25519/ed25519/ecdsa signer, or on-chain `who`). */
function signerOf(proof: unknown): string | undefined {
  const v = (proof as { value?: { signer?: string; who?: string } } | undefined)?.value;
  return (v?.signer ?? v?.who)?.toLowerCase();
}
const expiry = (ttlSeconds: number) =>
  (BigInt(Math.floor(Date.now() / 1000) + ttlSeconds) << 32n) | BigInt((Date.now() + seq++) % 0xffffffff);

// ---- pair with the Polkadot app -----------------------------------------------------
console.log(`Bridge ${config.appId} on ${config.network}${DRY_RUN ? " (dry run: nothing is sent to Telegram)" : ""}`);
const adapter = await createTerminalAdapter({
  appId: config.appId,
  network: config.network,
  hostMetadata: { name: "WUD chat → Telegram bridge" },
});
const session = await adapter.login({
  reason: "Run the WUD chat Telegram bridge",
  async onPairing(link) {
    console.log("\nScan with the Polkadot app to pair this bridge:\n");
    console.log(await renderQrCode(link));
    console.log(`Or open: ${link}\n`);
  },
});
console.log("Paired.", session ? "" : "");

const outcomes = await requestResourceAllocation(adapter, [
  { tag: "StatementStoreAllowance" },
  { tag: "BulletinAllowance" },
]);
console.log(`Allowances: statement store ${outcomes[0]}, Bulletin ${outcomes[1]}`);
const canArchive = outcomes[0] === "Allocated" && outcomes[1] === "Allocated" && config.archiveEvery > 0;
if (!canArchive) console.warn("History archiving is off (needs both allowances). Forwarding still works.");

// ---- Telegram ------------------------------------------------------------------------
const guard = new SpamGuard(config.blocked, { allowLinks: !config.blockLinks });
const telegram = new TelegramSender(config.token, config.chatId, DRY_RUN);

// ---- archiving -----------------------------------------------------------------------
let archiving = false;
async function publishHead(key: `0x${string}`) {
  const head: HistoryHead = { v: 1, t: "head", k: key, c: state.count, ts: Date.now() };
  const statement: Statement = {
    topics: [appTopic, roomTopic],
    channel: headChannel,
    expiry: expiry(2 * 60 * 60),
    data: hex(new TextEncoder().encode(JSON.stringify(head))),
  };
  const prover = await getStatementStoreProver(adapter);
  const proof = await prover.createProof(statement);
  await submitStatement(adapter, { ...statement, proof });
  const signer = signerOf(proof) ?? null;
  if (state.bridgeKey !== signer) {
    state.bridgeKey = signer;
    save();
    console.log(`\nBridge signer key (set VITE_ARCHIVER_KEY in app/.env to this):\n  ${signer}\n`);
  }
}

async function archive(force = false) {
  if (!canArchive || archiving || state.pending.length === 0) return;
  if (!force && state.pending.length < config.archiveEvery) return;
  archiving = true;
  const batch = state.pending.slice();
  try {
    const page: HistoryPage = { v: 1, t: "page", prev: state.head, msgs: batch };
    const key = await submitPreimage(adapter, new TextEncoder().encode(JSON.stringify(page)));
    state.head = key;
    state.count += batch.length;
    state.pending = state.pending.slice(batch.length);
    save();
    await publishHead(key);
    console.log(`Archived ${batch.length} messages to Bulletin: ${key}`);
  } catch (e) {
    console.error("Archiving failed, will retry:", e instanceof Error ? e.message : e);
  } finally {
    archiving = false;
  }
}
if (canArchive) {
  setInterval(() => void archive(true), Math.max(1, config.archiveMinutes) * 60_000);
  // Keep the head statement alive (it expires after 2h) so new visitors find history.
  setInterval(() => { if (state.head) publishHead(state.head).catch((e) => console.error("Head refresh failed:", e)); }, 60 * 60_000);
  if (state.head) publishHead(state.head).catch((e) => console.error("Head publish failed:", e));
}

// ---- subscribe -------------------------------------------------------------------------
function prune() {
  const cutoff = Date.now() - 3 * 60 * 60_000;
  for (const [id, at] of Object.entries(state.seen)) if (at < cutoff) delete state.seen[id];
}

function handle(st: { proof?: unknown; data?: string }, replay: boolean) {
  const signer = signerOf(st.proof);
  if (!signer || !st.data || signer === state.bridgeKey) return;
  let decoded: unknown;
  try { decoded = JSON.parse(new TextDecoder().decode(unhex(st.data))); } catch { return; }
  const msg = parseChatMessage(decoded);
  if (!msg || state.seen[msg.id]) return;
  state.seen[msg.id] = Date.now();
  const reason = guard.check(signer, msg);
  if (reason) {
    console.log(`Dropped ${shortKey(signer)} (${reason}): ${msg.x.slice(0, 60)}`);
    save();
    return;
  }
  const archived: ArchivedMessage = { ...msg, s: signer };
  state.pending.push(archived);
  prune();
  save();
  console.log(`${replay ? "[replay] " : ""}${msg.n} ${shortKey(signer)}: ${msg.x}`);
  telegram.enqueue(formatForTelegram(archived, config.promo));
  void archive();
}

const client = await adapter.client();
function subscribe() {
  const sub = client.statementStore.subscribe({ request: { tag: "MatchAll", value: [appTopic, roomTopic] } });
  let complete = false;
  sub.subscribe({
    next(item: unknown) {
      const page = ((item as { statements?: unknown }).statements ? item : (item as { value: unknown }).value) as {
        statements: Parameters<typeof handle>[0][]; isComplete: boolean;
      };
      for (const st of page.statements ?? []) handle(st, !complete);
      if (page.isComplete) complete = true;
    },
    error(e: unknown) {
      console.error("Subscription ended, reconnecting in 5s:", e);
      setTimeout(subscribe, 5000);
    },
    complete() {
      console.warn("Subscription completed, reconnecting in 5s");
      setTimeout(subscribe, 5000);
    },
  });
}
subscribe();
console.log(`Listening for chat messages on topic ${APP_TOPIC}/${ROOM}…`);

const shutdown = async () => {
  console.log("\nShutting down…");
  await archive(true);
  save();
  await adapter.destroy();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
