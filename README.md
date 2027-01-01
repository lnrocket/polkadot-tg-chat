# WUD chat · only real ones

**Try it:** [wud-chat-app.dev-dot.li](https://wud-chat-app.dev-dot.li) (PCF devnet) · [polkadot-tg-chat.paseo.li](https://polkadot-tg-chat.paseo.li) (Paseo testnet)

Each network needs its own Polkadot app build; see [docs/learnings.md](docs/learnings.md). Mainnet (dot.li) is not open for Products yet.

**An open, Telegram-style group chat that lives on Polkadot.** Anyone can read it. To post, you sign in with the **Polkadot app**. Every message is also forwarded to a Telegram group, with a short line that invites Telegram readers to get the Polkadot app and join.

<p align="center">
  <img src="docs/preview-guest.png" width="300" alt="Guest view: read freely, sign in to post" />
  <img src="docs/preview-dark.png" width="300" alt="Signed in" />
</p>

## Join the chat (3 steps)

1. **Get the Polkadot app** on your phone. For the test network use Parity's nightly Android build ([releases](https://github.com/paritytech/polkadot-android-community/releases); the `vanilla` APK works without Google Play), not the Play Store app.
2. **Sign in to Polkadot** in your browser: open [polkadot-tg-chat.paseo.li](https://polkadot-tg-chat.paseo.li), click the **thin bar at the very top** of the page, choose **Sign in** and scan the QR code with the Polkadot app (or go straight to [paseo.li/s/auth](https://paseo.li/s/auth)). No browser extension needed. In Brave, turn off Shields for paseo.li if the bar doesn't open.
3. **Prove you're real**: click the red button in the chat and allow the permission request. Then post.

New messages show up live; the page also re-syncs every 20 seconds and when you return to the tab.

## Why

* **A growth loop for the Polkadot app.** Telegram is where crypto communities already are. Every message posted from Polkadot shows up there as
  > **Alice** `5f3a…9c1e`<br>gm from Polkadot!<br>_Sent via the Polkadot app · Join WUD chat · only real ones_

  so each conversation is also an invitation to download the app and take part.
* **Only real ones.** Every name carries a ✓ and the signer key it was posted with.
* **Real accounts, less spam.** Posting needs a Polkadot app account plus an allowance the user approves on their phone. No bots with throwaway emails.
* **No servers to trust for storage.** Messages travel over Polkadot's Statement Store and history lives on the Bulletin chain, not in our database.
* **No gas fees for users.** Statement Store and Bulletin use allowances, not token payments.

## How it works

```
 Polkadot app (phone) ── approves sign-in / allowance
          │
 Polkadot Web (dot.li) / Desktop ── hosts the chat Product (app/)
          │  publish + subscribe
          ▼
 Statement Store (People chain) ── live messages, ≤512 B each, expire after 1 h
          │  subscribe
          ▼
 bridge (bot/, Node) ──► Telegram group  "Alice: gm … Sent via the Polkadot app · Join WUD chat"
          │
          └─► Bulletin chain ── history pages; newest page announced by a signed "head" statement
```

## What the research found (Dec 2026)

| | Statement Store | Bulletin chain |
|---|---|---|
| What it is | Signed, short-lived pub/sub messages on the People chain | Content-addressed blob storage (CID / preimage key) |
| Live? | Yes on the Products stacks (Paseo Next v2 testnet, Products devnet). A `polkadot` mainnet stack ships in the SDK, but docs still mark the APIs "provisional". | Same |
| Limits | 512 bytes per statement, ~1 KiB per user slot, expiry you choose (SDK default 30 s) | ~8 MiB per tx (testnet), auto-chunked above 2 MiB |
| Retention | Until expiry. Not a history store. | ~2 weeks unless renewed |
| Cost | No token fee. Needs a **Statement Store allowance** the user grants in the Polkadot app (RFC-0010) | No token fee. Needs a **Bulletin allowance/authorization** |
| From a browser | Only inside a Polkadot **host** (Polkadot Web at dot.li, Desktop, or the app). `createApp` / `createTransport` throw outside a host. | Same, through the host's preimage manager |

What this means for the design:

* **Login** is done by the host. Users open the chat in Polkadot Web/Desktop, which is paired with their Polkadot app by QR. The Product then asks for an account (`app.wallet.connect()`) and a Statement Store allowance. Both are approved on the phone.
* **Live messages** go through the Statement Store. It is a great fit for real-time chat but forgets messages after expiry, so it cannot be the history.
* **History** is archived by the bridge to the Bulletin chain in pages (a linked list: each page points to the previous one). The bridge announces the newest page in a "head" statement, and the web chat only trusts heads signed by the bridge's key (`VITE_ARCHIVER_KEY`). History is kept for about 2 weeks (Bulletin's default retention, no renewal). When an older page has expired, the chat simply stops loading further back.
* **Fallback** (not built): `system.remark` on Polkadot Hub + an indexer. The UI talks only to the `ChatBackend` interface in `app/src/storage/`, so a `RemarkBackend` can be dropped in without touching the UI.

Sources: [Statement Store intro](https://www.parity.io/blog/how-to-get-started-with-the-polkadot-statement-store), [statement-store API](https://paritytech.github.io/product-sdk/api/statement-store/), [Product SDK](https://developers.polkadot.com/apps/product-sdk/), [Store data on chain](https://docs.polkadot.com/apps/build/store-data-on-chain/), [Bulletin chain](https://developers.polkadot.com/reference/apps/infrastructure/bulletin-chain/), [Sign in with Polkadot](https://developers.polkadot.com/reference/apps/hosts/polkadot-app/sign-in/), [Polkadot Web](https://developers.polkadot.com/reference/apps/hosts/polkadot-web.md), [playground-cli quick start](https://docs.polkadot.com/apps/quick-start-cli.md).

## Layout

* `shared/` – wire format, validation, spam guard, Telegram formatting (+ unit tests)
* `app/` – the chat Product (Vite + TypeScript, no framework), styled after the $WUD universe (Archivo / Inter Tight / Karantina via @fontsource, red-on-black, scanlines). `?demo` or any plain browser uses a local demo backend.
* `whereabouts/` – **Whereabouts**, a separate app: share your live location with family and friends, encrypted ([whereabouts/README.md](whereabouts/README.md))
* `bot/` – Telegram bridge + Bulletin archiver (Node 22, Product SDK terminal adapter)

## Run it

```bash
npm install
npm test                 # shared unit tests
npm run dev              # http://localhost:5173 – demo mode in a normal browser
```

### Real thing (testnet)

1. Install the nightly Polkadot app (see above). Optionally install [Polkadot Desktop](https://github.com/paritytech/polkadot-desktop-community/releases) and pair it.
2. Run `npm run dev` and open `localhost:5173` in Polkadot Desktop's address bar, or just test the deployed version at [polkadot-tg-chat.paseo.li](https://polkadot-tg-chat.paseo.li). Inside a Polkadot host the chat switches to the Statement Store automatically.
3. Bridge: copy `bot/.env.example` to `bot/.env`, fill `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`, then `npm run bot`. Scan the QR with the Polkadot app and approve the allowances. Use `npm run bot:dry` to print Telegram posts instead of sending them.
4. The bridge prints its signer key. Put it in `app/.env` as `VITE_ARCHIVER_KEY` so the chat trusts its history pages.
5. Deploy: install playground-cli, `pg login`, then in `app/`: `pg deploy --signer dev --domain polkadot-tg-chat --buildDir dist --playground -y` (test network). Then set `CHAT_URL=https://polkadot-tg-chat.paseo.li` in `bot/.env`.

## Going to mainnet

See [docs/mainnet-runbook.md](docs/mainnet-runbook.md) and [docs/learnings.md](docs/learnings.md) (networks, app builds, name rules, CASH vs DOT, multisig): a tested owner/deployer setup (owner on a Ledger, small deployer account for uploads, revocable update rights) and how to store keys safely.

**Devnet (live now):** [wud-chat-app.dev-dot.li](https://wud-chat-app.dev-dot.li)

## Spam limits

* Statement Store itself: one allowance per user, ~1 KiB per user slot, so a user cannot flood the store.
* Web chat: 280 characters, 512-byte payload check, 8-second slow mode.
* Bridge (enforced before anything reaches Telegram): max 5 messages/minute and 4 s gap per signer, duplicate text dropped for 10 min, optional link blocking (`BLOCK_LINKS=1`), signer blocklist (`BLOCKED_SIGNERS`), clock-skew check, Telegram send queue (≈20/min) with `retry_after` handling.

## Known gaps

* Display names are self-chosen; the signer key next to the name is the real identity. Usernames from the People chain could replace this.
* Statement proofs in host mode are made with the product's allowance account, which is per user but not the user's main account.
* History older than ~2 weeks drops off by design (no Bulletin renewal).
* Mainnet: the Play Store Polkadot app can't pair yet, and Bulletin storage authorization on mainnet is undocumented.
* The Telegram bridge is not yet pointed at the devnet.
* The app bundle is ~10 MB because the SDK umbrella ships chain metadata; it is lazy-loaded but could be trimmed.
