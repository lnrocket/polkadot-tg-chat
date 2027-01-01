import { bytesToHex, randomBytes, xchachaDecryptText, xchachaEncryptText } from "@parity/product-sdk-crypto";
import type { Note, Platform } from "../platform/types.ts";
import { dayOf, openSlot, sealBeacon, SLOTS, topicFor, type Report } from "./beacon.ts";
import { approximate, type Fix } from "./geo.ts";
import { MAX_MEMBERS, MAX_NAME_BYTES, readInvitation, writeInvitation, type CircleInfo, type Member } from "./invitation.ts";
import { checkNumber, decodeCode, encodeCode, fromBase64, keysFromSecret, toBase64, type Keys } from "./keys.ts";

export interface Share { until: number; approximate: boolean }
export interface Circle extends CircleInfo {
  /** Set while I share with this circle. */
  share?: Share;
  /** When I last stopped. Told to the others for as long as they might still see me. */
  stopped?: number;
}

export type Where =
  | { kind: "off" }
  | { kind: "clock" }
  | { kind: "here"; fix: Fix; until: number; approximate: boolean };

/** The network drops a position after this, whatever happens to the phone that sent it. */
export const KEEP_MS = 3_600_000;
export const MAX_CIRCLES = 8;
const CLOCK_SLACK = 5 * 60_000;

const cleanName = (name: string, what: string) => {
  const clean = name.trim().replace(/\s+/g, " ");
  if (!clean) throw new Error(`Give ${what} a name.`);
  if (new TextEncoder().encode(clean).length > MAX_NAME_BYTES) throw new Error("That name is too long. Make it a little shorter.");
  return clean;
};

/** One account's circles: who is in them, where they are, and who gets to see me. */
export class Circles {
  readonly keys: Keys;
  readonly name: string;
  private readonly platform: Platform;
  private readonly now: () => number;
  private list: Circle[] = [];
  /** Positions of others. Only ever in memory: closing the app forgets them. */
  private seen = new Map<string, Report>();
  private outdated = new Set<string>();
  private fix: Fix | null = null;
  private lastSent = 0;
  /** The network may still show something I no longer want it to. */
  private dirty = false;
  private saving: Promise<void> = Promise.resolve();
  private sending: Promise<void> = Promise.resolve();

  constructor(platform: Platform, account: { name: string; secret: Uint8Array }, now: () => number = Date.now) {
    this.platform = platform;
    this.name = account.name;
    this.keys = keysFromSecret(account.secret);
    this.now = now;
  }

  get all(): readonly Circle[] { return this.list; }
  get code(): string { return encodeCode({ id: this.keys.id, box: this.keys.box.publicKey }); }
  get sharing(): Circle[] { return this.list.filter((c) => c.share && c.share.until > this.now()); }
  get myFix(): Fix | null { return this.fix; }
  /** True when there is something to send, even without a new position. */
  get busy(): boolean { return this.dirty || this.list.some((c) => c.share); }

  find(id: string): Circle {
    const circle = this.list.find((c) => c.id === id);
    if (!circle) throw new Error("You are no longer in this circle.");
    return circle;
  }
  isOrganiser(circle: CircleInfo): boolean { return circle.members[0].id === this.keys.id; }
  others(circle: CircleInfo): Member[] { return circle.members.filter((m) => m.id !== this.keys.id); }
  isOutdated(circle: CircleInfo): boolean { return this.outdated.has(circle.id); }
  numberWith(member: Member): string { return checkNumber({ id: this.keys.id, box: this.keys.box.publicKey }, member); }

  /** Loads what this device knows. Works without the network. */
  async open(): Promise<void> {
    const saved = await this.platform.load(`circles/${this.keys.id}`);
    if (!saved) return;
    const { c, n } = JSON.parse(saved);
    this.list = JSON.parse(xchachaDecryptText(fromBase64(c), this.keys.local, fromBase64(n)), (k, v) => (k === "key" || k === "box" ? fromBase64(v) : v));
    // The app may have been closed before the last "stopped" went out.
    this.dirty = this.list.some((c) => c.stopped);
  }

  // ---- Members -------------------------------------------------------------

  async create(name: string, myName: string): Promise<Circle> {
    const circle: Circle = {
      id: bytesToHex(randomBytes(16)), rev: 1, name: cleanName(name, "the circle"), key: randomBytes(32),
      members: [{ id: this.keys.id, box: this.keys.box.publicKey, name: cleanName(myName, "yourself") }],
    };
    this.hasRoom();
    this.list.push(circle);
    await this.save();
    return circle;
  }

  invitation(id: string): string { return writeInvitation(this.keys, this.find(id)); }

  async addMember(id: string, name: string, codeText: string): Promise<Member> {
    const circle = this.find(id);
    const code = decodeCode(codeText);
    if (code.id === this.keys.id) throw new Error("That is your own code. Paste the code the other person sent you.");
    if (circle.members.some((m) => m.id === code.id)) throw new Error("This person is already in the circle.");
    if (circle.members.length >= MAX_MEMBERS) throw new Error(`A circle can have up to ${MAX_MEMBERS} people.`);
    const member = { ...code, name: cleanName(name, "this person") };
    circle.members.push(member);
    circle.rev++;
    await this.save();
    return member;
  }

  /** Gives the circle a new key, so the removed person cannot open anything sent with it. */
  async removeMember(id: string, memberId: string): Promise<void> {
    const circle = this.find(id);
    circle.members = circle.members.filter((m, i) => i === 0 || m.id !== memberId);
    circle.rev++;
    circle.key = randomBytes(32);
    this.forget(circle);
    await this.save();
    // Replaces my last position, which was still locked with the old key.
    this.dirty = true;
    await this.send().catch((e) => console.warn("Will try again", e));
  }

  async join(pasted: string): Promise<{ circle: Circle; isNew: boolean }> {
    const info = readInvitation(this.keys, pasted);
    const known = this.list.find((c) => c.id === info.id);
    if (!known) {
      this.hasRoom();
      this.list.push(info);
      await this.save();
      return { circle: info, isNew: true };
    }
    if (known.members[0].id !== info.members[0].id) throw new Error("This invitation is not from the organiser of that circle.");
    if (info.rev < known.rev) throw new Error("This invitation is older than the one you have.");
    Object.assign(known, info);
    this.outdated.delete(known.id);
    this.forget(known);
    this.dirty ||= !!known.share;
    await this.save();
    return { circle: known, isNew: false };
  }

  async leave(id: string): Promise<void> {
    if (this.find(id).share) await this.stop(id);
    this.list = this.list.filter((c) => c.id !== id);
    await this.save();
  }

  private hasRoom() {
    if (this.list.length >= MAX_CIRCLES) throw new Error(`You can be in up to ${MAX_CIRCLES} circles.`);
  }
  private forget(circle: CircleInfo) {
    const members = new Set(circle.members.map((m) => `${circle.id}/${m.id}`));
    for (const key of this.seen.keys()) if (key.startsWith(circle.id) && !members.has(key)) this.seen.delete(key);
  }

  // ---- Sharing my position -------------------------------------------------

  setFix(fix: Fix): void { if (!this.fix || fix.at >= this.fix.at) this.fix = fix; }

  /** Resolves only after the network accepted the first position. */
  async start(id: string, minutes: number, approximately: boolean): Promise<void> {
    const circle = this.find(id);
    if (circle.members.length < 2) throw new Error("Add someone first, so there is a person to share with.");
    if (!this.fix) throw new Error("Your location is not known yet.");
    if (!circle.share && this.sharing.length >= SLOTS) throw new Error(`You can share with up to ${SLOTS} circles at once. Stop one first.`);
    const before = circle.share;
    circle.share = { until: this.now() + minutes * 60_000, approximate: approximately };
    try {
      await this.send();
    } catch (e) {
      // It may have gone out after all, so treat it like a stop: the next attempt withdraws it.
      circle.share = before;
      if (!before) { circle.stopped = this.now(); this.dirty = true; }
      throw e;
    }
    await this.save().catch((e) => console.warn("Could not remember this share on the device", e));
  }

  /** Stops at once on this device. Rejects when the others could not be told yet; `send` tries again. */
  async stop(id: string): Promise<void> {
    const circle = this.find(id);
    if (!circle.share) return;
    delete circle.share;
    circle.stopped = this.now();
    this.dirty = true;
    await this.save().catch((e) => console.warn("Could not save", e));
    await this.send();
  }

  /** Publishes my position to every circle I share with. A new beacon replaces the previous one. */
  send(): Promise<void> {
    const run = async () => {
      const now = Math.max(this.now(), this.lastSent + 1);
      let changed = false;
      for (const c of this.list) {
        if (c.share && c.share.until <= now) { delete c.share; c.stopped = now; this.dirty = changed = true; }
        if (c.stopped && now - c.stopped > KEEP_MS) { delete c.stopped; changed = true; }
        if (c.share && c.stopped) { delete c.stopped; changed = true; }
      }
      if (changed) await this.save().catch((e) => console.warn("Could not save", e));
      const live = this.fix ? this.list.filter((c) => c.share) : [];
      if (!live.length && !this.dirty) return;
      const over = this.list.filter((c) => c.stopped).sort((a, b) => b.stopped! - a.stopped!).slice(0, SLOTS - live.length);
      const beacon = sealBeacon(this.keys, [
        ...live.map((circle) => {
          const share = circle.share!;
          const fix = share.approximate ? approximate(this.fix!) : this.fix!;
          return { circle, report: { rev: circle.rev, sentAt: now, here: { fix, ...share } } };
        }),
        ...over.map((circle) => ({ circle, report: { rev: circle.rev, sentAt: now, here: null } })),
      ]);
      const state = this.stateKey();
      await this.platform.publish(beacon);
      this.lastSent = now;
      // Something may have changed while this one was on its way.
      if (state === this.stateKey()) this.dirty = false;
    };
    return (this.sending = this.sending.then(run, run));
  }
  private stateKey() { return this.list.map((c) => `${c.id}${c.rev}${!!c.share}${c.stopped}`).join(); }

  // ---- Seeing others -------------------------------------------------------

  /** Topic to listener: where beacons of the others may appear, today and around midnight. */
  topics(): Map<string, { circle: Circle; member: string }> {
    const topics = new Map<string, { circle: Circle; member: string }>();
    const now = this.now();
    const days = new Set([dayOf(now - KEEP_MS), dayOf(now), dayOf(now + CLOCK_SLACK)]);
    for (const circle of this.list) for (const { id } of this.others(circle)) for (const day of days) {
      topics.set(topicFor(circle, id, day), { circle, member: id });
    }
    return topics;
  }

  /** Takes in a note from the network. Returns whether it told us anything new. */
  receive(topics: ReturnType<Circles["topics"]>, note: Note): boolean {
    let news = false;
    note.topics.forEach((topic, slot) => {
      const from = topics.get(topic);
      if (!from) return;
      const report = openSlot(from.circle, from.member, note.data, slot);
      const key = `${from.circle.id}/${from.member}`;
      // Anyone can publish an old beacon again, so only a newer one counts.
      if (!report || report.sentAt <= (this.seen.get(key)?.sentAt ?? 0)) return;
      this.seen.set(key, report);
      if (report.rev > from.circle.rev) this.outdated.add(from.circle.id);
      news = true;
    });
    return news;
  }

  where(circle: CircleInfo, member: string): Where {
    const report = this.seen.get(`${circle.id}/${member}`);
    const now = this.now();
    if (!report?.here) return { kind: "off" };
    if (report.sentAt > now + CLOCK_SLACK) return { kind: "clock" };
    if (report.here.until <= now || report.sentAt < now - KEEP_MS) return { kind: "off" };
    return { kind: "here", ...report.here };
  }

  private save(): Promise<void> {
    const write = async () => {
      const text = JSON.stringify(this.list, (_, v) => (v instanceof Uint8Array ? toBase64(v) : v));
      const { ciphertext, nonce } = xchachaEncryptText(text, this.keys.local);
      await this.platform.save(`circles/${this.keys.id}`, JSON.stringify({ c: toBase64(ciphertext), n: toBase64(nonce) }));
    };
    return (this.saving = this.saving.then(write, write));
  }
}
