import "maplibre-gl/dist/maplibre-gl.css";
import { AttributionControl, LngLatBounds, Map as MapView, Marker, ScaleControl, setWorkerUrl, type GeoJSONSource, type StyleSpecification } from "maplibre-gl";
import workerCode from "maplibre-gl/dist/maplibre-gl-worker.mjs?raw";
import { metres, offset, type Place } from "./core/geo.ts";

// dot.li isolates the page but not the files it serves, so the browser refuses a worker started from a
// file. One started from memory takes over the page's own rules. The URL stays valid for later workers.
setWorkerUrl(URL.createObjectURL(new Blob([workerCode], { type: "text/javascript" })));

export const STREETS_DOMAIN = "tiles.openfreemap.org";
const STEPS = [100, 250, 500, 1_000, 2_500, 5_000, 10_000, 25_000, 50_000, 100_000, 250_000, 500_000, 1_000_000, 2_500_000];

export interface Pin extends Place {
  id: string;
  name: string;
  colour: string;
  /** Radius in metres. */
  accuracy: number;
  old: boolean;
  me: boolean;
}

type Feature = Extract<Parameters<GeoJSONSource["setData"]>[0], { type: "FeatureCollection" }>["features"][number];

const dark = matchMedia("(prefers-color-scheme: dark)");
const ink = () => (dark.matches ? "#a99fd6" : "#5b4f95");
const plain = (): StyleSpecification => ({
  version: 8, sources: {}, layers: [{ id: "ground", type: "background", paint: { "background-color": dark.matches ? "#1d1838" : "#e6e3f4" } }],
});
const streetStyle = () => `https://${STREETS_DOMAIN}/styles/${dark.matches ? "dark" : "positron"}`;

const polygon = (centre: Place, radius: number) => Array.from({ length: 73 }, (_, i) => {
  const p = offset(centre, radius, (i % 72) * 5);
  return [p.lon, p.lat];
});

/** People on a map. Without streets it asks nobody for anything: only distance rings around you. */
export class PeopleMap {
  private readonly map: MapView;
  private readonly markers = new Map<string, { marker: Marker; el: HTMLButtonElement }>();
  private readonly labels: Marker[] = [];
  private readonly onPick: (id: string) => void;
  private pins: Pin[] = [];
  private framed = "";
  private moved = false;
  private streets = false;

  constructor(container: HTMLElement, onPick: (id: string) => void, onStreetsFailed: () => void) {
    this.onPick = onPick;
    this.map = new MapView({
      container, style: plain(), center: [10, 30], zoom: 1, maxZoom: 18, attributionControl: false,
      dragRotate: false, pitchWithRotate: false, touchPitch: false,
    });
    this.map.touchZoomRotate.disableRotation();
    this.map.addControl(new ScaleControl({ maxWidth: 110 }), "bottom-left");
    this.map.addControl(new AttributionControl({ compact: true }), "bottom-right");
    this.map.on("style.load", () => this.addLayers());
    this.map.on("moveend", (e) => { if ("originalEvent" in e && e.originalEvent) this.moved = true; this.drawRings(); });
    this.map.on("error", (e) => {
      console.warn("Map", e.error);
      if (this.streets && !this.map.isStyleLoaded()) { this.showStreets(false); onStreetsFailed(); }
    });
    // Comes only after the worker has answered.
    this.map.on("sourcedata", (e) => { if (e.isSourceLoaded && e.sourceId === "rings") container.dataset.drawn = "yes"; });
    dark.addEventListener("change", () => this.restyle());
    new ResizeObserver(() => this.map.resize()).observe(container);
  }

  showStreets(on: boolean): void {
    if (on === this.streets) return;
    this.streets = on;
    this.restyle();
  }

  private restyle() { this.map.setStyle(this.streets ? streetStyle() : plain(), { diff: false }); }

  private addLayers() {
    const empty = { type: "FeatureCollection" as const, features: [] };
    this.map.addSource("rings", { type: "geojson", data: empty });
    this.map.addSource("areas", { type: "geojson", data: empty });
    this.map.addLayer({ id: "rings", type: "line", source: "rings", paint: { "line-color": ink(), "line-opacity": 0.45, "line-dasharray": [2, 3] } });
    this.map.addLayer({ id: "areas", type: "fill", source: "areas", paint: { "fill-color": ["get", "colour"], "fill-opacity": 0.16 } });
    this.map.addLayer({ id: "edges", type: "line", source: "areas", paint: { "line-color": ["get", "colour"], "line-opacity": 0.6 } });
    this.drawAreas();
    this.drawRings();
  }

  private fill(source: string, features: Feature[]) {
    (this.map.getSource(source) as GeoJSONSource | undefined)?.setData({ type: "FeatureCollection", features });
  }

  setPins(pins: Pin[]): void {
    this.pins = pins;
    const ids = new Set(pins.map((p) => p.id));
    for (const [id, { marker }] of this.markers) if (!ids.has(id)) { marker.remove(); this.markers.delete(id); }
    for (const pin of pins) {
      let known = this.markers.get(pin.id);
      if (!known) {
        const el = document.createElement("button");
        el.addEventListener("click", () => this.onPick(pin.id));
        known = { el, marker: new Marker({ element: el, anchor: "center" }).setLngLat([pin.lon, pin.lat]).addTo(this.map) };
        this.markers.set(pin.id, known);
      }
      known.el.textContent = pin.me ? "You" : [...pin.name][0].toUpperCase();
      known.el.setAttribute("aria-label", pin.me ? "You" : pin.name);
      known.el.style.setProperty("--c", pin.colour);
      known.el.classList.add("pin");
      known.el.classList.toggle("old", pin.old);
      known.el.classList.toggle("me", pin.me);
      known.marker.setLngLat([pin.lon, pin.lat]);
    }
    this.drawAreas();
    this.drawRings();
    // Frame everybody when somebody appears or leaves, unless the user is looking around.
    const who = [...ids].sort().join();
    if (who !== this.framed && !this.moved) this.frame();
    this.framed = who;
  }

  /** Brings everyone into view. */
  frame(): void {
    this.moved = false;
    if (!this.pins.length) return;
    const box = new LngLatBounds();
    for (const p of this.pins) for (const way of [0, 90, 180, 270]) { const q = offset(p, Math.max(p.accuracy, 60), way); box.extend([q.lon, q.lat]); }
    this.map.fitBounds(box, { padding: 56, maxZoom: 16, duration: this.framed ? 600 : 0 });
  }

  focus(id: string): void {
    const pin = this.pins.find((p) => p.id === id);
    if (!pin) return;
    this.moved = true;
    this.map.flyTo({ center: [pin.lon, pin.lat], zoom: Math.max(this.map.getZoom(), pin.accuracy > 500 ? 13 : 15), duration: 700 });
  }

  private drawAreas() {
    this.fill("areas", this.pins.filter((p) => p.accuracy > 25).map((p) => ({
      type: "Feature", properties: { colour: p.colour }, geometry: { type: "Polygon", coordinates: [polygon(p, p.accuracy)] },
    })));
  }

  /** Rings at round distances around you, as many as fit the current zoom. */
  private drawRings() {
    for (const label of this.labels.splice(0)) label.remove();
    const me = this.pins.find((p) => p.me);
    if (!me || this.streets) return this.fill("rings", []);
    const centre = this.map.project([me.lon, me.lat]);
    const shown = STEPS.filter((d) => {
      const edge = offset(me, d, 90);
      const size = Math.abs(this.map.project([edge.lon, edge.lat]).x - centre.x);
      return size > 55 && size < 900;
    });
    this.fill("rings", shown.map((d) => ({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: polygon(me, d) } })));
    for (const d of shown) {
      const el = document.createElement("span");
      el.className = "ring";
      el.textContent = metres(d).replace(".0", "");
      const top = offset(me, d, 0);
      this.labels.push(new Marker({ element: el }).setLngLat([top.lon, top.lat]).addTo(this.map));
    }
  }
}
