/**
 * Walks two accounts through the app inside Parity's simulated Polkadot host: real login, key
 * derivation and statement signing from the host core, in the host's default sandbox.
 * The statements stay inside the test, because the test host has no chain to write to.
 * Run with `npm run e2e -w checkin`. Needs a browser: `npx playwright install chromium`.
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
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
const server = createServer((req, res) => {
  const path = join(dist, normalize(new URL(req.url, "http://x").pathname).replace(/\/$/, "/index.html"));
  if (!path.startsWith(dist) || !existsSync(path)) return void res.writeHead(404).end();
  res.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  createReadStream(path).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const productUrl = `http://127.0.0.1:${server.address().port}/`;

const shots = process.env.SHOTS;
if (shots) mkdirSync(shots, { recursive: true });

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 420, height: 860 }, deviceScaleFactor: 2 });
const page = await context.newPage();
page.setDefaultTimeout(8_000);
const logs = [];
if (process.env.DEBUG) page.on("console", (m) => console.log("  [page]", m.text()));
page.on("console", (m) => { if (["error", "warning"].includes(m.type())) logs.push(m.text()); });
page.on("pageerror", (e) => logs.push(String(e)));

// The in-page statement store needs a People chain connection to ride on. This one accepts and stays silent.
const chain = new WebSocketServer({ port: 0, host: "127.0.0.1" });
await new Promise((r) => chain.on("listening", r));
const people = { id: "paseo-people", genesisHash: `0x${"11".repeat(32)}`, rpcUrl: `ws://127.0.0.1:${chain.address().port}` };
const { testHost: fixture } = createTestHostFixture({
  productUrl, accounts: ["alice", "bob"], productId: "im-safe-checkin.dot", networks: [people], loopbackStatements: true,
});

try {
  await fixture({ page }, async (host) => {
    const app = host.productFrame();
    const button = (name, exact = false) => app.getByRole("button", { name, exact });
    const safe = app.locator("button.safe");
    const shot = async (name) => { if (shots) { await page.waitForTimeout(600); await page.screenshot({ path: join(shots, `${name}.png`) }); } };
    const step = (text) => console.log(`ok - ${text}`);

    const signIn = async () => {
      await button("Sign in with Polkadot").click();
      await safe.waitFor();
    };
    const as = async (name) => {
      // This store replays only what others published, so hand the notes back as if from the network.
      for (const s of await host.getSubmittedStatements()) await host.injectStatement({ topics: s.topics, data: s.data, channel: s.channel, expiry: s.expiry });
      await host.switchAccount(name);
      await page.locator("iframe").first().evaluate((f) => { f.src = f.src; });
      await button("Sign in with Polkadot").waitFor();
      await signIn();
    };
    const myCode = async () => {
      await button("My code").click();
      const text = await app.getByLabel("Your invitation").inputValue();
      await button("Close").click();
      return text;
    };
    const addPerson = async (name, code) => {
      await button("Add person").click();
      await app.getByLabel("Name").fill(name);
      await app.getByLabel("Their code").fill(code);
      await app.locator("form").getByRole("button", { name: "Add person" }).click();
      const number = await app.locator(".check strong").innerText();
      await shot(`person-${name}`);
      await button("Close").click();
      return number;
    };

    await button("Sign in with Polkadot").waitFor();
    await shot("welcome");
    await signIn();
    const aliceCode = await myCode();
    step("Alice signs in");

    await as("bob");
    const bobCode = await myCode();
    assert.notEqual(bobCode, aliceCode);
    const bobNumber = await addPerson("Alice", aliceCode);
    await app.getByText("No check-in for you yet").waitFor();
    step("Bob has different keys, adds Alice and sees no check-in yet");

    await as("alice");
    assert.equal(await addPerson("Bob", bobCode), bobNumber);
    await app.getByLabel("Add a few words").fill("Все добре, пишу ввечері");
    await safe.click();
    await app.getByText("Last sent just now").waitFor();
    await app.getByText(/Bob can open it until/).waitFor();
    await shot("sent");
    step("Alice taps once and sees that it was sent");

    const statements = await host.getSubmittedStatements();
    assert.equal(statements.length, 1);
    const data = typeof statements[0].data === "string" ? statements[0].data.replace(/^0x/, "") : Buffer.from(Object.values(statements[0].data)).toString("hex");
    assert.equal(data.length / 2, 490);
    for (const word of ["Все", "Bob", "Alice"]) assert.ok(!data.includes(Buffer.from(word).toString("hex")), `found ${word} on the network`);
    step("one 490-byte statement left the device, with nothing readable in it");

    await as("bob");
    await app.getByText("Safe just now").waitFor();
    await app.getByText("Все добре, пишу ввечері").waitFor();
    await shot("received");
    step("Bob sees that Alice is safe, with her note");

    await as("alice");
    await button(/^Bob/).click();
    await app.getByLabel("Can open my check-ins").uncheck();
    await button("Close").click();
    await safe.click();
    await app.getByText("Not sent: nobody").waitFor();
    step("With nobody chosen, a check-in is refused instead of pretending to work");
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
