import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildMessage, parseChatMessage, SpamGuard, formatForTelegram, byteLength,
  MAX_STATEMENT_BYTES, LIMITS, parsePage, parseHead,
} from "./index.ts";

test("buildMessage enforces length and byte budget", () => {
  assert.equal(buildMessage("a", "   ").ok, false);
  assert.equal(buildMessage("a", "x".repeat(LIMITS.maxTextChars + 1)).ok, false);
  const ok = buildMessage("Alice", "x".repeat(LIMITS.maxTextChars));
  assert.ok(ok.ok);
  if (ok.ok) assert.ok(byteLength(ok.message) <= MAX_STATEMENT_BYTES);
  // 280 four-byte emoji do not fit in 512 bytes
  assert.equal(buildMessage("a", "😀".repeat(200)).ok, false);
});

test("parseChatMessage rejects junk and cleans text", () => {
  assert.equal(parseChatMessage({ t: "msg" }), null);
  assert.equal(parseChatMessage("hi"), null);
  const m = parseChatMessage({ v: 1, t: "msg", id: "abcdef12", n: "Bob‮", x: " hi\u0000 ", ts: 1 });
  assert.deepEqual(m, { v: 1, t: "msg", id: "abcdef12", n: "Bob", x: "hi", ts: 1 });
});

test("SpamGuard limits rate, gap, duplicates, links and blocked authors", () => {
  const now = 1_000_000;
  const g = new SpamGuard(["0xBAD"], { allowLinks: false });
  const msg = (x: string, ts = now) => ({ v: 1 as const, t: "msg" as const, id: "abcdefgh", n: "a", x, ts });
  assert.equal(g.check("0xbad", msg("hi"), now), "author is blocked");
  assert.equal(g.check("0x1", msg("visit https://x.com"), now), "links are not allowed");
  assert.equal(g.check("0x1", msg("hello"), now), null);
  assert.equal(g.check("0x1", msg("again", now + 1000), now + 1000), "too fast");
  assert.equal(g.check("0x1", msg("hello", now + 5000), now + 5000), "duplicate");
  let t = now;
  for (let i = 0; i < 4; i++) { t += 5000; assert.equal(g.check("0x1", msg(`m${i}`, t), t), null); }
  t += 5000;
  assert.equal(g.check("0x1", msg("m-over", t), t), "rate limit");
  assert.equal(g.check("0x1", msg("old", now - LIMITS.maxClockSkewMs - 1), now + 999_999), "timestamp too far from now");
});

test("formatForTelegram escapes HTML and adds promo", () => {
  const out = formatForTelegram(
    { v: 1, t: "msg", id: "abcdefgh", n: "<b>x</b>", x: "a & b <script>", ts: 1, s: "0x1234567890abcdef" },
    { chatUrl: "https://chat.dot.li", appUrl: "https://example.org/app" },
  );
  assert.ok(out.includes("&lt;b&gt;x&lt;/b&gt;"));
  assert.ok(out.includes("a &amp; b &lt;script&gt;"));
  assert.ok(out.includes("Polkadot app"));
  assert.ok(out.includes("https://chat.dot.li"));
});

test("parsePage and parseHead validate structure", () => {
  const k = `0x${"ab".repeat(32)}` as const;
  assert.ok(parseHead({ v: 1, t: "head", k, c: 3, ts: 1 }));
  assert.equal(parseHead({ v: 1, t: "head", k: "0x12", c: 3, ts: 1 }), null);
  const p = parsePage({ v: 1, t: "page", prev: null, msgs: [{ v: 1, t: "msg", id: "abcdefgh", n: "a", x: "b", ts: 1, s: "0x1" }, { bad: 1 }] });
  assert.equal(p?.msgs.length, 1);
});
