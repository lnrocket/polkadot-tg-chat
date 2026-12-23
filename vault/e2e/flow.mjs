/**
 * Walks two accounts through the vault inside Parity's simulated Polkadot host: real login, key
 * derivation, statement signing and lookups from the host core, in the host's default sandbox.
 * Only the Bulletin upload is simulated, because the test host has no chain to write to.
 * Run with `npm run e2e -w vault`. Needs a browser: `npx playwright install chromium`.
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
  productUrl, accounts: ["alice", "bob"], productId: "family-vault.dot", networks: [people], loopbackStatements: true,
});

/** A real one-page PDF, so the PDF viewer has something to draw. */
function pdf(text) {
  const stream = `BT /F1 24 Tf 40 120 Td (${text}) Tj ET`;
  const objects = ["<</Type/Catalog/Pages 2 0 R>>", "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 240]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>",
    `<</Length ${stream.length}>>stream\n${stream}\nendstream`, "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>"];
  let out = "%PDF-1.4\n";
  const at = objects.map((o, i) => { const pos = out.length; out += `${i + 1} 0 obj${o}endobj\n`; return pos; });
  const xref = out.length;
  out += `xref\n0 6\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}trailer<</Size 6/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out);
}

try {
  await fixture({ page }, async (host) => {
    await page.exposeFunction("__e2ePutBlob", async (hex) => {
      const key = await host.seedPreimage(Uint8Array.from(Buffer.from(hex.slice(2), "hex")));
      return typeof key === "string" ? key : `0x${Buffer.from(Object.values(key)).toString("hex")}`;
    });
    const app = host.productFrame();
    const button = (name, exact = false) => app.getByRole("button", { name, exact });
    const shot = async (name) => { if (shots) { await page.waitForTimeout(350); await app.locator("body").screenshot({ path: join(shots, `${name}.png`) }); } };
    const step = (text) => console.log(`ok - ${text}`);

    const open = async (isNew) => {
      await button("Sign in with Polkadot").click();
      if (isNew) await button("Create my vault").click();
      await app.getByRole("tab", { name: /My documents/ }).waitFor();
    };
    const as = async (name, isNew) => {
      // This store replays only what others published, so hand the notes back as if from the network.
      for (const s of await host.getSubmittedStatements()) await host.injectStatement({ topics: s.topics, data: s.data, channel: s.channel, expiry: s.expiry });
      await host.switchAccount(name);
      await page.locator("iframe").first().evaluate((f) => { f.src = f.src; });
      await button("Sign in with Polkadot").waitFor();
      await open(isNew);
    };
    const myCode = async () => {
      await app.getByRole("tab", { name: /People/ }).click();
      await button("My code").click();
      const text = await app.getByLabel("Your invitation").inputValue();
      await button("Close").click();
      return text;
    };
    const addPerson = async (name, code) => {
      await app.getByRole("tab", { name: /People/ }).click();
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
    await open(true);
    const aliceCode = await myCode();
    step("Alice signs in and creates a vault");

    await as("bob", true);
    const bobCode = await myCode();
    assert.notEqual(bobCode, aliceCode);
    const bobNumber = await addPerson("Alice", aliceCode);
    step("Bob has different keys and adds Alice");

    await as("alice", false);
    const aliceNumber = await addPerson("Bob", bobCode);
    assert.equal(aliceNumber, bobNumber);
    step("Alice's vault opens again with the same keys, and both see the same check number");

    await app.getByRole("tab", { name: /My documents/ }).click();
    await button("Add document").click();
    await app.locator("#doc-file").setInputFiles({ name: "Passport Alice.pdf", mimeType: "application/pdf", buffer: pdf("SPECIMEN PASSPORT") });
    await shot("add");
    await button("Lock and store").click();
    await button(/Passport Alice/).click();
    await app.locator(".preview canvas").waitFor();
    step("Alice stores a PDF and sees it drawn on the page");
    await button("Share with Bob").click();
    await button("Remove access for Bob").waitFor();
    await shot("document");
    await button("Close").click();
    await shot("mine");

    for (const blob of await host.getPreimages()) {
      const text = Buffer.from(Object.values(blob)).toString("latin1");
      for (const word of ["%PDF", "Passport", "SPECIMEN"]) assert.ok(!text.includes(word), `found ${word} on the network`);
    }
    step("nothing readable was stored on the network");

    await as("bob", false);
    await app.getByRole("tab", { name: /Shared with me/ }).click();
    await button(/Passport Alice/).click();
    await app.locator(".preview canvas").waitFor();
    await shot("shared");
    await button("Close").click();
    step("Bob opens the shared document");

    await as("alice", false);
    await button(/Passport Alice/).click();
    await button("Remove access for Bob").click();
    await button("Share with Bob").waitFor();
    await button("Close").click();
    step("Alice removes Bob's access");

    await as("bob", false);
    await app.getByRole("tab", { name: /Shared with me/ }).click();
    await app.getByText("Nothing shared with you yet").waitFor();
    assert.equal(await button(/Passport Alice/).count(), 0);
    step("Bob no longer sees the document");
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
