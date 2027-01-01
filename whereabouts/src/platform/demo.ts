import { bytesToHex, hexToBytes, randomBytes } from "@parity/product-sdk-crypto";
import { offset, type Fix, type Place } from "../core/geo.ts";
import { fromBase64, toBase64 } from "../core/keys.ts";
import type { Account, Note, Platform } from "./types.ts";

const START: Place = { lat: 38.7139, lon: -9.1394 };
const NOTE = "whereabouts-demo/note/";

/** What demo people share: an in-page network that also reaches other tabs of this browser. */
const listeners = new Set<(note: Note) => void>();
const read = (value: string): Note => { const [t, d] = value.split("|"); return { topics: t.split(","), data: hexToBytes(d) }; };
addEventListener("storage", (e) => {
  if (e.key?.startsWith(NOTE) && e.newValue) for (const listener of listeners) listener(read(e.newValue));
});

/**
 * Plain browser, no Polkadot: nothing leaves this browser and the position is made up.
 * Open ?demo=anna and ?demo=ben in two tabs to play two people.
 */
export class DemoPlatform implements Platform {
  readonly kind = "demo";
  private readonly user: string;
  private readonly keep: boolean;
  private readonly home: Place;
  private readonly memory = new Map<string, string>();

  /** Without `keep`, everything starts afresh on the next visit. */
  constructor(user: string, keep: boolean, home: Place = offset(START, user.length * 130, user.charCodeAt(0) * 40)) {
    this.user = user;
    this.keep = keep;
    this.home = home;
  }

  async signIn(): Promise<Account> {
    let secret = await this.load("secret");
    if (!secret) await this.save("secret", (secret = toBase64(randomBytes(32))));
    return { name: this.user[0].toUpperCase() + this.user.slice(1), secret: fromBase64(secret) };
  }

  async publish(note: Note): Promise<void> {
    localStorage.setItem(NOTE + this.user, `${note.topics.join()}|${bytesToHex(note.data)}`);
    for (const listener of listeners) listener(note);
  }

  watch(topics: string[], onNote: (note: Note) => void, onAnswer: (ok: boolean) => void): () => void {
    const wanted = new Set(topics);
    const listener = (note: Note) => { if (note.topics.some((t) => wanted.has(t))) onNote(note); };
    listeners.add(listener);
    queueMicrotask(() => {
      for (const key of Object.keys(localStorage)) if (key.startsWith(NOTE)) listener(read(localStorage.getItem(key)!));
      onAnswer(true);
    });
    return () => listeners.delete(listener);
  }

  /** Strolls around a block. */
  locate(onFix: (fix: Fix) => void): () => void {
    const step = () => {
      const now = Date.now();
      onFix({ ...offset(this.home, 90, (now / 1000) * 1.2 % 360), accuracy: 12, at: now });
    };
    step();
    const timer = setInterval(step, 4_000);
    return () => clearInterval(timer);
  }

  async allowDomain(): Promise<boolean> { return true; }
  async load(key: string) { return this.keep ? localStorage.getItem(`whereabouts-demo/${this.user}/${key}`) : this.memory.get(key) ?? null; }
  async save(key: string, value: string) {
    if (this.keep) localStorage.setItem(`whereabouts-demo/${this.user}/${key}`, value);
    else this.memory.set(key, value);
  }
}

/** Fills an empty demo with a few made-up people, using the same invitations and encryption as real ones. */
export async function addExamplePeople(me: import("../core/circles.ts").Circles): Promise<void> {
  const { Circles } = await import("../core/circles.ts");
  const person = async (name: string, metres: number, degrees: number) => {
    const platform = new DemoPlatform(`example-${name}`, false, offset(START, metres, degrees));
    const circles = new Circles(platform, { name, secret: randomBytes(32) });
    platform.locate((fix) => circles.setFix(fix));
    setInterval(() => void circles.send(), 5_000);
    return circles;
  };
  const mia = await person("Mia", 620, 70), noor = await person("Noor", 1900, 200), sam = await person("Sam", 980, 310);
  const family = await mia.create("Family", "Mia");
  await mia.addMember(family.id, me.name, me.code);
  await mia.addMember(family.id, "Noor", noor.code);
  for (const p of [me, noor]) await p.join(mia.invitation(family.id));
  const friends = await me.create("Saturday hike", me.name);
  await me.addMember(friends.id, "Sam", sam.code);
  await me.addMember(friends.id, "Noor", noor.code);
  for (const p of [sam, noor]) await p.join(me.invitation(friends.id));
  await mia.start(family.id, 60, false);
  await sam.start(friends.id, 180, true);
}
