import { h } from "./dom.ts";

const IMAGES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const MAX_PAGES = 30;

/**
 * Shows a document on the page itself, because hosts may block downloads and new tabs.
 * Types that can carry scripts (HTML, SVG) are never rendered. Returns a cleanup function.
 */
export async function preview(into: HTMLElement, bytes: Uint8Array, type: string, name: string): Promise<() => void> {
  if (IMAGES.includes(type)) {
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
    into.replaceChildren(h("img", { src: url, alt: name }));
    return () => URL.revokeObjectURL(url);
  }
  if (type === "application/pdf") return previewPdf(into, bytes, name);
  if (type === "text/plain" && bytes.length < 500_000) {
    into.replaceChildren(h("pre", {}, new TextDecoder().decode(bytes)));
    return () => {};
  }
  into.replaceChildren(h("p", { class: "muted" }, "This type of file has no preview. Use Save a copy to open it."));
  return () => {};
}

async function previewPdf(into: HTMLElement, bytes: Uint8Array, name: string): Promise<() => void> {
  const [pdfjs, worker] = await Promise.all([
    import("pdfjs-dist/legacy/build/pdf.mjs"),
    import("pdfjs-dist/legacy/build/pdf.worker.mjs?url"),
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  // pdf.js takes ownership of the buffer, so hand it a copy.
  const task = pdfjs.getDocument({ data: bytes.slice() });
  const pdf = await task.promise;
  into.replaceChildren();
  const count = Math.min(pdf.numPages, MAX_PAGES);
  for (let n = 1; n <= count; n++) {
    const page = await pdf.getPage(n);
    const width = Math.min(into.clientWidth || 600, 900);
    const scale = (width / page.getViewport({ scale: 1 }).width) * Math.min(devicePixelRatio || 1, 2);
    const viewport = page.getViewport({ scale });
    const canvas = h("canvas", { width: Math.round(viewport.width), height: Math.round(viewport.height), role: "img", "aria-label": `${name}, page ${n} of ${pdf.numPages}` });
    into.append(canvas);
    await page.render({ canvas, viewport }).promise;
  }
  if (pdf.numPages > count) into.append(h("p", { class: "muted" }, `Showing the first ${count} of ${pdf.numPages} pages. Save a copy to see the rest.`));
  return () => void task.destroy();
}

export function saveCopy(bytes: Uint8Array, type: string, name: string): void {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: type || "application/octet-stream" }));
  const link = h("a", { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
