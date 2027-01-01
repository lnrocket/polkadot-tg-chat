# What we learned (Dec 2026)

Notes from building and deploying WUD chat on the new Polkadot Products stack.

## Networks, gateways and app builds

| Network | Gateway | Names | Polkadot app that can sign in | Deploy tooling |
|---|---|---|---|---|
| Paseo Next v2 (Parity testnet) | `paseo.li` | `<name>.paseo` | Parity nightly Android build ([trinity-user-agents](https://github.com/paritytech/trinity-user-agents/releases/tag/nightly-android) / [polkadot-android-community](https://github.com/paritytech/polkadot-android-community/releases)) | `pg` (playground-cli): `pg login`, `pg deploy --signer dev --domain <name> --buildDir dist --playground` |
| PCF Products Devnet | `dev-dot.li` | `<name>.dot` | PCF devnet build (`app-polkadot-devnet.apk`, [releases](https://github.com/Polkadot-Community-Foundation/polkadot-android-community/releases/latest)) | `dotns` + `pad` (`@polkadot-community-foundation/*`), key-based signing |
| Polkadot mainnet | `dot.li` | `<name>.dot` | none yet: the Play Store app rejects pairing QR codes | Products on mainnet are "not live yet" per the docs |

* Each network needs **its own app build**. A pairing QR from one network shows "invalid QR code" in another network's app.
* Our app code is network-agnostic: the same build runs on paseo.li and dev-dot.li; the host picks the network.

## Sign-in

* Sign-in is done by the **host**, not the app: on paseo.li / dev-dot.li click the thin bar at the very top → **Sign in**, scan with the Polkadot app. Then the app's own button asks for an account and a posting allowance.
* No browser extension is involved. In Brave, Shields can block the top bar.
* The WUD chat UI shows a 3-step guide to visitors who are not signed in.

## Names (.dot)

* Stem of 9+ characters: open to anyone, refundable deposit (10 DOT on mainnet, 10 PAS on devnet).
* 6–8 characters (e.g. `wud-chat`): **Proof of Personhood only**, not for sale. 5 or fewer: reserved.
* Personhood is per network: testnet Personhood does not count on mainnet.
* The deployer can register and hand the name to a different owner in one step, and the owner can grant/revoke update-only rights. Tested on devnet, see [mainnet-runbook.md](mainnet-runbook.md).
* Multisig owner (e.g. 3-of-5): should work because the owner is just an address, but **untested**. The dotns CLI can't sign as a multisig; owner actions would go through a multisig wallet (Multix, Mimir, Signet, Nova). The multisig needs a little DOT and a one-time `account map`. Losing more than 2 of 5 keys loses the name.

## Money and keys

* The new Polkadot app holds **CASH** (dollar-pegged), not DOT; DOT sent to it is converted to CASH. Keep DOT in a regular wallet (Ledger, Nova, SubWallet, Talisman).
* The name tool signs with its own key, separate from the Polkadot app. Use a small deployer account in the encrypted dotns keystore; never store a recovery phrase in plain files, scripts, `.env`, chat or git.
* Statement Store posting uses allowances, not per-message fees, so chat users need no DOT.

## Storage

* Statement Store: live messages, ≤512 bytes, expire (we use 1 h). Not a history store.
* Bulletin: history pages, kept ~2 weeks by design (no renewal). Mainnet Bulletin is up, but how storage authorization works there is not documented yet.

## Gotchas

* `npm run dev -- --host` dropped the flag through workspaces; the dev server host is pinned in `vite.config.ts` now.
* QR codes must come from the official tools/hosts; hand-converted terminal QR art is unreliable.
* The devnet docs pin `@parity/product-sdk@0.39.0`, but our 0.50.0 build ran fine on dev-dot.li.
* dot.li isolates the app's page (`cross-origin-embedder-policy: credentialless`) but serves its files without that header, so a web worker started from a file is blocked. Start it from a blob instead, as in `whereabouts/src/map.ts`.
