import "@fontsource-variable/bricolage-grotesque";
import { Circles, type Circle, type Where } from "./core/circles.ts";
import { direction, distance, metres, type Fix } from "./core/geo.ts";
import { MAX_MEMBERS, type Member } from "./core/invitation.ts";
import { busy, copyText, h, icon, sheet, toast } from "./dom.ts";
import type { PeopleMap, Pin } from "./map.ts";
import { pickPlatform } from "./platform/index.ts";
import type { Platform } from "./platform/types.ts";
import { ago, isOld, timeOf } from "./time.ts";

/** Always the same pace, so the moments of sending do not tell whether somebody is moving. */
const SEND_MS = 30_000;
/** Listening can silently break on a phone that slept, so start it afresh now and then. */
const LISTEN_MS = 60_000;
const COLOURS = ["#c2255c", "#1864ab", "#2b7a3d", "#b3470b", "#7b2fbe", "#0b7285", "#8a5a00", "#a61e4d"];
const DURATIONS: [minutes: number, label: string][] = [[15, "15 minutes"], [60, "1 hour"], [480, "8 hours"]];

const app = document.getElementById("app")!;
let platform: Platform;
let circles: Circles;
let map: PeopleMap | null = null;
let answers: boolean | null = null;
let sendProblem = "";
let locationProblem = "";

const brand = () => h("div", { class: "brand" }, h("span", { class: "mark", "aria-hidden": "true" }), "Whereabouts");
const demoNote = () => platform.kind === "demo" && h("p", { class: "strip" }, "Demo with made-up people and places. Nothing leaves this browser. Open it inside Polkadot to share for real.");
const colourOf = (id: string) => COLOURS[parseInt(id.slice(0, 4), 16) % COLOURS.length];

// ---- Signed out ------------------------------------------------------------

function renderWelcome(examples: boolean): void {
  const button = h("button", {
    class: "primary big",
    onclick: () => busy(button, platform.kind === "host" ? "Check your Polkadot app…" : "Opening…", async () => {
      circles = new Circles(platform, await platform.signIn());
      await circles.open();
      if (examples) await (await import("./platform/demo.ts")).addExamplePeople(circles);
      await enter();
    }),
  }, platform.kind === "host" ? "Sign in with Polkadot" : "Open the demo");
  app.replaceChildren(h("main", { class: "welcome" },
    brand(),
    h("h1", {}, "Let your people see where you are. Nobody else."),
    h("ul", { class: "points" },
      h("li", {}, h("b", {}, "Circles you choose."), " One for family, one for friends. Only invited people can open your location."),
      h("li", {}, h("b", {}, "It always ends."), " You pick 15 minutes, 1 hour or 8 hours, and can stop at any time."),
      h("li", {}, h("b", {}, "Exact or roughly."), " Close family can see the street while friends only see the area.")),
    button,
    platform.kind === "host" && h("p", { class: "muted" }, "Not signed in to Polkadot yet? Tap the thin bar at the very top of the page, choose Sign in, and scan the code with the Polkadot app."),
    demoNote(),
    h("p", { class: "muted" }, "Test version. Do not rely on it in an emergency.")));
}

// ---- Main screen -----------------------------------------------------------

const live = h("div", { class: "live", role: "status" });
const notices = h("div", { class: "notices" });
const list = h("div", { class: "circles" });
const canvas = h("div", { class: "canvas" });
const mapNote = h("p", { class: "map-note" });

async function enter(): Promise<void> {
  const streets = h("button", { class: "round", "aria-label": "Show streets", title: "Show streets", onclick: () => toggleStreets(streets) }, icon("streets"));
  const everyone = h("button", { class: "round", "aria-label": "Show everyone", title: "Show everyone", onclick: () => map?.frame() }, icon("frame"));
  app.replaceChildren(h("div", { class: "screen" },
    h("section", { class: "map", "aria-label": "Map" }, canvas, mapNote, h("div", { class: "map-tools" }, streets, everyone)),
    h("main", { class: "panel" }, h("header", { class: "top" }, brand(), h("span", { class: "muted" }, circles.name)),
      live, notices, list,
      h("div", { class: "actions" },
        h("button", { class: "secondary", id: "new", onclick: newCircle }, icon("plus"), "New circle"),
        h("button", { class: "secondary", id: "join", onclick: joinCircle }, icon("people"), "Join a circle"),
        h("button", { class: "secondary", id: "code", onclick: showCode }, icon("copy"), "My code")),
      demoNote())));
  render();
  try {
    const { PeopleMap } = await import("./map.ts");
    map = new PeopleMap(canvas, (id) => focusRow(id), () => {
      streets.classList.remove("on");
      toast("The street map did not load. You still see everyone without it.", "error");
    });
  } catch (e) {
    // No WebGL, for example. The list still says how far away everyone is.
    console.warn("No map", e);
    canvas.closest(".map")!.classList.add("none");
  }
  render();
  listen();
  keepSharing();
  setInterval(listen, LISTEN_MS);
  setInterval(render, 10_000);
  setInterval(() => void send(), SEND_MS);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    listen(); keepSharing(); void send();
  });
}

let endListening = () => {};
function listen(): void {
  if (document.visibilityState !== "visible") return;
  const topics = circles.topics();
  const before = endListening;
  if (!topics.size) { before(); endListening = () => {}; answers = true; return; }
  let soon = 0;
  endListening = platform.watch([...topics.keys()], (note) => {
    if (circles.receive(topics, note)) { clearTimeout(soon); soon = window.setTimeout(render, 50); }
  }, (ok) => { if (answers !== ok) { answers = ok; render(); } });
  before();
}

// ---- Sharing my position ---------------------------------------------------

let endLocating: (() => void) | null = null;
let screenLock: WakeLockSentinel | null = null;
const waiting = new Set<{ done: () => void; failed: (e: Error) => void }>();

function startLocating(): void {
  endLocating ??= platform.locate((fix: Fix) => {
    circles.setFix(fix);
    locationProblem = "";
    for (const w of waiting) w.done();
    waiting.clear();
    render();
  }, (message) => {
    locationProblem = message;
    for (const w of waiting) w.failed(new Error(message));
    waiting.clear();
    if (!circles.sharing.length) stopLocating();
    render();
  });
}
function stopLocating(): void { endLocating?.(); endLocating = null; }

/** The location and the screen are used only while sharing. */
function keepSharing(): void {
  if (circles.sharing.length) {
    startLocating();
    if (!screenLock && document.visibilityState === "visible") {
      navigator.wakeLock?.request("screen").then((lock) => {
        screenLock = lock;
        lock.addEventListener("release", () => { screenLock = null; });
        if (!circles.sharing.length) void lock.release();
      }, (e) => console.warn("The screen may turn off", e));
    }
  } else {
    stopLocating();
    void screenLock?.release();
  }
}

async function send(): Promise<void> {
  if (!circles.busy) return;
  try {
    await circles.send();
    sendProblem = "";
  } catch (e) {
    console.warn("Sending failed", e);
    sendProblem = e instanceof Error ? e.message : String(e);
  }
  keepSharing();
  render();
}

async function share(circle: Circle, minutes: number, approximately: boolean): Promise<void> {
  // A position from before is not good enough: the user may have withdrawn the permission since.
  const fresh = endLocating && circles.myFix && !isOld(circles.myFix.at, Date.now()) ? null
    : new Promise<void>((done, failed) => waiting.add({ done, failed }));
  startLocating();
  try {
    await fresh;
    await circles.start(circle.id, minutes, approximately);
    sendProblem = "";
  } finally {
    keepSharing();
    render();
  }
}

async function stop(circle: Circle): Promise<void> {
  const last = Math.min(circle.share?.until ?? 0, Date.now() + 3_600_000);
  const stopping = circles.stop(circle.id);
  keepSharing();
  render();
  try {
    await stopping;
    sendProblem = "";
    toast(`${circle.name} no longer sees you.`);
  } catch (e) {
    console.warn(e);
    toast(`You stopped, but ${circle.name} could not be told yet. They may see your last position until ${timeOf(last)}. Keep the app open and it tries again.`, "error");
  }
  render();
}

// ---- Drawing ---------------------------------------------------------------

/** Replaces the content only if it changed, so focus and screen readers are left alone. */
function put(target: HTMLElement, key: string, make: () => (Node | string)[]): void {
  if (target.dataset.key === key) return;
  target.dataset.key = key;
  const focused = document.activeElement?.id;
  target.replaceChildren(...make());
  if (focused && target.querySelector(`#${CSS.escape(focused)}`)) document.getElementById(focused)!.focus();
}

function describe(where: Where): string {
  const now = Date.now();
  if (where.kind === "off") return "Not sharing";
  if (where.kind === "clock") return "The clock on their phone is wrong";
  const me = circles.myFix;
  const far = me ? distance(me, where.fix) : 0;
  const place = !me ? "On the map" : far <= Math.max(50, where.fix.accuracy) ? "Close to you" : `${where.approximate ? "About " : ""}${metres(far)} ${direction(me, where.fix)}`;
  return `${place} · ${ago(where.fix.at, now)}`;
}

function render(): void {
  const now = Date.now();
  const sharing = circles.sharing;
  live.classList.toggle("on", sharing.length > 0);
  put(live, JSON.stringify([sharing.map((c) => [c.id, c.name, c.share]), !circles.myFix, !!locationProblem]), () => sharing.length
    ? [h("b", {}, "You are sharing your location"), ...sharing.map((c) => h("div", { class: "live-row" },
        h("span", {}, `${c.name} · ${c.share!.approximate ? "roughly" : "exact"} · until ${timeOf(c.share!.until)}`),
        h("button", { class: "stop", id: `stop-${c.id}`, "aria-label": `Stop sharing with ${c.name}`, onclick: () => void stop(c) }, "Stop"))),
      h("p", {}, "Keep this page open. When you close it or lock your phone, updates pause.")]
    : [h("b", {}, "Nobody can see you"), h("p", { class: "muted" }, "You are not sharing your location.")]);

  const warnings = [
    sharing.length && locationProblem && `${locationProblem} The others keep seeing your last position.`,
    sendProblem && `Your last update did not go out. Trying again. ${sendProblem}`,
    answers === false && "Polkadot is not answering right now. Positions may be out of date.",
  ].filter((w): w is string => !!w);
  put(notices, warnings.join("|"), () => warnings.map((w) => h("p", { class: "strip warn" }, w)));

  put(list, JSON.stringify(circles.all.map((c) => [c.id, c.rev, c.name, c.share, circles.isOutdated(c), circles.others(c).map((m) => [m.name, describe(circles.where(c, m.id))])])),
    () => circles.all.length ? circles.all.map(circleCard) : [h("section", { class: "circle" },
      h("h2", {}, "Start with one circle"),
      h("p", {}, "Make a circle for your family or friends and invite them. Or join one: send the organiser your code, and paste the invitation you get back."))]);

  const pins = new Map<string, Pin>();
  for (const circle of circles.all) for (const member of circles.others(circle)) {
    const where = circles.where(circle, member.id);
    if (where.kind !== "here") continue;
    const known = pins.get(member.id);
    // Somebody may share exactly with one circle and roughly with another: show the best one.
    if (known && known.accuracy <= where.fix.accuracy) continue;
    pins.set(member.id, { id: member.id, name: member.name, colour: colourOf(member.id), ...where.fix, old: isOld(where.fix.at, now), me: false });
  }
  const mine = circles.myFix;
  if (mine && endLocating) pins.set("me", { id: "me", name: "You", colour: "#2b1f5c", ...mine, old: isOld(mine.at, now), me: true });
  map?.setPins([...pins.values()]);
  mapNote.textContent = pins.size ? "" : "People appear here when they share their location.";
}

function circleCard(circle: Circle): HTMLElement {
  const others = circles.others(circle);
  const organiser = circles.isOrganiser(circle);
  return h("section", { class: "circle", "aria-label": circle.name },
    h("header", {}, h("h2", {}, circle.name),
      h("button", { class: "text", id: `open-${circle.id}`, "aria-label": `Manage ${circle.name}`, onclick: () => openCircle(circle.id) }, `${circle.members.length} ${circle.members.length === 1 ? "person" : "people"}`)),
    circles.isOutdated(circle) && h("p", { class: "strip warn" }, `The people in this circle have changed. Ask ${circle.members[0].name} for the new invitation and paste it under Join a circle.`),
    others.length > 0 && h("div", { class: "rows" }, ...others.map((m) => memberRow(circle, m))),
    !others.length && h("p", {}, "Nobody else is here yet. Ask somebody for their code, then add them."),
    h("div", { class: "actions" },
      others.length > 0 && !circle.share && h("button", { class: "primary", id: `share-${circle.id}`, onclick: () => shareWith(circle) }, icon("pin"), "Share my location"),
      circle.share && h("button", { class: "secondary", id: `change-${circle.id}`, onclick: () => shareWith(circle) }, "Change time or detail"),
      organiser && circle.members.length < MAX_MEMBERS && h("button", { class: others.length ? "secondary" : "primary", id: `add-${circle.id}`, onclick: () => addPerson(circle.id) }, icon("plus"), "Add person")));
}

function memberRow(circle: Circle, member: Member): HTMLElement {
  const where = circles.where(circle, member.id);
  const here = where.kind === "here";
  return h("button", { class: `row${here ? " here" : ""}`, id: `m-${circle.id}-${member.id}`, "data-member": member.id, disabled: !here, onclick: () => map?.focus(member.id) },
    h("span", { class: "badge", "aria-hidden": "true", style: `--c:${colourOf(member.id)}` }, [...member.name][0].toUpperCase()),
    h("span", {}, h("b", {}, member.name), h("span", { class: "muted" }, describe(where))));
}

function focusRow(id: string): void {
  map?.focus(id);
  const row = list.querySelector<HTMLElement>(`[data-member="${id}"]`);
  row?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  row?.focus({ preventScroll: true });
}

// ---- Sheets ----------------------------------------------------------------

function toggleStreets(button: HTMLButtonElement): void {
  if (button.classList.contains("on")) { map?.showStreets(false); button.classList.remove("on"); return; }
  const { body, close } = sheet("Show streets?");
  const yes = h("button", { class: "primary big", onclick: () => busy(yes, "Asking…", async () => {
    const { STREETS_DOMAIN } = await import("./map.ts");
    if (!await platform.allowDomain(STREETS_DOMAIN)) throw new Error("Polkadot did not allow the street map. You still see everyone without it.");
    map?.showStreets(true);
    button.classList.add("on");
    close();
  }) }, "Show streets");
  body.append(
    h("p", {}, "The street map comes from OpenFreeMap, a free map service. To send you the map, it learns which area you are looking at and your internet address."),
    h("p", {}, "It does not get names, circles or exact positions. Without streets, the app asks nobody."), yes);
}

function shareWith(circle: Circle): void {
  const { body, close } = sheet(`Share with ${circle.name}`);
  const option = (group: string, value: string, title: string, checked: boolean, detail?: string) =>
    h("label", { class: "option" }, h("input", { type: "radio", name: group, value, checked }), h("span", {}, h("b", {}, title), detail && h("span", { class: "muted" }, detail)));
  const go = h("button", { class: "primary big", type: "submit" }, icon("pin"), circle.share ? "Update" : "Start sharing");
  const form = h("form", { onsubmit: (e: Event) => {
    e.preventDefault();
    const chosen = new FormData(form);
    void busy(go, "Finding you and telling your circle…", async () => {
      await share(circle, Number(chosen.get("time")), chosen.get("detail") === "rough");
      close();
      toast(`${circle.name} can see you until ${timeOf(circle.share!.until)}.`);
    });
  } },
    h("fieldset", {}, h("legend", {}, "For how long"), ...DURATIONS.map(([m, label]) => option("time", String(m), label, m === 60))),
    h("fieldset", {}, h("legend", {}, "How precisely"),
      option("detail", "exact", "Exact", !circle.share?.approximate, "As good as your phone knows, often within 20 m"),
      option("detail", "rough", "Roughly", !!circle.share?.approximate, "Only an area of about 1 km")),
    h("p", { class: "muted" }, `Visible to ${new Intl.ListFormat("en-GB").format(circles.others(circle).map((m) => m.name))}.`), go);
  body.append(form);
}

function newCircle(): void {
  const { body, close } = sheet("New circle");
  const name = h("input", { id: "c-name", type: "text", maxlength: "30", autocomplete: "off", required: true, placeholder: "Family" });
  const mine = h("input", { id: "c-mine", type: "text", maxlength: "30", autocomplete: "off", required: true, value: circles.name });
  const save = h("button", { class: "primary big", type: "submit" }, "Make circle");
  body.append(h("form", { onsubmit: (e: Event) => {
    e.preventDefault();
    void busy(save, "Saving…", async () => {
      const circle = await circles.create(name.value, mine.value);
      close(); render(); addPerson(circle.id);
    });
  } },
    h("label", { for: "c-name" }, "Name of the circle"), name,
    h("label", { for: "c-mine" }, "Your name, as the others see it"), mine, save));
}

function addPerson(id: string): void {
  const { body, close } = sheet(`Add to ${circles.find(id).name}`);
  const name = h("input", { id: "p-name", type: "text", maxlength: "30", autocomplete: "off", required: true });
  const code = h("textarea", { id: "p-code", rows: "4", class: "code", placeholder: "me1-…", required: true });
  const save = h("button", { class: "primary big", type: "submit" }, "Add person");
  body.append(h("form", { onsubmit: (e: Event) => {
    e.preventDefault();
    void busy(save, "Adding…", async () => {
      const member = await circles.addMember(id, name.value, code.value);
      close(); render(); listen(); showInvitation(id, `${member.name} is added. Now send the invitation.`);
    });
  } },
    h("p", {}, "Ask them to open this app, tap My code and send it to you."),
    h("label", { for: "p-name" }, "Their name"), name,
    h("label", { for: "p-code" }, "Their code"), code, save));
}

function showInvitation(id: string, lead: string): void {
  const circle = circles.find(id);
  const { body } = sheet("Invitation");
  const text = `Join “${circle.name}” in the Whereabouts app${platform.kind === "host" ? " in Polkadot" : ""}: tap Join a circle and paste this whole message.\n\n${circles.invitation(id)}`;
  const field = h("textarea", { readonly: true, rows: "7", class: "code", "aria-label": "Invitation" }, text);
  body.append(h("p", {}, h("b", {}, lead)),
    h("p", {}, "Send this to everyone in the circle, for example in your group chat. New people join with it, and the others get the new list of people."),
    field, h("button", { class: "primary big", onclick: () => copyText(text, field) }, icon("copy"), "Copy invitation"),
    h("p", { class: "muted" }, "Only the people you added can open it. Anyone else who reads it learns just how many people are in the circle."));
}

function showCode(): void {
  const { body } = sheet("My code");
  const field = h("textarea", { readonly: true, rows: "4", class: "code", "aria-label": "My code" }, circles.code);
  body.append(
    h("p", {}, "Send this to the person who makes the circle. They add you and send back an invitation."),
    field, h("button", { class: "primary big", onclick: () => copyText(circles.code, field) }, icon("copy"), "Copy my code"),
    h("p", { class: "muted" }, "The code does not show anyone where you are."));
}

function joinCircle(): void {
  const { body, close } = sheet("Join a circle");
  const field = h("textarea", { id: "j-text", rows: "6", class: "code", placeholder: "join1-…", required: true });
  const save = h("button", { class: "primary big", type: "submit" }, "Join");
  body.append(h("form", { onsubmit: (e: Event) => {
    e.preventDefault();
    void busy(save, "Opening…", async () => {
      const { circle, isNew } = await circles.join(field.value);
      close(); render(); listen(); void send();
      toast(isNew ? `You are in ${circle.name}. Nobody sees you until you share.` : `${circle.name} is up to date.`);
    });
  } },
    h("label", { for: "j-text" }, "Paste the invitation"), field, save,
    h("button", { class: "secondary big", type: "button", onclick: () => { close(); showCode(); } }, icon("copy"), "No invitation yet? Send your code first")));
}

/** A button that needs a second tap, because the host blocks confirm(). */
function sureButton(label: string, sure: string, job: () => Promise<void>): HTMLButtonElement {
  const button = h("button", { class: "danger" }, label);
  button.addEventListener("click", () => {
    if (button.dataset.sure) return void busy(button, "One moment…", job);
    button.dataset.sure = "1";
    button.textContent = sure;
  });
  return button;
}

function openCircle(id: string): void {
  const circle = circles.find(id);
  const organiser = circles.isOrganiser(circle);
  const { body, close } = sheet(circle.name);
  body.append(h("div", { class: "members" }, ...circle.members.map((m, i) => {
    const me = m.id === circles.keys.id;
    return h("div", { class: "member" },
      h("div", {}, h("b", {}, me ? `${m.name} (you)` : m.name), i === 0 && h("span", { class: "muted" }, "Organiser"),
        !me && h("span", { class: "muted" }, "Check number ", h("strong", { class: "number" }, circles.numberWith(m)))),
      organiser && !me && sureButton("Remove", "Tap again", async () => {
        await circles.removeMember(id, m.id);
        close(); render(); listen();
        if (circles.others(circle).length) showInvitation(id, `${m.name} is removed. Send everyone the new invitation: until they paste it, ${m.name} can still see them when they share.`);
        else toast(`${m.name} is removed.`);
      }));
  })),
  h("p", { class: "muted" }, "Call each other and compare check numbers. The same number on both phones means nobody swapped a code on the way."),
  h("div", { class: "actions" },
    organiser && circles.others(circle).length > 0 && h("button", { class: "secondary", onclick: () => { close(); showInvitation(id, "The current invitation"); } }, icon("copy"), "Show invitation"),
    sureButton("Leave circle", organiser ? "Tap again: nobody can invite after this" : "Tap again to leave", async () => {
      await circles.leave(id);
      close(); keepSharing(); render(); listen(); toast(`You left ${circle.name}.`);
    })));
}

(async () => {
  const picked = await pickPlatform();
  platform = picked.platform;
  renderWelcome(picked.examples);
})();
