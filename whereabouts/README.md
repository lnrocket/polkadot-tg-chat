# Whereabouts

Share your live location with the people you choose: one circle for family, another for friends.
You sign in with the **Polkadot app**. No phone number, no account with us, no server of ours.

<p align="center">
  <img src="../docs/whereabouts-main.png" width="300" alt="A red bar says you are sharing with Family until a set time. Mia is shown exactly, Sam only as an area." />
  <img src="../docs/whereabouts-share.png" width="300" alt="Choosing for how long and how precisely to share" />
</p>

> **Prototype on a test network, not audited.** Do not rely on it in an emergency.

## What it does

* **Circles** of up to 16 people. The organiser adds people by their code and posts one invitation in the group chat.
* **Always ends:** 15 minutes, 1 hour or 8 hours. Stop at any time.
* **Exact or roughly**, per circle. Roughly is the middle of a square of about 1 km.
* **See everyone** on a map and in a list, with distance, direction and how old the position is.
* **Impossible to overlook:** while anybody can see you, a red bar says who and until when.

## How it stays private

Every 30 seconds one 472-byte note goes to Polkadot's Statement Store and replaces the previous one. It serves up to four circles.

| | Who can see it |
|---|---|
| Your position | members of the circles you share with |
| Who the note is for, and whether it says "here" or "stopped" | nobody else: it is encrypted, padded and always looks the same |
| Your name, the circle's name and members | members only. They travel inside the invitation, not over the network |
| That some account uses this app, and when | anyone who watches the network |
| Your internet address | the Polkadot gateway you use, as with any website |

* **No history.** The network drops a note after an hour. Others' positions are kept in memory only.
* **A leaked invitation opens nothing.** The circle's key is locked separately for each member's account.
* **Nobody can speak for somebody else.** Positions are signed, even towards members of the same circle. Replayed ones are ignored.
* **Removing somebody** gives the circle a new key. The others must paste the new invitation: until then the removed person can still see *them* when they share.
* **Rough positions** are the same anywhere in a square, so collecting many does not narrow them down.
* **Streets are off at first.** The plain view contacts nobody. Streets come from [OpenFreeMap](https://openfreemap.org/privacy/), which then learns the area you look at. The app asks first.
* **Keys** come from the host's `deriveEntropy`, scoped to the app's name. **Moving to another `.dot` name gives everyone new codes.**

## Limits

* **The page must stay open.** Web apps get no location in the background. The app asks to keep the screen on, but locking the phone pauses updates.
* No alerts, such as "Mia arrived home".
* A member can always write down or photograph what they see.
* You trust the organiser: they decide who is in the circle. Members are warned when the list has changed, once somebody with the newer list shares.
* Circles are kept on one device. On a new one, paste the latest invitation again. It works for the organiser too, so keep it.
* Use one device at a time for sharing. Two would take turns replacing each other's position.

## Run it

```bash
npm install
npm run whereabouts          # http://localhost:5176 – demo with made-up people
                             # ?demo=anna and ?demo=ben in two tabs play two real accounts
npm test -w whereabouts      # encryption, forged and replayed notes, removal, stopping
npm run e2e -w whereabouts   # two accounts in Parity's simulated Polkadot host
```

The e2e test uses the real host core for sign-in, key derivation and signing. The notes stay inside the test, and the street map is a stand-in.

## Deploy to the devnet

Tool setup is in [docs/mainnet-runbook.md](../docs/mainnet-runbook.md).

```bash
npm run build -w whereabouts
dotns register domain --name whereabouts --env devnet        # once, 10 test PAS
pad ./whereabouts/dist whereabouts.dot --env devnet --mnemonic "$MNEMONIC"
```
