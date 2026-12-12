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
