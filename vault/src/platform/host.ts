import { blake2b256, bytesToHex, utf8ToBytes } from "@parity/product-sdk-crypto";
import {
  deriveEntropy, getAccountsProvider, getHostLocalStorage, getPreimageManager, getStatementStore, requestResourceAllocation,
} from "@parity/product-sdk-host";
import type { Hex } from "../core/format.ts";
import { NoAnswerError, type Account, type Platform } from "./types.ts";

const APP = "family-vault/v1";
/** Never change this: another value gives every user different keys and an empty vault. */
const ENTROPY_CONTEXT = "family-vault/identity/v1";
/** Notes should live as long as the files they point to. Shorter times are for hosts with a lower limit. */
const NOTE_TTL_SECONDS = [14 * 86_400, 86_400, 3_600];
const LOOKUP_MS = 30_000;
/** The simulated host never says "nothing here", so its test should not wait long for that. */
const READ_MS = import.meta.env.MODE === "e2e" ? 1_500 : 15_000;
/** Nodes may open with an empty page before sending what they have, so an empty answer waits this long. */
const EMPTY_GRACE_MS = 2_500;

const hash = (text: string): Hex => `0x${bytesToHex(blake2b256(utf8ToBytes(text)))}`;
const toHex = (bytes: Uint8Array): Hex => `0x${bytesToHex(bytes)}`;
const fromHex = (hex: string) => Uint8Array.from(hex.slice(2).match(/../g) ?? [], (h) => parseInt(h, 16));

function present<T>(value: T | null): T {
  if (!value) throw new Error("Lost the connection to Polkadot. Reload the page.");
  return value;
}

/** Runs inside a Polkadot host: files on the Bulletin chain, signed pointers on the Statement Store. */
export class HostPlatform implements Platform {
  readonly kind = "host";

  async signIn(): Promise<Account> {
    const accounts = present(await getAccountsProvider());
    // Shows the host's own sign-in when nobody is signed in yet; answers at once otherwise.
    const login = await accounts.requestLogin("Open your family vault").match((status) => String(status), (e) => {
      console.warn("requestLogin failed", e);
      return "Failed";
    });
    if (login === "Rejected") {
      throw new Error("You are not signed in to Polkadot yet. Tap the thin bar at the very top of the page, choose Sign in, and scan the code with the Polkadot app.");
    }

    const granted = await requestResourceAllocation([{ tag: "BulletinAllowance" }, { tag: "StatementStoreAllowance" }]);
    if (!granted.ok) throw new Error(`Polkadot did not answer the storage request: ${granted.error.message}`);
    if (granted.value.some((outcome) => outcome !== "Allocated")) {
      throw new Error(granted.value.includes("Rejected")
        ? "The vault needs storage space to work. Try again and allow the request in the Polkadot app."
        : "Your account cannot get storage space on this network yet.");
    }

    const entropy = await deriveEntropy(utf8ToBytes(ENTROPY_CONTEXT));
    if (!entropy.ok) throw new Error(`Could not get your vault key from the Polkadot app: ${entropy.error.message}`);
    const name = await accounts.getUserId().match((user) => user.primaryUsername, () => "");
    return { name, secret: entropy.value };
  }

  async putBlob(bytes: Uint8Array): Promise<Hex> {
    // The simulated host in e2e/ has no Bulletin chain to write to. Compiled out of real builds.
    if (import.meta.env.MODE === "e2e") {
      const put = (globalThis as unknown as { __e2ePutBlob: (hex: string) => Promise<Hex> }).__e2ePutBlob;
      return put(toHex(bytes));
    }
    return present(await getPreimageManager()).submit(bytes);
  }

  async getBlob(key: Hex): Promise<Uint8Array | null> {
    const manager = present(await getPreimageManager());
    return new Promise((resolve) => {
      const finish = (value: Uint8Array | null) => { clearTimeout(timer); queueMicrotask(() => sub.unsubscribe()); resolve(value); };
      const timer = setTimeout(() => finish(null), LOOKUP_MS);
      // `null` only means "not found yet", so keep waiting until the timeout.
      const sub = manager.lookup(key, (value) => { if (value) finish(value); });
    });
  }

  async publish(topic: string, text: string): Promise<void> {
    const store = present(await getStatementStore());
    let failure: unknown;
    for (const ttl of NOTE_TTL_SECONDS) {
      const now = Date.now();
      const statement = {
        // Upper half: expiry in seconds. Lower half: orders notes within the same second.
        expiry: (BigInt(Math.floor(now / 1000) + ttl) << 32n) | BigInt(now % 0xffffffff),
        topics: [hash(APP), hash(topic)],
        // One channel per account, so a new note replaces the old one.
        channel: hash(`${APP}/${topic}`),
        data: toHex(utf8ToBytes(text)),
      };
      try {
        const proof = await store.createProofAuthorized(statement);
        await store.submit({ ...statement, proof });
        return;
      } catch (e) {
        console.warn(`Publishing with a lifetime of ${ttl}s failed`, e);
        failure ??= e;
      }
    }
    throw new Error(`Polkadot did not accept the update: ${failure instanceof Error ? failure.message : String(failure)}`);
  }

  async read(topic: string): Promise<string[]> {
    const store = present(await getStatementStore());
    const found: string[] = [];
    return new Promise((resolve, reject) => {
      const finish = (done: () => void) => { clearTimeout(timer); queueMicrotask(() => sub.unsubscribe()); done(); };
      let timer = setTimeout(() => finish(() => {
        // Notes that did arrive are signed, so they are safe to use even without the end marker.
        if (found.length) resolve(found);
        else reject(new NoAnswerError("Polkadot is not answering right now. Try again in a minute."));
      }), READ_MS);
      const sub = store.subscribe({ matchAll: [hash(APP), hash(topic)] }, (page) => {
        for (const s of page.statements) if (s.data) found.push(new TextDecoder().decode(fromHex(s.data)));
        if (!page.isComplete) return;
        clearTimeout(timer);
        timer = setTimeout(() => finish(() => resolve(found)), found.length ? 0 : EMPTY_GRACE_MS);
      });
      sub.onInterrupt(() => finish(() => reject(new NoAnswerError("The connection to Polkadot was interrupted. Try again."))));
    });
  }

  async load(key: string): Promise<string | null> {
    return (await present(await getHostLocalStorage()).readString(key)) || null;
  }

  async save(key: string, value: string): Promise<void> {
    await present(await getHostLocalStorage()).writeString(key, value);
  }
}
