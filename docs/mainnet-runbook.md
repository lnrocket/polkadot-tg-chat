# Mainnet runbook: owner / deployer split

Tested end-to-end on the PCF Products Devnet (`--env devnet`) on 2026-12-12 with the test name
`wud-chat-ownertest.dot`. Mainnet is not live for Products yet; repeat these steps there once it is.
No secrets belong in this file or in git.

## Roles

| Account | Holds | Does |
|---|---|---|
| **Funding wallet** (Ledger, Nova, SubWallet, Talisman) | your DOT | sends ~12 DOT to the deployer once. Never touches the tools. |
| **Owner** (ideally a Ledger) | the `.dot` name | owns the name, grants and revokes update rights |
| **Deployer** (small "hot" account) | a few DOT | registers, uploads builds, updates the name's content |

The new Polkadot app holds CASH, not DOT, and the name tool signs with its own key, so neither role
lives in the Polkadot app. The app is for users signing in to the chat.

## Keys

* Create the deployer yourself in your own terminal. Keep it in the dotns encrypted keystore
  (`dotns auth set`, password protected). Write the recovery words on paper or in a password manager.
* Never put a recovery phrase in a plain file, script, `.env`, chat, email, screenshot or git.
* `pad` takes `--mnemonic`: load it from your password manager into a temporary variable only for that
  command, so it doesn't land in shell history.

## Steps (devnet commands shown; drop `--env devnet` / use the mainnet env for production)

1. **Fund the deployer** from the funding wallet: ~10 DOT refundable name deposit + fees, on Asset Hub.
2. **Map the deployer** to its EVM address: `dotns account map --env devnet`
3. **Get Bulletin storage authorization** for the deployer (devnet: via the CLI/authorization page;
   mainnet: process not documented yet, check before going live).
4. **Register and hand the name to the owner** in one go:
   ```
   dotns register domain --name <name> --transfer --to <owner address> --env devnet
   dotns lookup owner-of <name> --env devnet     # should print the owner
   ```
   Names need a stem of at least 9 characters unless the owner has Proof of Personhood.
5. **Owner grants update rights** (records only, not full control):
   ```
   dotns delegate records <deployer address> --env devnet
   ```
   `delegate set` would give full control including transfer; it is not needed for updates.
6. **Deploy a build.** `pad` only uploads to names the signer owns, so the deployer uploads to its own
   staging name and then points the real name at that CID:
   ```
   npm run build -w app
   pad ./app/dist <deployer-staging-name>.dot --env devnet --mnemonic "$MNEMONIC"   # prints the CID
   dotns content set <name> <CID> --env devnet
   ```
   Check `https://<name>.dev-dot.li` (mainnet: `https://<name>.dot.li`).
7. **If the deployer key leaks:** the owner revokes it and sets up a new deployer:
   ```
   dotns delegate records <deployer address> --revoke --env devnet
   ```
   After revoking, the old deployer's updates are refused ("You do not own this domain").

Always check `--help` on the installed versions (`@polkadot-community-foundation/dotns-cli`,
`@polkadot-community-foundation/polkadot-app-deploy`); flags are still moving.

## Which Polkadot app works where (checked 2026-12-12)

| Gateway | Network | App that can sign in |
|---|---|---|
| `paseo.li` | Paseo Next v2 (`pg`, `--env paseo-next-v2`) | Parity nightly dev app |
| `dev-dot.li` | PCF Products Devnet (`--env devnet`) | PCF devnet app (`app-polkadot-devnet.apk` / TestFlight) |
| `dot.li` | Polkadot mainnet | none yet: the Play Store / App Store app rejects pairing QR codes |

Pairing QR codes are not the problem when sign-in fails: the app build must match the network.

## Devnet setup that worked (test tokens only)

```
npm i @polkadot-community-foundation/dotns-cli            # install dotns and pad in SEPARATE folders:
npm i @polkadot-community-foundation/polkadot-app-deploy  # together, pad fails with ERR_PACKAGE_PATH_NOT_EXPORTED
dotns account address --env devnet                        # SS58 address to fund
# PAS from https://faucet.polkadot.io/paseo?parachain=1000 (Asset Hub; has a reCAPTCHA, a person does it)
dotns bulletin authorize <ss58> --transactions 1000 --bytes 104857600 --env devnet
dotns register domain --name <name> --env devnet          # 10 PAS
pad ./app/dist <name>.dot --env devnet --mnemonic "$MNEMONIC"
```

* Name rules (devnet): stem of 5 or fewer = reserved, 6-8 = Proof of Personhood only
  (`wud-chat` was refused: "Short names are not for sale"), 9+ = open (10 PAS).
* The app needs no code changes for the devnet: it takes the network from the host.
* Live: `https://wud-chat-app.dev-dot.li` (owned by the devnet deployer test account).

## Multisig owner (not tested yet)

The owner can be a Polkadot multisig (e.g. 3 of 5) on Asset Hub: transfer the name to the multisig
address (`--transfer --to <multisig>`), then every owner action (grant/revoke records, transfer) needs
the threshold of signers. Notes:
* dotns cannot sign as a multisig; propose and approve the calls in a multisig wallet that supports
  Asset Hub (Mimir, Signet, Nova, Polkadot.js), each signer on their own wallet or Ledger.
* The multisig needs a little DOT for fees and a one-time `map_account` (also through the multisig).
* The deployer keeps `delegate records` rights, so routine updates don't need the multisig.
* Losing more than (signers - threshold) keys loses control of the name.
