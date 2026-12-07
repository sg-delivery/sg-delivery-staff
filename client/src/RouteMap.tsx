import { useEffect, useRef, useState } from "react";
import L from "leaflet";

// Route map: numbered pins for pickup, stops and drop-off, a route line
// through them, and the matching place list underneath. When a live driver
// position is supplied it is drawn as a distinct green marker with a
// dashed line to the driver's next destination (`driverTarget`). Tapping a
// pin highlights its row and tapping a row highlights its pin; a place
// that carries a `navHref` renders its row as a link that also opens
// Google Maps directions to that place.
//
// Leaflet + OpenStreetMap tiles — the same map the Customer/Driver
// standalone apps use — replacing the space's bundled HatchMaps runtime,
// which does not exist outside Muse. The pin styles (.pin, .pin--on,
// .pin-driver, .map-selected) live in theme.css.
//
// NOTE: in the Staff app this component is only used by the dead
// customer/driver booking code kept inside App.tsx; the live Admin and
// Subagent pages use FleetMap instead. It is kept working so the app
// stays complete if those pages are ever revived.

export type RoutePlace = {
  /** Short pin/legend label, e.g. "Pickup", "Stop 1", "Drop-off". */
  label: string;
  /** Full address shown in the legend row. */
  address: string;
  lat: number;
  lng: number;
  /**
   * Optional directions link for this place (a Google Maps directions
   * URL). When set, the place's row under the map is a link: tapping it
   * opens directions to that place in Google Maps, with the address
   * underlined and a navigation arrow shown, exactly like the tappable
   * pickup address on the job cards. When unset, the row only
   * highlights the pin on the in-app map when tapped.
   */
  navHref?: string;
};

export type DriverPosition = {
  lat: number;
  lng: number;
  /** Short status line shown in the driver legend row, e.g. "Updated 20 sec ago". */
  note?: string;
};

const DRIVER_PIN_SVG =
  '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M12 2.5 19 21l-7-3.6L5 21z" fill="#ffffff"/></svg>';

export function RouteMap({
  places,
  title,
  driver,
  driverTarget,
}: {
  places: RoutePlace[];
  title: string;
  driver?: DriverPosition | null;
  driverTarget?: { lat: number; lng: number } | null;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerRef = useRef<L.LayerGroup | null>(null);
  const markersRef = useRef<L.Marker[]>([]);
  const rowRefs = useRef<(HTMLElement | null)[]>([]);
  const [unavailable, setUnavailable] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const selectedRef = useRef<number | null>(null);
  selectedRef.current = selected;
  const driverKey = driver ? `${driver.lat.toFixed(5)},${driver.lng.toFixed(5)}` : "";
  const placesKey =
    places.map((p) => `${p.lat},${p.lng}`).join("|") + "#" + driverKey;

  // Create the map once.
  useEffect(() => {
    const el = containerRef.current;
    if (!el || places.length === 0) return;
    let map: L.Map | null = null;
    try {
      map = L.map(el).setView([1.3521, 103.8198], 11);
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution:
          '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      }).addTo(map);
      mapRef.current = map;
      layerRef.current = L.layerGroup().addTo(map);
      const t = setTimeout(() => map?.invalidateSize(), 150);
      return () => {
        clearTimeout(t);
        map?.remove();
        mapRef.current = null;
        layerRef.current = null;
        markersRef.current = [];
      };
    } catch {
      setUnavailable(true);
      return undefined;
    }
    // placesKey captures the route + driver coordinates; labels/addresses
    // for the same points don't need a remount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [placesKey]);

  // Rebuild pins + route line when the route or the driver position changes.
  useEffect(() => {
    const map = mapRef.current;
    const layer = layerRef.current;
    if (!map || !layer || places.length === 0) return;
    layer.clearLayers();
    markersRef.current = [];
    const latlngs = places.map((p) => [p.lat, p.lng] as [number, number]);
    places.forEach((p, i) => {
      const marker = L.marker([p.lat, p.lng], {
        icon: L.divIcon({
          className: "",
          html: `<div class="pin${selectedRef.current === i ? " pin--on" : ""}">${i + 1}</div>`,
          iconSize: [26, 26],
          iconAnchor: [13, 13],
        }),
      }).addTo(layer);
      marker.on("click", () => {
        setSelected(i);
        rowRefs.current[i]?.scrollIntoView({ block: "nearest" });
      });
      markersRef.current.push(marker);
    });
    if (places.length >= 2) {
      L.polyline(latlngs, { color: "#f85606", weight: 4, opacity: 0.7 }).addTo(layer);
    }
    if (driver) {
      L.marker([driver.lat, driver.lng], {
        icon: L.divIcon({
          className: "",
          html: `<div class="pin-driver">${DRIVER_PIN_SVG}</div>`,
          iconSize: [30, 30],
          iconAnchor: [15, 15],
        }),
      }).addTo(layer);
      if (driverTarget) {
        L.polyline(
          [
            [driver.lat, driver.lng],
            [driverTarget.lat, driverTarget.lng],
          ],
          { color: "#1d9e75", weight: 3, opacity: 0.85, dashArray: "2 2" },
        ).addTo(layer);
      }
      latlngs.push([driver.lat, driver.lng]);
    }
    map.fitBounds(L.latLngBounds(latlngs), { padding: [24, 24] });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [placesKey]);

  // Highlight the selected pin when the selection changes (row tap or pin
  // tap); the view is left alone so a tap never yanks the map.
  useEffect(() => {
    markersRef.current.forEach((marker, i) => {
      if (i >= places.length) return;
      marker.setIcon(
        L.divIcon({
          className: "",
          html: `<div class="pin${selected === i ? " pin--on" : ""}">${i + 1}</div>`,
          iconSize: [26, 26],
          iconAnchor: [13, 13],
        }),
      );
    });
  }, [selected, places.length]);

  if (places.length === 0) return null;

  return (
    <figure className="mt-3">
      {!unavailable && (
        <div
          ref={containerRef}
          role="img"
          aria-label={title}
          className="h-64 w-full overflow-hidden rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-alt)]"
        />
      )}
      {unavailable && (
        <p className="rounded-[var(--radius)] bg-[var(--surface-alt)] px-3 py-2.5 text-sm text-[var(--dim)]">
          The map can&rsquo;t load on this device — the delivery stops are listed below instead.
        </p>
      )}
      <figcaption className="sr-only">{title}</figcaption>
      {driver && (
        <div className="mt-2 flex items-center gap-2.5 rounded-[var(--radius)] border border-[var(--green)] bg-[var(--surface)] px-3 py-2">
          <span
            aria-hidden="true"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--green)] text-white"
          >
            <svg viewBox="0 0 24 24" className="h-4 w-4" aria-hidden="true">
              <path d="M12 2.5 19 21l-7-3.6L5 21z" fill="currentColor" />
            </svg>
          </span>
          <span className="min-w-0">
            <span className="block text-xs font-bold tracking-wide text-[var(--dim)] uppercase">
              Driver — live location
            </span>
            <span className="block truncate text-sm font-medium text-[var(--text)]">
              {driver.note ?? "Sharing live from the driver's phone"}
            </span>
          </span>
        </div>
      )}
      <ol className="mt-2 space-y-1.5">
        {places.map((p, i) => {
          const rowClassName =
            "flex w-full items-start gap-2.5 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-left" +
            (selected === i ? " map-selected" : "");
          const rowContent = (
            <>
              <span
                aria-hidden="true"
                className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] font-display text-xs font-extrabold text-white"
              >
                {i + 1}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-xs font-bold tracking-wide text-[var(--dim)] uppercase">
                  {p.label}
                </span>
                <span
                  className={`block truncate text-sm font-medium text-[var(--text)]${
                    p.navHref
                      ? " underline decoration-[var(--accent)] decoration-2 underline-offset-2"
                      : ""
                  }`}
                >
                  {p.address}
                </span>
              </span>
              {p.navHref && (
                <span aria-hidden="true" className="mt-1 shrink-0 text-[var(--accent-dark)]">
                  <svg viewBox="0 0 24 24" className="h-4 w-4" aria-hidden="true">
                    <g className="stroke-current fill-none stroke-[1.8] stroke-linecap-round stroke-linejoin-round">
                      <path d="M22 2 11 13" />
                      <path d="M22 2 15 22l-4-9-9-4 20-7Z" />
                    </g>
                  </svg>
                </span>
              )}
            </>
          );
          return (
            <li key={`${p.label}-${i}`}>
              {p.navHref ? (
                <a
                  ref={(el) => {
                    rowRefs.current[i] = el;
                  }}
                  href={p.navHref}
                  target="_blank"
                  rel="noopener"
                  aria-label={`Navigate to the ${p.label.toLowerCase()} in Google Maps`}
                  className={rowClassName}
                  onClick={() => setSelected(i)}
                >
                  {rowContent}
                </a>
              ) : (
                <div
                  ref={(el) => {
                    rowRefs.current[i] = el;
                  }}
                  className={rowClassName}
                  onClick={() => setSelected(i)}
                >
                  {rowContent}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </figure>
  );
}
