export interface Place { lat: number; lon: number }

/** A position as this device measured it. */
export interface Fix extends Place {
  /** Radius in metres within which the device thinks it is. */
  accuracy: number;
  /** When it was measured (ms). */
  at: number;
}

const RAD = Math.PI / 180;
const EARTH = 6_371_000;
/** About 1.1 km. */
const CELL = 0.01;
export const APPROXIMATE_RADIUS = 800;

export function distance(a: Place, b: Place): number {
  const s = Math.sin(((b.lat - a.lat) * RAD) / 2) ** 2
    + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(((b.lon - a.lon) * RAD) / 2) ** 2;
  return 2 * EARTH * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** The point `metres` from `from`, in compass direction `degrees`. */
export function offset(from: Place, metres: number, degrees: number): Place {
  const d = metres / EARTH, b = degrees * RAD, lat = from.lat * RAD;
  const lat2 = Math.asin(Math.sin(lat) * Math.cos(d) + Math.cos(lat) * Math.sin(d) * Math.cos(b));
  const lon2 = from.lon * RAD + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(lat), Math.cos(d) - Math.sin(lat) * Math.sin(lat2));
  return { lat: lat2 / RAD, lon: ((lon2 / RAD + 540) % 360) - 180 };
}

const WINDS = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"];
export function direction(from: Place, to: Place): string {
  const dLon = (to.lon - from.lon) * RAD;
  const y = Math.sin(dLon) * Math.cos(to.lat * RAD);
  const x = Math.cos(from.lat * RAD) * Math.sin(to.lat * RAD) - Math.sin(from.lat * RAD) * Math.cos(to.lat * RAD) * Math.cos(dLon);
  return WINDS[Math.round(((Math.atan2(y, x) / RAD + 360) % 360) / 45) % 8];
}

export function metres(d: number): string {
  if (d < 1000) return `${Math.max(10, Math.round(d / 10) * 10)} m`;
  return d < 10_000 ? `${(d / 1000).toFixed(1)} km` : `${Math.round(d / 1000)} km`;
}

/**
 * The middle of the roughly 1 km square the fix is in. Every fix in a square gives the same answer,
 * so collecting many of them does not reveal the exact spot, as random noise would.
 */
export function approximate(fix: Fix): Fix {
  const middle = (value: number, size: number) => (Math.floor(value / size) + 0.5) * size;
  const lat = Math.min(89.995, middle(fix.lat, CELL));
  const size = CELL / Math.max(0.01, Math.cos(lat * RAD));
  const lon = Math.max(-180, Math.min(180, middle(fix.lon, size)));
  return { lat, lon, accuracy: Math.max(APPROXIMATE_RADIUS, fix.accuracy), at: fix.at };
}
