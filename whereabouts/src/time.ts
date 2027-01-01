const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export function ago(at: number, now: number): string {
  const minutes = Math.floor((now - at) / MINUTE);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return `${hours} hour${hours === 1 ? "" : "s"} ago`;
}

const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
export const timeOf = (at: number) => clock.format(at);

/** Older than this, a position says where somebody was, not where they are. */
export const isOld = (at: number, now: number) => now - at > 3 * MINUTE;
