import type { Platform } from "./types.ts";

/** Polkadot when the page runs inside a Polkadot host, otherwise the local demo. */
export async function pickPlatform(): Promise<Platform> {
  const demo = new URLSearchParams(location.search).get("demo");
  if (demo === null) {
    const { isInsideContainer } = await import("@parity/product-sdk-host");
    if (await isInsideContainer()) return new (await import("./host.ts")).HostPlatform();
  }
  return new (await import("./demo.ts")).DemoPlatform(demo ?? "");
}
