import { blake2b256, bytesToHex, hexToBytes, utf8ToBytes } from "@parity/product-sdk-crypto";
import {
  deriveEntropy, getAccountsProvider, getHostLocalStorage, getStatementStore, requestDevicePermission,
  requestPermission, requestResourceAllocation,
} from "@parity/product-sdk-host";
import { KEEP_MS } from "../core/circles.ts";
import type { Fix } from "../core/geo.ts";
import type { Account, Note, Platform } from "./types.ts";

type Hex = `0x${string}`;

/** Never change this: another value gives every user different keys, so their circles stop working. */
const ENTROPY_CONTEXT = "whereabouts/identity/v1";
const CHANNEL: Hex = `0x${bytesToHex(blake2b256(utf8ToBytes("whereabouts/v1")))}`;
const PUBLISH_MS = 45_000;
const ANSWER_MS = 15_000;
/** The Statement Store takes no more topics than this in one subscription. */
const MAX_TOPICS = 128;

function present<T>(value: T | null): T {
  if (!value) throw new Error("Lost the connection to Polkadot. Reload the page.");
  return value;
}

/** Runs inside a Polkadot host. Positions travel over the Statement Store and nothing else. */
export class HostPlatform implements Platform {
  readonly kind = "host";

  async signIn(): Promise<Account> {
    const accounts = present(await getAccountsProvider());
    // Shows the host's own sign-in when nobody is signed in yet; answers at once otherwise.
    const login = await accounts.requestLogin("Share your location with your circles").match((status) => String(status), (e) => {
      console.warn("requestLogin failed", e);
      return "Failed";
    });
    if (login === "Rejected") {
      throw new Error("You are not signed in to Polkadot yet. Tap the thin bar at the very top of the page, choose Sign in, and scan the code with the Polkadot app.");
    }

    const granted = await requestResourceAllocation([{ tag: "StatementStoreAllowance" }]);
    if (!granted.ok) throw new Error(`Polkadot did not answer the request to send messages: ${granted.error.message}`);
    if (granted.value[0] !== "Allocated") {
      throw new Error(granted.value[0] === "Rejected"
        ? "The app needs your permission to send messages to your circles. Try again and allow the request in the Polkadot app."
        : "Your account cannot send messages on this network yet.");
    }

    const entropy = await deriveEntropy(utf8ToBytes(ENTROPY_CONTEXT));
    if (!entropy.ok) throw new Error(`Could not get your key from the Polkadot app: ${entropy.error.message}`);
    const name = await accounts.getUserId().match((user) => user.primaryUsername, () => "");
    return { name, secret: entropy.value };
  }

  async publish(note: Note): Promise<void> {
    let timer: ReturnType<typeof setTimeout>;
    const tooLate = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("The network took too long to answer.")), PUBLISH_MS);
    });
    return Promise.race([this.submit(note), tooLate]).finally(() => clearTimeout(timer));
  }

  private async submit({ topics, data }: Note): Promise<void> {
    const store = present(await getStatementStore());
    const now = Date.now();
    const statement = {
      // The store keeps the statement with the highest expiry on a channel. The lifetime is therefore always
      // the same, even for a short share or a stop: a shorter one would lose against the previous position.
      expiry: (BigInt(Math.floor((now + KEEP_MS) / 1000)) << 32n) | BigInt(now % 1000),
      topics: topics.map((t): Hex => `0x${t}`),
      channel: CHANNEL,
      data: `0x${bytesToHex(data)}` as Hex,
    };
    try {
      const proof = await store.createProofAuthorized(statement);
      await store.submit({ ...statement, proof });
    } catch (e) {
      throw new Error(`Polkadot did not accept it (${e instanceof Error ? e.message : String(e)}).`);
    }
  }

  watch(topics: string[], onNote: (note: Note) => void, onAnswer: (ok: boolean) => void): () => void {
    let over = false;
    const ends: (() => void)[] = [];
    const answer = (ok: boolean) => { if (!over) onAnswer(ok); };
    void (async () => {
      const store = present(await getStatementStore());
      if (over) return;
      const timer = setTimeout(() => answer(false), ANSWER_MS);
      ends.push(() => clearTimeout(timer));
      for (let i = 0; i < topics.length; i += MAX_TOPICS) {
        const sub = store.subscribe({ matchAny: topics.slice(i, i + MAX_TOPICS).map((t): Hex => `0x${t}`) }, (page) => {
          if (over) return;
          clearTimeout(timer);
          for (const s of page.statements) {
            if (s.data) onNote({ topics: s.topics.map((t) => t.slice(2).toLowerCase()), data: hexToBytes(s.data.slice(2)) });
          }
          answer(true);
        });
        sub.onInterrupt(() => answer(false));
        ends.push(() => sub.unsubscribe());
      }
    })().catch((e) => { console.warn("Could not listen", e); answer(false); });
    return () => { over = true; for (const end of ends) end(); };
  }

  locate(onFix: (fix: Fix) => void, onProblem: (message: string) => void): () => void {
    let over = false;
    let stop = () => {};
    void (async () => {
      const allowed = await requestDevicePermission("Location");
      if (over) return;
      if (allowed.ok && !allowed.value) return onProblem("Polkadot does not let this app use your location. Allow Location for this app and try again.");
      // An older host may not know the question. The browser still asks the user itself.
      if (!allowed.ok) console.warn("Location permission request failed", allowed.error);
      stop = followDevice(onFix, onProblem);
    })();
    return () => { over = true; stop(); };
  }

  async allowDomain(domain: string): Promise<boolean> {
    const allowed = await requestPermission({ tag: "Remote", value: { domains: [domain] } });
    return allowed.ok && allowed.value;
  }

  async load(key: string): Promise<string | null> {
    return (await present(await getHostLocalStorage()).readString(key)) || null;
  }
  async save(key: string, value: string): Promise<void> {
    await present(await getHostLocalStorage()).writeString(key, value);
  }
}

const RENEW_MS = 45_000;

function followDevice(onFix: (fix: Fix) => void, onProblem: (message: string) => void): () => void {
  if (!navigator.geolocation) { onProblem("This browser cannot tell where you are."); return () => {}; }
  let last = 0;
  const good = (p: GeolocationPosition) => {
    last = Date.now();
    // Some phones report a time in another epoch, so a time that makes no sense becomes "now".
    const at = Math.abs(last - p.timestamp) < 86_400_000 ? Math.min(last, p.timestamp) : last;
    onFix({ lat: p.coords.latitude, lon: p.coords.longitude, accuracy: p.coords.accuracy, at });
  };
  const bad = (e: GeolocationPositionError) => onProblem(e.code === e.PERMISSION_DENIED
    ? "Your browser does not let this app use your location. Allow it in the site settings and try again."
    : "Your device cannot find its location right now. Check that location is turned on.");
  const options = { enableHighAccuracy: true, timeout: 20_000, maximumAge: 10_000 };
  const id = navigator.geolocation.watchPosition(good, bad, options);
  // A phone lying still may stay silent. Ask again, so others see that the position is still right.
  const timer = setInterval(() => {
    if (Date.now() - last > RENEW_MS) navigator.geolocation.getCurrentPosition(good, () => {}, options);
  }, RENEW_MS);
  return () => { navigator.geolocation.clearWatch(id); clearInterval(timer); };
}
