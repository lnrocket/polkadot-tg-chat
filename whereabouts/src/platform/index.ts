import type { Platform } from "./types.ts";

/** Polkadot when the page runs inside a Polkadot host, otherwise the local demo. */
export async function pickPlatform(): Promise<{ platform: Platform; examples: boolean }> {
  const demo = new URLSearchParams(location.search).get("demo");
  if (demo === null) {
    const { isInsideContainer } = await import("@parity/product-sdk-host");
    if (await isInsideContainer()) return { platform: new (await import("./host.ts")).HostPlatform(), examples: false };
  }
  const { DemoPlatform } = await import("./demo.ts");
  return { platform: new DemoPlatform(demo || "robin", !!demo), examples: !demo };
}
