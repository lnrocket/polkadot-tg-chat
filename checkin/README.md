# I'm safe

One tap tells the people you choose that you're okay. No location, no phone number, no server.
You sign in with the **Polkadot app**.

<p align="center">
  <img src="../docs/checkin-sent.png" width="300" alt="After a check-in: when it was sent, and who can open it until when" />
  <img src="../docs/checkin-received.png" width="300" alt="A relative sees “Safe just now” and the note" />
</p>

> **Prototype on a test network, not audited.** Do not rely on it in danger.

## What it does

* Tap the big button to send a check-in, with a few words if you like (up to 120 bytes, about 60 Cyrillic letters).
* Add up to 8 people. You each send the other a code once, over any messenger. A six-digit check number shows whether the codes were swapped on the way.
* See when each person last checked in. The last one stays on your device after the network drops it.
* Choose per person who can open your check-ins.

## How it works

A check-in is one 490-byte statement on Polkadot's Statement Store, signed by the sender. A new one replaces the old one.

| Part | Who can read it |
|---|---|
| Time | anyone who has your code or watches the network |
| Note, and the fact that it is for them | only the people you chose |
| Who gets it, how many people, whether there is a note | nobody: unused slots are random bytes and the note is padded |

* The note is locked with a fresh key each time, and that key is locked separately for each relative.
* **Keys** come from the host's `deriveEntropy`, so your account has the same keys on every device. It is scoped to the app's name, so **moving to another `.dot` name gives everyone new codes**.
* **Forgery and replay:** a check-in must be signed by the person and newer than the last one seen.

## Limits

* **No alerts.** Polkadot hosts only let an app notify its own user, so relatives have to open the app to look.
* A check-in is asked to stay for two weeks. If the network only allows less, the app says until when it can be opened.
* "Sent" means the network took it. It does not mean somebody has read it.
* The app never asks for your location, but the network and the gateway you use can see your internet address, like any website. A note can also give a place away.
* Your list of people is kept on one device. On a new phone you add their codes again; they keep seeing you.
* Taking someone off the list counts from the next check-in.

## Run it

```bash
npm install
npm run checkin            # http://localhost:5175/?demo=anna and ?demo=ben play two people in one browser
npm test -w checkin        # encryption, forged and replayed check-ins, failures
npm run e2e -w checkin     # two accounts in Parity's simulated Polkadot host
```

The e2e test uses the real host core for sign-in, key derivation and signing. The statements stay inside the test.

## Deploy to the devnet

Tool setup is in [docs/mainnet-runbook.md](../docs/mainnet-runbook.md).

```bash
npm run build -w checkin
dotns register domain --name im-safe-checkin --env devnet        # once, 10 test PAS
pad ./checkin/dist im-safe-checkin.dot --env devnet --mnemonic "$MNEMONIC"
```
