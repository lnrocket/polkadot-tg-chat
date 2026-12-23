import "@fontsource-variable/onest";
import "@fontsource-variable/unbounded";
import { Circle, type Person } from "./core/circle.ts";
import { MAX_NOTE_BYTES, MAX_PEOPLE, noteBytes } from "./core/message.ts";
import { ago, isRecent } from "./core/time.ts";
import { busy, copyText, h, icon, sheet, toast } from "./dom.ts";
import { pickPlatform } from "./platform/index.ts";
import type { Platform } from "./platform/types.ts";

const POLL_MS = 20_000;
const app = document.getElementById("app")!;
const moment = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const names = new Intl.ListFormat("en-GB");

let platform: Platform;
let circle: Circle;
let unanswered = new Set<string>();
let checkedOnce = false;

const brand = () => h("div", { class: "brand" }, h("span", { class: "dot" }, icon("check")), "I'm safe");
const demoNote = () => platform.kind === "demo" && h("p", { class: "strip" }, "Demo: everything stays in this browser. Open it inside Polkadot to reach real people.");
const testNote = () => h("p", { class: "strip warn" }, "Test version. Do not rely on it in danger. In an emergency, call the emergency services.");

// ---- Signed out ------------------------------------------------------------

function renderWelcome(): void {
  const button = h("button", {
    class: "primary big",
    onclick: () => busy(button, "Check your Polkadot app…", async () => {
      circle = new Circle(platform, await platform.signIn());
      await circle.open();
      enter();
    }),
  }, "Sign in with Polkadot");
  app.replaceChildren(h("main", { class: "welcome" },
    brand(),
    h("h1", {}, "One tap tells your people you're okay."),
    h("ul", { class: "points" },
      h("li", {}, h("b", {}, "Only the people you choose"), " can open your check-in."),
      h("li", {}, h("b", {}, "No location."), " The app never asks where you are."),
      h("li", {}, h("b", {}, "No phone number."), " You sign in with the Polkadot app.")),
    button,
    h("p", { class: "muted" }, "Not signed in to Polkadot yet? Tap the thin bar at the very top of the page, choose Sign in, and scan the code with the Polkadot app."),
    demoNote(), testNote()));
}

// ---- Main screen -----------------------------------------------------------

// These stay on the page while the rest is redrawn, so typing and sending are never interrupted.
const status = h("div", { class: "status", role: "status" });
const people = h("section", { class: "people", "aria-labelledby": "people-title" });

function enter(): void {
  app.replaceChildren(
    h("header", { class: "top" }, brand(), h("span", { class: "who" }, circle.name)),
    h("main", { class: "main" }, demoNote(), testNote(), checkInCard(), people));
  render();
  void refresh();
  setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, POLL_MS);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") void refresh(); });
}

let refreshing = false;
async function refresh(): Promise<void> {
  if (refreshing) return;
  refreshing = true;
  try {
    unanswered = await circle.refresh();
    checkedOnce = true;
  } catch (e) {
    console.warn("Refresh failed", e);
  } finally {
    refreshing = false;
    render();
  }
}

let problem = "";

function checkInCard(): HTMLElement {
  const note = h("input", { id: "note", type: "text", autocomplete: "off", placeholder: "Phone is low, will write tonight", oninput: () => {
    const over = noteBytes(note.value.trim()) > MAX_NOTE_BYTES;
    hint.textContent = over ? "Too long. Make it a little shorter." : "Leave out where you are.";
    hint.classList.toggle("error", over);
  } });
  const hint = h("p", { class: "muted", id: "note-hint" }, "Leave out where you are.");
  note.setAttribute("aria-describedby", "note-hint");
  const label = h("span", {}, "I'm safe");
  const button = h("button", { class: "safe", onclick: async () => {
    if (button.classList.contains("sending")) return;
    if (!circle.people.length) return addPerson();
    if (!circle.people.some((p) => p.sees)) return toast("Not sent: nobody on your list can open your check-ins. Tap a name to change that.", "error");
    problem = "";
    button.classList.remove("sent");
    button.classList.add("sending");
    button.setAttribute("aria-busy", "true");
    label.textContent = "Sending…";
    render();
    try {
      await circle.checkIn(note.value);
      note.value = "";
      button.classList.add("sent");
      setTimeout(() => button.classList.remove("sent"), 2500);
    } catch (e) {
      console.error(e);
      problem = e instanceof Error ? e.message : String(e);
    } finally {
      button.classList.remove("sending");
      button.removeAttribute("aria-busy");
      label.textContent = "I'm safe";
      render();
    }
  } }, icon("check"), label);
  return h("section", { class: "card" }, button, status,
    h("div", { class: "note" }, h("label", { for: "note" }, "Add a few words (optional)"), note, hint));
}

const labelOf = (id: string) => circle.people.find((p) => p.id === id)?.label;

function renderStatus(): void {
  const { mine } = circle;
  const lines: Node[] = [];
  if (problem) {
    lines.push(h("p", { class: "error" }, h("b", {}, "Not confirmed. "), `${problem} Tap the button to try again.`));
  }
  if (!circle.people.length) {
    lines.push(h("p", {}, "Add the first person who should know you're okay."));
  } else if (!mine) {
    lines.push(h("p", { class: "muted" }, "You have not checked in yet."));
  } else {
    const to = (mine.sent?.to ?? []).map(labelOf).filter((l): l is string => !!l);
    lines.push(h("p", {}, h("b", {}, `Last sent ${ago(mine.at, Date.now()) ?? "recently"}`), ` · ${moment.format(mine.at)}`));
    if (mine.sent?.note) lines.push(h("p", {}, `“${mine.sent.note}”`));
    if (!mine.sent) lines.push(h("p", { class: "muted" }, "Sent from another device."));
    else if (to.length) {
      lines.push(h("p", { class: "muted" }, mine.sent.until > Date.now()
        ? `${names.format(to)} can open it until ${moment.format(mine.sent.until)}.`
        : "The network no longer has it. Check in again."));
    }
  }
  // Redrawing the same text would make screen readers repeat it every time.
  const next = h("div", {}, ...lines);
  if (next.innerHTML !== status.innerHTML) status.replaceChildren(...lines);
}

function personRow(p: Person): HTMLElement {
  const now = Date.now();
  let line: string, detail: string;
  if (p.last) {
    const when = ago(p.last.at, now);
    line = when ? `Safe ${when}` : "Safe, time unclear";
    detail = p.last.note ? `“${p.last.note}”` : when ? moment.format(p.last.at) : "One of your clocks is wrong";
  } else {
    line = checkedOnce ? "No check-in for you yet" : "Looking…";
    detail = "They may still have to add your code";
  }
  return h("button", { class: `person${p.last && isRecent(p.last.at, now) ? " recent" : ""}`, id: `p-${p.id}`, onclick: () => openPerson(p.id) },
    h("span", { class: "badge", "aria-hidden": "true" }, [...p.label][0].toUpperCase()),
    h("span", { class: "person-text" }, h("b", {}, p.label), h("span", { class: "line" }, line), h("span", { class: "muted" }, detail)));
}

function render(): void {
  renderStatus();
  const focused = document.activeElement?.id;
  const list = [...circle.people].sort((a, b) => (b.last?.at ?? 0) - (a.last?.at ?? 0));
  const add = h("button", { class: "primary", id: "add", onclick: addPerson }, icon("plus"), "Add person");
  const code = h("button", { class: "secondary", id: "code", onclick: showCode }, icon("copy"), "My code");
  people.replaceChildren(
    h("h2", { id: "people-title" }, "Your people"),
    ...(unanswered.size ? [h("p", { class: "strip warn" }, "The network did not answer for everyone. You may be looking at older check-ins.")] : []),
    ...(list.length
      ? [h("div", { class: "list" }, ...list.map(personRow))]
      : [h("p", {}, "You each send the other a code, once. After that you see each other's check-ins here.")]),
    h("div", { class: "actions" }, ...(list.length < MAX_PEOPLE ? [add] : []), code),
    h("p", { class: "muted" }, "An old check-in does not mean something is wrong. Phones run out of power and networks go down. This app cannot send alerts yet, so open it to look."));
  if (focused && people.querySelector(`#${CSS.escape(focused)}`)) document.getElementById(focused)?.focus();
}

// ---- Sheets ----------------------------------------------------------------

function showCode(): void {
  const { body } = sheet("My code");
  const text = `Open the "I'm safe" app${platform.kind === "host" ? " in Polkadot" : ""}, choose Add person and paste this:\n\n${circle.code}`;
  const field = h("textarea", { readonly: true, rows: "6", class: "code", "aria-label": "Your invitation" }, text);
  body.append(
    h("p", {}, "Send this to the person in a private chat, and ask them to send you theirs."),
    field, h("button", { class: "primary big", onclick: () => copyText(text, field) }, icon("copy"), "Copy invitation"),
    h("p", { class: "muted" }, "The code never opens your check-ins. Someone who has it could see at what times you check in, so do not post it in public."));
}

function addPerson(): void {
  const { body, close } = sheet("Add person");
  const label = h("input", { id: "p-name", type: "text", maxlength: "40", autocomplete: "off", required: true });
  const code = h("textarea", { id: "p-code", rows: "4", class: "code", placeholder: "safe1-…", required: true });
  const save = h("button", { class: "primary big", type: "submit" }, "Add person");
  const mine = h("button", { class: "secondary big", type: "button", onclick: () => { close(); showCode(); } }, icon("copy"), "Send them my code first");
  body.append(h("form", { onsubmit: (e: Event) => {
    e.preventDefault();
    void busy(save, "Adding…", async () => {
      const person = await circle.addPerson(label.value, code.value);
      close();
      render();
      openPerson(person.id, true);
      void refresh();
    });
  } },
    h("label", { for: "p-name" }, "Name"), label,
    h("label", { for: "p-code" }, "Their code"), code, save, mine));
}

function openPerson(id: string, isNew = false): void {
  const person = circle.people.find((p) => p.id === id);
  if (!person) return;
  const { body, close } = sheet(person.label);
  if (isNew) body.append(h("p", {}, `${person.label} is added and can open your next check-in, once they have added your code too.`));
  if (person.last) {
    body.append(h("p", {}, h("b", {}, "Last check-in: "), moment.format(person.last.at), person.last.note ? ` · “${person.last.note}”` : ""));
  }
  const sees = h("input", { type: "checkbox", checked: person.sees, onchange: async () => {
    try {
      await circle.setSees(id, sees.checked);
      toast(sees.checked ? `${person.label} can open your next check-in.` : `${person.label} gets no new check-ins. The last one stays readable.`);
    } catch (e) {
      console.error(e);
      sees.checked = !sees.checked;
      toast("Could not save that. Try again.", "error");
    }
  } });
  const remove = h("button", { class: "danger" }, "Remove person");
  remove.addEventListener("click", () => {
    if (remove.dataset.sure) return void busy(remove, "Removing…", async () => {
      await circle.removePerson(id);
      render(); close(); toast(`${person.label} is removed and gets no new check-ins.`);
    });
    remove.dataset.sure = "1";
    remove.textContent = "Tap again to remove";
  });
  body.append(
    h("label", { class: "toggle" }, sees, h("span", {}, "Can open my check-ins")),
    h("div", { class: "check" }, h("span", { class: "muted" }, "Check number"), h("strong", {}, circle.numberWith(person))),
    h("p", { class: "muted" }, "Call each other and compare. If you both see the same number, nobody swapped the codes on the way."),
    h("div", { class: "actions" },
      h("button", { class: "secondary", onclick: () => { close(); showCode(); } }, icon("copy"), "Send them my code"), remove));
}

(async () => {
  platform = await pickPlatform();
  renderWelcome();
})();
