/**
 * Wire protocol shared by the chat Product (browser) and the Telegram bridge (Node).
 *
 * Chat messages travel as Statement Store statements. A statement's data is at most
 * 512 bytes, so every payload below is kept compact and validated before sending.
 */

/** Primary topic: every statement of this app is tagged with blake2b(APP_TOPIC). */
export const APP_TOPIC = "polkadot-tg-chat/v1";
/** Secondary topic for the main public room. */
export const ROOM = "lobby";
/** Channel (last-write-wins slot) the archiver uses to announce the newest history page. */
export const HEAD_CHANNEL = "polkadot-tg-chat/history-head";

/** Statement Store hard limit for one statement's data. */
export const MAX_STATEMENT_BYTES = 512;
/** Limits we enforce on top of the store, on both sides. */
export const LIMITS = {
  maxTextChars: 280,
  maxNameChars: 32,
  /** Client-side cooldown between two posts from the same browser. */
  clientCooldownMs: 8_000,
  /** Bridge-side: at most `burst` messages per `windowMs` per author. */
  burst: 5,
  windowMs: 60_000,
  /** Bridge-side: minimum gap between two messages of one author. */
  minGapMs: 4_000,
  /** Bridge-side: same text from the same author is dropped within this window. */
  duplicateWindowMs: 10 * 60_000,
  /** A message whose timestamp is further than this from the bridge clock is dropped. */
  maxClockSkewMs: 5 * 60_000,
} as const;

/** How long a chat statement lives in the Statement Store, in seconds. */
export const MESSAGE_TTL_SECONDS = 60 * 60;

export interface ChatMessage {
  v: 1;
  t: "msg";
  /** Random id, 12 chars, for de-duplication. */
  id: string;
  /** Display name chosen by the author (not verified; the signer key is). */
  n: string;
  /** Message text. */
  x: string;
  /** Author's clock, ms since epoch. */
  ts: number;
}

/** Announced by the archiver on HEAD_CHANNEL: newest Bulletin page key. */
export interface HistoryHead {
  v: 1;
  t: "head";
  /** Bulletin preimage key (0x…) of the newest page. */
  k: `0x${string}`;
  /** Total messages archived so far. */
  c: number;
  ts: number;
}

/** One page of archived history, stored on Bulletin as JSON. */
export interface HistoryPage {
  v: 1;
  t: "page";
  /** Previous (older) page key, or null for the first page. */
  prev: `0x${string}` | null;
  msgs: ArchivedMessage[];
}

/** A message as the archiver accepted it: payload plus the signer that proved it. */
export interface ArchivedMessage extends ChatMessage {
  /** Statement proof signer, hex public key. */
  s: string;
}

export type Payload = ChatMessage | HistoryHead;

const encoder = new TextEncoder();

export function byteLength(value: unknown): number {
  return encoder.encode(JSON.stringify(value)).length;
}

export function newId(): string {
  const bytes = new Uint8Array(9);
  crypto.getRandomValues(bytes);
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_");
}

/** Collapse whitespace runs, strip control characters, trim. */
export function cleanText(input: string): string {
  return input
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F​-‏‪-‮⁦-⁩]/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function cleanName(input: string): string {
  return cleanText(input).replace(/\n/g, " ").slice(0, LIMITS.maxNameChars);
}

export type BuildResult = { ok: true; message: ChatMessage } | { ok: false; reason: string };

export function buildMessage(name: string, text: string, now = Date.now()): BuildResult {
  const x = cleanText(text);
  if (!x) return { ok: false, reason: "Message is empty." };
  if ([...x].length > LIMITS.maxTextChars) {
    return { ok: false, reason: `Keep it under ${LIMITS.maxTextChars} characters.` };
  }
  const message: ChatMessage = { v: 1, t: "msg", id: newId(), n: cleanName(name) || "anon", x, ts: now };
  if (byteLength(message) > MAX_STATEMENT_BYTES) {
    return { ok: false, reason: "Message is too long once encoded (lots of emoji?). Shorten it a bit." };
  }
  return { ok: true, message };
}

/** Validate an untrusted decoded payload. Returns null when it is not a valid chat message. */
export function parseChatMessage(data: unknown): ChatMessage | null {
  if (!data || typeof data !== "object") return null;
  const m = data as Record<string, unknown>;
  if (m.v !== 1 || m.t !== "msg") return null;
  if (typeof m.id !== "string" || m.id.length < 6 || m.id.length > 24) return null;
  if (typeof m.n !== "string" || typeof m.x !== "string" || typeof m.ts !== "number") return null;
  const x = cleanText(m.x);
  if (!x || [...x].length > LIMITS.maxTextChars) return null;
  return { v: 1, t: "msg", id: m.id, n: cleanName(m.n) || "anon", x, ts: m.ts };
}

export function parseHead(data: unknown): HistoryHead | null {
  if (!data || typeof data !== "object") return null;
  const h = data as Record<string, unknown>;
  if (h.v !== 1 || h.t !== "head") return null;
  if (typeof h.k !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(h.k)) return null;
  if (typeof h.c !== "number" || typeof h.ts !== "number") return null;
  return { v: 1, t: "head", k: h.k as `0x${string}`, c: h.c, ts: h.ts };
}

export function parsePage(data: unknown): HistoryPage | null {
  if (!data || typeof data !== "object") return null;
  const p = data as Record<string, unknown>;
  if (p.v !== 1 || p.t !== "page" || !Array.isArray(p.msgs)) return null;
  const prev = typeof p.prev === "string" && /^0x[0-9a-fA-F]{64}$/.test(p.prev) ? (p.prev as `0x${string}`) : null;
  const msgs: ArchivedMessage[] = [];
  for (const raw of p.msgs) {
    const m = parseChatMessage(raw);
    const s = (raw as Record<string, unknown>)?.s;
    if (m && typeof s === "string") msgs.push({ ...m, s });
  }
  return { v: 1, t: "page", prev, msgs };
}

/** Short, stable label for a signer key, e.g. "5f3a…9c1e". */
export function shortKey(hex: string): string {
  const h = hex.replace(/^0x/, "");
  return h.length > 10 ? `${h.slice(0, 4)}…${h.slice(-4)}` : h;
}

/** Deterministic hue for an author, so names keep their colour like in Telegram. */
export function authorHue(key: string): number {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return h % 360;
}

/**
 * Per-author rate limiter used by the bridge (and mirrored loosely in the UI).
 * Pure and clock-injectable so it can be unit-tested.
 */
export class SpamGuard {
  private history = new Map<string, number[]>();
  private lastText = new Map<string, { text: string; at: number }[]>();
  private blocked: Set<string>;
  private readonly opts: { allowLinks: boolean };

  constructor(blocked: Iterable<string> = [], opts: { allowLinks: boolean } = { allowLinks: true }) {
    this.opts = opts;
    this.blocked = new Set([...blocked].map((k) => k.toLowerCase()));
  }

  block(key: string) {
    this.blocked.add(key.toLowerCase());
  }

  /** Returns null when the message may pass, else the reason it was dropped. */
  check(author: string, message: ChatMessage, now = Date.now()): string | null {
    const key = author.toLowerCase();
    if (this.blocked.has(key)) return "author is blocked";
    if (Math.abs(now - message.ts) > LIMITS.maxClockSkewMs) return "timestamp too far from now";
    if (!this.opts.allowLinks && /(https?:\/\/|www\.|t\.me\/|\b[a-z0-9-]+\.(com|io|xyz|net|org|me|app|link)\b)/i.test(message.x)) {
      return "links are not allowed";
    }
    const times = (this.history.get(key) ?? []).filter((t) => now - t < LIMITS.windowMs);
    if (times.length && now - times[times.length - 1] < LIMITS.minGapMs) return "too fast";
    if (times.length >= LIMITS.burst) return "rate limit";
    const normalized = message.x.toLowerCase().replace(/\s+/g, " ");
    const recent = (this.lastText.get(key) ?? []).filter((r) => now - r.at < LIMITS.duplicateWindowMs);
    if (recent.some((r) => r.text === normalized)) return "duplicate";

    times.push(now);
    recent.push({ text: normalized, at: now });
    this.history.set(key, times);
    this.lastText.set(key, recent.slice(-20));
    return null;
  }
}

/** HTML for Telegram's parse_mode=HTML. */
export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export interface PromoConfig {
  /** Public URL of the web chat (e.g. https://yourchat.dot.li). */
  chatUrl: string;
  /** Where to download the Polkadot app. */
  appUrl: string;
}

/** The text the bridge posts to Telegram for one chat message. */
export function formatForTelegram(m: ArchivedMessage, promo: PromoConfig): string {
  const who = `${escapeHtml(m.n)} <code>${escapeHtml(shortKey(m.s))}</code>`;
  return [
    `<b>${who}</b>`,
    escapeHtml(m.x),
    "",
    `<i>Sent via the <a href="${escapeHtml(promo.appUrl)}">Polkadot app</a></i> · <a href="${escapeHtml(promo.chatUrl)}">Join WUD chat · only real ones</a>`,
  ].join("\n");
}
