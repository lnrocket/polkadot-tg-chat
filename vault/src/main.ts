import "@fontsource-variable/bricolage-grotesque";
import "@fontsource-variable/figtree";
import type { Category, Contact, OwnFile, StoredFile } from "./core/format.ts";
import { checkWords } from "./core/keys.ts";
import { Vault, type SharedFrom } from "./core/vault.ts";
import { busy, copyText, h, icon, sheet, toast } from "./dom.ts";
import { pickPlatform } from "./platform/index.ts";
import { NoAnswerError, type Platform } from "./platform/types.ts";
import { preview, saveCopy } from "./preview.ts";

const CATEGORIES: Record<Category, string> = {
  id: "Passport & ID", insurance: "Insurance", will: "Will & legal", home: "House", health: "Health", other: "Other",
};
const POLL_MS = 20_000;
const app = document.getElementById("app")!;
const date = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });
const kb = (n: number) => (n < 1_000_000 ? `${Math.max(1, Math.round(n / 1000))} KB` : `${(n / 1_000_000).toFixed(1)} MB`);

let platform: Platform;
let vault: Vault;
let shared: SharedFrom[] = [];
let sharedLoaded = false;
type Tab = "mine" | "shared" | "people";
let tab: Tab = "mine";

const brand = () => h("div", { class: "brand" }, icon("lock"), h("span", {}, "Family vault"));
const demoNote = () => platform.kind === "demo" && h("p", { class: "strip" }, "Demo: everything stays in this browser. Open it inside Polkadot to use the real vault.");
const testNote = () => h("p", { class: "strip warn" }, "Test network. Please use sample documents, not your real passport.");

// ---- Signed out ------------------------------------------------------------

function renderWelcome(): void {
  const button = h("button", {
    class: "primary big",
    onclick: () => busy(button, "Check your Polkadot app…", async () => {
      vault = new Vault(platform, await platform.signIn());
      button.replaceChildren("Opening…");
      try {
        if (await vault.open()) enter(); else renderNoVault(true);
      } catch (e) {
        if (!(e instanceof NoAnswerError)) throw e;
        renderNoVault(false);
      }
    }),
  }, "Sign in with Polkadot");
  app.replaceChildren(h("main", { class: "welcome" },
    brand(),
    h("h1", {}, "The papers your family needs, in one locked place."),
    h("ul", { class: "points" },
      h("li", {}, h("b", {}, "Only you hold the key."), " Documents are locked on this device before they are stored."),
      h("li", {}, h("b", {}, "Share with one person at a time."), " They see that document and nothing else."),
      h("li", {}, h("b", {}, "Take access back."), " It stops them opening it from then on. A copy they already saved stays with them.")),
    button,
    h("p", { class: "muted" }, "Not signed in to Polkadot yet? Tap the thin bar at the very top of the page, choose Sign in, and scan the code with the Polkadot app."),
    demoNote(), testNote()));
}

/** A new vault replaces one we failed to find, so never create it without asking. */
function renderNoVault(sure: boolean): void {
  const again = h("button", { class: "secondary big", onclick: () => busy(again, "Looking…", async () => {
    if (await vault.open()) enter(); else toast("Still no vault found for this account.");
  }) }, "I already have one, look again");
  const create = h("button", { class: "primary big", onclick: () => busy(create, "Creating…", async () => { await vault.create(); enter(); }) }, "Create my vault");
  app.replaceChildren(h("main", { class: "welcome" }, brand(),
    h("h1", {}, sure ? "No vault on this account yet" : "We could not check for your vault"),
    h("p", {}, sure
      ? "If you made one before, look again first. Creating a new vault replaces the old one."
      : "Polkadot did not answer in time. If you made a vault before, look again. If this is your first time, create one. A new vault replaces an old one."),
    create, again));
}

// ---- Main screen -----------------------------------------------------------

function enter(): void {
  render();
  void refreshShared();
  void keepFresh();
  setInterval(() => { if (document.visibilityState === "visible") void poll(); }, POLL_MS);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") void poll(); });
}

let polling = false;
async function poll(): Promise<void> {
  if (polling) return;
  polling = true;
  try {
    await vault.sync();
    render();
    await refreshShared();
  } catch (e) {
    console.warn("Refresh failed", e);
  } finally {
    polling = false;
  }
}

async function refreshShared(): Promise<void> {
  shared = await vault.sharedWithMe();
  sharedLoaded = true;
  render();
}

async function keepFresh(): Promise<void> {
  const failed = await vault.maintain();
  if (failed.length) toast(`Could not renew: ${failed.join(", ")}. Open the vault again later to retry.`, "error");
  render();
}

function render(): void {
  const sharedCount = shared.reduce((n, s) => n + (s.view?.files.length ?? 0), 0);
  const tabButton = (id: Tab, label: string, count: number) =>
    h("button", { role: "tab", id: `tab-${id}`, "aria-selected": String(tab === id), "aria-controls": "panel", onclick: () => { tab = id; render(); document.getElementById(`tab-${id}`)?.focus(); } },
      label, h("span", { class: "count" }, String(count)));
  const focused = document.activeElement?.id;
  app.replaceChildren(
    h("header", { class: "top" }, brand(), h("span", { class: "who" }, vault.name)),
    h("main", { class: "main" },
      demoNote(), testNote(),
      h("div", { role: "tablist", class: "tabs" },
        tabButton("mine", "My documents", vault.files.length),
        tabButton("shared", "Shared with me", sharedCount),
        tabButton("people", "People", vault.contacts.length)),
      h("section", { id: "panel", role: "tabpanel", "aria-labelledby": `tab-${tab}`, class: "panel" }, ...(tab === "mine" ? mine() : tab === "shared" ? withMe() : people())),
      h("p", { class: "foot muted" }, "The network keeps documents for about two weeks. Opening the vault renews them, so open it at least once a week and keep your originals.")));
  if (focused) document.getElementById(focused)?.focus();
}

function fileRow(file: StoredFile, detail: string, onOpen: () => void): HTMLElement {
  return h("button", { class: `file ${file.category}`, onclick: onOpen },
    h("span", { class: "badge" }, icon(file.category)),
    h("span", { class: "file-text" }, h("b", {}, file.name), h("span", { class: "muted" }, detail)));
}

const labelOf = (id: string) => vault.contacts.find((c) => c.id === id)?.label ?? "Someone";

function mine(): Node[] {
  const add = h("button", { class: "primary", onclick: addDocument }, icon("plus"), "Add document");
  if (!vault.files.length) {
    return [h("div", { class: "empty" }, h("h2", {}, "Start with one document"), h("p", {}, "A passport scan or an insurance policy is a good first one."), add)];
  }
  const files = [...vault.files].sort((a, b) => b.addedAt - a.addedAt);
  return [h("div", { class: "list" }, ...files.map((f) =>
    fileRow(f, `${CATEGORIES[f.category]} · ${f.sharedWith.length ? `Shared with ${f.sharedWith.map(labelOf).join(", ")}` : "Only you"}`, () => openMine(f.id)))), add];
}

function withMe(): Node[] {
  const visible = shared.filter((s) => s.view?.files.length);
  const problems = shared.filter((s) => s.problem).map((s) => h("p", { class: "muted" }, `${s.contact.label}: ${s.problem}`));
  if (!visible.length) {
    return [h("div", { class: "empty" },
      h("h2", {}, sharedLoaded ? "Nothing shared with you yet" : "Looking for documents…"),
      h("p", {}, "To receive documents, add the other person under People and send them your code."),
      h("button", { class: "secondary", onclick: () => { tab = "people"; render(); } }, "Go to People")), ...problems];
  }
  return [...visible.map(({ contact, view }) => h("div", { class: "group" },
    h("h2", {}, `From ${contact.label}`),
    h("div", { class: "list" }, ...view!.files.map((f) => fileRow(f, `${CATEGORIES[f.category]} · ${kb(f.size)}`, () => openShared(contact, f)))))), ...problems];
}

function people(): Node[] {
  const add = h("button", { class: "primary", onclick: addPerson }, icon("plus"), "Add person");
  const invite = h("button", { class: "secondary", onclick: showCode }, icon("copy"), "My code");
  if (!vault.contacts.length) {
    return [h("div", { class: "empty" }, h("h2", {}, "Add someone you trust"),
      h("p", {}, "You each send the other your code, once. After that you can share documents both ways."),
      h("div", { class: "actions" }, add, invite))];
  }
  return [h("div", { class: "list" }, ...vault.contacts.map((c) => {
    const count = vault.files.filter((f) => f.sharedWith.includes(c.id)).length;
    return h("button", { class: "file person", onclick: () => openPerson(c) },
      h("span", { class: "badge" }, c.label[0].toUpperCase()),
      h("span", { class: "file-text" }, h("b", {}, c.label), h("span", { class: "muted" }, count ? `Can open ${count} of your documents` : "Can open none of your documents")));
  })), h("div", { class: "actions" }, add, invite)];
}

// ---- Sheets ----------------------------------------------------------------

function addDocument(): void {
  const { body, close } = sheet("Add document");
  let file: File | null = null;
  const name = h("input", { id: "doc-name", type: "text", maxlength: "80", autocomplete: "off" });
  const chosen = h("span", {}, "Choose a photo or PDF");
  const picker = h("input", { type: "file", id: "doc-file", accept: "image/*,application/pdf,text/plain", onchange: () => {
    file = picker.files?.[0] ?? null;
    if (!file) return;
    chosen.textContent = `${file.name} · ${kb(file.size)}`;
    if (!name.value) name.value = file.name.replace(/\.[^.]+$/, "").slice(0, 80);
  } });
  const category = h("div", { class: "choices" }, ...(Object.keys(CATEGORIES) as Category[]).map((c, i) =>
    h("label", {}, h("input", { type: "radio", name: "category", value: c, checked: i === 0 }), h("span", {}, CATEGORIES[c]))));
  const save = h("button", { class: "primary big", type: "submit" }, "Lock and store");
  body.append(h("form", { onsubmit: (e: Event) => {
    e.preventDefault();
    if (!file) return toast("Choose a file first.", "error");
    const picked = file;
    void busy(save, "Locking and storing…", async () => {
      await vault.addFile({
        name: name.value.trim() || picked.name, type: picked.type,
        category: (body.querySelector<HTMLInputElement>("input[name=category]:checked")!.value) as Category,
        bytes: new Uint8Array(await picked.arrayBuffer()),
      });
      close();
      tab = "mine";
      render();
      toast("Stored. Only you can open it.");
    });
  } },
    h("label", { class: "drop", for: "doc-file" }, icon("other"), chosen), picker,
    h("label", { for: "doc-name" }, "Name"), name,
    h("span", { class: "label" }, "Kind"), category, save));
}

/** Shows a document and returns the area it is shown in. The unlocked copy is dropped when the sheet closes. */
function viewer(file: StoredFile): { body: HTMLElement; close: () => void } {
  let cleanup = () => {};
  let closed = false;
  const s = sheet(file.name, () => { closed = true; cleanup(); });
  const area = h("div", { class: "preview", "aria-busy": "true" }, h("p", { class: "muted" }, "Fetching and unlocking…"));
  const save = h("button", { class: "secondary", disabled: true }, "Save a copy");
  s.body.append(area, h("div", { class: "actions" }, save));
  void (async () => {
    try {
      const bytes = await vault.readFile(file);
      if (closed) return;
      save.disabled = false;
      save.addEventListener("click", () => {
        saveCopy(bytes, file.type, file.name);
        toast("Saving. If nothing happens, this Polkadot browser blocks downloads.");
      });
      const done = await preview(area, bytes, file.type, file.name);
      if (closed) done(); else cleanup = done;
    } catch (e) {
      area.replaceChildren(h("p", { class: "error" }, e instanceof Error ? e.message : String(e)));
    } finally {
      area.removeAttribute("aria-busy");
    }
  })();
  return s;
}

function openMine(id: string): void {
  const file = vault.files.find((f) => f.id === id);
  if (!file) return;
  const { body, close } = viewer(file);
  const access = h("div", { class: "access" });
  const draw = () => {
    const now: OwnFile | undefined = vault.files.find((f) => f.id === id);
    if (!now) return close();
    access.replaceChildren(h("h3", {}, "Who can open this"),
      ...(vault.contacts.length ? vault.contacts.map((c) => {
        const has = now.sharedWith.includes(c.id);
        const button = h("button", { class: has ? "danger" : "secondary", "aria-label": `${has ? "Remove access for" : "Share with"} ${c.label}`, onclick: () => busy(button, has ? "Removing…" : "Sharing…", async () => {
          if (has) {
            const { relocked } = await vault.unshare(id, c.id);
            toast(relocked ? `${c.label} can no longer open this.` : `${c.label} lost access. The file gets its new lock next time you open the vault.`);
          } else {
            await vault.share(id, c.id);
            toast(`${c.label} can open this now.`);
          }
          render();
          draw();
        }) }, has ? "Remove access" : "Share");
        return h("div", { class: "access-row" }, h("span", {}, c.label), button);
      }) : [h("p", { class: "muted" }, "Only you. Add someone under People to share it.")]));
  };
  draw();
  const del = h("button", { class: "danger quiet" }, "Delete document");
  del.addEventListener("click", () => {
    if (del.dataset.sure) return void busy(del, "Deleting…", async () => { await vault.deleteFile(id); render(); close(); toast("Deleted from your vault."); });
    del.dataset.sure = "1";
    del.textContent = "Tap again to delete for everyone";
  });
  body.append(access, h("p", { class: "muted" }, `Added ${date.format(file.addedAt)} · ${kb(file.size)}`), del);
}

function openShared(contact: Contact, file: StoredFile): void {
  viewer(file).body.append(h("p", { class: "muted" }, `Shared by ${contact.label}. They can take access back at any time.`));
}

function codeField(text: string): HTMLTextAreaElement {
  return h("textarea", { readonly: true, rows: "6", class: "code", "aria-label": "Your invitation" }, text);
}

function showCode(): void {
  const { body } = sheet("My code");
  const where = platform.kind === "host" ? "Open Family vault in Polkadot" : "Open Family vault";
  const text = `${where}, go to People, choose Add person and paste this:\n\n${vault.code}`;
  const field = codeField(text);
  body.append(h("p", {}, "Send this to the person you want to share with. It is safe to send: it lets them receive from you, not open anything."),
    field, h("button", { class: "primary big", onclick: () => copyText(text, field) }, icon("copy"), "Copy invitation"),
    h("p", { class: "muted" }, "Ask them to send you their code too."));
}

function addPerson(): void {
  const { body, close } = sheet("Add person");
  const label = h("input", { id: "p-name", type: "text", maxlength: "40", autocomplete: "off", required: true });
  const code = h("textarea", { id: "p-code", rows: "4", class: "code", placeholder: "vault1-…", required: true });
  const save = h("button", { class: "primary big", type: "submit" }, "Add person");
  body.append(h("form", { onsubmit: (e: Event) => {
    e.preventDefault();
    void busy(save, "Adding…", async () => {
      const contact = await vault.addContact(label.value, code.value);
      close();
      tab = "people";
      render();
      openPerson(contact, true);
      void refreshShared();
    });
  } },
    h("label", { for: "p-name" }, "Name"), label,
    h("label", { for: "p-code" }, "Their code"), code, save));
}

function openPerson(contact: Contact, isNew = false): void {
  const { body, close } = sheet(contact.label);
  if (isNew) body.append(h("p", {}, `${contact.label} is added. They cannot open anything until you share a document with them.`));
  const invite = h("button", { class: "secondary", onclick: () => { close(); showCode(); } }, icon("copy"), "Send them my code");
  const remove = h("button", { class: "danger quiet" }, "Remove person");
  remove.addEventListener("click", () => {
    if (remove.dataset.sure) return void busy(remove, "Removing…", async () => {
      await vault.removeContact(contact.id);
      shared = shared.filter((s) => s.contact.id !== contact.id);
      render(); close(); toast(`${contact.label} is removed and can no longer open your documents.`);
    });
    remove.dataset.sure = "1";
    remove.textContent = "Tap again to remove and end all access";
  });
  body.append(
    h("div", { class: "check" }, h("span", { class: "muted" }, "Check number"), h("strong", {}, checkWords(vault.keys.id, contact.id))),
    h("p", { class: "muted" }, "Call each other and compare. If you both see the same number, nobody swapped the codes on the way."),
    h("div", { class: "actions" }, invite), remove);
}

(async () => {
  platform = await pickPlatform();
  renderWelcome();
})();
