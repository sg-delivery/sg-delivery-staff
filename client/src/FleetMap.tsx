import { useEffect, useRef, useState } from "react";
import L from "leaflet";

// Live fleet map for the Admin Dashboard: one badge per on-duty driver
// (initials, orange; the selected driver's badge turns green and grows),
// tapping a badge selects that driver. Leaflet + OpenStreetMap tiles —
// the same map the Customer/Driver standalone apps use — replacing the
// space's bundled HatchMaps runtime, which does not exist outside Muse.
// The pin styles (.pin-fleet, .pin-fleet--on) live in theme.css.

export type FleetDriver = {
  id: number;
  name: string;
  vehicle: string;
  plate: string;
  lat: number;
  lng: number;
  /** Short status line, e.g. "Updated 20 sec ago" — shown in the tooltip. */
  lastSeenLabel: string;
};

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  const first = parts[0]?.[0] ?? "";
  const last = parts.length > 1 ? parts[parts.length - 1]?.[0] ?? "" : "";
  return (first + last).toUpperCase();
}

const SINGAPORE: [number, number] = [1.3521, 103.8198];

export function FleetMap({
  drivers,
  selectedId,
  onSelect,
  large = false,
}: {
  drivers: FleetDriver[];
  selectedId: number | null;
  onSelect: (id: number) => void;
  // Rendered taller — used by the Admin Dashboard's full-screen map
  // overlay, which shows this same map bigger. Default stays h-64.
  large?: boolean;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markersRef = useRef(new Map<number, L.Marker>());
  const [unavailable, setUnavailable] = useState(false);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;

  // Create the map once.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    let map: L.Map | null = null;
    try {
      map = L.map(el).setView(SINGAPORE, 11);
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution:
          '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      }).addTo(map);
      mapRef.current = map;
      // The map can mount inside a hidden tab; re-check size once laid out.
      const t = setTimeout(() => map?.invalidateSize(), 150);
      return () => {
        clearTimeout(t);
        map?.remove();
        mapRef.current = null;
        markersRef.current.clear();
      };
    } catch {
      setUnavailable(true);
      return undefined;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The full-screen overlay mounts this map at a much taller size —
  // re-check the size once laid out so the tiles fill the container.
  useEffect(() => {
    const t = setTimeout(() => mapRef.current?.invalidateSize(), 150);
    return () => clearTimeout(t);
  }, [large]);

  // Sync markers with the live driver list (positions refresh every 10s).
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const seen = new Set<number>();
    for (const d of drivers) {
      seen.add(d.id);
      const selected = d.id === selectedId;
      const icon = L.divIcon({
        className: "",
        html: `<div class="pin-fleet${selected ? " pin-fleet--on" : ""}">${initialsOf(d.name)}</div>`,
        iconSize: [30, 30],
        iconAnchor: [15, 15],
      });
      const existing = markersRef.current.get(d.id);
      if (existing) {
        existing.setLatLng([d.lat, d.lng]);
        existing.setIcon(icon);
      } else {
        const marker = L.marker([d.lat, d.lng], { icon }).addTo(map);
        marker.bindTooltip(`${d.name} · ${d.vehicle} ${d.plate} — ${d.lastSeenLabel}`, {
          direction: "top",
          offset: [0, -18],
        });
        marker.on("click", () => onSelectRef.current(d.id));
        markersRef.current.set(d.id, marker);
      }
    }
    for (const [id, marker] of markersRef.current) {
      if (!seen.has(id)) {
        marker.remove();
        markersRef.current.delete(id);
      }
    }
    if (drivers.length > 0) {
      map.fitBounds(
        L.latLngBounds(drivers.map((d) => [d.lat, d.lng] as [number, number])),
        { padding: [32, 32], maxZoom: 15 },
      );
    } else {
      map.setView(SINGAPORE, 11);
    }
  }, [drivers, selectedId]);

  if (unavailable) {
    return (
      <p className="rounded-[var(--radius)] bg-[var(--surface-alt)] px-3 py-2.5 text-sm text-[var(--dim)]">
        The live map can&rsquo;t load on this device — the drivers are listed below instead.
      </p>
    );
  }

  return (
    <>
      <div
        ref={containerRef}
        role="img"
        aria-label="Live map of on-duty drivers"
        className={`${large ? "h-[62vh] min-h-[340px]" : "h-64"} w-full overflow-hidden rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-alt)]`}
      />
      {drivers.length === 0 && (
        <p className="mt-2 rounded-[var(--radius)] bg-[var(--surface-alt)] px-3 py-2.5 text-sm text-[var(--dim)]">
          No live driver positions yet — drivers appear here once they go on duty and share a
          position.
        </p>
      )}
    </>
  );
}

export type PickedPoint = { lat: number; lng: number };

// ---------------------------------------------------------------------------
// Click-to-pick support for the Admin live map's "Set location" flow.
//
// Unlike the space version, the standalone map is Leaflet, which reports
// map clicks with real coordinates — so this picker needs none of the
// space's fixed-camera + Web Mercator maths. The admin can pan and zoom
// to find the spot, and the tapped point's coordinates are exact wherever
// the camera is. The drivers who already have a recorded position are
// drawn as context pins so the admin can place the new pin against them;
// tapping a point drops a draft pin there and reports its coordinates
// up. The parent shows the numbers and owns the confirm / cancel step
// (nothing is saved from here). On surfaces where the map cannot run it
// degrades to the same note the fleet map shows.
// ---------------------------------------------------------------------------

export function FleetMapPicker({
  drivers,
  picked,
  onPick,
  large = false,
}: {
  drivers: { id: number; name: string; lat: number; lng: number }[];
  picked: PickedPoint | null;
  onPick: (point: PickedPoint) => void;
  // Rendered taller — used by the Admin Dashboard's full-screen map
  // overlay, which shows this same picker bigger. Default stays h-72.
  large?: boolean;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const draftRef = useRef<L.Marker | null>(null);
  const contextRef = useRef(new Map<number, L.Marker>());
  const onPickRef = useRef(onPick);
  onPickRef.current = onPick;
  const [unavailable, setUnavailable] = useState(false);

  // Create the map once. The camera starts on the drivers who already
  // have a position when there are any, and on the whole of Singapore
  // when there are none; after that the admin is free to pan and zoom.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    let map: L.Map | null = null;
    try {
      map = L.map(el);
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution:
          '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      }).addTo(map);
      if (drivers.length > 0) {
        map.fitBounds(
          L.latLngBounds(drivers.map((d) => [d.lat, d.lng] as [number, number])),
          { padding: [40, 40], maxZoom: 14 },
        );
      } else {
        map.setView(SINGAPORE, 11);
      }
      map.on("click", (e: L.LeafletMouseEvent) => {
        onPickRef.current({ lat: e.latlng.lat, lng: e.latlng.lng });
      });
      mapRef.current = map;
      // The map can mount inside a hidden tab; re-check size once laid out.
      const t = setTimeout(() => map?.invalidateSize(), 150);
      return () => {
        clearTimeout(t);
        map?.remove();
        mapRef.current = null;
        draftRef.current = null;
        contextRef.current.clear();
      };
    } catch {
      setUnavailable(true);
      return undefined;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The full-screen overlay mounts this picker at a much taller size —
  // re-check the size once laid out so the tiles fill the container.
  useEffect(() => {
    const t = setTimeout(() => mapRef.current?.invalidateSize(), 150);
    return () => clearTimeout(t);
  }, [large]);

  // Context pins for the drivers who already have a recorded position.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const seen = new Set<number>();
    for (const d of drivers) {
      seen.add(d.id);
      const icon = L.divIcon({
        className: "",
        html: `<div class="pin-fleet">${initialsOf(d.name)}</div>`,
        iconSize: [30, 30],
        iconAnchor: [15, 15],
      });
      const existing = contextRef.current.get(d.id);
      if (existing) {
        existing.setLatLng([d.lat, d.lng]);
        existing.setIcon(icon);
      } else {
        const marker = L.marker([d.lat, d.lng], { icon }).addTo(map);
        marker.bindTooltip(d.name, { direction: "top", offset: [0, -18] });
        contextRef.current.set(d.id, marker);
      }
    }
    for (const [id, marker] of contextRef.current) {
      if (!seen.has(id)) {
        marker.remove();
        contextRef.current.delete(id);
      }
    }
  }, [drivers]);

  // The draft pin follows the picked point; clearing the pick removes it.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (!picked) {
      draftRef.current?.remove();
      draftRef.current = null;
      return;
    }
    const icon = L.divIcon({
      className: "",
      html: `<div class="pin-fleet">+</div>`,
      iconSize: [30, 30],
      iconAnchor: [15, 15],
    });
    if (draftRef.current) {
      draftRef.current.setLatLng([picked.lat, picked.lng]);
      draftRef.current.setIcon(icon);
    } else {
      draftRef.current = L.marker([picked.lat, picked.lng], { icon }).addTo(map);
    }
  }, [picked]);

  if (unavailable) {
    return (
      <p className="rounded-[var(--radius)] bg-[var(--surface-alt)] px-3 py-2.5 text-sm text-[var(--dim)]">
        The map can&rsquo;t load on this device, so a location can&rsquo;t be picked here —
        the driver&rsquo;s pin will appear once their own app shares a position.
      </p>
    );
  }

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label="Drop the pin here — tap a point on the map, or press Enter to use the centre of the map"
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          const map = mapRef.current;
          if (!map) return;
          const centre = map.getCenter();
          onPickRef.current({ lat: centre.lat, lng: centre.lng });
        }
      }}
    >
      <div
        ref={containerRef}
        role="img"
        aria-label="Map of Singapore — tap the map to drop the pin"
        className={`${large ? "h-[62vh] min-h-[340px]" : "h-72"} w-full cursor-crosshair overflow-hidden rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-alt)]`}
      />
      <p className="sr-only">Location picker map. Tap a point to drop the pin where the driver is.</p>
    </div>
  );
}
