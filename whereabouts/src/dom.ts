type Child = Node | string | null | undefined | false;
type Props = Record<string, unknown>;

/** Builds an element. Text always goes in as text, so names can never become markup. */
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
  plus: "M12 5v14M5 12h14",
  close: "M6 6l12 12M18 6L6 18",
  copy: "M9 9h11v11H9zM5 15H4V4h11v1",
  check: "M5 12.5l4.5 4.5L19 7.5",
  pin: "M12 21s-7-6.3-7-11.500a7 7 0 0 1 14 0C19 14.700 12 21 12 21zM12 12a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5z",
  people: "M9 11a3.500 3.500 0 1 0 0-7 3.500 3.500 0 0 0 0 7zM2.500 20c0-3.600 2.900-6 6.500-6s6.500 2.400 6.500 6M16 4.300a3.500 3.500 0 0 1 0 6.400M18 14.400c2.200.8 3.500 2.900 3.500 5.600",
  frame: "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5",
  streets: "M9 4L3 6.500v13.500l6-2.500 6 2.500 6-2.500V4l-6 2.500zM9 4v13.500M15 6.500V20",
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
