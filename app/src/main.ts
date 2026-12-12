import "@fontsource-variable/archivo/wdth.css";
import "@fontsource-variable/inter-tight";
import "@fontsource/karantina/700.css";
import { authorHue, buildMessage, LIMITS, shortKey, type ArchivedMessage } from "@chat/shared";
import { pickBackend, type ChatBackend, type Identity } from "./storage";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const els = {
  title: $("title"), subtitle: $("subtitle"), tg: $<HTMLAnchorElement>("tg-link"),
  scroller: $("scroller"), list: $("messages"), older: $("older"), olderBtn: $<HTMLButtonElement>("older-btn"),
  banner: $("banner"), signedOut: $("signed-out"), signin: $<HTMLButtonElement>("signin"),
  form: $<HTMLFormElement>("form"), input: $<HTMLTextAreaElement>("input"), counter: $("counter"),
  send: $<HTMLButtonElement>("send"),
  pill: $<HTMLButtonElement>("new-pill"),
};

const title = import.meta.env.VITE_CHAT_TITLE || "WUD chat";
els.title.textContent = title;
document.title = `${title} · only real ones`;
const tgUrl = import.meta.env.VITE_TELEGRAM_URL;
if (tgUrl) els.tg.href = tgUrl; else els.tg.hidden = true;
const appLink = $<HTMLAnchorElement>("app-link");
appLink.href = import.meta.env.VITE_POLKADOT_APP_URL || "https://polkadot.com/";
const guide = $<HTMLDetailsElement>("guide");
// Open the guide for first-time visitors; remember when they've closed it.
guide.open = localStorage.getItem("guide-closed") !== "1";
guide.addEventListener("toggle", () => localStorage.setItem("guide-closed", guide.open ? "0" : "1"));

const seen = new Map<string, ArchivedMessage>();
const mine = new Set<string>();
let backend: ChatBackend;
let identity: Identity | null = null;
let lastPost = 0;
let status = "";

function setStatus(text: string) {
  status = text;
  els.subtitle.textContent = `${seen.size} message${seen.size === 1 ? "" : "s"} · ${status}`;
}

function showBanner(text: string, kind: "error" | "info" = "error") {
  els.banner.textContent = text;
  els.banner.className = `banner ${kind}`;
  els.banner.hidden = false;
  clearTimeout((showBanner as unknown as { t?: number }).t);
  (showBanner as unknown as { t?: number }).t = window.setTimeout(() => (els.banner.hidden = true), 5000);
}

const timeFmt = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const dayFmt = new Intl.DateTimeFormat(undefined, { month: "long", day: "numeric" });

function nearBottom() {
  const s = els.scroller;
  return s.scrollHeight - s.scrollTop - s.clientHeight < 120;
}

/** Re-render the whole list in timestamp order. Lists are small (Statement Store keeps recent ones). */
function render(stickToBottom: boolean) {
  const msgs = [...seen.values()].sort((a, b) => a.ts - b.ts);
  const frag = document.createDocumentFragment();
  let lastDay = "";
  let prev: ArchivedMessage | null = null;
  for (const m of msgs) {
    const day = dayFmt.format(m.ts);
    if (day !== lastDay) {
      const sep = document.createElement("div");
      sep.className = "day";
      sep.innerHTML = `<span></span>`;
      sep.firstElementChild!.textContent = day;
      frag.append(sep);
      lastDay = day;
      prev = null;
    }
    const own = mine.has(m.id);
    const grouped = prev !== null && prev.s === m.s && m.ts - prev.ts < 5 * 60_000;
    const row = document.createElement("div");
    row.className = `msg${own ? " own" : ""}${grouped ? " grouped" : ""}`;
    const bubble = document.createElement("div");
    bubble.className = "bubble";
    if (!own && !grouped) {
      const name = document.createElement("div");
      name.className = "author";
      name.style.color = `hsl(${8 + (authorHue(m.s) % 46)} 100% ${58 + (authorHue(m.s) % 12)}%)`;
      name.textContent = m.n;
      const key = document.createElement("span");
      key.className = "key";
      key.textContent = shortKey(m.s);
      key.title = `Signed by ${m.s}`;
      const check = document.createElement("span");
      check.className = "real";
      check.textContent = "✓";
      check.title = "Real one: signed with a Polkadot app account";
      name.prepend(check);
      name.append(key);
      bubble.append(name);
    }
    const text = document.createElement("div");
    text.className = "text";
    text.textContent = m.x;
    const meta = document.createElement("span");
    meta.className = "time";
    meta.textContent = timeFmt.format(m.ts);
    text.append(meta);
    bubble.append(text);
    row.append(bubble);
    frag.append(row);
    prev = m;
  }
  els.list.replaceChildren(frag);
  els.older.hidden = !backend?.hasOlder();
  if (stickToBottom) els.scroller.scrollTop = els.scroller.scrollHeight;
  setStatus(status);
}

let renderQueued = false;
let unseen = 0;
let started = false;
function clearPill() { unseen = 0; els.pill.hidden = true; }
els.pill.addEventListener("click", () => { els.scroller.scrollTo({ top: els.scroller.scrollHeight, behavior: "smooth" }); clearPill(); });
els.scroller.addEventListener("scroll", () => { if (nearBottom()) clearPill(); });
function addMessage(m: ArchivedMessage) {
  if (seen.has(m.id)) return;
  seen.set(m.id, m);
  const atBottom = nearBottom() || mine.has(m.id);
  if (!atBottom && started) unseen++;
  if (renderQueued) return;
  renderQueued = true;
  const stick = atBottom;
  requestAnimationFrame(() => {
    renderQueued = false;
    render(stick);
    if (unseen > 0) {
      const app = els.scroller.parentElement!.getBoundingClientRect();
      els.pill.style.bottom = `${app.bottom - els.scroller.getBoundingClientRect().bottom + 14}px`;
      els.pill.textContent = `↓ ${unseen} new message${unseen === 1 ? "" : "s"}`;
      els.pill.hidden = false;
    }
  });
}

function updateCounter() {
  const left = LIMITS.maxTextChars - [...els.input.value].length;
  els.counter.textContent = left <= 40 ? String(left) : "";
  els.counter.classList.toggle("over", left < 0);
  els.input.style.height = "auto";
  els.input.style.height = `${Math.min(els.input.scrollHeight, 140)}px`;
}

async function send() {
  if (!identity) return;
  const wait = LIMITS.clientCooldownMs - (Date.now() - lastPost);
  if (wait > 0) return showBanner(`Slow mode: wait ${Math.ceil(wait / 1000)}s.`, "info");
  const built = buildMessage(identity.name || shortKey(identity.address), els.input.value);
  if (!built.ok) return showBanner(built.reason);
  els.send.disabled = true;
  try {
    mine.add(built.message.id);
    await backend.post(built.message);
    lastPost = Date.now();
    els.input.value = "";
    updateCounter();
  } catch (e) {
    mine.delete(built.message.id);
    showBanner(`Could not send: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    els.send.disabled = false;
    els.input.focus();
  }
}

els.signin.addEventListener("click", async () => {
  els.signin.disabled = true;
  els.signin.textContent = "Approve in the Polkadot app…";
  try {
    identity = await backend.signIn();
    els.signedOut.hidden = true;
    els.form.hidden = false;
    els.input.placeholder = `Message as ${identity.name || shortKey(identity.address)}`;
    els.input.focus();
  } catch (e) {
    guide.open = true;
    showBanner(e instanceof Error ? e.message : String(e));
  } finally {
    els.signin.disabled = false;
    els.signin.textContent = "Prove you're real · Sign in with the Polkadot app";
  }
});

els.form.addEventListener("submit", (e) => { e.preventDefault(); void send(); });
els.input.addEventListener("input", updateCounter);
els.input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); void send(); }
});
els.olderBtn.addEventListener("click", async () => {
  els.olderBtn.disabled = true;
  const h = els.scroller.scrollHeight;
  (await backend.loadOlder()).forEach((m) => seen.set(m.id, m));
  render(false);
  els.scroller.scrollTop = els.scroller.scrollHeight - h;
  els.olderBtn.disabled = false;
});

(async () => {
  backend = await pickBackend();
  try {
    await backend.start({
      onMessage: addMessage,
      onStatus: setStatus,
      onHistoryAvailable: () => (els.older.hidden = !backend.hasOlder()),
    });
  } catch (e) {
    setStatus("offline");
    showBanner(`Could not connect: ${e instanceof Error ? e.message : String(e)}`);
  }
  render(true);
  started = true;
})();
