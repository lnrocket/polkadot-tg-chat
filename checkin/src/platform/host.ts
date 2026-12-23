import { blake2b256, bytesToHex, hexToBytes, utf8ToBytes } from "@parity/product-sdk-crypto";
import {
  deriveEntropy, getAccountsProvider, getHostLocalStorage, getStatementStore, requestResourceAllocation,
} from "@parity/product-sdk-host";
import { NoAnswerError, type Account, type Platform } from "./types.ts";

type Hex = `0x${string}`;

const APP = "im-safe/v1";
/** Never change this: another value gives every user different keys, so relatives stop seeing them. */
const ENTROPY_CONTEXT = "im-safe/identity/v1";
/** A relative may only look after days, so ask for two weeks. Shorter times are for hosts with a lower limit. */
const TTL_SECONDS = [14 * 86_400, 86_400, 3_600];
const PUBLISH_MS = 60_000;
/** The simulated host never says "nothing here", so its test should not wait long for that. */
const READ_MS = import.meta.env.MODE === "e2e" ? 1_500 : 15_000;
/** Nodes may open with an empty page before sending what they have, so an empty answer waits this long. */
const EMPTY_GRACE_MS = 2_500;

const toHex = (bytes: Uint8Array): Hex => `0x${bytesToHex(bytes)}`;
const hash = (text: string): Hex => toHex(blake2b256(utf8ToBytes(text)));

function present<T>(value: T | null): T {
  if (!value) throw new Error("Lost the connection to Polkadot. Reload the page.");
  return value;
}

/** Runs inside a Polkadot host. Check-ins travel over the Statement Store and nothing else. */
export class HostPlatform implements Platform {
  readonly kind = "host";

  async signIn(): Promise<Account> {
    const accounts = present(await getAccountsProvider());
    // Shows the host's own sign-in when nobody is signed in yet; answers at once otherwise.
    const login = await accounts.requestLogin("Tell your people you are safe").match((status) => String(status), (e) => {
      console.warn("requestLogin failed", e);
      return "Failed";
    });
    if (login === "Rejected") {
      throw new Error("You are not signed in to Polkadot yet. Tap the thin bar at the very top of the page, choose Sign in, and scan the code with the Polkadot app.");
    }

    const granted = await requestResourceAllocation([{ tag: "StatementStoreAllowance" }]);
    if (!granted.ok) throw new Error(`Polkadot did not answer the request to send check-ins: ${granted.error.message}`);
    if (granted.value[0] !== "Allocated") {
      throw new Error(granted.value[0] === "Rejected"
        ? "The app needs your permission to send check-ins. Try again and allow the request in the Polkadot app."
        : "Your account cannot send check-ins on this network yet.");
    }

    const entropy = await deriveEntropy(utf8ToBytes(ENTROPY_CONTEXT));
    if (!entropy.ok) throw new Error(`Could not get your key from the Polkadot app: ${entropy.error.message}`);
    const name = await accounts.getUserId().match((user) => user.primaryUsername, () => "");
    return { name, secret: entropy.value };
  }

  async publish(topic: string, bytes: Uint8Array): Promise<number> {
    let timer: ReturnType<typeof setTimeout>;
    const tooLate = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("The network took too long to answer.")), PUBLISH_MS);
    });
    return Promise.race([this.submit(topic, bytes), tooLate]).finally(() => clearTimeout(timer));
  }

  private async submit(topic: string, bytes: Uint8Array): Promise<number> {
    const store = present(await getStatementStore());
    let failure: unknown;
    for (const ttl of TTL_SECONDS) {
      const now = Date.now();
      const until = Math.floor(now / 1000) + ttl;
      const statement = {
        // Upper half: expiry in seconds. Lower half: orders notes within the same second.
        expiry: (BigInt(until) << 32n) | BigInt(now % 0xffffffff),
        topics: [hash(APP), hash(topic)],
        // One channel per account, so a new check-in replaces the old one.
        channel: hash(`${APP}/${topic}`),
        data: toHex(bytes),
      };
      try {
        const proof = await store.createProofAuthorized(statement);
        await store.submit({ ...statement, proof });
        return until * 1000;
      } catch (e) {
        console.warn(`Publishing with a lifetime of ${ttl}s failed`, e);
        failure ??= e;
      }
    }
    throw new Error(`Polkadot did not accept it (${failure instanceof Error ? failure.message : String(failure)}).`);
  }

  async read(topic: string): Promise<Uint8Array[]> {
    const store = present(await getStatementStore());
    const found: Uint8Array[] = [];
    return new Promise((resolve, reject) => {
      const finish = (done: () => void) => { clearTimeout(timer); queueMicrotask(() => sub.unsubscribe()); done(); };
      let timer = setTimeout(() => finish(() => {
        // Notes that did arrive are signed, so they are safe to use even without the end marker.
        if (found.length) resolve(found);
        else reject(new NoAnswerError("Polkadot is not answering right now."));
      }), READ_MS);
      const sub = store.subscribe({ matchAll: [hash(APP), hash(topic)] }, (page) => {
        for (const s of page.statements) if (s.data) found.push(hexToBytes(s.data.slice(2)));
        if (!page.isComplete) return;
        clearTimeout(timer);
        timer = setTimeout(() => finish(() => resolve(found)), found.length ? 0 : EMPTY_GRACE_MS);
      });
      sub.onInterrupt(() => finish(() => reject(new NoAnswerError("The connection to Polkadot was interrupted."))));
    });
  }

  async load(key: string): Promise<string | null> {
    return (await present(await getHostLocalStorage()).readString(key)) || null;
  }

  async save(key: string, value: string): Promise<void> {
    await present(await getHostLocalStorage()).writeString(key, value);
  }
}
