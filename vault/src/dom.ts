type Child = Node | string | null | undefined | false;
type Props = Record<string, unknown>;

/** Builds an element. Text always goes in as text, so file names and labels can never become markup. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === false || value === null) continue;
    if (key.startsWith("on")) el.addEventListener(key.slice(2), value as EventListener);
    else if (key === "class") el.className = String(value);
    else if (key in el && typeof value !== "string") (el as unknown as Props)[key] = value;
    else el.setAttribute(key, value === true ? "" : String(value));
  }
  el.append(...children.filter((c): c is Node | string => c !== null && c !== undefined && c !== false));
  return el;
}

const ICONS = {
  id: "M4 5h16v14H4zM8 14.5a3 3 0 0 1 5 0M10.5 11a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3M15.5 9.5h2M15.5 13h2",
  insurance: "M12 3l7.5 3v5.5c0 4.5-3 7.5-7.5 9.5-4.5-2-7.5-5-7.5-9.500V6zM9 12l2.2 2.200L15.5 10",
  will: "M6 3h9l4 4v14H6zM9 9h5M9 12.500h7M9 17c1.5-2 2.5 1.5 4 0s2 .5 3 0",
  home: "M4 11l8-7 8 7v9H4zM10 20v-5.500h4V20",
  health: "M12 20s-8-4.8-8-10.500A4.5 4.5 0 0 1 12 7a4.5 4.5 0 0 1 8 2.500C20 15.2 12 20 12 20M8.5 12h2l1.5-2.5 1.5 4 1-1.500h1.5",
  other: "M6 3h8l4 4v14H6zM14 3v4h4",
  plus: "M12 5v14M5 12h14",
  close: "M6 6l12 12M18 6L6 18",
  copy: "M9 9h11v11H9zM5 15H4V4h11v1",
  lock: "M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3M12 15v2",
};
export type IconName = keyof typeof ICONS;

export function icon(name: IconName): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", ICONS[name]);
  svg.append(path);
  return svg;
}

let toastTimer = 0;
export function toast(text: string, kind: "ok" | "error" = "ok"): void {
  const el = document.getElementById("toast")!;
  el.textContent = text;
  el.className = `show ${kind}`;
  // An open dialog sits above everything else on the page, so the message has to move into it.
  (document.querySelector("dialog[open]") ?? document.body).append(el);
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (el.className = ""), kind === "error" ? 9000 : 4000);
}

/** A modal sheet. The host blocks alert() and confirm(), so every question goes through this. */
export function sheet(title: string, onClose?: () => void): { body: HTMLElement; close: () => void } {
  const body = h("div", { class: "sheet-body" });
  const dialog = h("dialog", { class: "sheet", "aria-label": title },
    h("header", {}, h("h2", {}, title), h("button", { class: "icon-btn", "aria-label": "Close", onclick: () => dialog.close() }, icon("close"))),
    body);
  dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });
  dialog.addEventListener("close", () => {
    const note = dialog.querySelector("#toast");
    if (note) document.body.append(note);
    dialog.remove();
    onClose?.();
  });
  document.body.append(dialog);
  dialog.showModal();
  return { body, close: () => dialog.close() };
}

/** Runs a slow action from a button: blocks double taps, shows what is happening, reports errors. */
export async function busy(button: HTMLButtonElement, label: string, job: () => Promise<void>): Promise<void> {
  const before = [...button.childNodes];
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  button.replaceChildren(label);
  try {
    await job();
  } catch (e) {
    console.error(e);
    toast(e instanceof Error ? e.message : String(e), "error");
  } finally {
    button.disabled = false;
    button.removeAttribute("aria-busy");
    button.replaceChildren(...before);
  }
}

export async function copyText(text: string, field: HTMLTextAreaElement): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Hosts may block the clipboard API inside the frame; the old way still works there.
    field.focus();
    field.select();
    if (!document.execCommand("copy")) return toast("Press and hold the text to copy it.", "error");
  }
  toast("Copied");
}
