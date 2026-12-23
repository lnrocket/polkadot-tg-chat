# Family vault

**Try it:** [family-vault.dev-dot.li](https://family-vault.dev-dot.li) (PCF devnet, needs the devnet build of the Polkadot app). In Brave, turn Shields off for the site, or it says "Failed to load content".

Passports, insurance, wills and house papers, locked on your device and shared with one person at a time.
You sign in with the **Polkadot app**; there is no server and no password.

<p align="center">
  <img src="../docs/vault-welcome.png" width="300" alt="Sign-in screen" />
  <img src="../docs/vault-documents.png" width="300" alt="A document shared with one person" />
</p>

> **Prototype on a test network, not audited.** Use sample documents.

## What it does

* Add a photo, PDF or text file (up to 10 MB). It is encrypted before it leaves the device.
* Add a person: you each send the other a code once, over any messenger. A six-digit check number shows whether the codes were swapped on the way.
* Share a document with that person, and remove their access again.

## How it works

| What | Where | Who can read it |
|---|---|---|
| Documents | Bulletin chain, encrypted, each with its own random key | whoever has that document's key |
| Table of contents ("envelope") | Bulletin chain, with one sealed slot for the owner and one per person | each person opens only their own slot |
| Pointer to the newest envelope | Statement Store, signed by the owner | public, holds only a hash |
| Copy of the owner's index | host local storage, encrypted | the owner |

* **Keys** come from the host's `deriveEntropy`, which returns the same secret for the same account on every device. It is scoped to the app's name, so **moving to another `.dot` name gives everyone an empty vault**.
* **Removing access** takes the document out of the person's slot at once, then encrypts it with a new key and stores it again.
* **Forgery and replay:** pointers are signed and numbered, and slots name their owner and version.

## Limits

* Removing access cannot erase a copy somebody saved. If they kept the old key *and* the old address, the old encrypted copy opens until Bulletin drops it after about two weeks.
* **Bulletin keeps data for about two weeks.** Opening the vault renews anything older than four days. A vault nobody opens for two weeks loses its documents, so keep the originals. An emergency-access feature needs this solved first.
* Anyone can see that a vault exists, when it changes, roughly how big its files are and how many people have access. Not names, types or contents.
* Two devices saving in the same second: the last one wins.

## Run it

```bash
npm install
npm run vault            # http://localhost:5174/?demo=anna and ?demo=ben play two people in one browser
npm test -w vault        # encryption, sharing, removal, renewal, forgery
npm run e2e -w vault     # two accounts in Parity's simulated Polkadot host
```

The e2e test uses the real host core for sign-in, key derivation, signing and lookups. Only the upload to Bulletin is simulated.

## Deploy to the devnet

Tool setup is in [docs/mainnet-runbook.md](../docs/mainnet-runbook.md).

```bash
npm run build -w vault
dotns register domain --name family-vault --env devnet        # once, 10 test PAS
pad ./vault/dist family-vault.dot --env devnet --mnemonic "$MNEMONIC"
```
