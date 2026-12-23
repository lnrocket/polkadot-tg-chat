const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "3 hours ago". `null` when the time lies ahead, which means one of the two clocks is wrong. */
export function ago(at: number, now: number): string | null {
  const d = now - at;
  if (d < -5 * MINUTE) return null;
  if (d < MINUTE) return "just now";
  const [n, unit] = d < HOUR ? [d / MINUTE, "minute"] : d < DAY ? [d / HOUR, "hour"] : [d / DAY, "day"];
  const whole = Math.floor(n as number);
  return `${whole} ${unit}${whole === 1 ? "" : "s"} ago`;
}

export const isRecent = (at: number, now: number) => ago(at, now) !== null && now - at < DAY;
