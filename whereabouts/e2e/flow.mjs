/**
 * Walks two accounts through the app inside Parity's simulated Polkadot host: real login, key
 * derivation and statement signing from the host core, in the host's default sandbox, with the
 * browser's own location API fed by the test. The statements stay inside the test.
 * Run with `npm run e2e -w whereabouts`. Needs a browser: `npx playwright install chromium`.
 * Set SHOTS=<dir> to keep screenshots.
 */
import assert from "node:assert/strict";
import { createReadStream, existsSync, mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { WebSocketServer } from "ws";
import { createTestHostFixture } from "@parity/truapi-host/testing/playwright";

const dist = fileURLToPath(new URL("../dist-e2e", import.meta.url));
const types = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
const server = createServer((req, res) => {
  const path = join(dist, normalize(new URL(req.url, "http://x").pathname).replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !existsSync(path)) return void res.writeHead(404).end();
  // dot.li isolates the page but serves its files without that header, which blocks workers started from a file.
  const isolated = extname(path) === ".html" ? { "cross-origin-embedder-policy": "credentialless" } : {};
  res.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream", ...isolated });
  createReadStream(path).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const productUrl = `http://127.0.0.1:${server.address().port}/`;

const shots = process.env.SHOTS;
if (shots) mkdirSync(shots, { recursive: true });

const ALICE = { latitude: 52.3731, longitude: 4.8926 }, BOB = { latitude: 52.3702, longitude: 4.8952 };
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 420, height: 860 }, deviceScaleFactor: 2, permissions: ["geolocation"], geolocation: { ...ALICE, accuracy: 15 } });
const page = await context.newPage();
page.setDefaultTimeout(10_000);
const logs = [];
if (process.env.DEBUG) page.on("console", (m) => console.log("  [page]", m.text()));
page.on("console", (m) => { if (["error", "warning"].includes(m.type())) logs.push(m.text()); });
page.on("pageerror", (e) => logs.push(String(e)));
const outside = [];
page.on("request", (r) => { const { hostname, protocol } = new URL(r.url()); if (protocol.startsWith("http") && !["127.0.0.1", "localhost"].includes(hostname)) outside.push(r.url()); });

// The in-page statement store needs a People chain connection to ride on. This one accepts and stays silent.
const chain = new WebSocketServer({ port: 0, host: "127.0.0.1" });
await new Promise((r) => chain.on("listening", r));
const people = { id: "paseo-people", genesisHash: `0x${"11".repeat(32)}`, rpcUrl: `ws://127.0.0.1:${chain.address().port}` };
const { testHost: fixture } = createTestHostFixture({
  productUrl, accounts: ["alice", "bob"], productId: "whereabouts.dot", networks: [people], loopbackStatements: true,
});

try {
  await fixture({ page }, async (host) => {
    const app = host.productFrame();
    const button = (name, exact = false) => app.getByRole("button", { name, exact });
    const shot = async (name) => { if (shots) { await page.waitForTimeout(900); await page.screenshot({ path: join(shots, `${name}.png`) }); } };
    const step = (text) => console.log(`ok - ${text}`);

    // dot.li passes the location API on to the app's frame. The simulated host does not, so the test does.
    const reload = () => page.locator("iframe").first().evaluate((f) => { f.allow = "geolocation; clipboard-write; screen-wake-lock"; f.src = f.src; });
    const signIn = async () => { await button("Sign in with Polkadot").click(); await button("My code").waitFor(); };
    const as = async (name, place) => {
      // This store replays only what others published, so hand the notes back as if from the network.
      const all = await host.getSubmittedStatements();
      await host.clearStatements();
      for (const s of all.slice(-1)) await host.injectStatement({ topics: s.topics, data: s.data, channel: s.channel, expiry: s.expiry });
      await context.setGeolocation({ ...place, accuracy: 15 });
      await host.switchAccount(name);
      await reload();
      await button("Sign in with Polkadot").waitFor();
      await signIn();
    };
    const read = async (open, label) => {
      if (open) await button(open).click();
      const text = await app.getByRole("textbox", { name: label, exact: true }).inputValue();
      await button("Close").click();
      return text;
    };

    await button("Sign in with Polkadot").waitFor();
    await reload();
    await button("Sign in with Polkadot").waitFor();
    await shot("welcome");
    await as("bob", BOB);
    const bobCode = await read("My code", "My code");
    step("Bob signs in and copies his code");

    await as("alice", ALICE);
    await button("New circle").click();
    await app.getByLabel("Name of the circle").fill("Family");
    await app.getByLabel("Your name, as the others see it").fill("Alice");
    await button("Make circle").click();
    await app.getByLabel("Their name").fill("Bob");
    await app.getByLabel("Their code").fill(bobCode);
    await app.locator("form").getByRole("button", { name: "Add person" }).click();
    await app.getByText("Bob is added").waitFor();
    await shot("invitation");
    const invitation = await read(null, "Invitation");
    await app.getByText("Nobody can see you").waitFor();
    assert.equal((await host.getSubmittedStatements()).length, 0);
    step("Alice makes a circle and adds Bob. Nothing was sent so far");

    await button("Share my location").click();
    await shot("share");
    await button("Start sharing").click();
    await app.getByText("You are sharing your location").waitFor();
    const [sent] = await host.getSubmittedStatements();
    assert.equal(sent.topics.length, 4);
    assert.equal(sent.data.replace(/^0x/, "").length / 2, 472);
    await shot("sharing");
    step("Alice shares: one locked note with four meaningless topics left the device");

    await as("bob", BOB);
    await button("Join a circle").click();
    await app.getByLabel("Paste the invitation").fill(invitation);
    await button("Join", true).click();
    await app.getByText("You are in Family").waitFor();
    await app.getByText("On the map · just now").waitFor();
    await app.locator(".pin").first().waitFor();
    assert.equal(await app.locator(".pin").getAttribute("aria-label"), "Alice");
    step("Bob joins and sees Alice on the map");

    await button("Share my location").click();
    await app.getByText("Roughly").click();
    await button("Start sharing").click();
    await app.getByText("You are sharing your location").waitFor();
    await app.getByText("370 m north-west · just now").waitFor();
    await shot("both");
    // The rings are drawn by the map's worker, so they show that it runs.
    await page.waitForTimeout(500);
    assert.ok(!logs.some((l) => /ERR_BLOCKED|worker/i.test(l)), logs.join("\n"));
    assert.equal(await app.locator(".canvas").getAttribute("data-drawn"), "yes");
    step("Bob shares roughly and sees how far away Alice is");

    await button("Stop sharing with Family").click();
    await app.getByText("Nobody can see you").waitFor();
    await app.getByText("Family no longer sees you").waitFor();
    step("Bob stops");

    await context.clearPermissions();
    await button("Share my location").click();
    await button("Start sharing").click();
    await app.getByText("does not let this app use your location").first().waitFor();
    await button("Close").click();
    await app.getByText("Nobody can see you").waitFor();
    step("Without permission for the location nothing is shared, and the app says why");

    assert.deepEqual(outside, [], "the app contacted somebody");
    step("No outside server was contacted");

    await context.route("https://tiles.openfreemap.org/**", (r) => r.fulfill({ contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify({ version: 8, sources: {}, layers: [{ id: "b", type: "background", paint: { "background-color": "#cde" } }] }) }));
    await button("Show streets").click();
    assert.equal(outside.length, 0);
    await app.getByRole("dialog").getByRole("button", { name: "Show streets" }).click();
    await app.getByRole("dialog").waitFor({ state: "detached" });
    await page.waitForTimeout(500);
    assert.ok(outside.length && outside.every((u) => u.startsWith("https://tiles.openfreemap.org/styles/")), outside.join());
    step("The street map is loaded only after agreeing to it");
  });
  console.log("All steps passed.");
} catch (e) {
  console.error(e);
  console.error("Browser messages:\n" + logs.slice(-15).join("\n"));
  await page.screenshot({ path: "/tmp/e2e-fail.png" });
  process.exitCode = 1;
} finally {
  await browser.close();
  chain.close();
  server.close();
}
