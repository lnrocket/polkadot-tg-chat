import { xchachaDecryptText, xchachaEncryptText } from "@parity/product-sdk-crypto";
import type { Platform } from "../platform/types.ts";
import { checkNumber, decodeCode, encodeCode, fromBase64, keysFromSecret, toBase64, type Keys, type PersonCode } from "./keys.ts";
import { MAX_PEOPLE, openCheckIn, sealCheckIn, verifiedTime, type CheckIn } from "./message.ts";

export interface Person {
  id: string;
  box: string;
  label: string;
  /** Whether this person can open my check-ins. */
  sees: boolean;
  /** Newest check-in from them that this device has opened. Kept after the network drops it. */
  last?: CheckIn;
}

export interface Mine {
  at: number;
  /** Unknown when it was sent from another device. */
  sent?: { note: string; to: string[]; until: number };
}

interface Saved { people: Person[]; mine: Mine | null }

const topicOf = (id: string) => `check-in/${id}`;
const codeOf = (p: Person): PersonCode => ({ id: p.id, box: fromBase64(p.box) });

/** The people around one account: who gets its check-ins, and what they last sent. */
export class Circle {
  readonly keys: Keys;
  readonly name: string;
  private readonly platform: Platform;
  private readonly now: () => number;
  private state: Saved = { people: [], mine: null };
  private saving: Promise<void> = Promise.resolve();

  constructor(platform: Platform, account: { name: string; secret: Uint8Array }, now: () => number = Date.now) {
    this.platform = platform;
    this.name = account.name;
    this.keys = keysFromSecret(account.secret);
    this.now = now;
  }

  get code(): string { return encodeCode(this.me); }
  get people(): readonly Person[] { return this.state.people; }
  get mine(): Mine | null { return this.state.mine; }
  private get me(): PersonCode { return { id: this.keys.id, box: this.keys.box.publicKey }; }

  numberWith(person: Person): string { return checkNumber(this.me, codeOf(person)); }

  /** Loads what this device knows. Works without the network. */
  async open(): Promise<void> {
    const saved = await this.platform.load(`circle/${this.keys.id}`);
    if (!saved) return;
    const { c, n } = JSON.parse(saved);
    this.state = JSON.parse(xchachaDecryptText(fromBase64(c), this.keys.local, fromBase64(n)));
  }

  async addPerson(label: string, codeText: string): Promise<Person> {
    const code = decodeCode(codeText);
    const name = label.trim();
    if (!name) throw new Error("Give this person a name.");
    if (code.id === this.keys.id) throw new Error("That is your own code. Paste the code the other person sent you.");
    if (this.state.people.some((p) => p.id === code.id)) throw new Error("You already added this person.");
    if (this.state.people.length >= MAX_PEOPLE) throw new Error(`You can add up to ${MAX_PEOPLE} people.`);
    const person: Person = { id: code.id, box: toBase64(code.box), label: name, sees: true };
    this.state.people.push(person);
    await this.save();
    return person;
  }

  /** Counts from the next check-in on. The latest one was already sent and stays readable for them. */
  async setSees(id: string, sees: boolean): Promise<void> {
    const person = this.state.people.find((p) => p.id === id);
    if (!person) return;
    person.sees = sees;
    await this.save();
  }

  async removePerson(id: string): Promise<void> {
    this.state.people = this.state.people.filter((p) => p.id !== id);
    await this.save();
  }

  /** Resolves only after the network accepted the check-in. */
  async checkIn(note = ""): Promise<Mine> {
    const to = this.state.people.filter((p) => p.sees);
    if (!to.length) throw new Error("Add someone first, so there is a person to tell.");
    const at = Math.max(this.now(), (this.state.mine?.at ?? 0) + 1);
    const text = note.trim();
    const until = await this.platform.publish(topicOf(this.keys.id), sealCheckIn(this.keys, { at, note: text }, to.map(codeOf)));
    const mine: Mine = { at, sent: { note: text, to: to.map((p) => p.id), until } };
    this.state.mine = mine;
    // It has been sent, so trouble with this device's storage must not look like a failed check-in.
    await this.save().catch((e) => console.warn("Could not remember the check-in on this device", e));
    return mine;
  }

  /** Looks for new check-ins. Returns the ids of the people the network gave no answer about. */
  async refresh(): Promise<Set<string>> {
    const unanswered = new Set<string>();
    let changed = false;
    const ask = async (id: string, use: (notes: Uint8Array[]) => void) => {
      try {
        use(await this.platform.read(topicOf(id)));
      } catch (e) {
        console.warn("No answer", e);
        unanswered.add(id);
      }
    };
    await Promise.all([
      ask(this.keys.id, (notes) => {
        for (const bytes of notes) {
          const at = verifiedTime(this.keys.id, bytes);
          if (at !== null && at > (this.state.mine?.at ?? 0)) { this.state.mine = { at }; changed = true; }
        }
      }),
      ...this.state.people.map((person) => ask(person.id, (notes) => {
        for (const bytes of notes) {
          const found = openCheckIn(this.keys, codeOf(person), bytes);
          // Anyone can publish an old signed check-in again, so only a newer one counts.
          if (found && found.at > (person.last?.at ?? 0)) { person.last = found; changed = true; }
        }
      })),
    ]);
    if (changed) await this.save();
    return unanswered;
  }

  private save(): Promise<void> {
    const write = async () => {
      const { ciphertext, nonce } = xchachaEncryptText(JSON.stringify(this.state), this.keys.local);
      await this.platform.save(`circle/${this.keys.id}`, JSON.stringify({ c: toBase64(ciphertext), n: toBase64(nonce) }));
    };
    return (this.saving = this.saving.then(write, write));
  }
}
