import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim, fileToBase64 } from "./space-shims";
import { FIELDS } from "./fields.generated";
import { api, type ApiResponse } from "./api";
import { parseImportFile, previewRows, TEMPLATE_CSV, type PreviewRow } from "./driverImport";
import { buildAiOffice, suggestedDrafts, type AiDeskStatus } from "./aiOffice";
import { RouteMap, type RoutePlace } from "./RouteMap";
import { FleetMap, FleetMapPicker } from "./FleetMap";
import vehicleMotorcycleImg from "./assets/vehicle-motorcycle.png";
import vehicleCarImg from "./assets/vehicle-car.png";
import vehicleMpvImg from "./assets/vehicle-mpv.png";
import vehicleVan17Img from "./assets/vehicle-van17.png";
import vehicleVan24Img from "./assets/vehicle-van24.png";
import vehicleLorry10Img from "./assets/vehicle-lorry10.png";
import vehicleLorry14Img from "./assets/vehicle-lorry14.png";
import vehicleLorry24Img from "./assets/vehicle-lorry24.png";
import vehicleBikeTowingImg from "./assets/vehicle-bike-towing.png";
import vehicleCarTowingImg from "./assets/vehicle-car-towing.png";
import driverHeroImg from "./assets/driver-hero.png";


type Order = ApiResponse<typeof api, "listOrders">["orders"][number];
type DriverAccount = ApiResponse<typeof api, "loginDriver">["driver"];
type SubagentAccount = ApiResponse<typeof api, "loginSubagent">["subagent"];
type CustomerAccount = ApiResponse<typeof api, "loginCustomer">["customer"];
type Point = { address: string; lat: number | null; lng: number | null; unit: string };

const EMPTY_POINT: Point = { address: "", lat: null, lng: null, unit: "" };

// Address shown with its level & unit number when one was given, so the
// driver can find the exact door (e.g. "852 JURONG WEST STREET 81 · #05-12").
function addrWithUnit(address: string, unit: string): string {
  return unit.trim() ? `${address} · ${unit.trim()}` : address;
}

// The booking form asks for the level and unit number in two separate boxes
// (like the reference page: Level "09", Unit Number "453"), while orders keep
// storing the one combined string ("#09-453"). These two helpers convert
// between the shapes; a stored value that doesn't split cleanly (older
// free-text entries) is kept whole in the Unit Number box so nothing is lost.
function parseUnit(unit: string): { level: string; unitNo: string } {
  const clean = unit.trim().replace(/^#+/, "").trim();
  if (!clean) return { level: "", unitNo: "" };
  const dash = clean.indexOf("-");
  if (dash > 0) {
    return { level: clean.slice(0, dash).trim(), unitNo: clean.slice(dash + 1).trim() };
  }
  return { level: "", unitNo: clean };
}

function composeUnit(level: string, unitNo: string): string {
  const l = level.trim();
  const u = unitNo.trim();
  if (l && u) return `#${l}-${u}`;
  if (u) return `#${u}`;
  if (l) return `#${l}`;
  return "";
}

const VEHICLES = [
  { key: "ebike", name: "E-bike", desc: "Small parcel only", capacity: "Small parcel only", base: "$8.00", img: vehicleMotorcycleImg },
  { key: "motorcycle", name: "Courier", desc: "Documents, food & small parcels", capacity: "Up to 10 kg", base: "$8.00", img: vehicleMotorcycleImg },
  { key: "car", name: "Car", desc: "Boxes, groceries & medium items", capacity: "Up to 20 kg", base: "$13.00", img: vehicleCarImg },
  { key: "mpv", name: "MPV", desc: "Bigger loads than a car, still under 25 kg", capacity: "Weight < 25 kg", base: "$18.00", img: vehicleMpvImg },
  { key: "van17", name: "Van 1.7m", desc: "Furniture & appliances", capacity: "Cargo height 1.7 m", base: "$28.00", img: vehicleVan17Img },
  { key: "van24", name: "Van 2.4m", desc: "Bulky items & office moves", capacity: "Cargo height 2.4 m", base: "$38.00", img: vehicleVan24Img },
  { key: "lorry10", name: "Lorry 10ft", desc: "House moves & pallet loads", capacity: "10 ft cargo bed", base: "$45.00", img: vehicleLorry10Img },
  { key: "lorry14", name: "Lorry 14ft", desc: "Large moves & heavy cargo", capacity: "14 ft cargo bed", base: "$65.00", img: vehicleLorry14Img },
  { key: "lorry24", name: "Lorry 24ft", desc: "Full house & warehouse moves", capacity: "24 ft cargo bed", base: "$95.00", img: vehicleLorry24Img },
  { key: "bike_towing", name: "Bike Towing", desc: "Flatbed towing for a broken-down motorcycle", capacity: "1 motorcycle", base: "$50.00", img: vehicleBikeTowingImg },
  { key: "car_towing", name: "Car Towing", desc: "Flatbed towing for a broken-down car", capacity: "1 car", base: "$80.00", img: vehicleCarTowingImg },
] as const;

const ADDONS = [
  { key: "helper", name: "Extra helper", desc: "One helper to load and unload with the driver", price: 2500 },
  { key: "door_to_door", name: "Door-to-door", desc: "Pickup and drop-off at the unit, not the kerb", price: 1200 },
  { key: "trolley", name: "Trolley", desc: "Driver brings a trolley for heavy items", price: 800 },
  { key: "wrapping", name: "Wrapping service", desc: "Protective wrap for furniture and fragile items", price: 1000 },
] as const;

// Delivery speed tiers, shown under the vehicle grid like the reference app.
// Prices are computed from the quote's subtotal with the server's own model:
// Priority +40%, Pooling −22.5%, each rounded to the nearest 10 cents.
const SPEED_TIERS = [
  { key: "priority", name: "Priority", desc: "Match faster for quick deliveries", multiplier: 1.4 },
  { key: "regular", name: "Regular", desc: "Standard matching and delivery", multiplier: 1 },
  { key: "pooling", name: "Pooling", desc: "Pick up within 2h, deliver within 4h", multiplier: 0.775 },
] as const;

type SpeedKey = (typeof SPEED_TIERS)[number]["key"];

function speedName(key: string): string {
  return SPEED_TIERS.find((t) => t.key === key)?.name ?? "Regular";
}

// The signed speed adjustment for a subtotal, mirroring the server's quote.
function speedFeeFor(subtotalCents: number, multiplier: number): number {
  return Math.round((subtotalCents * (multiplier - 1)) / 10) * 10;
}

function money(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

// Singapore-dollar format used on the driver Wallet / Mission screens,
// matching the reference app's "S$13.24" style.
function sgd(cents: number): string {
  return `S$${(cents / 100).toFixed(2)}`;
}

// The fare shown for an order on the Staff pages: a cancelled order
// always displays $0.00, whatever fare was quoted for it — display
// only, the stored fare is never changed.
function orderFareCents(status: string, totalCents: number): number {
  return status === "cancelled" ? 0 : totalCents;
}

// Card brand from the digits typed into the HitPay card form, shown live
// as the customer types. Mirrors the server's detection; the server's
// result is what gets stored on the order.
function detectCardBrand(digits: string): string {
  if (digits.startsWith("4")) return "Visa";
  if (/^5[1-5]/.test(digits) || /^2[2-7]/.test(digits)) return "Mastercard";
  if (/^3[47]/.test(digits)) return "American Express";
  if (/^6/.test(digits)) return "Discover";
  return "";
}

// The payment method as shown on order details: card payments name the
// brand and last 4 digits recorded through the HitPay gateway. Orders
// paid on HitPay's hosted checkout have no brand/last 4 here (the card
// never touched this app), so they are named as HitPay payments.
function paymentMethodLabel(o: Order): string {
  if (o.paymentMethod === "Card" && o.cardLast4) {
    return `Card · ${o.cardBrand ?? "Card"} •••• ${o.cardLast4}`;
  }
  if (o.paymentMethod === "Card" && o.paymentGateway === "HitPay" && o.paymentRef) {
    return "Card · HitPay";
  }
  return o.paymentMethod;
}

// Short payment label for the incoming-job card's bottom row.
function paymentShortLabel(o: Order): string {
  if (o.paymentMethod === "Card" && o.cardLast4) {
    return `Card •••• ${o.cardLast4}`;
  }
  return o.paymentMethod;
}

// How an order's fare was paid, in words, for driver job cards. Card
// payments name the card brand and last 4 digits and the HitPay gateway.
function paymentNote(o: Order): string {
  if (o.paymentMethod === "Cash") return "Fare collected in cash";
  if (o.paymentMethod === "Card" && o.cardLast4) {
    return `Paid by card · ${o.cardBrand ?? "Card"} •••• ${o.cardLast4} via HitPay`;
  }
  if (o.paymentMethod === "Card" && o.paymentGateway === "HitPay" && o.paymentRef) {
    return "Paid by card via HitPay";
  }
  return `Fare paid by ${o.paymentMethod.toLowerCase()}`;
}

function titleCaseWords(s: string): string {
  return s
    .toLowerCase()
    .split(/\s+/)
    .map((w) => (w ? w.charAt(0).toUpperCase() + w.slice(1) : w))
    .join(" ");
}

// Street-type words that end the locality part of a Singapore address.
const STREET_TYPE_WORDS = [
  "STREET", "ST", "ROAD", "RD", "AVENUE", "AVE", "AV", "DRIVE", "DR",
  "LANE", "LN", "CRESCENT", "CRES", "TERRACE", "TER", "PLACE", "PL",
  "WALK", "WAY", "TURN", "CLOSE", "CIRCLE", "LOOP", "RISE", "PARK",
  "HEIGHTS", "VIEW", "GREEN", "LINK", "SQUARE", "EXPRESSWAY",
  "HIGHWAY", "BOULEVARD", "PARKWAY",
];

// Short area name for the driver incoming-job cards, like the reference
// app's "Bukit Batok" / "Lorong Chuan" / "Jurong West": the locality words
// of the saved address without the block number, street type or postal
// code. Derived from the address itself; the full address stays one tap
// away in the card's job details.
function shortArea(address: string): string {
  if (/^current location/i.test(address)) return "Current location";
  const cleaned = address.toUpperCase().replace(/\s*SINGAPORE\s+\d{6}.*$/, "");
  const firstPart = (cleaned.split(",")[0] ?? "").trim();
  const words = firstPart
    .replace(/[^A-Z0-9' ]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  // Drop a leading block number ("852 JURONG WEST…" → "JURONG WEST…").
  const start = words.length > 1 && /^\d/.test(words[0] ?? "") ? 1 : 0;
  const typeIdx = words.findIndex((w, i) => i > start && STREET_TYPE_WORDS.includes(w));
  const area = words.slice(start, typeIdx === -1 ? undefined : typeIdx).join(" ").trim();
  if (!area) return titleCaseWords(firstPart) || address;
  return titleCaseWords(area);
}

// ---------------------------------------------------------------------------
// Live driver tracking helpers
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// New-job alert sound (Driver side only)
// ---------------------------------------------------------------------------
// A bright two-tone chime generated with WebAudio — no audio file needed —
// repeated three times so it is hard to miss. The AudioContext is created
// lazily and resumed from the "Go Online" tap (a user gesture), because
// browsers refuse to start audio before the user has interacted.
let newJobAudioCtx: AudioContext | null = null;
function primeNewJobAudio(): AudioContext | null {
  try {
    if (!newJobAudioCtx) {
      const Ctor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!Ctor) return null;
      newJobAudioCtx = new Ctor();
    }
    if (newJobAudioCtx.state === "suspended") void newJobAudioCtx.resume();
    return newJobAudioCtx;
  } catch {
    return null;
  }
}

function playNewJobAlertSound() {
  const ctx = primeNewJobAudio();
  if (!ctx) return;
  const start = ctx.currentTime + 0.02;
  // Three rounds of a two-tone chime (low–high), each tone ~0.2s.
  for (let round = 0; round < 3; round++) {
    const t0 = start + round * 0.85;
    const tones: [number, number][] = [
      [0, 988],
      [0.22, 1319],
    ];
    for (const [offset, freq] of tones) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      const t = t0 + offset;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.25, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.22);
    }
  }
}

function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

function timeAgo(iso: string, nowMs: number): string {
  const secs = Math.max(0, Math.round((nowMs - new Date(iso).getTime()) / 1000));
  if (secs < 10) return "just now";
  if (secs < 60) return `${secs} sec ago`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.floor(mins / 60);
  return `${hrs} hr ago`;
}

const TRACKING_STATUSES = ["accepted", "at_pickup", "picked_up"];

// The place the driver is heading to next, used for the tracking map's
// driver line and the "distance to …" readout. Null when that place has no
// confirmed coordinates.
function nextDestination(o: Order): { label: string; lat: number; lng: number } | null {
  if (o.status === "accepted" || o.status === "at_pickup") {
    return o.pickupLat != null && o.pickupLng != null
      ? { label: "pickup", lat: o.pickupLat, lng: o.pickupLng }
      : null;
  }
  if (o.status === "picked_up") {
    const stop = o.stops.find((s) => s.lat != null && s.lng != null);
    if (stop && stop.lat != null && stop.lng != null) {
      return { label: "the next stop", lat: stop.lat, lng: stop.lng };
    }
    return o.dropoffLat != null && o.dropoffLng != null
      ? { label: "drop-off", lat: o.dropoffLat, lng: o.dropoffLng }
      : null;
  }
  return null;
}

function fmtTime(iso: string | null): string {
  if (!iso) return "";
  return new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(iso));
}

// ---------------------------------------------------------------------------
// Address field with Google-Maps-style live address autocomplete
// ---------------------------------------------------------------------------

function AddressField({
  label,
  marker,
  placeholder,
  value,
  onChange,
  allowGps,
  allowTypedAddress,
  subLines,
  children,
}: {
  label: string;
  marker: ReactNode;
  placeholder: string;
  value: Point;
  onChange: (p: Point) => void;
  allowGps?: boolean;
  // When set, the suggestions panel always offers "Use this address as
  // typed" while the customer is typing an unconfirmed address — not
  // only when the search finds no matches, but also alongside partial
  // matches and when the search itself fails — so the customer can
  // always book with their own address exactly as they typed it. Only
  // the final Drop-off field sets this; pickup and stops keep the
  // no-matches-only fallback.
  allowTypedAddress?: boolean;
  // Extra lines rendered under the address inside the same route-card row —
  // the sender/recipient name and contact number for pickup and drop-off.
  subLines?: ReactNode;
  children: (bind: {
    "aria-label": string;
    className: string;
    placeholder: string;
    value: string;
    onFocus: () => void;
    onChange: (e: { target: { value: string } }) => void;
  }) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const [debounced, setDebounced] = useState(value.address);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value.address), 250);
    return () => clearTimeout(t);
  }, [value.address]);

  // Google-Maps-style autocomplete: suggestions stream in as you type
  // (partial, lowercase and abbreviated queries all match on the server),
  // and the previous list stays on screen while the next one loads so the
  // panel never flickers empty between keystrokes.
  const search = useQuery({
    queryKey: ["address-search", debounced],
    queryFn: () => api.searchAddress({ query: debounced.trim() }),
    enabled: open && debounced.trim().length >= 2 && value.lat == null,
    staleTime: 60_000,
    placeholderData: keepPreviousData,
  });

  const results = search.data?.results ?? [];
  const showPanel = open && value.address.trim().length >= 2 && value.lat == null;

  // Keyboard navigation through the suggestion list, like Google Maps:
  // ArrowUp/ArrowDown move the highlight, Enter picks the highlighted
  // suggestion (or the first one), Escape closes the panel.
  const [activeIdx, setActiveIdx] = useState(-1);
  useEffect(() => {
    setActiveIdx(-1);
  }, [debounced]);
  function pickResult(r: (typeof results)[number]) {
    onChange({ address: r.address, lat: r.lat, lng: r.lng, unit: value.unit });
    setOpen(false);
  }
  function onSearchKeyDown(e: ReactKeyboardEvent) {
    if (!showPanel) return;
    if (e.key === "ArrowDown" && results.length > 0) {
      e.preventDefault();
      setActiveIdx((i) => (i + 1) % results.length);
    } else if (e.key === "ArrowUp" && results.length > 0) {
      e.preventDefault();
      setActiveIdx((i) => (i <= 0 ? results.length - 1 : i - 1));
    } else if (e.key === "Enter" && results.length > 0) {
      e.preventDefault();
      const target = results[activeIdx >= 0 ? activeIdx : 0] ?? results[0];
      if (target) pickResult(target);
    }
  }

  // The results panel must never trap the form: tapping anywhere outside
  // this field (another field, the Level/Unit boxes, empty space) or
  // pressing Escape closes it, so the fields below stay reachable.
  useEffect(() => {
    if (!open) return;
    function onPointerDown(e: PointerEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  // GPS: fill this field from the device's current location. Coordinates are
  // reverse-geocoded to a street address; if no address matches, the point
  // is still saved with its real coordinates so the fare stays exact.
  const [locating, setLocating] = useState(false);
  const [gpsError, setGpsError] = useState("");
  const [gpsNote, setGpsNote] = useState("");
  const reverse = useMutation({
    mutationFn: async (pos: { lat: number; lng: number }) => await api.reverseGeocode(pos),
    onSuccess: (res, pos) => {
      setLocating(false);
      setGpsError("");
      onChange({
        address:
          res.address ?? `Current location (${pos.lat.toFixed(5)}, ${pos.lng.toFixed(5)})`,
        lat: pos.lat,
        lng: pos.lng,
        unit: value.unit,
      });
      setOpen(false);
      setGpsNote(
        res.address
          ? ""
          : "GPS found you, but no street address matched this spot — the location is saved as your current position, so the fare still uses the exact place.",
      );
    },
    onError: () => {
      setLocating(false);
      setGpsError("Couldn't look up the address for your GPS position — search or type it instead.");
    },
  });

  function useMyLocation() {
    setGpsError("");
    setGpsNote("");
    if (!("geolocation" in navigator)) {
      setGpsError("GPS isn't available on this device — search or type the address instead.");
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => reverse.mutate({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
      (err) => {
        setLocating(false);
        setGpsError(
          err.code === err.PERMISSION_DENIED
            ? "Location permission was denied — allow location access for this app, or search for the address instead."
            : err.code === err.TIMEOUT
              ? "GPS took too long to find you — try again, or search for the address."
              : "Couldn't get your GPS location — search or type the address instead.",
        );
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 },
    );
  }

  // Level and Unit Number are two separate boxes (see parseUnit/composeUnit);
  // they stay the source of truth while typing, and re-split whenever the
  // stored unit changes from outside (route swap, GPS fill).
  const [level, setLevel] = useState(() => parseUnit(value.unit).level);
  const [unitNo, setUnitNo] = useState(() => parseUnit(value.unit).unitNo);
  const lastUnit = useRef(value.unit);
  useEffect(() => {
    if (value.unit !== lastUnit.current) {
      const parts = parseUnit(value.unit);
      setLevel(parts.level);
      setUnitNo(parts.unitNo);
      lastUnit.current = value.unit;
    }
  }, [value.unit]);

  function updateUnit(nextLevel: string, nextUnitNo: string) {
    setLevel(nextLevel);
    setUnitNo(nextUnitNo);
    const composed = composeUnit(nextLevel, nextUnitNo);
    lastUnit.current = composed;
    onChange({ ...value, unit: composed });
  }

  const fieldSlug = label.replace(/\s+/g, "-").toLowerCase();
  const levelId = `level-${fieldSlug}`;
  const unitNoId = `unit-number-${fieldSlug}`;

  return (
    <div ref={rootRef} className="relative flex gap-3">
      <div className="flex w-6 shrink-0 flex-col items-center pt-2" aria-hidden="true">
        {marker}
      </div>
      <div className="relative min-w-0 flex-1">
        <span className="sr-only">{label}</span>
        {/* The results panel hangs off this wrapper, directly under the
            address box it belongs to — never over the fields below.
            Losing focus to a control outside this wrapper (e.g. tabbing
            into Level) also closes it. A null relatedTarget means a tap
            landed inside the panel itself, which handles its own close. */}
        <div
          className="relative"
          onKeyDown={onSearchKeyDown}
          onBlur={(e) => {
            if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node)) {
              setOpen(false);
            }
          }}
        >
        <div className="flex items-start gap-1.5">
          {children({
            "aria-label": label,
            className:
              "min-w-0 flex-1 border-0 bg-transparent px-0 py-1 text-lg font-bold text-[var(--text)] outline-none placeholder:font-semibold placeholder:text-[var(--dim)]",
            placeholder,
            value: value.address,
            onFocus: () => setOpen(true),
            onChange: (e) => {
              onChange({ address: e.target.value, lat: null, lng: null, unit: value.unit });
              setOpen(true);
            },
          })}
          {value.address.trim() !== "" && (
            <button
              type="button"
              aria-label={`Clear ${label.toLowerCase()} address`}
              className="mt-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[var(--dim)] hover:bg-[var(--surface-alt)]"
              onClick={() => {
                onChange({ address: "", lat: null, lng: null, unit: value.unit });
                setOpen(false);
              }}
            >
              <svg viewBox="0 0 24 24" className="h-4.5 w-4.5" aria-hidden="true">
                <g className="stroke-current fill-none stroke-[2.2] stroke-linecap-round">
                  <path d="M6 6l12 12M18 6L6 18" />
                </g>
              </svg>
            </button>
          )}
        </div>
        {showPanel && (
          <div
            role="listbox"
            aria-label={`${label} suggestions`}
            className="absolute top-full right-0 left-0 z-20 mt-1 max-h-80 overflow-y-auto rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] py-1 shadow-lg"
          >
            {/* Fields with allowTypedAddress (the final Drop-off) always
                offer the address exactly as typed at the top of the panel
                — while suggestions are still loading, alongside partial
                matches, and when the search failed — so the customer is
                never forced to pick a suggestion that is not their
                address. It is hidden only in the settled no-matches
                state, where the "No matches" block below offers the same
                choice. Picking it just closes the panel: the typed text
                (with its Level / Unit Number) is what gets booked. */}
            {allowTypedAddress && (results.length > 0 || search.isFetching || !search.data) && (
              <button
                type="button"
                aria-label="Use this address as typed"
                className="flex w-full items-start gap-2.5 border-b border-[var(--border)] px-3 py-2.5 text-left hover:bg-[var(--surface-alt)]"
                onClick={() => setOpen(false)}
              >
                <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--surface-alt)] text-[var(--accent-dark)] [&>svg]:h-4 [&>svg]:w-4">
                  <DropoffPin />
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-[15px] font-semibold text-[var(--text)]">
                    {value.address.trim()}
                  </span>
                  <span className="block text-xs font-semibold text-[var(--accent-dark)]">
                    Use this address as typed
                  </span>
                </span>
              </button>
            )}
            {search.isFetching && results.length === 0 && (
              <p className="px-3 py-2.5 text-sm text-[var(--dim)]">Searching…</p>
            )}
            {!search.isFetching && results.length === 0 && search.data && (
              <div className="px-3 py-2.5">
                <p className="text-sm text-[var(--dim)]">
                  No matches. You can still book this address exactly as typed.
                </p>
                <button
                  type="button"
                  className="mt-1.5 font-display text-sm font-bold text-[var(--accent-dark)]"
                  onClick={() => setOpen(false)}
                >
                  Use this address as typed
                </button>
              </div>
            )}
            {results.map((r, i) => (
              <button
                key={r.address}
                type="button"
                role="option"
                aria-selected={i === activeIdx}
                className={`flex w-full items-start gap-2.5 px-3 py-2.5 text-left ${
                  i === activeIdx ? "bg-[var(--surface-alt)]" : "hover:bg-[var(--surface-alt)]"
                }`}
                onMouseEnter={() => setActiveIdx(i)}
                onClick={() => pickResult(r)}
              >
                <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--surface-alt)] text-[var(--dim)] [&>svg]:h-4 [&>svg]:w-4">
                  <DropoffPin />
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-[15px] text-[var(--text)]">
                    {highlightMatch(r.title, debounced)}
                  </span>
                  <span className="block truncate text-xs text-[var(--dim)]">{r.detail}</span>
                </span>
              </button>
            ))}
            <p className="border-t border-[var(--border)] px-3 py-1.5 text-right text-[11px] text-[var(--dim)]">
              Suggestions by OneMap &amp; OpenStreetMap
            </p>
          </div>
        )}
        </div>
        {/* Level and Unit Number as two separate boxes under the address,
            like the reference page, with its "Optional - fill if HDB /
            condo" note. */}
        <div className="mt-2 grid grid-cols-2 gap-3">
          <div>
            <label htmlFor={levelId} className="text-sm font-semibold text-[var(--dim)]">
              Level
            </label>
            <input
              {...FIELDS.createOrder.pickup.unit}
              id={levelId}
              aria-label={`Level for ${label.toLowerCase()} (optional)`}
              inputMode="numeric"
              className="mt-1 w-full min-w-0 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-base text-[var(--text)] outline-none placeholder:text-[var(--dim)] focus:border-[var(--accent)]"
              placeholder="e.g. 09"
              value={level}
              onChange={(e) => updateUnit(e.target.value, unitNo)}
            />
          </div>
          <div>
            <label htmlFor={unitNoId} className="text-sm font-semibold text-[var(--dim)]">
              Unit Number
            </label>
            <input
              {...FIELDS.createOrder.pickup.unit}
              id={unitNoId}
              aria-label={`Unit number for ${label.toLowerCase()} (optional)`}
              inputMode="numeric"
              className="mt-1 w-full min-w-0 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-base text-[var(--text)] outline-none placeholder:text-[var(--dim)] focus:border-[var(--accent)]"
              placeholder="e.g. 453"
              value={unitNo}
              onChange={(e) => updateUnit(level, e.target.value)}
            />
          </div>
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
          <p className="text-sm text-[var(--dim)]">Optional - fill if HDB / condo</p>
          {allowGps && (
            <button
              type="button"
              onClick={useMyLocation}
              disabled={locating}
              aria-label={`Use my current GPS location for ${label.toLowerCase()}`}
              className="inline-flex items-center gap-1 py-1 text-sm font-semibold text-[var(--accent-dark)] disabled:opacity-60 [&>svg]:h-4 [&>svg]:w-4"
            >
              <LocateIcon />
              {locating ? "Finding your location…" : "Use my location"}
            </button>
          )}
        </div>
        {subLines}
        {gpsError && (
          <p role="alert" className="mt-1 text-sm font-medium text-red-600 dark:text-red-400">
            {gpsError}
          </p>
        )}
        {gpsNote && <p className="mt-1 text-xs text-[var(--dim)]">{gpsNote}</p>}
        {value.lat != null && (
          <p className="mt-0.5 text-xs font-medium text-[var(--green)]">Address confirmed — fare uses this exact location.</p>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Status helpers
// ---------------------------------------------------------------------------

const STATUS_LABEL: Record<string, string> = {
  searching: "Finding a driver",
  accepted: "Driver assigned",
  at_pickup: "Driver at pickup",
  picked_up: "On the way",
  delivered: "Delivered",
  cancelled: "Cancelled",
};

function StatusChip({ status }: { status: string }) {
  const color =
    status === "delivered"
      ? "bg-[var(--green)] text-white"
      : status === "cancelled"
        ? "bg-neutral-400 text-white"
        : "bg-[var(--accent)] text-white";
  return (
    <span className={`inline-block rounded-full px-2.5 py-1 text-xs font-bold ${color}`}>
      {STATUS_LABEL[status] ?? status}
    </span>
  );
}

// Downscales a camera photo to a JPEG payload the upload action accepts.
async function photoToPayload(
  file: File,
): Promise<{ dataBase64: string; mimeType: "image/jpeg" | "image/png" }> {
  try {
    const bitmap = await createImageBitmap(file);
    const maxSide = 1600;
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const g = canvas.getContext("2d");
    if (!g) throw new Error("Canvas unavailable");
    g.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
    const dataBase64 = dataUrl.split(",")[1] ?? "";
    if (!dataBase64) throw new Error("Could not read that photo");
    return { dataBase64, mimeType: "image/jpeg" };
  } catch {
    const { dataBase64, mimeType } = await fileToBase64(file);
    if (mimeType === "image/png") return { dataBase64, mimeType: "image/png" };
    if (mimeType === "image/jpeg") return { dataBase64, mimeType: "image/jpeg" };
    throw new Error("That photo format isn't supported — please retake the photo.");
  }
}

function CameraIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-6 w-6" aria-hidden="true">
      <g className="stroke-current fill-none stroke-[1.8] stroke-linecap-round stroke-linejoin-round">
        <path d="M4 8h3l2-2.5h6L17 8h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z" />
        <circle cx="12" cy="13.5" r="3.5" />
      </g>
    </svg>
  );
}

function directionsUrl(o: Order): string {
  const stops = o.stops.map((s) => encodeURIComponent(s.address)).join("|");
  const base = `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(o.pickupAddress)}&destination=${encodeURIComponent(o.dropoffAddress)}`;
  return stops ? `${base}&waypoints=${stops}` : base;
}

function NavArrowIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5 shrink-0" aria-hidden="true">
      <g className="stroke-current fill-none stroke-[1.8] stroke-linecap-round stroke-linejoin-round">
        <path d="M22 2 11 13" />
        <path d="M22 2 15 22l-4-9-9-4 20-7Z" />
      </g>
    </svg>
  );
}

// Google Maps directions to one exact address — level & unit included —
// with no origin, so Maps starts from the viewer's current position.
function placeDirectionsUrl(address: string, unit: string): string {
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(addrWithUnit(address, unit))}`;
}

// GPS navigation straight to the pickup point, so the driver is routed to
// the door the item is collected from.
function pickupDirectionsUrl(o: Order): string {
  return placeDirectionsUrl(o.pickupAddress, o.pickupUnit);
}

// Map pins for an order: only points whose location was confirmed (via
// OneMap search or GPS) can be pinned; typed-only addresses stay listed as
// text and still open in Google Maps through the route link. Every pinned
// place also carries its own directions link, so the place's row under the
// route map opens Google Maps directions to that place — the pickup row
// to the pickup, a stop row to that stop, the drop-off row to the
// drop-off — the same navigation the tappable "From:" address gives
// for the pickup.
function orderRoutePlaces(o: Order): RoutePlace[] {
  const places: RoutePlace[] = [];
  if (o.pickupLat != null && o.pickupLng != null) {
    places.push({
      label: "Pickup",
      address: o.pickupAddress,
      lat: o.pickupLat,
      lng: o.pickupLng,
      navHref: pickupDirectionsUrl(o),
    });
  }
  o.stops.forEach((s, i) => {
    if (s.lat != null && s.lng != null) {
      places.push({
        label: `Stop ${i + 1}`,
        address: s.address,
        lat: s.lat,
        lng: s.lng,
        navHref: placeDirectionsUrl(s.address, s.unit),
      });
    }
  });
  if (o.dropoffLat != null && o.dropoffLng != null) {
    places.push({
      label: "Drop-off",
      address: o.dropoffAddress,
      lat: o.dropoffLat,
      lng: o.dropoffLng,
      navHref: placeDirectionsUrl(o.dropoffAddress, o.dropoffUnit),
    });
  }
  return places;
}

function LocateIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5" aria-hidden="true">
      <g className="stroke-current fill-none stroke-[1.8] stroke-linecap-round stroke-linejoin-round">
        <circle cx="12" cy="12" r="3.2" />
        <circle cx="12" cy="12" r="7.5" />
        <path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2" />
      </g>
    </svg>
  );
}

// Route-card markers, in the style of the reference layout: a hollow orange
// ring for pickup and a filled orange pin for drop-off.
function PickupRing() {
  return <span className="block h-4 w-4 rounded-full border-[3.5px] border-[var(--accent)] bg-[var(--surface)]" />;
}

function DropoffPin() {
  return (
    <svg viewBox="0 0 24 24" className="h-6 w-6 text-[var(--accent)]" aria-hidden="true">
      <path
        fill="currentColor"
        d="M12 2a7 7 0 0 0-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 0 0-7-7Zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5Z"
      />
    </svg>
  );
}

// Google-Maps-style matched-text highlighting for a suggestion title: the
// words the user typed are shown in bold where they appear in the title.
function highlightMatch(text: string, query: string): ReactNode {
  const tokens = query
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length >= 2);
  if (tokens.length === 0) return text;
  const lower = text.toLowerCase();
  const spans: { start: number; end: number }[] = [];
  for (const tok of tokens) {
    let from = 0;
    for (;;) {
      const idx = lower.indexOf(tok, from);
      if (idx === -1) break;
      spans.push({ start: idx, end: idx + tok.length });
      from = idx + tok.length;
    }
  }
  if (spans.length === 0) return text;
  spans.sort((a, b) => a.start - b.start);
  const merged: { start: number; end: number }[] = [];
  for (const s of spans) {
    const last = merged[merged.length - 1];
    if (last && s.start <= last.end) {
      last.end = Math.max(last.end, s.end);
    } else {
      merged.push({ ...s });
    }
  }
  const out: ReactNode[] = [];
  let pos = 0;
  merged.forEach((s, i) => {
    if (s.start > pos) out.push(text.slice(pos, s.start));
    out.push(
      <span key={i} className="font-bold">
        {text.slice(s.start, s.end)}
      </span>,
    );
    pos = s.end;
  });
  if (pos < text.length) out.push(text.slice(pos));
  return out;
}

function ClockIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-4.5 w-4.5" aria-hidden="true">
      <g className="stroke-current fill-none stroke-[1.9] stroke-linecap-round stroke-linejoin-round">
        <circle cx="12" cy="13" r="7.5" />
        <path d="M12 9.5V13l2.5 1.5M9 3.5h6" />
      </g>
    </svg>
  );
}

function SwapIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5" aria-hidden="true">
      <g className="stroke-current fill-none stroke-[2] stroke-linecap-round stroke-linejoin-round">
        <path d="M8 4v13M8 4 4.5 7.5M8 4l3.5 3.5M16 20V7M16 20l3.5-3.5M16 20l-3.5-3.5" />
      </g>
    </svg>
  );
}

// Dashed connector between two route-card address rows, aligned under the
// markers (marker column is w-6, so its centre sits 12px in).
function ConnectorLine() {
  return <div aria-hidden="true" className="ml-[11px] h-4 border-l-2 border-dashed border-[var(--border)]" />;
}

function PhoneIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4" aria-hidden="true">
      <path
        className="stroke-current fill-none stroke-[1.8] stroke-linecap-round stroke-linejoin-round"
        d="M5 4h4l1.5 4.5L8 10a12 12 0 0 0 6 6l1.5-2.5L20 15v4a1.5 1.5 0 0 1-1.6 1.5C10.5 19.9 4.1 13.5 3.5 5.6A1.5 1.5 0 0 1 5 4Z"
      />
    </svg>
  );
}

function ChevronRightIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5" aria-hidden="true">
      <path className="stroke-current fill-none stroke-[2] stroke-linecap-round stroke-linejoin-round" d="m9 5 7 7-7 7" />
    </svg>
  );
}

// Bottom-nav and menu-row icons for the driver app's five tabs (Pickup,
// Record, Wallet, Mission, Profile), drawn in the same stroke style as the
// rest of the app.
function PickupNavIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-6 w-6" aria-hidden="true">
      <g className="stroke-current fill-none stroke-[1.8] stroke-linecap-round stroke-linejoin-round">
        <path d="M12 3v10m0 0 4-4m-4 4-4-4" />
        <path d="M4 16.5V19a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2.5" />
      </g>
    </svg>
  );
}

function RecordNavIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-6 w-6" aria-hidden="true">
      <g className="stroke-current fill-none stroke-[1.8] stroke-linecap-round stroke-linejoin-round">
        <rect x="5" y="3" width="14" height="18" rx="2" />
        <path d="M9 8h6M9 12h6M9 16h4" />
      </g>
    </svg>
  );
}

function WalletNavIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-6 w-6" aria-hidden="true">
      <g className="stroke-current fill-none stroke-[1.8] stroke-linecap-round stroke-linejoin-round">
        <rect x="3" y="6" width="18" height="13" rx="2.5" />
        <path d="M3 9.5h18" />
        <path d="M16.5 15h.01" />
      </g>
    </svg>
  );
}

function MissionNavIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-6 w-6" aria-hidden="true">
      <g className="stroke-current fill-none stroke-[1.8] stroke-linecap-round stroke-linejoin-round">
        <path d="M12 3l7 2.5V11c0 4.5-3 7.6-7 9-4-1.4-7-4.5-7-9V5.5Z" />
        <path d="m12 8 .9 1.9 2.1.3-1.5 1.5.35 2.1L12 12.8l-1.85 1-.35-2.1-1.5-1.5 2.1-.3Z" />
      </g>
    </svg>
  );
}

function ProfileNavIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-6 w-6" aria-hidden="true">
      <g className="stroke-current fill-none stroke-[1.8] stroke-linecap-round stroke-linejoin-round">
        <circle cx="12" cy="12" r="8.5" />
        <circle cx="12" cy="10" r="3.2" />
        <path d="M5.8 18.6a7 7 0 0 1 12.4 0" />
      </g>
    </svg>
  );
}

function TopUpIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-6 w-6" aria-hidden="true">
      <g className="stroke-current fill-none stroke-[1.8] stroke-linecap-round stroke-linejoin-round">
        <rect x="3" y="6" width="18" height="13" rx="2.5" />
        <path d="M12 9.5v6M9 12.5h6" />
      </g>
    </svg>
  );
}

function CashOutIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-6 w-6" aria-hidden="true">
      <g className="stroke-current fill-none stroke-[1.8] stroke-linecap-round stroke-linejoin-round">
        <rect x="3" y="6" width="18" height="13" rx="2.5" />
        <path d="M7.5 12.5h9m0 0-2.5-2.5m2.5 2.5-2.5 2.5" />
      </g>
    </svg>
  );
}

function BankIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-6 w-6" aria-hidden="true">
      <g className="stroke-current fill-none stroke-[1.8] stroke-linecap-round stroke-linejoin-round">
        <path d="M3 9.5 12 4l9 5.5" />
        <path d="M6 10.5V17M10 10.5V17M14 10.5V17M18 10.5V17" />
        <path d="M4 20h16" />
      </g>
    </svg>
  );
}

function SlipIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-6 w-6" aria-hidden="true">
      <g className="stroke-current fill-none stroke-[1.8] stroke-linecap-round stroke-linejoin-round">
        <path d="M6 3h12v18l-2-1.4-2 1.4-2-1.4L10 21l-2-1.4L6 21Z" />
        <path d="M9 8h6M9 12h6" />
      </g>
    </svg>
  );
}

function DiagnosticsIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-6 w-6" aria-hidden="true">
      <g className="stroke-current fill-none stroke-[1.8] stroke-linecap-round stroke-linejoin-round">
        <circle cx="10.5" cy="10.5" r="6.5" />
        <path d="m15.3 15.3 5 5M8 12.5v-2M10.5 12.5v-4M13 12.5v-3" />
      </g>
    </svg>
  );
}

function GiftIcon({ className = "h-6 w-6" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <g className="stroke-current fill-none stroke-[1.8] stroke-linecap-round stroke-linejoin-round">
        <rect x="4" y="10" width="16" height="4" />
        <path d="M6 14v6.5h12V14M12 10v10.5" />
        <path d="M12 10c-4 0-4.6-4-2.6-4.6C11.3 4.9 12 7 12 10Zm0 0c4 0 4.6-4 2.6-4.6C12.7 4.9 12 7 12 10Z" />
      </g>
    </svg>
  );
}

function StickerIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-6 w-6" aria-hidden="true">
      <g className="stroke-current fill-none stroke-[1.8] stroke-linecap-round stroke-linejoin-round">
        <circle cx="12" cy="9.5" r="5.5" />
        <path d="m9.2 14-1.4 6L12 17.8 16.2 20 14.8 14" />
        <path d="m12 6.8.75 1.55 1.7.25-1.25 1.2.3 1.7L12 10.7l-1.5.8.3-1.7-1.25-1.2 1.7-.25Z" />
      </g>
    </svg>
  );
}

function KitIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-6 w-6" aria-hidden="true">
      <g className="stroke-current fill-none stroke-[1.8] stroke-linecap-round stroke-linejoin-round">
        <rect x="3" y="8" width="18" height="11" rx="2" />
        <path d="M9 8V6a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2M3 13h18" />
      </g>
    </svg>
  );
}

function HelpIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-6 w-6" aria-hidden="true">
      <g className="stroke-current fill-none stroke-[1.8] stroke-linecap-round stroke-linejoin-round">
        <circle cx="12" cy="12" r="8.5" />
        <circle cx="12" cy="12" r="4" />
        <path d="m6.2 6.2 3.3 3.3M17.8 6.2l-3.3 3.3M6.2 17.8l3.3-3.3M17.8 17.8l-3.3-3.3" />
      </g>
    </svg>
  );
}

function StatsIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-6 w-6" aria-hidden="true">
      <g className="stroke-current fill-none stroke-[1.8] stroke-linecap-round stroke-linejoin-round">
        <path d="M4 4v16h16" />
        <path d="M8.5 16v-5M12.5 16V8M16.5 16v-8.5" />
      </g>
    </svg>
  );
}

function CoinIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-8 w-8" aria-hidden="true">
      <g className="stroke-current fill-none stroke-[1.8] stroke-linecap-round stroke-linejoin-round">
        <circle cx="12" cy="12" r="8.5" />
        <path d="M12 6.8v10.4M15 8.8c-.7-.7-1.7-1-3-1-1.6 0-2.9.8-2.9 2 0 2.9 5.9 1.5 5.9 3.9 0 1.2-1.4 2-3 2-1.3 0-2.4-.4-3-1.1" />
      </g>
    </svg>
  );
}

function StarIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5" aria-hidden="true">
      <path
        fill="currentColor"
        d="M12 3.5l2.5 5.2 5.7.7-4.2 3.9 1.1 5.6L12 16.2l-5.1 2.7L8 13.3 3.8 9.4l5.7-.7Z"
      />
    </svg>
  );
}

function PinSmallIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-4.5 w-4.5" aria-hidden="true">
      <g className="stroke-current fill-none stroke-[1.8] stroke-linecap-round stroke-linejoin-round">
        <path d="M12 21s-6.5-5.4-6.5-10.3A6.5 6.5 0 0 1 12 4a6.5 6.5 0 0 1 6.5 6.7C18.5 15.6 12 21 12 21Z" />
        <circle cx="12" cy="10.5" r="2.3" />
      </g>
    </svg>
  );
}

function PersonSmallIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-4.5 w-4.5" aria-hidden="true">
      <g className="stroke-current fill-none stroke-[1.8] stroke-linecap-round stroke-linejoin-round">
        <circle cx="12" cy="8.5" r="3.5" />
        <path d="M5 19.5a7.5 7.5 0 0 1 14 0" />
      </g>
    </svg>
  );
}

function ChatIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4" aria-hidden="true">
      <path
        className="stroke-current fill-none stroke-[1.8] stroke-linecap-round stroke-linejoin-round"
        d="M21 12a8 8 0 0 1-8 8H4l2.3-2.9A8 8 0 1 1 21 12Z"
      />
    </svg>
  );
}

// Payment-method and fare icons for the incoming-job cards, in the same
// stroke style: a banknote for Cash, a card for Card (Wallet reuses the
// bottom-nav wallet icon).
function CashIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-6 w-6" aria-hidden="true">
      <g className="stroke-current fill-none stroke-[1.8] stroke-linecap-round stroke-linejoin-round">
        <rect x="2.5" y="6" width="19" height="12" rx="2" />
        <circle cx="12" cy="12" r="2.8" />
        <path d="M6 9.2h.01M18 14.8h.01" />
      </g>
    </svg>
  );
}

function CardPayIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-6 w-6" aria-hidden="true">
      <g className="stroke-current fill-none stroke-[1.8] stroke-linecap-round stroke-linejoin-round">
        <rect x="2.5" y="5" width="19" height="14" rx="2" />
        <path d="M2.5 9.5h19M6 15h4" />
      </g>
    </svg>
  );
}

function BoostArrowIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5" aria-hidden="true">
      <path
        className="stroke-current fill-none stroke-[2.4] stroke-linecap-round stroke-linejoin-round"
        d="M12 20V6m0 0-5 5m5-5 5 5"
      />
    </svg>
  );
}

function ChevronDownIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4" aria-hidden="true">
      <path
        className="stroke-current fill-none stroke-[2] stroke-linecap-round stroke-linejoin-round"
        d="m5 9 7 7 7-7"
      />
    </svg>
  );
}

function fmtClock(iso: string): string {
  return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(
    new Date(iso),
  );
}

// ---------------------------------------------------------------------------
// In-app live chat (customer ↔ driver on one order)
// ---------------------------------------------------------------------------

function OrderChat({
  orderId,
  role,
  otherLabel,
}: {
  orderId: number;
  role: "customer" | "driver";
  otherLabel: string;
}) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState("");
  const [chatError, setChatError] = useState("");
  const chat = useQuery({
    queryKey: ["messages", orderId],
    queryFn: () => api.listMessages({ orderId }),
    refetchInterval: 4000,
  });
  const send = useMutation({
    mutationFn: async (body: string) => await api.sendMessage({ orderId, sender: role, body }),
    onSuccess: () => {
      setDraft("");
      setChatError("");
      queryClient.invalidateQueries({ queryKey: ["messages", orderId] });
    },
    onError: (e) => setChatError(e instanceof Error ? e.message : "Could not send the message."),
  });
  const list = chat.data?.messages ?? [];
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [list.length]);

  return (
    <div className="mt-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-alt)] p-3">
      <div
        ref={listRef}
        className="max-h-56 space-y-2 overflow-y-auto"
        aria-label={`Chat messages for order ${orderId}`}
      >
        {chat.isPending && <p className="text-sm text-[var(--dim)]">Loading chat…</p>}
        {!chat.isPending && list.length === 0 && (
          <p className="text-sm text-[var(--dim)]">
            No messages yet. Say hello to {role === "customer" ? "your driver" : "the customer"} —
            messages appear here for both sides.
          </p>
        )}
        {list.map((m) => {
          const mine = m.sender === role;
          return (
            <div key={m.id} className={`flex ${mine ? "justify-end" : "justify-start"}`}>
              <div
                className={`max-w-[80%] rounded-2xl px-3 py-2 text-sm ${
                  mine
                    ? "bg-[var(--accent)] text-white"
                    : "border border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
                }`}
              >
                <p>{m.body}</p>
                <p className={`mt-0.5 text-[11px] ${mine ? "text-white/80" : "text-[var(--dim)]"}`}>
                  {mine ? "You" : otherLabel} · {fmtClock(m.createdAt)}
                </p>
              </div>
            </div>
          );
        })}
      </div>
      <form
        className="mt-2 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const body = draft.trim();
          if (!body) {
            setChatError("Type a message first.");
            return;
          }
          send.mutate(body);
        }}
      >
        <input
          {...FIELDS.sendMessage.body}
          aria-label={`Message for order ${orderId}`}
          className="min-w-0 flex-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2.5 text-base text-[var(--text)] outline-none focus:border-[var(--accent)]"
          placeholder={`Message ${role === "customer" ? "your driver" : "the customer"}…`}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        <button
          type="submit"
          disabled={send.isPending}
          className="shrink-0 rounded-full bg-[var(--accent)] px-4 py-2.5 font-display text-sm font-extrabold text-white disabled:opacity-60"
        >
          Send
        </button>
      </form>
      {chatError && (
        <p role="alert" className="mt-1.5 text-sm font-medium text-red-600 dark:text-red-400">
          {chatError}
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// "Message Admin" support chat — the conversation between a customer or
// driver and the admin side. The SG Delivery assistant (AI) answers new
// messages automatically from the sender's real app data. Its bubbles
// are labelled as the assistant in the customer chat and the Admin
// inbox; in the driver chat they are presented as plain admin replies
// (see the aiAsAdmin prop on SupportMessageList). The human admin can
// read and reply in the same thread from the Admin inbox.
// ---------------------------------------------------------------------------

type SupportMessage = {
  id: string;
  sender: string;
  body: string;
  createdAt: string;
  // URL of a photo attached to the message (drivers can attach one),
  // or null when the message is text only.
  photoUrl: string | null;
};

// The label shown under a support-chat bubble. "ai" is the SG
// Delivery assistant; the customer chat and the Admin inbox label it
// as such, while the driver chat passes aiLabel "Admin" so automatic
// replies there read as plain admin replies.
function supportSenderLabel(
  sender: string,
  ownSender: string,
  participantLabel: string,
  aiLabel = "SG Delivery assistant · AI",
): string {
  if (sender === ownSender) return "You";
  if (sender === "ai") return aiLabel;
  if (sender === "admin") return "Admin";
  return participantLabel;
}

function SupportMessageList({
  messages,
  loading,
  ownSender,
  participantLabel,
  emptyText,
  ariaLabel,
  fill = false,
  aiAsAdmin = false,
}: {
  messages: SupportMessage[];
  loading: boolean;
  ownSender: string;
  participantLabel: string;
  emptyText: string;
  ariaLabel: string;
  // Fill mode: the list takes all the height its chat panel leaves
  // between the pinned header and the pinned message box, and only the
  // list itself scrolls (scrolling it never drags the page along).
  fill?: boolean;
  // Driver chat only: automatic ("ai") replies are presented exactly
  // like the human admin's replies — "Admin" label, same bubble
  // styling — with no AI or assistant mention. The customer chat and
  // the Admin inbox leave this off, so automatic replies stay
  // labelled there.
  aiAsAdmin?: boolean;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  // Auto-refresh (the inbox polls every 5s) only pins the scroll to
  // the newest message while already near the bottom — someone
  // scrolled up reading old messages is never yanked down.
  const nearBottomRef = useRef(true);
  useEffect(() => {
    const el = listRef.current;
    if (el && nearBottomRef.current) el.scrollTop = el.scrollHeight;
  }, [messages.length]);

  return (
    <div
      ref={listRef}
      onScroll={() => {
        const el = listRef.current;
        if (el) nearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 120;
      }}
      className={
        fill
          ? "min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain"
          : "max-h-80 space-y-2 overflow-y-auto"
      }
      aria-label={ariaLabel}
    >
      {loading && <p className="text-sm text-[var(--dim)]">Loading messages…</p>}
      {!loading && messages.length === 0 && <p className="text-sm text-[var(--dim)]">{emptyText}</p>}
      {messages.map((m) => {
        const mine = m.sender === ownSender;
        const isAi = m.sender === "ai" && !aiAsAdmin;
        const label = supportSenderLabel(
          m.sender,
          ownSender,
          participantLabel,
          aiAsAdmin ? "Admin" : undefined,
        );
        return (
          <div key={m.id} className={`flex ${mine ? "justify-end" : "justify-start"}`}>
            <div
              className={`max-w-[85%] rounded-2xl px-3 py-2 text-sm ${
                mine
                  ? "bg-[var(--accent)] text-white"
                  : isAi
                    ? "border border-[var(--green)] bg-[var(--surface)] text-[var(--text)]"
                    : "border border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
              }`}
            >
              {m.photoUrl && (
                <img
                  src={m.photoUrl}
                  alt={mine ? "Photo you sent in this conversation" : `Photo sent by ${label}`}
                  className="mb-1 max-h-56 w-full rounded-xl object-cover"
                />
              )}
              {m.body && <p>{m.body}</p>}
              <p className={`mt-0.5 text-[11px] ${mine ? "text-white/80" : "text-[var(--dim)]"}`}>
                {label} · {fmtClock(m.createdAt)}
              </p>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function SupportChatForm({
  draft,
  onDraftChange,
  onSend,
  sending,
  error,
  fieldProps,
  inputLabel,
  placeholder,
  leadingAction,
  aboveForm,
  canSendEmpty = false,
}: {
  draft: string;
  onDraftChange: (value: string) => void;
  onSend: (body: string) => void;
  sending: boolean;
  error: string;
  fieldProps: Record<string, unknown>;
  inputLabel: string;
  placeholder: string;
  // Optional control rendered in the form row before the message box
  // (the driver's photo button) and optional content rendered above
  // the row (the attached photo's preview).
  leadingAction?: ReactNode;
  aboveForm?: ReactNode;
  // True when the message can be sent with no words (the driver has a
  // photo attached) — the "Type a message first" check is then skipped.
  canSendEmpty?: boolean;
}) {
  const [localError, setLocalError] = useState("");
  const shownError = localError || error;
  return (
    <div>
      {aboveForm}
      <form
        className="mt-2 flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const body = draft.trim();
          if (!body && !canSendEmpty) {
            setLocalError("Type a message first.");
            return;
          }
          setLocalError("");
          onSend(body);
        }}
      >
        {leadingAction}
        <input
          {...fieldProps}
          aria-label={inputLabel}
          className="min-w-0 flex-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2.5 text-base text-[var(--text)] outline-none focus:border-[var(--accent)]"
          placeholder={placeholder}
          value={draft}
          onChange={(e) => onDraftChange(e.target.value)}
        />
        <button
          type="submit"
          disabled={sending}
          className="shrink-0 rounded-full bg-[var(--accent)] px-4 py-2.5 font-display text-sm font-extrabold text-white disabled:opacity-60"
        >
          {sending ? "Sending…" : "Send"}
        </button>
      </form>
      {shownError && (
        <p role="alert" className="mt-1.5 text-sm font-medium text-red-600 dark:text-red-400">
          {shownError}
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Chat page lock — while someone is in the middle of messaging on a
// "Message Admin" chat (a typed-but-unsent message in the box, a message
// sending, or — on the customer / driver side — the assistant's reply
// still on its way, which is the same send still pending), the page
// around the chat is locked: the tab bars, sign-out / log-out and the
// other ways off the page do nothing, so nobody leaves the conversation
// by accident. The one deliberate way out is the "Leave chat" button on
// the chat itself. Once the message is sent, the reply has arrived and
// the box is empty again, the chat reports not-busy and everything
// unlocks. Each chat reports its busy state up to the page that owns
// the navigation through this hook.
// ---------------------------------------------------------------------------

function useChatBusyReport(busy: boolean, onBusyChange?: (busy: boolean) => void) {
  const callbackRef = useRef(onBusyChange);
  callbackRef.current = onBusyChange;
  useEffect(() => {
    callbackRef.current?.(busy);
  }, [busy]);
  // Leaving the chat page for real (through "Leave chat") unmounts the
  // chat — always hand the page back unlocked.
  useEffect(
    () => () => {
      callbackRef.current?.(false);
    },
    [],
  );
}

// Stops the page itself from scrolling while the component is mounted:
// the chat panel is sized to the screen and only its message list
// scrolls, so the page behind it must not slide up and down either.
// Used by the driver's Admin-tab chat, where the chat is the whole tab.
function useLockPageScroll() {
  useEffect(() => {
    const body = document.body;
    const prevOverflow = body.style.overflow;
    const prevOverscroll = body.style.overscrollBehavior;
    body.style.overflow = "hidden";
    body.style.overscrollBehavior = "none";
    return () => {
      body.style.overflow = prevOverflow;
      body.style.overscrollBehavior = prevOverscroll;
    };
  }, []);
}

// The bar shown on a chat while it is keeping its page locked: it says
// why the tabs are paused and carries the one deliberate way out.
function ChatLockBar({ note, onLeave }: { note: string; onLeave: () => void }) {
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2 rounded-[var(--radius)] bg-[var(--surface-alt)] px-3 py-2.5">
      <p className="min-w-0 flex-1 text-sm text-[var(--text)]">{note}</p>
      <button
        type="button"
        onClick={onLeave}
        className="shrink-0 rounded-full border border-[var(--accent)] bg-[var(--surface)] px-4 py-2 font-display text-sm font-extrabold text-[var(--accent-dark)]"
      >
        Leave chat
      </button>
    </div>
  );
}

// The customer's "Message Admin" chat, shown at the top of My Orders.
function CustomerAdminChat({
  token,
  onBusyChange,
  onLeaveChat,
}: {
  token: string;
  onBusyChange: (busy: boolean) => void;
  onLeaveChat: () => void;
}) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState("");
  const [sendError, setSendError] = useState("");
  const chat = useQuery({
    queryKey: ["customer-admin-chat"],
    queryFn: () => api.getCustomerAdminChat({ token }),
    refetchInterval: 5000,
  });
  const send = useMutation({
    mutationFn: async (body: string) => await api.sendCustomerAdminMessage({ token, body }),
    onSuccess: (res) => {
      setDraft("");
      setSendError("");
      queryClient.setQueryData(["customer-admin-chat"], res);
    },
    onError: (e) => setSendError(e instanceof Error ? e.message : "Could not send the message."),
  });
  const data = chat.data;
  // Busy while a message is typed but unsent, sending, or waiting for
  // the assistant's reply (the reply is part of the send, so a pending
  // send is the wait). While busy, the page stays locked on this chat.
  const busy = draft.trim() !== "" || send.isPending;
  useChatBusyReport(busy, onBusyChange);
  return (
    // Fixed chat panel: the panel fills the screen under the page
    // header (safe-area top + the header's 144px + this tab's 8px top
    // padding), the header and the message box are pinned to its top
    // and bottom, and only the messages in between scroll.
    <section
      aria-label="Message Admin"
      className="flex flex-col rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4"
      style={{ height: "calc(100dvh - env(safe-area-inset-top, 0px) - 152px)" }}
    >
      <div className="shrink-0">
        <h2 className="font-display text-lg font-extrabold text-[var(--text)]">Message Admin</h2>
        {data && !data.aiRepliesEnabled && (
          <p className="mt-2 rounded-[var(--radius)] bg-[var(--surface-alt)] px-3 py-2 text-sm text-[var(--text)]">
            Automatic replies are switched off right now — your message will wait here for the admin.
          </p>
        )}
        {data?.adminPresent && (
          <p className="mt-2 rounded-[var(--radius)] bg-[var(--surface-alt)] px-3 py-2 text-sm text-[var(--text)]">
            The admin is handling this conversation personally right now.
          </p>
        )}
      </div>
      <div className="mt-3 flex min-h-0 flex-1 flex-col">
        <SupportMessageList
          fill
          messages={data?.messages ?? []}
          loading={chat.isPending}
          ownSender="customer"
          participantLabel="Admin"
          emptyText=""
          ariaLabel="Your messages with the admin"
        />
      </div>
      <div className="shrink-0">
        {chat.isError && (
          <p role="alert" className="mt-2 text-sm font-medium text-red-600 dark:text-red-400">
            {chat.error instanceof Error ? chat.error.message : "The chat could not be loaded."}
          </p>
        )}
        <SupportChatForm
          draft={draft}
          onDraftChange={setDraft}
          onSend={(body) => send.mutate(body)}
          sending={send.isPending}
          error={sendError}
          fieldProps={FIELDS.sendCustomerAdminMessage.body}
          inputLabel="Message to the admin"
          placeholder="Message the admin…"
        />
        {send.isPending && (
          <p className="mt-1.5 text-sm text-[var(--dim)]">The assistant is putting a reply together…</p>
        )}
        {busy && (
          <ChatLockBar
            note="You're in the middle of messaging, so this page is locked — the tabs stay put until your message is sent and the reply is in."
            onLeave={onLeaveChat}
          />
        )}
      </div>
    </section>
  );
}

// The driver's "Message Admin" chat, on its own Driver tab. The
// driver can attach a photo to a message — the photo button beside the
// message box opens the camera or the phone's photos — and the photo
// is sent with the message and shows in this chat and in the Admin
// inbox. The assistant cannot view photos, so a message with a photo
// gets its fixed "the admin will look at it" reply and the
// conversation is flagged for the admin (see the server action).
function DriverAdminChat({
  driverId,
  onBusyChange,
  onLeaveChat,
}: {
  driverId: number;
  onBusyChange: (busy: boolean) => void;
  onLeaveChat: () => void;
}) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState("");
  const [sendError, setSendError] = useState("");
  // The photo attached to the next message, if any: the payload the
  // send action accepts, plus a local preview URL for the thumbnail.
  const [photo, setPhoto] = useState<{
    dataBase64: string;
    mimeType: "image/jpeg" | "image/png";
    previewUrl: string;
  } | null>(null);
  const [photoError, setPhotoError] = useState("");
  const [preparingPhoto, setPreparingPhoto] = useState(false);
  const chat = useQuery({
    queryKey: ["driver-admin-chat", driverId],
    queryFn: () => api.getDriverAdminChat({ driverId }),
    refetchInterval: 5000,
  });
  const send = useMutation({
    mutationFn: async (args: {
      body: string;
      photo: { dataBase64: string; mimeType: "image/jpeg" | "image/png" } | null;
    }) =>
      await api.sendDriverAdminMessage({
        driverId,
        body: args.body,
        photo: args.photo ?? undefined,
      }),
    onSuccess: (res) => {
      setDraft("");
      setSendError("");
      setPhoto((prev) => {
        if (prev) URL.revokeObjectURL(prev.previewUrl);
        return null;
      });
      queryClient.setQueryData(["driver-admin-chat", driverId], res);
    },
    onError: (e) => setSendError(e instanceof Error ? e.message : "Could not send the message."),
  });
  const data = chat.data;
  // Busy while a message is typed but unsent, a photo is attached but
  // unsent, sending, or waiting for the assistant's reply (the reply is
  // part of the send, so a pending send is the wait). While busy, the
  // page stays locked on this chat.
  const busy = draft.trim() !== "" || photo !== null || send.isPending;
  useChatBusyReport(busy, onBusyChange);
  // The chat is the whole Admin tab: the panel fills the tab's screen
  // height (the Driver page sizes it) and the page itself never
  // scrolls — only the messages do.
  useLockPageScroll();

  async function attachPhotoFile(file: File) {
    setPhotoError("");
    setPreparingPhoto(true);
    try {
      const payload = await photoToPayload(file);
      setPhoto((prev) => {
        if (prev) URL.revokeObjectURL(prev.previewUrl);
        return { ...payload, previewUrl: URL.createObjectURL(file) };
      });
    } catch (e) {
      setPhotoError(e instanceof Error ? e.message : "That photo could not be attached.");
    } finally {
      setPreparingPhoto(false);
    }
  }

  function removePhoto() {
    setPhoto((prev) => {
      if (prev) URL.revokeObjectURL(prev.previewUrl);
      return null;
    });
    setPhotoError("");
  }

  return (
    <section
      aria-label="Message Admin"
      className="flex min-h-0 flex-1 flex-col rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4"
    >
      <div className="shrink-0">
        <h2 className="font-display text-lg font-extrabold text-[var(--text)]">Message Admin</h2>
        {data && !data.aiRepliesEnabled && (
          <p className="mt-2 rounded-[var(--radius)] bg-[var(--surface-alt)] px-3 py-2 text-sm text-[var(--text)]">
            Automatic replies are switched off right now — your message will wait here for the admin.
          </p>
        )}
        {data?.adminPresent && (
          <p className="mt-2 rounded-[var(--radius)] bg-[var(--surface-alt)] px-3 py-2 text-sm text-[var(--text)]">
            The admin is handling this conversation personally right now.
          </p>
        )}
      </div>
      <div className="mt-3 flex min-h-0 flex-1 flex-col">
        <SupportMessageList
          fill
          aiAsAdmin
          messages={data?.messages ?? []}
          loading={chat.isPending}
          ownSender="driver"
          participantLabel="Admin"
          emptyText="No messages yet. Write to the admin about a job, a payout or anything else."
          ariaLabel="Your messages with the admin"
        />
      </div>
      <div className="shrink-0">
        {chat.isError && (
          <p role="alert" className="mt-2 text-sm font-medium text-red-600 dark:text-red-400">
            {chat.error instanceof Error ? chat.error.message : "The chat could not be loaded."}
          </p>
        )}
        <SupportChatForm
          draft={draft}
          onDraftChange={setDraft}
          onSend={(body) =>
            send.mutate({
              body,
              photo: photo ? { dataBase64: photo.dataBase64, mimeType: photo.mimeType } : null,
            })
          }
          sending={send.isPending}
          error={sendError}
          fieldProps={FIELDS.sendDriverAdminMessage.body}
          inputLabel="Message to the admin"
          placeholder="Message the admin…"
          canSendEmpty={photo !== null}
          leadingAction={
            <label
              aria-label="Attach a photo to your message"
              className={`inline-flex shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] p-2.5 text-[var(--accent-dark)] ${preparingPhoto || send.isPending ? "pointer-events-none opacity-60" : ""}`}
            >
              <CameraIcon />
              <input
                type="file"
                accept="image/*"
                className="sr-only"
                aria-label="Take a photo or choose one from your phone"
                disabled={preparingPhoto || send.isPending}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file) void attachPhotoFile(file);
                }}
              />
            </label>
          }
          aboveForm={
            <>
              {preparingPhoto && <p className="mt-2 text-sm text-[var(--dim)]">Preparing photo…</p>}
              {photoError && (
                <p role="alert" className="mt-2 text-sm font-medium text-red-600 dark:text-red-400">
                  {photoError}
                </p>
              )}
              {photo && (
                <div className="mt-2 flex items-center gap-3 rounded-[var(--radius)] bg-[var(--surface-alt)] px-3 py-2">
                  <img
                    src={photo.previewUrl}
                    alt="Photo ready to send to the admin"
                    className="h-14 w-14 shrink-0 rounded-lg border border-[var(--border)] object-cover"
                  />
                  <p className="min-w-0 flex-1 text-sm text-[var(--text)]">
                    Photo attached — it sends with your message, and the admin will look at it.
                  </p>
                  <button
                    type="button"
                    onClick={removePhoto}
                    disabled={send.isPending}
                    className="shrink-0 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 font-display text-sm font-extrabold text-[var(--accent-dark)] disabled:opacity-60"
                  >
                    Remove
                  </button>
                </div>
              )}
            </>
          }
        />
        {send.isPending && (
          <p className="mt-1.5 text-sm text-[var(--dim)]">Sending…</p>
        )}
        {busy && (
          <ChatLockBar
            note="You're in the middle of messaging, so this page is locked — the tabs stay put until your message is sent and the reply is in."
            onLeave={onLeaveChat}
          />
        )}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------

type Page = "home" | "customer" | "customer-login" | "driver" | "subagent" | "admin";
type CustomerTab = "book" | "orders";


// Public password-reset page (2026-12-23): opened from the emailed
// single-use link (/reset-password?token=...&role=...). Works for
// customer / driver / subagent / admin — the role is bound to the
// token server-side. On success every session for the account has
// been revoked server-side, so saved local sessions are cleared and
// the app reloads to the sign-in page.
function ResetPasswordPage({ token }: { token: string }) {
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const complete = useMutation({
    mutationFn: async () => await api.completePasswordReset({ token, newPassword }),
    onSuccess: () => { setError(""); setDone(true); },
    onError: (e) => setError(e instanceof Error ? e.message : "Could not reset your password. Please request a new link."),
  });
  function submit() {
    if (newPassword.length < 6) { setError("Use a new password of at least 6 characters."); return; }
    if (newPassword !== confirmPassword) { setError("The two passwords do not match."); return; }
    setError("");
    complete.mutate();
  }
  function goLogin() {
    try {
      for (const k of ["admin-session", "subagent-session", "customer-session", "driver-account", "driver-session-token"]) {
        localStorage.removeItem(k);
      }
    } catch { /* ignore */ }
    window.location.href = "/";
  }
  const errorCls = "rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300";
  return (
    <div className="signin-sky fixed inset-0 flex flex-col overflow-y-auto">
      <main className="mx-auto w-full max-w-md px-4 pt-10 pb-10">
        <section aria-label="Choose a new password" className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
          <h1 className="font-display text-2xl font-extrabold text-[var(--text)]">Choose a new password</h1>
          <p className="mt-1 text-sm text-[var(--dim)]">
            This link can be used once. After resetting, you will be signed out
            everywhere and can log in with your new password.
          </p>
          {done ? (
            <div className="mt-4 space-y-3">
              <p className="rounded-[var(--radius)] bg-emerald-50 px-3 py-2.5 text-sm font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
                Your password has been reset. Please log in with your new password.
              </p>
              <button type="button" onClick={goLogin} className="w-full rounded-full bg-[var(--accent)] py-3 font-display text-base font-extrabold text-white">
                Go to log in
              </button>
            </div>
          ) : (
            <div className="mt-4 space-y-3">
              <RecordField id="reset-new-password" label="New password">
                <input id="reset-new-password" type="password" className={recordInputCls} autoComplete="new-password" placeholder="At least 6 characters" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
              </RecordField>
              <RecordField id="reset-confirm-password" label="Confirm new password">
                <input id="reset-confirm-password" type="password" className={recordInputCls} autoComplete="new-password" placeholder="Type it again" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} />
              </RecordField>
              {error && <p role="alert" className={errorCls}>{error}</p>}
              <button type="button" onClick={submit} disabled={complete.isPending} className="w-full rounded-full bg-[var(--accent)] py-3 font-display text-base font-extrabold text-white disabled:opacity-60">
                {complete.isPending ? "Resetting…" : "Reset password"}
              </button>
              <button type="button" onClick={goLogin} className="w-full py-2 text-sm font-semibold text-[var(--accent-dark)]">
                Back to log in
              </button>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}

export function App() {
  const queryClient = useQueryClient();
  // Emailed password-reset link: capture the token once and strip it
  // from the address bar/history immediately.
  const [resetPageToken] = useState<string | null>(() => {
    try {
      if (window.location.pathname !== "/reset-password") return null;
      const t = new URLSearchParams(window.location.search).get("token") || "";
      window.history.replaceState({}, "", "/");
      return t;
    } catch {
      return null;
    }
  });
  // This is the STAFF app of the three-app split: Subagent and Admin
  // together on one page, and nothing else — no customer booking pages
  // and no driver pages live here (they are the other two apps). Every
  // launch opens on the shared staff sign-in page (the "subagent" page,
  // which renders StaffAuth with its Subagent / Admin tabs). An admin
  // or subagent already signed in on this device skips it and opens
  // straight onto their own side (the Admin page, or their scoped
  // Subagent page); the saved sessions are read here with the same
  // localStorage checks the session states below use, because this
  // state is declared first.
  const [page, setPageRaw] = useState<Page>(() => {
    try {
      const rawAdmin = localStorage.getItem("admin-session");
      if (rawAdmin) {
        const parsed = JSON.parse(rawAdmin) as { username?: unknown; token?: unknown };
        if (typeof parsed.username === "string" && typeof parsed.token === "string") {
          return "admin";
        }
      }
      const rawSubagent = localStorage.getItem("subagent-session");
      if (rawSubagent) {
        const parsed = JSON.parse(rawSubagent) as { subagent?: unknown; token?: unknown };
        if (
          parsed.subagent &&
          typeof parsed.subagent === "object" &&
          typeof parsed.token === "string"
        ) {
          return "subagent";
        }
      }
    } catch {
      /* ignore — an unreadable saved session just lands on the sign-in page */
    }
    return "subagent";
  });
  // ---------------------------------------------------------------------
  // Staff-only navigation: this app has exactly two pages — the staff
  // page ("subagent", which shows the shared Subagent/Admin sign-in
  // while signed out and the signed-in side's page afterwards) and the
  // Admin page ("admin"). Any navigation aimed at a page from the
  // other apps (customer booking, driver, the old start screen) does
  // nothing here, so those sides can never open in this app.
  const pageRef = useRef(page);
  pageRef.current = page;
  const customerSignedInRef = useRef(false);
  const adminSignedInRef = useRef(false);
  const setPage = (next: Page) => {
    if (next !== "subagent" && next !== "admin") return;
    setPageRaw(next);
  };
  const [customerTab, setCustomerTab] = useState<CustomerTab>("book");
  // "Message Admin" chat lock: while the customer is mid-message on the
  // My Orders chat (unsent text, sending, or waiting for the reply),
  // the customer page's tabs and Sign out do nothing, so they can't
  // leave the conversation by accident. The chat's own "Leave chat"
  // button is the deliberate way out; it clears this and moves them to
  // the booking tab.
  const [customerChatBusy, setCustomerChatBusy] = useState(false);
  const customerChatLocked = customerTab === "orders" && customerChatBusy;

  // Driver login session: the Driver side only opens for a logged-in
  // driver. The account is kept on this device so the driver stays logged
  // in across visits until they sign out.
  const [driverAccount, setDriverAccount] = useState<DriverAccount | null>(() => {
    try {
      const raw = localStorage.getItem("driver-account");
      if (raw) return JSON.parse(raw) as DriverAccount;
    } catch {
      /* ignore */
    }
    return null;
  });
  // The driver session token issued at login / sign-up. It proves to
  // the server that this device is this driver: the account refresh
  // only serves the personal profile fields to a caller holding the
  // matching live token. A login saved before tokens existed has none
  // — the account still opens and the narrow refresh still works; the
  // profile fields join in at the next login.
  const [driverToken, setDriverToken] = useState<string>(() => {
    try {
      return localStorage.getItem("driver-session-token") ?? "";
    } catch {
      return "";
    }
  });
  const saveDriverSession = (driver: DriverAccount, token?: string) => {
    setDriverAccount(driver);
    try {
      localStorage.setItem("driver-account", JSON.stringify(driver));
    } catch {
      /* ignore */
    }
    if (token) {
      setDriverToken(token);
      try {
        localStorage.setItem("driver-session-token", token);
      } catch {
        /* ignore */
      }
    }
  };
  const signOutDriver = () => {
    setDriverAccount(null);
    setDriverToken("");
    try {
      localStorage.removeItem("driver-account");
      localStorage.removeItem("driver-session-token");
    } catch {
      /* ignore */
    }
  };
  // Set when the saved driver login turns out to be stale (the account
  // check below finds no such driver on the server): the login screen
  // then explains why the driver was signed out instead of the Driver
  // side quietly failing on every action. Cleared on a fresh sign-in.
  const [driverLoginNotice, setDriverLoginNotice] = useState("");

  // Admin session: the Admin page has its own login (admin username +
  // password), separate from the driver login. Logging in issues a
  // session token from the server; the token is what the admin data
  // action checks, and it is kept on this device until Log Out revokes
  // it. (Older stored values without a token are ignored.)
  type AdminSession = { username: string; token: string };
  const [adminSession, setAdminSession] = useState<AdminSession | null>(() => {
    try {
      const raw = localStorage.getItem("admin-session");
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<AdminSession>;
        if (typeof parsed.username === "string" && typeof parsed.token === "string") {
          return { username: parsed.username, token: parsed.token };
        }
      }
    } catch {
      /* ignore */
    }
    return null;
  });
  const saveAdminSession = (session: AdminSession) => {
    // Mark the sign-in in the same tick, so the sign-in page lock lets
    // the move onto the Admin page through (see setPage above).
    adminSignedInRef.current = true;
    setAdminSession(session);
    try {
      localStorage.setItem("admin-session", JSON.stringify(session));
    } catch {
      /* ignore */
    }
  };
  const signOutAdmin = () => {
    adminSignedInRef.current = false;
    if (adminSession) {
      // Revoke the token server-side so it stops working immediately.
      void api.logoutAdmin({ token: adminSession.token }).catch(() => {});
    }
    setAdminSession(null);
    try {
      localStorage.removeItem("admin-session");
    } catch {
      /* ignore */
    }
  };

  // Admin console background: the admin picks the black (navy) or the
  // white console with the Background control at the foot of the admin
  // sidebar. It is a display preference for this device only — kept in
  // localStorage, never sent to the server — and defaults to the
  // black console the admin already knows.
  const [adminBackground, setAdminBackground] = useState<AdminBackground>(() => {
    try {
      return localStorage.getItem("admin-background") === "light" ? "light" : "dark";
    } catch {
      return "dark";
    }
  });
  const changeAdminBackground = (next: AdminBackground) => {
    setAdminBackground(next);
    try {
      localStorage.setItem("admin-background", next);
    } catch {
      /* ignore */
    }
  };

  // Subagent session: the Subagent page has its own login (username +
  // password, like the admin login), separate from the driver login.
  // Logging in issues a session token from the server; the token is what
  // the subagent data action checks, and it is kept on this device until
  // Sign out revokes it. (Older stored values without a token are
  // ignored.)
  type SubagentSession = { subagent: SubagentAccount; token: string };
  const [subagentSession, setSubagentSession] = useState<SubagentSession | null>(() => {
    try {
      const raw = localStorage.getItem("subagent-session");
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<SubagentSession>;
        if (
          parsed.subagent &&
          typeof parsed.subagent === "object" &&
          typeof parsed.token === "string"
        ) {
          return { subagent: parsed.subagent as SubagentAccount, token: parsed.token };
        }
      }
    } catch {
      /* ignore */
    }
    return null;
  });
  const saveSubagentSession = (session: SubagentSession) => {
    setSubagentSession(session);
    try {
      localStorage.setItem("subagent-session", JSON.stringify(session));
    } catch {
      /* ignore */
    }
  };
  const signOutSubagent = () => {
    if (subagentSession) {
      // Revoke the token server-side so it stops working immediately.
      void api.logoutSubagent({ token: subagentSession.token }).catch(() => {});
    }
    setSubagentSession(null);
    try {
      localStorage.removeItem("subagent-session");
    } catch {
      /* ignore */
    }
  };

  // The Subagent page is the one staff entry point: its login screen has
  // a "Subagent" tab and a "Log in as Admin" tab. The admin logs in there
  // with the admin username and password and lands on the full Admin
  // page; a subagent logs in with their own username and password and
  // lands on their scoped Subagent page. There is no separate admin
  // entry on the start screen any more.
  const [staffMode, setStaffMode] = useState<"subagent" | "admin">("subagent");

  // Booking form state
  const [pickup, setPickup] = useState<Point>(EMPTY_POINT);
  const [dropoff, setDropoff] = useState<Point>(EMPTY_POINT);
  const [stops, setStops] = useState<Point[]>([]);
  const [vehicle, setVehicle] = useState<string>("van17");
  const [addons, setAddons] = useState<string[]>([]);
  const [speed, setSpeed] = useState<SpeedKey>("regular");
  const [scheduleType, setScheduleType] = useState<"now" | "later">("now");
  const [scheduledAt, setScheduledAt] = useState("");
  const [senderName, setSenderName] = useState("");
  const [senderPhone, setSenderPhone] = useState("");
  const [recipientName, setRecipientName] = useState("");
  const [recipientPhone, setRecipientPhone] = useState("");
  const [payment, setPayment] = useState<"Cash" | "Card" | "Wallet">("Cash");
  const [promoCode, setPromoCode] = useState("");
  // HitPay card form fields, used only when Card is the payment method.
  // The full number and CVC are sent once for validation and never
  // stored — the order keeps the card's brand and last 4 digits only.
  const [cardName, setCardName] = useState("");
  const [cardNumber, setCardNumber] = useState("");
  const [cardExpiry, setCardExpiry] = useState("");
  const [cardCvc, setCardCvc] = useState("");
  // HitPay hosted checkout, used for card payment once the admin has
  // connected HitPay: startHitPayPayment creates the payment request
  // and the customer pays on HitPay's own page; this holds the open
  // checkout while the app checks HitPay for the result.
  const [hitpayCheckout, setHitpayCheckout] = useState<{
    paymentRequestId: string;
    checkoutUrl: string;
    totalCents: number;
  } | null>(null);
  const [hitpayNote, setHitpayNote] = useState("");
  const [formError, setFormError] = useState("");
  const [placedId, setPlacedId] = useState<number | null>(null);
  // The route card's "Pick-up now" pill opens a small schedule menu.
  const [scheduleOpen, setScheduleOpen] = useState(false);

  // Customer session: the Customer side only opens for a logged-in
  // customer, like a personal Lalamove account. Signing up or logging
  // in issues a session token from the server; the token is what the
  // customer actions check, and it is kept on this device until Sign
  // out revokes it. (Older stored values without a token are ignored.)
  type CustomerSession = { customer: CustomerAccount; token: string };
  const [customerSession, setCustomerSession] = useState<CustomerSession | null>(() => {
    try {
      const raw = localStorage.getItem("customer-session");
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<CustomerSession>;
        if (
          parsed.customer &&
          typeof parsed.customer === "object" &&
          typeof parsed.token === "string"
        ) {
          return { customer: parsed.customer as CustomerAccount, token: parsed.token };
        }
      }
    } catch {
      /* ignore */
    }
    return null;
  });
  const saveCustomerSession = (session: CustomerSession) => {
    // Mark the sign-in in the same tick, so the sign-in page lock lets
    // the move onto the booking page through (see setPage above).
    customerSignedInRef.current = true;
    setCustomerSession(session);
    try {
      localStorage.setItem("customer-session", JSON.stringify(session));
    } catch {
      /* ignore */
    }
  };
  const signOutCustomer = () => {
    // While the Message Admin chat has the page locked, signing out
    // would walk away mid-message — it does nothing until the chat is
    // finished or left through its "Leave chat" button.
    if (customerChatLocked) return;
    customerSignedInRef.current = false;
    if (customerSession) {
      // Revoke the token server-side so it stops working immediately.
      void api.logoutCustomer({ token: customerSession.token }).catch(() => {});
    }
    setCustomerSession(null);
    try {
      localStorage.removeItem("customer-session");
    } catch {
      /* ignore */
    }
  };
  // Keep the sign-in lock's refs truthful on every render (a session
  // restored from this device, or cleared by a stale-session check,
  // counts exactly like a fresh sign-in / sign-out).
  customerSignedInRef.current = !!customerSession;
  adminSignedInRef.current = !!adminSession;
  // The sign-in page lock itself: the shared staff sign-in page is
  // showing (the staff page while signed out, or the standalone Admin
  // login) and nobody — subagent or admin — has signed in yet.
  const signInLocked =
    ((page === "subagent" && !adminSession) || (page === "admin" && !adminSession)) &&
    !subagentSession &&
    !adminSession;
  // While locked, hold the browser history on this page: a spare entry
  // is pushed, and every Back press (the shell's back arrow, the
  // device back button) just lands on it again and is re-pushed, so
  // Back does nothing and the user stays on the sign-in page. The
  // listener is removed the moment someone signs in, and Back works
  // normally again from then on.
  useEffect(() => {
    if (!signInLocked) return;
    window.history.pushState(null, "", window.location.href);
    const holdOnSignInPage = () => {
      window.history.pushState(null, "", window.location.href);
    };
    window.addEventListener("popstate", holdOnSignInPage);
    return () => window.removeEventListener("popstate", holdOnSignInPage);
  }, [signInLocked]);
  // The booking form's sender name and contact number are filled from
  // the logged-in customer's account — on sign-in and when a saved
  // session is restored. The customer can still edit them per booking.
  const customerAccountId = customerSession?.customer.id ?? null;
  useEffect(() => {
    if (customerSession) {
      setSenderName(customerSession.customer.name);
      setSenderPhone(customerSession.customer.phone);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerAccountId]);

  // The route card's swap button: pickup and drop-off trade places, and the
  // sender/recipient contacts trade with them — each contact belongs to the
  // door at their side of the route.
  function swapRoute() {
    const p = pickup;
    setPickup(dropoff);
    setDropoff(p);
    const sn = senderName;
    const sp = senderPhone;
    setSenderName(recipientName);
    setSenderPhone(recipientPhone);
    setRecipientName(sn);
    setRecipientPhone(sp);
  }

  const activeStops = useMemo(() => stops.filter((s) => s.address.trim().length > 0), [stops]);
  const routeReady = pickup.address.trim().length > 0 && dropoff.address.trim().length > 0;

  // Supabase connection: all of the app's data lives in Supabase, reached
  // with the Publishable key the admin saved in the Admin settings
  // screen. Until a key is saved, the app shows the setup notice instead
  // of any screen — it never pretends to be connected.
  const supabaseSettings = useQuery({
    queryKey: ["supabase-settings"],
    queryFn: () => api.getSupabaseSettings({}),
    staleTime: 30_000,
  });
  const supabaseConfigured = supabaseSettings.data?.configured ?? false;

  // Sign-in screen lock: while nobody is signed in — the shared staff
  // sign-in page (Subagent / Admin tabs, including their sign-up and
  // forgot-password views), the standalone Admin login, or the
  // first-time Supabase setup screen — the screen is ONE fixed page,
  // locked to the display like a native app's login screen. The staff
  // sign-in shell is pinned to the viewport (position: fixed) with
  // touch gestures disabled, and its tabs and login form sit in a
  // single non-scrolling column — there is no scroll container under
  // the tabs on the login and forgot-password views at all, so
  // nothing on those views can scroll, drag, rubber-band or slide
  // against anything else; only the sign-up form, which is taller
  // than any phone screen, scrolls, inside its own area. This
  // document-level lock is the other half: it stops the page behind
  // those screens from moving at all. It lifts the moment someone
  // signs in, and every signed-in page scrolls as usual.
  const signInScreenShowing = !supabaseConfigured || signInLocked;
  useEffect(() => {
    if (!signInScreenShowing) return;
    const html = document.documentElement;
    const body = document.body;
    const prev = {
      htmlOverflow: html.style.overflow,
      htmlOverscroll: html.style.overscrollBehavior,
      bodyOverflow: body.style.overflow,
      bodyOverscroll: body.style.overscrollBehavior,
    };
    html.style.overflow = "hidden";
    html.style.overscrollBehavior = "none";
    body.style.overflow = "hidden";
    body.style.overscrollBehavior = "none";
    return () => {
      html.style.overflow = prev.htmlOverflow;
      html.style.overscrollBehavior = prev.htmlOverscroll;
      body.style.overflow = prev.bodyOverflow;
      body.style.overscrollBehavior = prev.bodyOverscroll;
    };
  }, [signInScreenShowing]);

  // Stale driver login check. The saved driver account is only the
  // record this device kept from the last login — if that driver no
  // longer exists on the server (for example the account data was
  // started fresh after they logged in), every driver action fails
  // with "Driver account not found." while the app still shows them as
  // logged in: the Message Admin chat errors, the on-duty location
  // save fails quietly and their marker never reaches the Admin map.
  // So whenever a saved login is restored, re-check the account
  // against the server once; on that exact "not found" answer, drop
  // the saved login and let the login screen explain. Any other
  // failure (offline, server unreachable) leaves the login alone —
  // only a definite "no such driver" signs the driver out.
  const driverSessionCheck = useQuery({
    queryKey: ["driver-session-check", driverAccount?.id ?? 0],
    queryFn: async () => {
      if (!driverAccount) return null;
      return await api.getDriverAccount({ driverId: driverAccount.id, token: driverToken });
    },
    enabled: !!driverAccount && supabaseConfigured,
    retry: false,
    staleTime: 60_000,
  });
  const driverSessionCheckError = driverSessionCheck.error;
  useEffect(() => {
    if (!driverSessionCheck.isError || !driverAccount) return;
    const message =
      driverSessionCheckError instanceof Error ? driverSessionCheckError.message : "";
    if (!message.includes("Driver account not found")) return;
    signOutDriver();
    setDriverLoginNotice(
      "Your saved driver login was out of date — that account is no longer on the server, so you've been signed out. Please log in again with your phone number or email and password.",
    );
    // signOutDriver is a plain closure over state setters; the check
    // runs once per restored account id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [driverSessionCheck.isError, driverSessionCheckError, driverAccount]);

  // Card payment route: once the admin has connected HitPay (Admin →
  // Settings → HitPay connection), card payment goes through HitPay's
  // hosted checkout; until then the booking form's own card form is
  // shown and the payment is recorded in this app only.
  const paymentGateway = useQuery({
    queryKey: ["payment-gateway"],
    queryFn: () => api.getPaymentGatewayStatus({}),
    staleTime: 30_000,
  });
  const hitpayConnected = paymentGateway.data?.hitpayConnected ?? false;

  const quote = useQuery({
    queryKey: ["quote", pickup, activeStops, dropoff, vehicle, addons, speed, promoCode],
    queryFn: () =>
      api.getQuote({ pickup, stops: activeStops, dropoff, vehicle, addons, speed, promoCode: promoCode.trim() }),
    enabled: routeReady,
    staleTime: 10_000,
  });

  const orders = useQuery({
    queryKey: ["orders"],
    queryFn: () => api.listOrders({ limit: 50 }),
    enabled: supabaseConfigured,
    // Live tracking: while any delivery is in progress, refresh every 10s
    // so the customer's map follows the driver's shared GPS position and
    // both pages see status changes without a manual reload.
    refetchInterval: (query) => {
      const list = query.state.data?.orders ?? [];
      return list.some((o) => o.status !== "delivered" && o.status !== "cancelled")
        ? 10_000
        : false;
    },
  });
  const orderList = orders.data?.orders ?? [];

  // My Orders: only the logged-in customer's own orders, fetched with
  // their session token — the server returns just the orders stamped
  // with their account id. The full order list above stays for the
  // Driver side, which needs every job.
  const myOrders = useQuery({
    queryKey: ["customer-orders", customerSession?.token ?? ""],
    queryFn: async () => {
      if (!customerSession) return { orders: [] as Order[] };
      return await api.listCustomerOrders({ token: customerSession.token, limit: 50 });
    },
    enabled: !!customerSession,
    refetchInterval: (query) => {
      const list = query.state.data?.orders ?? [];
      return list.some((o) => o.status !== "delivered" && o.status !== "cancelled")
        ? 10_000
        : false;
    },
  });
  const myOrderList = myOrders.data?.orders ?? [];

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["orders"] });
    queryClient.invalidateQueries({ queryKey: ["customer-orders"] });
  };

  const placeOrder = useMutation({
    mutationFn: async () =>
      await api.createOrder({
        pickup,
        stops: activeStops,
        dropoff,
        vehicle,
        addons,
        speed,
        senderName,
        senderPhone,
        recipientName,
        recipientPhone,
        paymentMethod: payment,
        promoCode: promoCode.trim(),
        cardName: payment === "Card" ? cardName : "",
        cardNumber: payment === "Card" ? cardNumber : "",
        cardExpiry: payment === "Card" ? cardExpiry : "",
        cardCvc: payment === "Card" ? cardCvc : "",
        scheduleType,
        scheduledAt: scheduleType === "later" && scheduledAt ? new Date(scheduledAt).toISOString() : null,
        // The booking belongs to the logged-in customer: their session
        // token stamps the order with their account id.
        customerToken: customerSession?.token ?? "",
      }),
    onSuccess: (res) => {
      setPlacedId(res.id);
      setFormError("");
      invalidate();
      setPage("customer");
      setCustomerTab("orders");
    },
    onError: (e) => setFormError(e instanceof Error ? e.message : "Could not place the order."),
  });

  // HitPay checkout: starting creates the payment request at HitPay and
  // opens the panel that takes the customer to HitPay's page; checking
  // asks the server to confirm the payment with HitPay — the order is
  // placed by the server only once HitPay reports it completed.
  const startHitPay = useMutation({
    mutationFn: async () =>
      await api.startHitPayPayment({
        pickup,
        stops: activeStops,
        dropoff,
        vehicle,
        addons,
        speed,
        senderName,
        senderPhone,
        recipientName,
        recipientPhone,
        paymentMethod: "Card",
        promoCode: promoCode.trim(),
        scheduleType,
        scheduledAt: scheduleType === "later" && scheduledAt ? new Date(scheduledAt).toISOString() : null,
        customerToken: customerSession?.token ?? "",
        // HitPay sends the customer back here after its checkout page.
        redirectUrl: window.location.href,
      }),
    onSuccess: (res) => {
      setFormError("");
      setHitpayNote("");
      setHitpayCheckout({
        paymentRequestId: res.paymentRequestId,
        checkoutUrl: res.checkoutUrl,
        totalCents: res.totalCents,
      });
    },
    onError: (e) => setFormError(e instanceof Error ? e.message : "Could not start the HitPay payment."),
  });

  const checkHitPay = useMutation({
    mutationFn: async (paymentRequestId: string) =>
      await api.completeHitPayPayment({
        paymentRequestId,
        customerToken: customerSession?.token ?? "",
      }),
    onSuccess: (res) => {
      if (res.placed && res.orderId != null) {
        setHitpayCheckout(null);
        setHitpayNote("");
        setPlacedId(res.orderId);
        setFormError("");
        invalidate();
        setPage("customer");
        setCustomerTab("orders");
      } else {
        setHitpayNote(
          `HitPay hasn't confirmed this payment yet (status: ${res.status}). Finish paying on HitPay's page, then tap “Check payment” again — no order is placed until HitPay confirms.`,
        );
      }
    },
    onError: (e) =>
      setHitpayNote(e instanceof Error ? e.message : "Could not check the payment with HitPay."),
  });
  const checkHitPayRef = useRef(checkHitPay);
  checkHitPayRef.current = checkHitPay;

  // While a HitPay checkout is open, check with HitPay every few
  // seconds so the order lands by itself once the customer has paid.
  useEffect(() => {
    if (!hitpayCheckout) return;
    const id = hitpayCheckout.paymentRequestId;
    const timer = setInterval(() => {
      if (!checkHitPayRef.current.isPending) checkHitPayRef.current.mutate(id);
    }, 5000);
    return () => clearInterval(timer);
  }, [hitpayCheckout]);

  // Switching away from Card abandons an open HitPay checkout panel.
  useEffect(() => {
    if (payment !== "Card" && hitpayCheckout) {
      setHitpayCheckout(null);
      setHitpayNote("");
    }
  }, [payment, hitpayCheckout]);

  const cancel = useMutation({
    mutationFn: async (id: number) => await api.cancelOrder({ id }),
    onSuccess: invalidate,
    onError: (e) => setFormError(e instanceof Error ? e.message : "Could not cancel."),
  });

  function submitOrder() {
    if (!pickup.address.trim()) {
      setFormError("Enter a pickup address first — try searching, e.g. “852 Jurong West”.");
      return;
    }
    if (!dropoff.address.trim()) {
      setFormError("Enter a drop-off address.");
      return;
    }
    if (scheduleType === "later" && !scheduledAt) {
      setFormError("Pick a date and time for the scheduled delivery.");
      return;
    }
    if (!senderPhone.trim()) {
      setFormError("Add your contact number — the driver needs it to reach you at pickup.");
      return;
    }
    if (!recipientPhone.trim()) {
      setFormError("Add the recipient's contact number — the driver needs it at drop-off.");
      return;
    }
    if (payment === "Card" && hitpayConnected) {
      // HitPay's hosted checkout takes the card on HitPay's own page —
      // no card details are typed here at all.
      setFormError("");
      startHitPay.mutate();
      return;
    }
    if (payment === "Card") {
      const digits = cardNumber.replace(/\D/g, "");
      if (!cardName.trim()) {
        setFormError("Enter the cardholder name for the card payment.");
        return;
      }
      if (digits.length < 13 || digits.length > 19) {
        setFormError("Enter the full card number for the card payment.");
        return;
      }
      if (!/^\d{2}\/\d{2}$/.test(cardExpiry.trim())) {
        setFormError("Enter the card expiry date as MM/YY.");
        return;
      }
      if (!/^\d{3,4}$/.test(cardCvc.trim())) {
        setFormError("Enter the 3–4 digit CVC from the card.");
        return;
      }
    }
    setFormError("");
    placeOrder.mutate();
  }

  const q = quote.data;
  const bookingPlaces: RoutePlace[] = [];
  if (pickup.lat != null && pickup.lng != null) {
    bookingPlaces.push({ label: "Pickup", address: pickup.address, lat: pickup.lat, lng: pickup.lng });
  }
  activeStops.forEach((s, i) => {
    if (s.lat != null && s.lng != null) {
      bookingPlaces.push({ label: `Stop ${i + 1}`, address: s.address, lat: s.lat, lng: s.lng });
    }
  });
  if (dropoff.lat != null && dropoff.lng != null) {
    bookingPlaces.push({ label: "Drop-off", address: dropoff.address, lat: dropoff.lat, lng: dropoff.lng });
  }
  // The customer side's active-order badges count the logged-in
  // customer's own orders only (none when signed out).
  const activeOrderCount = myOrderList.filter(
    (o) => o.status !== "delivered" && o.status !== "cancelled",
  ).length;


  // Not connected yet: until the admin saves the Supabase Publishable
  // key, there is nowhere for the app to load or save its data, so the
  // only honest screen is the setup notice with the key form.
  if (resetPageToken !== null) {
    return <ResetPasswordPage token={resetPageToken} />;
  }

  if (supabaseSettings.isPending) {
    return (
      <div className="flex h-dvh flex-col overflow-hidden bg-[var(--bg)]">
        <SafeAreaTopScrim backgroundColor="var(--bg)" />
        <main className="mx-auto w-full max-w-2xl px-4 pt-10">
          <p className="text-sm text-[var(--dim)]">Checking the Supabase connection…</p>
        </main>
      </div>
    );
  }
  if (!supabaseConfigured) {
    return (
      <div className="flex h-dvh flex-col overflow-hidden bg-[var(--bg)]">
        <SafeAreaTopScrim backgroundColor="var(--bg)" />
        <main className="mx-auto min-h-0 w-full max-w-2xl flex-1 overflow-y-auto overscroll-contain px-4 pt-10 pb-10">
          <SupabaseSetupScreen />
        </main>
      </div>
    );
  }

  // The sign-in screens — the shared Subagent/Admin staff sign-in
  // page, wherever it is shown, and the standalone Admin login — sit
  // on a flat light sky blue background, clean and even behind the
  // tabs and the login form (the .signin-sky class in theme.css).
  // Every signed-in page keeps the usual cream.
  const signInOnScreen = !subagentSession && !adminSession;

  // The signed-in Admin page is a full-width console (dark sidebar +
  // content), not a column in the centred page: while it is on screen
  // the shell drops its max-width and padding so the sidebar layout
  // owns the whole viewport, on the admin navy.
  const adminOnScreen =
    !!adminSession &&
    !subagentSession &&
    (page === "admin" || (page === "subagent" && staffMode === "admin"));

  return (
    <div
      className={
        signInOnScreen
          ? // The sign-in is ONE fixed page: the shell is pinned to the
            // viewport itself (position: fixed, inset 0) instead of
            // flowing in the document, so no ancestor scrolling,
            // rubber-banding or viewport resize can shift it, and
            // touch-action: none means a drag on it starts no scroll
            // or pan gesture at all. (A taller form inside it — the
            // sign-up form — keeps its own scroller; touch-action on
            // an ancestor does not block a descendant scroller's own
            // panning.) The lock lifts with the shell the moment
            // someone signs in and the signed-in shell renders instead.
            "signin-sky fixed inset-0 flex flex-col overflow-hidden overscroll-none [touch-action:none]"
          : adminOnScreen
            ? adminBackground === "light"
              ? "min-h-screen bg-white"
              : "min-h-screen bg-[#071426]"
            : "min-h-screen bg-[var(--bg)] pb-10"
      }
    >
      <SafeAreaTopScrim backgroundColor={signInOnScreen ? "#87cefa" : adminOnScreen ? (adminBackground === "light" ? "#ffffff" : "#071426") : "var(--bg)"} />

      {/* Page header — the Customer pages carry their heading here.
          The Admin and Subagent pages carry their own orange headers
          with the company logo instead, and the Driver side has no header at all: its
          pinned duty row sits flush at the very top of the page, with
          no heading band or empty gap above it. */}
      {page !== "home" && page !== "subagent" && page !== "driver" && page !== "admin" && (
        <div className="sticky top-0 z-30 bg-[var(--bg)]/95 pt-safe backdrop-blur">
          <div className="mx-auto max-w-2xl px-4 pt-3 pb-2">
            {/* The "Customer" / "Customer login" heading was taken off
                the sign-in page at the user's request — it only shows
                once a customer is signed in. */}
            {customerSession && (
              <div className="flex items-center gap-3">
                <span className="font-display text-lg font-extrabold text-[var(--text)]">
                  {page === "customer" ? "Customer" : "Customer login"}
                </span>
              </div>
            )}
            {page === "customer" && customerSession && (
              <div className="mt-2 flex gap-1" role="group" aria-label="Customer sections">
                {(
                  [
                    ["book", "Book a delivery"],
                    ["orders", "My orders"],
                  ] as [CustomerTab, string][]
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={customerTab === key}
                    disabled={customerChatLocked && key !== customerTab}
                    onClick={() => {
                      if (!customerChatLocked) setCustomerTab(key);
                    }}
                    className={`flex-1 rounded-full px-2 py-2.5 font-display text-sm font-bold disabled:opacity-60 ${
                      customerTab === key
                        ? "bg-[var(--accent)] text-white"
                        : "bg-[var(--surface)] text-[var(--dim)] border border-[var(--border)]"
                    }`}
                  >
                    {label}
                    {key === "orders" && activeOrderCount > 0 && (
                      <span className="ml-1.5 inline-block h-2 w-2 rounded-full bg-current align-middle" aria-label="has active orders" />
                    )}
                  </button>
                ))}
              </div>
            )}
            {page === "customer" && customerSession && (
              <div className="mt-2 flex items-center justify-between gap-3">
                <p className="min-w-0 truncate text-sm text-[var(--dim)]">
                  Signed in as{" "}
                  <span className="font-semibold text-[var(--text)]">{customerSession.customer.name}</span>
                </p>
                <button
                  type="button"
                  onClick={signOutCustomer}
                  disabled={customerChatLocked}
                  className="shrink-0 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm font-bold text-[var(--accent-dark)] disabled:opacity-60"
                >
                  Sign out
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      <main
        className={
          adminOnScreen
            ? "w-full"
            : signInOnScreen
              ? "mx-auto flex min-h-0 w-full max-w-2xl flex-1 flex-col px-4"
              : "mx-auto max-w-2xl px-4"
        }
      >
        {page === "home" && (
          <div className="space-y-4 pt-6">
            <div>
              <h1 className="font-display text-2xl font-extrabold text-[var(--text)]">Book a delivery</h1>
              <p className="mt-1 text-sm text-[var(--dim)]">
                Log in to book a delivery, see the price upfront and track it to the door.
              </p>
            </div>
            {/* The app opens straight onto the shared sign-in page: the
                Customer and Admin logins sit together behind the two
                big tabs at the top. A customer signing in lands on the
                booking page; an admin signing in lands on the Admin
                page. */}
            {!customerSession ? (
              <SignInAuth
                onCustomerSignedIn={(session) => {
                  saveCustomerSession(session);
                  setCustomerTab("book");
                  setPage("customer");
                }}
                onAdminSignedIn={(session) => {
                  saveAdminSession(session);
                  setPage("admin");
                }}
              />
            ) : (
              <section aria-label="Customer login" className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
                <h2 className="font-display text-xl font-extrabold text-[var(--text)]">You&rsquo;re signed in</h2>
                <p className="mt-1 text-sm text-[var(--dim)]">
                  Signed in as{" "}
                  <span className="font-semibold text-[var(--text)]">{customerSession.customer.name}</span>{" "}
                  on this device.
                </p>
                {activeOrderCount > 0 && (
                  <span className="mt-3 inline-block rounded-full bg-[var(--surface-alt)] px-2.5 py-1 text-xs font-bold text-[var(--accent-dark)]">
                    {activeOrderCount} active order{activeOrderCount === 1 ? "" : "s"}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setCustomerTab("book");
                    setPage("customer");
                  }}
                  className="mt-4 w-full rounded-full bg-[var(--accent)] py-3 font-display text-base font-extrabold text-white"
                >
                  Continue to booking →
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCustomerTab("orders");
                    setPage("customer");
                  }}
                  className="mt-2 w-full rounded-full border border-[var(--accent)] py-3 font-display text-base font-extrabold text-[var(--accent-dark)]"
                >
                  See my orders
                </button>
                <button
                  type="button"
                  onClick={() => setPage("admin")}
                  className="mt-2 w-full py-2 text-sm font-semibold text-[var(--dim)]"
                >
                  Admin? Go to the Admin login →
                </button>
                <div className="mt-3 border-t border-[var(--border)] pt-4">
                  <button
                    type="button"
                    onClick={signOutCustomer}
                    className="w-full py-2 text-sm font-semibold text-[var(--accent-dark)]"
                  >
                    Sign out and log in as a different customer
                  </button>
                </div>
              </section>
            )}
          </div>
        )}

        {page === "customer" && !customerSession && (
          <SignInAuth
            onCustomerSignedIn={saveCustomerSession}
            onAdminSignedIn={(session) => {
              saveAdminSession(session);
              setPage("admin");
            }}
          />
        )}

        {/* The customer login page — its own page, opened directly
            at #customer-login. Signed out it shows the same
            login / sign-up / password-reset forms, and signing in here
            lands on the booking page. Signed in it names the account
            and offers the way on, or signing out to log in as a
            different customer — so the login page is never skipped. */}
        {page === "customer-login" && !customerSession && (
          <SignInAuth
            onCustomerSignedIn={(session) => {
              saveCustomerSession(session);
              setCustomerTab("book");
              setPage("customer");
            }}
            onAdminSignedIn={(session) => {
              saveAdminSession(session);
              setPage("admin");
            }}
          />
        )}
        {page === "customer-login" && customerSession && (
          <div className="mx-auto max-w-md space-y-5 pt-4 pb-24">
            <section aria-label="Customer login" className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
              <h1 className="font-display text-2xl font-extrabold text-[var(--text)]">You&rsquo;re signed in</h1>
              <p className="mt-1 text-sm text-[var(--dim)]">
                Signed in as{" "}
                <span className="font-semibold text-[var(--text)]">{customerSession.customer.name}</span>{" "}
                on this device.
              </p>
              <button
                type="button"
                onClick={() => {
                  setCustomerTab("book");
                  setPage("customer");
                }}
                className="mt-4 w-full rounded-full bg-[var(--accent)] py-3 font-display text-base font-extrabold text-white"
              >
                Continue to booking →
              </button>
              <button
                type="button"
                onClick={() => {
                  setCustomerTab("orders");
                  setPage("customer");
                }}
                className="mt-2 w-full rounded-full border border-[var(--accent)] py-3 font-display text-base font-extrabold text-[var(--accent-dark)]"
              >
                See my orders
              </button>
              <div className="mt-3 border-t border-[var(--border)] pt-4">
                <button
                  type="button"
                  onClick={signOutCustomer}
                  className="w-full py-2 text-sm font-semibold text-[var(--accent-dark)]"
                >
                  Sign out and log in as a different customer
                </button>
              </div>
            </section>
          </div>
        )}

        {page === "customer" && customerSession && customerTab === "book" && (
          <div className="space-y-5">
            {/* Orange hero band with the route card overlapping it, in the
                style of the reference layout the user shared. */}
            <div className="-mx-4 bg-[var(--accent)] px-4 pt-5 pb-14">
              <p className="font-display text-xl font-extrabold text-white">Where are we delivering?</p>
              <p className="mt-0.5 text-sm text-white/85">Book in a minute — price confirmed upfront, 24/7.</p>
            </div>

            {/* Route */}
            <section aria-label="Route" className="relative z-10 -mt-12 space-y-1 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-4 shadow-lg">
              <AddressField
                label="Pickup"
                marker={<PickupRing />}
                placeholder="Where to pick up"
                value={pickup}
                onChange={setPickup}
                allowGps
                subLines={
                  <>
                    {/* Sender (pickup contact) details sit with the pickup
                        address, so the driver's pickup call goes to the
                        person at this door. Name and contact number sit side
                        by side in boxes, like the reference page. */}
                    <div className="mt-2 grid grid-cols-2 gap-3">
                      <div>
                        <label htmlFor="sender-name" className="sr-only">Sender name</label>
                        <input {...FIELDS.createOrder.senderName} id="sender-name" placeholder="Sender name" className="w-full min-w-0 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-base text-[var(--text)] outline-none placeholder:text-[var(--dim)] focus:border-[var(--accent)]" value={senderName} onChange={(e) => setSenderName(e.target.value)} />
                      </div>
                      <div>
                        <label htmlFor="sender-phone" className="sr-only">Your contact number (required)</label>
                        <input {...FIELDS.createOrder.senderPhone} id="sender-phone" inputMode="tel" placeholder="Contact number *" className="w-full min-w-0 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-base text-[var(--text)] outline-none placeholder:text-[var(--dim)] focus:border-[var(--accent)]" value={senderPhone} onChange={(e) => setSenderPhone(e.target.value)} />
                      </div>
                    </div>
                  </>
                }
              >
                {(bind) => <input {...FIELDS.createOrder.pickup.address} {...bind} />}
              </AddressField>
              {stops.map((stop, i) => (
                <div key={i}>
                  <ConnectorLine />
                  <div className="flex items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <AddressField
                        label={`Stop ${i + 1}`}
                        marker={
                          <span className="flex h-6 w-6 items-center justify-center rounded-full bg-amber-400 font-display text-xs font-extrabold text-white">
                            {i + 1}
                          </span>
                        }
                        placeholder="Add another drop-off"
                        value={stop}
                        onChange={(p) => setStops((prev) => prev.map((s, j) => (j === i ? p : s)))}
                        allowGps
                      >
                        {(bind) => <input {...FIELDS.createOrder.stops.address} {...bind} />}
                      </AddressField>
                    </div>
                    <button
                      type="button"
                      aria-label={`Remove stop ${i + 1}`}
                      className="mt-2 shrink-0 rounded-full border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--dim)]"
                      onClick={() => setStops((prev) => prev.filter((_, j) => j !== i))}
                    >
                      Remove
                    </button>
                  </div>
                </div>
              ))}
              <div className="relative">
                <ConnectorLine />
                <button
                  type="button"
                  onClick={swapRoute}
                  aria-label="Swap pickup and drop-off"
                  className="absolute top-0 right-1 z-20 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] text-[var(--dim)] shadow"
                >
                  <SwapIcon />
                </button>
              </div>
              <AddressField
                label="Drop-off"
                marker={<DropoffPin />}
                placeholder="Where to?"
                value={dropoff}
                onChange={setDropoff}
                allowGps
                allowTypedAddress
                subLines={
                  <>
                    {/* Recipient (drop-off contact) details sit with the
                        drop-off address, so the driver's delivery call goes
                        to the person at this door — mirroring the sender
                        fields under Pickup, side by side in boxes. */}
                    <div className="mt-2 grid grid-cols-2 gap-3">
                      <div>
                        <label htmlFor="recipient-name" className="sr-only">Recipient name</label>
                        <input {...FIELDS.createOrder.recipientName} id="recipient-name" placeholder="Recipient name" className="w-full min-w-0 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-base text-[var(--text)] outline-none placeholder:text-[var(--dim)] focus:border-[var(--accent)]" value={recipientName} onChange={(e) => setRecipientName(e.target.value)} />
                      </div>
                      <div>
                        <label htmlFor="recipient-phone" className="sr-only">Recipient contact number (required)</label>
                        <input {...FIELDS.createOrder.recipientPhone} id="recipient-phone" inputMode="tel" placeholder="Contact number *" className="w-full min-w-0 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-base text-[var(--text)] outline-none placeholder:text-[var(--dim)] focus:border-[var(--accent)]" value={recipientPhone} onChange={(e) => setRecipientPhone(e.target.value)} />
                      </div>
                    </div>
                  </>
                }
              >
                {(bind) => <input {...FIELDS.createOrder.dropoff.address} {...bind} />}
              </AddressField>
              {/* Card footer, like the reference layout: add-a-stop on the
                  left, the "Pick-up now" schedule pill on the right. */}
              <div className="flex items-center justify-between gap-2 pt-2">
                {stops.length < 3 ? (
                  <button
                    type="button"
                    className="inline-flex items-center gap-2 font-display text-sm font-bold text-[var(--text)]"
                    onClick={() => setStops((prev) => [...prev, EMPTY_POINT])}
                  >
                    <span className="flex h-9 w-9 items-center justify-center rounded-full border border-[var(--border)] text-lg text-[var(--dim)]" aria-hidden="true">+</span>
                    Add a stop · {money(600)}
                  </button>
                ) : (
                  <span className="text-sm text-[var(--dim)]">Up to 3 stops</span>
                )}
                <div className="relative">
                  <button
                    type="button"
                    aria-expanded={scheduleOpen}
                    onClick={() => setScheduleOpen((o) => !o)}
                    className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2 font-display text-sm font-bold text-[var(--text)]"
                  >
                    <ClockIcon />
                    {scheduleType === "now"
                      ? "Pick-up now"
                      : scheduledAt
                        ? fmtTime(scheduledAt)
                        : "Schedule pick-up"}
                    <span aria-hidden="true" className="text-[var(--dim)]">▾</span>
                  </button>
                  {scheduleOpen && (
                    <div className="absolute right-0 z-30 mt-1.5 w-56 overflow-hidden rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] shadow-lg" role="group" aria-label="When should the delivery happen">
                      <button
                        type="button"
                        aria-pressed={scheduleType === "now"}
                        onClick={() => {
                          setScheduleType("now");
                          setScheduleOpen(false);
                        }}
                        className="block w-full px-3.5 py-2.5 text-left text-sm font-semibold text-[var(--text)] hover:bg-[var(--surface-alt)]"
                      >
                        Pick-up now · 24/7
                      </button>
                      <button
                        type="button"
                        aria-pressed={scheduleType === "later"}
                        onClick={() => setScheduleType("later")}
                        className="block w-full border-t border-[var(--border)] px-3.5 py-2.5 text-left text-sm font-semibold text-[var(--text)] hover:bg-[var(--surface-alt)]"
                      >
                        Schedule for later
                      </button>
                      {scheduleType === "later" && (
                        <div className="border-t border-[var(--border)] p-3">
                          <label htmlFor="scheduled-at" className="text-xs font-semibold tracking-wide text-[var(--dim)] uppercase">
                            Pickup date &amp; time
                          </label>
                          <input
                            id="scheduled-at"
                            type="datetime-local"
                            className="mt-1.5 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-base text-[var(--text)]"
                            value={scheduledAt}
                            onChange={(e) => setScheduledAt(e.target.value)}
                          />
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
              {routeReady && q && (
                <p className="text-sm text-[var(--dim)]">
                  Route distance: <span className="font-semibold text-[var(--text)]">{q.distanceKm.toFixed(1)} km</span>
                  {q.estimated && " — estimated from central Singapore for an address without a confirmed location."}
                </p>
              )}
              {bookingPlaces.length >= 2 && (
                <RouteMap places={bookingPlaces} title="Map of your delivery route" />
              )}
            </section>

            {/* Vehicles */}
            <section aria-label="Choose a vehicle">
              <h2 className="font-display text-lg font-extrabold text-[var(--text)]">Available vehicles</h2>
              <div className="mt-2 grid grid-cols-2 gap-2.5">
                {VEHICLES.map((v) => (
                  <button
                    key={v.key}
                    type="button"
                    aria-pressed={vehicle === v.key}
                    onClick={() => setVehicle(v.key)}
                    className={`flex items-center gap-2 rounded-2xl border-2 p-3 text-left ${
                      vehicle === v.key
                        ? "border-[var(--accent)] bg-[var(--surface-alt)]"
                        : "border-[var(--border)] bg-[var(--surface)]"
                    }`}
                  >
                    <img src={v.img} alt="" className="h-12 w-14 shrink-0 rounded-lg bg-white object-contain" />
                    <span className="min-w-0">
                      <span className="block font-display text-[13px] font-bold whitespace-nowrap text-[var(--text)]">{v.name}</span>
                      <span className="block text-[11px] leading-tight text-[var(--dim)]">{v.capacity}</span>
                      <span className="block text-[11px] font-semibold whitespace-nowrap text-[var(--dim)]">Base {v.base}</span>
                    </span>
                  </button>
                ))}
              </div>
              <p className="mt-2 text-sm text-[var(--dim)]">
                {VEHICLES.find((v) => v.key === vehicle)?.desc} — the final price is calculated from your route and shown below before you book.
              </p>
            </section>

            {/* Delivery speed — Priority / Regular / Pooling, priced off the
                quote subtotal exactly as the server computes it. */}
            <section aria-label="Delivery speed">
              <h2 className="font-display text-lg font-extrabold text-[var(--text)]">Delivery speed</h2>
              <div className="mt-2 space-y-2" role="group" aria-label="Choose a delivery speed">
                {SPEED_TIERS.map((t) => {
                  const on = speed === t.key;
                  const subtotal = q ? (q.fareCents ?? q.totalCents) - q.speedFeeCents : null;
                  const fullPrice = subtotal != null ? subtotal + speedFeeFor(subtotal, t.multiplier) : null;
                  const price = fullPrice != null && q && q.discountCents > 0 ? fullPrice - Math.round(fullPrice * 0.15) : fullPrice;
                  return (
                    <button
                      key={t.key}
                      type="button"
                      aria-pressed={on}
                      onClick={() => setSpeed(t.key)}
                      className={`flex w-full items-center gap-3 rounded-2xl border-2 p-3 text-left ${
                        on ? "border-[var(--accent)] bg-[var(--surface-alt)]" : "border-[var(--border)] bg-[var(--surface)]"
                      }`}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block font-display text-base font-bold text-[var(--text)]">{t.name}</span>
                        <span className="block text-sm text-[var(--dim)]">{t.desc}</span>
                      </span>
                      {price != null ? (
                        <span className="font-display text-base font-extrabold whitespace-nowrap text-[var(--text)]">{money(price)}</span>
                      ) : (
                        <span className="text-sm whitespace-nowrap text-[var(--dim)]">
                          {t.key === "priority" ? "+40%" : t.key === "pooling" ? "−22.5%" : "Standard"}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
              {!routeReady && (
                <p className="mt-2 text-sm text-[var(--dim)]">Enter your pickup and drop-off addresses to see each speed's price for your route.</p>
              )}
            </section>

            {/* Add-ons */}
            <section aria-label="Extra services">
              <h2 className="font-display text-lg font-extrabold text-[var(--text)]">Extra services</h2>
              <div className="mt-2 space-y-2">
                {ADDONS.map((a) => {
                  const on = addons.includes(a.key);
                  return (
                    <label
                      key={a.key}
                      className={`flex cursor-pointer items-center gap-3 rounded-2xl border-2 p-3 ${
                        on ? "border-[var(--accent)] bg-[var(--surface-alt)]" : "border-[var(--border)] bg-[var(--surface)]"
                      }`}
                    >
                      <input
                        type="checkbox"
                        className="h-5 w-5 shrink-0 accent-[#f85606]"
                        checked={on}
                        onChange={(e) =>
                          setAddons((prev) => (e.target.checked ? [...prev, a.key] : prev.filter((k) => k !== a.key)))
                        }
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block font-display text-base font-bold text-[var(--text)]">{a.name}</span>
                        <span className="block text-sm text-[var(--dim)]">{a.desc}</span>
                      </span>
                      <span className="font-display text-base font-extrabold text-[var(--text)]">+{money(a.price)}</span>
                    </label>
                  );
                })}
              </div>
            </section>

            {/* Payment — the item type, weight and driver-notes fields were
                removed from the booking form; orders keep the server-side
                defaults for those. */}
            <section aria-label="Payment" className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
              <span className="text-xs font-semibold tracking-wide text-[var(--dim)] uppercase">Payment</span>
              <div className="mt-1.5 flex gap-2" role="group" aria-label="Payment method">
                {(["Cash", "Card", "Wallet"] as const).map((p) => (
                  <button
                    key={p}
                    type="button"
                    aria-pressed={payment === p}
                    onClick={() => setPayment(p)}
                    className={`flex-1 rounded-[var(--radius)] border px-3 py-2.5 font-display text-sm font-bold ${
                      payment === p
                        ? "border-[var(--accent)] bg-[var(--surface-alt)] text-[var(--accent-dark)]"
                        : "border-[var(--border)] bg-[var(--surface)] text-[var(--dim)]"
                    }`}
                  >
                    {p}
                  </button>
                ))}
              </div>
              {payment === "Card" && hitpayConnected && (
                <div className="mt-3 space-y-2 border-t border-[var(--border)] pt-3">
                  <p className="flex items-center gap-2 font-display text-sm font-extrabold text-[var(--text)]">
                    <span className="text-[var(--accent-dark)]"><CardPayIcon /></span>
                    Pay by card · HitPay
                  </p>
                  <p className="text-sm leading-relaxed text-[var(--dim)]">
                    HitPay is connected. When you tap Pay below, you&rsquo;ll go to{" "}
                    <span className="font-semibold text-[var(--text)]">HitPay&rsquo;s secure checkout</span>{" "}
                    to pay by card — your card number is entered on HitPay&rsquo;s page only and never
                    touches this app. After paying, come back here: your order is placed as soon as
                    HitPay confirms the payment.
                  </p>
                </div>
              )}
              {payment === "Card" && !hitpayConnected && (
                <div className="mt-3 space-y-3 border-t border-[var(--border)] pt-3">
                  <p className="flex items-center gap-2 font-display text-sm font-extrabold text-[var(--text)]">
                    <span className="text-[var(--accent-dark)]"><CardPayIcon /></span>
                    Pay by card · HitPay
                  </p>
                  <div>
                    <label htmlFor="pay-card-name" className="text-xs font-semibold tracking-wide text-[var(--dim)] uppercase">Cardholder name</label>
                    <input
                      id="pay-card-name"
                      {...FIELDS.createOrder.cardName}
                      autoComplete="cc-name"
                      className="mt-1 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-base text-[var(--text)]"
                      placeholder="Name on the card"
                      value={cardName}
                      onChange={(e) => setCardName(e.target.value)}
                    />
                  </div>
                  <div>
                    <label htmlFor="pay-card-number" className="text-xs font-semibold tracking-wide text-[var(--dim)] uppercase">
                      Card number{detectCardBrand(cardNumber.replace(/\D/g, "")) ? ` · ${detectCardBrand(cardNumber.replace(/\D/g, ""))}` : ""}
                    </label>
                    <input
                      id="pay-card-number"
                      {...FIELDS.createOrder.cardNumber}
                      inputMode="numeric"
                      autoComplete="cc-number"
                      className="mt-1 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-base text-[var(--text)]"
                      placeholder="1234 5678 9012 3456"
                      value={cardNumber}
                      onChange={(e) => {
                        const digits = e.target.value.replace(/\D/g, "").slice(0, 19);
                        setCardNumber(digits.replace(/(\d{4})(?=\d)/g, "$1 "));
                      }}
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="pay-card-expiry" className="text-xs font-semibold tracking-wide text-[var(--dim)] uppercase">Expiry date</label>
                      <input
                        id="pay-card-expiry"
                        {...FIELDS.createOrder.cardExpiry}
                        inputMode="numeric"
                        autoComplete="cc-exp"
                        className="mt-1 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-base text-[var(--text)]"
                        placeholder="MM/YY"
                        value={cardExpiry}
                        onChange={(e) => {
                          const digits = e.target.value.replace(/\D/g, "").slice(0, 4);
                          setCardExpiry(digits.length > 2 ? `${digits.slice(0, 2)}/${digits.slice(2)}` : digits);
                        }}
                      />
                    </div>
                    <div>
                      <label htmlFor="pay-card-cvc" className="text-xs font-semibold tracking-wide text-[var(--dim)] uppercase">CVC</label>
                      <input
                        id="pay-card-cvc"
                        {...FIELDS.createOrder.cardCvc}
                        inputMode="numeric"
                        autoComplete="cc-csc"
                        className="mt-1 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-base text-[var(--text)]"
                        placeholder="CVC"
                        value={cardCvc}
                        onChange={(e) => setCardCvc(e.target.value.replace(/\D/g, "").slice(0, 4))}
                      />
                    </div>
                  </div>
                  <p className="text-xs text-[var(--dim)]">
                    Card payments are processed by <span className="font-semibold text-[var(--text)]">HitPay</span>.
                    HitPay isn&rsquo;t connected yet, so no real charge is made and no money moves — the
                    payment is recorded in this app only, and only the card&rsquo;s brand and last 4 digits
                    are kept.
                  </p>
                </div>
              )}
            </section>

            <section aria-label="Promotion code" className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
              <label htmlFor="promo-code" className="text-xs font-semibold tracking-wide text-[var(--dim)] uppercase">Promotion code</label>
              <input id="promo-code" value={promoCode} onChange={(e) => setPromoCode(e.target.value.toUpperCase())} placeholder="SG15" autoCapitalize="characters" className="mt-1.5 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-base uppercase text-[var(--text)]" />
              {q?.promoMessage && <p className="mt-1 text-sm font-semibold text-red-600">{q.promoMessage}</p>}
              {q && q.discountCents > 0 && <p className="mt-1 text-sm font-semibold text-green-700">{q.promoCode || "SG15"} applied: 15% off delivery fare.</p>}
            </section>
            {/* Price breakdown */}
            {routeReady && q && (
              <section aria-label="Price breakdown" className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
                <h2 className="font-display text-lg font-extrabold text-[var(--text)]">Price breakdown</h2>
                <dl className="mt-2 space-y-1.5 text-sm">
                  <div className="flex justify-between"><dt className="text-[var(--dim)]">Base fare</dt><dd className="font-semibold text-[var(--text)]">{money(q.baseFeeCents)}</dd></div>
                  <div className="flex justify-between"><dt className="text-[var(--dim)]">Distance ({q.distanceKm.toFixed(1)} km)</dt><dd className="font-semibold text-[var(--text)]">{money(q.distanceFeeCents)}</dd></div>
                  {q.stopsFeeCents > 0 && (
                    <div className="flex justify-between"><dt className="text-[var(--dim)]">Extra stops</dt><dd className="font-semibold text-[var(--text)]">{money(q.stopsFeeCents)}</dd></div>
                  )}
                  {q.addonsFeeCents > 0 && (
                    <div className="flex justify-between"><dt className="text-[var(--dim)]">Extra services</dt><dd className="font-semibold text-[var(--text)]">{money(q.addonsFeeCents)}</dd></div>
                  )}
                  {q.speedFeeCents !== 0 && (
                    <div className="flex justify-between">
                      <dt className="text-[var(--dim)]">{speed === "priority" ? "Priority speed (+40%)" : "Pooling saving (−22.5%)"}</dt>
                      <dd className="font-semibold text-[var(--text)]">{q.speedFeeCents > 0 ? `+${money(q.speedFeeCents)}` : `−${money(-q.speedFeeCents)}`}</dd>
                    </div>
                  )}
                  {q.discountCents > 0 && (
                    <div className="flex justify-between text-green-700"><dt>{q.promoCode || "SG15"} (-15%)</dt><dd className="font-semibold">-{money(q.discountCents)}</dd></div>
                  )}
                  {payment === "Card" && (
                    <div className="flex justify-between"><dt className="text-[var(--dim)]">Card payment fee (2.8% + $0.50)</dt><dd className="font-semibold text-[var(--text)]">{money(q.cardFeeCents)}</dd></div>
                  )}
                  <div className="flex justify-between border-t border-[var(--border)] pt-2">
                    <dt className="font-display font-extrabold text-[var(--text)]">Total (upfront)</dt>
                    <dd className="font-display text-lg font-extrabold text-[var(--accent-dark)]">{money(payment === "Card" ? q.totalCardCents : q.totalCents)}</dd>
                  </div>
                </dl>
              </section>
            )}

            {formError && (
              <p role="alert" className="rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300">
                {formError}
              </p>
            )}

            <button
              type="button"
              onClick={submitOrder}
              disabled={placeOrder.isPending || startHitPay.isPending || hitpayCheckout !== null}
              className="w-full rounded-full bg-[var(--accent)] py-4 font-display text-lg font-extrabold text-white shadow-lg active:bg-[var(--accent-dark)] disabled:opacity-60"
            >
              {hitpayCheckout
                ? "Payment started on HitPay — finish below"
                : placeOrder.isPending || startHitPay.isPending
                  ? payment === "Card"
                    ? "Paying…"
                    : "Placing order…"
                  : payment === "Card"
                    ? hitpayConnected
                      ? q
                        ? `Pay ${money(q.totalCardCents)} · HitPay`
                        : "Pay · HitPay"
                      : q
                        ? `Pay ${money(q.totalCardCents)} by card`
                        : "Pay by card"
                    : q
                      ? `Place order · ${money(q.totalCents)}`
                      : "Place order"}
            </button>
            {hitpayCheckout && (
              <section aria-label="HitPay payment" className="rounded-2xl border border-[var(--accent)] bg-[var(--surface)] p-4">
                <h2 className="font-display text-lg font-extrabold text-[var(--text)]">Finish paying on HitPay</h2>
                <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
                  Your payment of{" "}
                  <span className="font-semibold text-[var(--text)]">{money(hitpayCheckout.totalCents)}</span>{" "}
                  is ready on HitPay&rsquo;s secure checkout. Pay there by card, then come back to
                  this page — this app checks with HitPay and places your order as soon as the
                  payment is confirmed. No order is placed until HitPay confirms.
                </p>
                <a
                  href={hitpayCheckout.checkoutUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-3 flex w-full items-center justify-center rounded-full bg-[var(--accent)] py-3.5 font-display text-base font-extrabold text-white"
                >
                  Go to HitPay checkout
                </a>
                {hitpayNote && (
                  <p role="status" className="mt-3 rounded-[var(--radius)] bg-[var(--surface-alt)] px-3 py-2.5 text-sm font-medium text-[var(--text)]">
                    {hitpayNote}
                  </p>
                )}
                <div className="mt-3 flex gap-2">
                  <button
                    type="button"
                    disabled={checkHitPay.isPending}
                    onClick={() => checkHitPay.mutate(hitpayCheckout.paymentRequestId)}
                    className="flex-1 rounded-full border border-[var(--accent)] py-2.5 font-display text-sm font-extrabold text-[var(--accent-dark)] disabled:opacity-60"
                  >
                    {checkHitPay.isPending ? "Checking with HitPay…" : "I've paid — check payment"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setHitpayCheckout(null);
                      setHitpayNote("");
                    }}
                    className="rounded-full border border-[var(--border)] px-4 py-2.5 font-display text-sm font-extrabold text-[var(--dim)]"
                  >
                    Cancel
                  </button>
                </div>
              </section>
            )}
            <p className="pb-2 text-center text-xs text-[var(--dim)]">
              Price is confirmed upfront before you book. Your booking appears as a job in the separate SG Delivery driver app, where drivers accept and work it.
            </p>
          </div>
        )}

        {page === "customer" && customerSession && customerTab === "orders" && (
          <div className="space-y-4 pt-2">
            <CustomerAdminChat
              token={customerSession.token}
              onBusyChange={setCustomerChatBusy}
              onLeaveChat={() => {
                setCustomerChatBusy(false);
                setCustomerTab("book");
              }}
            />
            <OrdersTab
              orders={myOrderList}
              loading={myOrders.isPending}
              error={myOrders.isError}
              placedId={placedId}
              onCancel={(id) => cancel.mutate(id)}
              cancelling={cancel.isPending}
            />
          </div>
        )}

        {page === "admin" && !adminSession && (
          <div className="flex min-h-0 flex-1 flex-col pt-2">
            <AdminLogin onSignedIn={saveAdminSession}>
              <button
                type="button"
                onClick={() => setPage("subagent")}
                className="mb-3 py-2 text-left text-base font-semibold text-[var(--accent-dark)]"
              >
                ← Back to staff sign-in
              </button>
            </AdminLogin>
          </div>
        )}

        {page === "admin" && adminSession && (
          <AdminPage
            username={adminSession.username}
            token={adminSession.token}
            onSignOut={signOutAdmin}
            onUsernameChange={(next) =>
              saveAdminSession({ username: next, token: adminSession.token })
            }
            background={adminBackground}
            onBackgroundChange={changeAdminBackground}
          />
        )}

        {page === "driver" && !driverAccount && (
          <DriverAuth
            initialNotice={driverLoginNotice}
            onSignedIn={({ driver, token }) => {
              setDriverLoginNotice("");
              saveDriverSession(driver, token);
            }}
          />
        )}

        {page === "driver" && driverAccount && (
          <DriverTab
            orders={orderList}
            loading={orders.isPending}
            refreshing={orders.isFetching}
            onChanged={invalidate}
            account={driverAccount}
            sessionToken={driverToken}
            onAccountChange={saveDriverSession}
            onSignOut={signOutDriver}
          />
        )}

        {page === "subagent" && !subagentSession && !(staffMode === "admin" && adminSession) && (
          <StaffAuth
            mode={staffMode}
            onModeChange={setStaffMode}
            onSubagentSignedIn={saveSubagentSession}
            onAdminSignedIn={saveAdminSession}
          />
        )}

        {page === "subagent" && !subagentSession && staffMode === "admin" && adminSession && (
          <AdminPage
            username={adminSession.username}
            token={adminSession.token}
            onSignOut={signOutAdmin}
            onUsernameChange={(next) =>
              saveAdminSession({ username: next, token: adminSession.token })
            }
            background={adminBackground}
            onBackgroundChange={changeAdminBackground}
          />
        )}

        {page === "subagent" && subagentSession && (
          <SubagentPage
            session={subagentSession}
            onSignOut={signOutSubagent}
            onSubagentChange={(updated) =>
              saveSubagentSession({ subagent: updated, token: subagentSession.token })
            }
          />
        )}
      </main>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Orders tab
// ---------------------------------------------------------------------------

function OrdersTab({
  orders,
  loading,
  error,
  placedId,
  onCancel,
  cancelling,
}: {
  orders: Order[];
  loading: boolean;
  error: boolean;
  placedId: number | null;
  onCancel: (id: number) => void;
  cancelling: boolean;
}) {
  const [expanded, setExpanded] = useState<number | null>(placedId);
  useEffect(() => {
    if (placedId != null) setExpanded(placedId);
  }, [placedId]);
  // Ticks so "driver location updated … ago" stays honest between polls.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);

  if (loading) return <p className="pt-10 text-center text-[var(--dim)]">Loading your orders…</p>;
  if (error) return <p className="pt-10 text-center text-[var(--dim)]">Could not load orders. Pull to retry by reopening the app.</p>;
  if (orders.length === 0) {
    return (
      <div className="pt-12 text-center">
        <p className="font-display text-lg font-extrabold text-[var(--text)]">No deliveries yet</p>
        <p className="mt-1 text-sm text-[var(--dim)]">Book your first delivery — it will appear here with live status.</p>
      </div>
    );
  }

  return (
    <div className="space-y-3 pt-2">
      {orders.map((o) => {
        const open = expanded === o.id;
        const places = orderRoutePlaces(o);
        const tracking = TRACKING_STATUSES.includes(o.status);
        const driverPos =
          tracking && o.driverLat != null && o.driverLng != null && o.driverLocationAt
            ? {
                lat: o.driverLat,
                lng: o.driverLng,
                note: `Updated ${timeAgo(o.driverLocationAt, now)}`,
              }
            : null;
        const target = tracking ? nextDestination(o) : null;
        const driverDistKm =
          driverPos && target ? haversineKm(driverPos, target) * 1.3 : null;
        const locAgo = o.driverLocationAt ? timeAgo(o.driverLocationAt, now) : "";
        const steps: { label: string; at: string | null; done: boolean }[] = [
          { label: "Order placed", at: o.createdAt, done: true },
          {
            label: o.driverName ? `Driver assigned — ${o.driverName}` : "Finding a driver",
            at: o.acceptedAt,
            done: o.acceptedAt != null,
          },
          { label: "Driver arrived at pickup", at: o.arrivedAt, done: o.arrivedAt != null },
          { label: "Photo of the item taken at pickup", at: null, done: o.pickupPhotoUrl != null },
          { label: "Picked up — on the way", at: o.pickedUpAt, done: o.pickedUpAt != null },
          { label: "Photo taken at drop-off (proof of delivery)", at: null, done: o.deliveryPhotoUrl != null },
          { label: "Delivered", at: o.deliveredAt, done: o.deliveredAt != null },
        ];
        return (
          <article key={o.id} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <button
              type="button"
              aria-expanded={open}
              aria-label={`Order ${o.id} details`}
              className="block w-full text-left"
              onClick={() => setExpanded(open ? null : o.id)}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-display text-base font-extrabold text-[var(--text)]">
                    #{o.id} · {VEHICLES.find((v) => v.key === o.vehicle)?.name ?? o.vehicle} · {speedName(o.speed)}
                  </p>
                  <p className="mt-0.5 truncate text-sm text-[var(--dim)]">From: {addrWithUnit(o.pickupAddress, o.pickupUnit)}</p>
                  <p className="truncate text-sm text-[var(--dim)]">To: {addrWithUnit(o.dropoffAddress, o.dropoffUnit)}</p>
                </div>
                <div className="shrink-0 text-right">
                  <StatusChip status={o.status} />
                  <p className="mt-1 font-display text-base font-extrabold text-[var(--text)]">{money(o.totalCents)}</p>
                </div>
              </div>
            </button>
            {open && (
              <div className="mt-3 border-t border-[var(--border)] pt-3">
                <ol className="space-y-2">
                  {steps.map((s) => (
                    <li key={s.label} className="flex items-baseline gap-2 text-sm">
                      <span className={`mt-0.5 inline-block h-2.5 w-2.5 shrink-0 rounded-full ${s.done ? "bg-[var(--green)]" : "bg-[var(--border)]"}`} aria-hidden="true" />
                      <span className={s.done ? "font-medium text-[var(--text)]" : "text-[var(--dim)]"}>{s.label}</span>
                      {s.at && <span className="ml-auto shrink-0 text-xs text-[var(--dim)]">{fmtTime(s.at)}</span>}
                    </li>
                  ))}
                </ol>
                {places.length > 0 ? (
                  <RouteMap
                    places={places}
                    title={`Map of the route for order ${o.id}`}
                    driver={driverPos}
                    driverTarget={target}
                  />
                ) : (
                  driverPos && (
                    <p className="mt-3 rounded-[var(--radius)] bg-[var(--surface-alt)] px-3 py-2.5 text-sm text-[var(--text)]">
                      <span className="font-semibold">Live tracking:</span> your driver is sharing
                      their location (updated {locAgo}), but this
                      order&rsquo;s addresses have no confirmed map positions, so the route map
                      can&rsquo;t be drawn.
                    </p>
                  )
                )}
                {tracking && (
                  <p className="mt-2 text-sm text-[var(--dim)]" role="status">
                    {driverPos ? (
                      <>
                        <span className="font-semibold text-[var(--text)]">Live tracking on.</span>{" "}
                        {driverDistKm != null && target
                          ? `Your driver is about ${driverDistKm.toFixed(1)} km from ${target.label === "pickup" ? "the pickup" : target.label} · location updated ${locAgo}.`
                          : `Location updated ${locAgo} — follow the green marker on the map.`}
                      </>
                    ) : (
                      "Live tracking will appear here as soon as your driver turns on location sharing in the driver app."
                    )}
                  </p>
                )}
                <dl className="mt-3 space-y-1 text-sm text-[var(--dim)]">
                  <div className="flex justify-between"><dt>Distance</dt><dd className="text-[var(--text)]">{o.distanceKm.toFixed(1)} km{o.distanceEstimated ? " (estimated)" : ""}</dd></div>
                  <div className="flex justify-between"><dt>Item</dt><dd className="text-[var(--text)]">{o.itemType}{o.itemWeight ? ` · ${o.itemWeight}` : ""}</dd></div>
                  <div className="flex justify-between"><dt>Payment</dt><dd className="text-[var(--text)]">{paymentMethodLabel(o)}</dd></div>
                  {o.paymentMethod === "Card" && o.paymentRef && (
                    <div className="flex justify-between"><dt>HitPay reference</dt><dd className="text-[var(--text)]">{o.paymentRef}</dd></div>
                  )}
                  {(o.senderName || o.senderPhone) && (
                    <div className="flex justify-between gap-4"><dt>Pickup contact</dt><dd className="text-right text-[var(--text)]">{o.senderName}{o.senderName && o.senderPhone ? " · " : ""}{o.senderPhone}</dd></div>
                  )}
                  {(o.recipientName || o.recipientPhone) && (
                    <div className="flex justify-between gap-4"><dt>Recipient</dt><dd className="text-right text-[var(--text)]">{o.recipientName}{o.recipientName && o.recipientPhone ? " · " : ""}{o.recipientPhone}</dd></div>
                  )}
                  {o.scheduleType === "later" && o.scheduledAt && (
                    <div className="flex justify-between"><dt>Scheduled pickup</dt><dd className="text-[var(--text)]">{fmtTime(o.scheduledAt)}</dd></div>
                  )}
                  {o.driverName && (
                    <div className="flex justify-between"><dt>Driver</dt><dd className="text-[var(--text)]">{o.driverName} · {o.driverVehicle} · {o.driverPlate}</dd></div>
                  )}
                  {o.notes && (
                    <div className="flex justify-between gap-4"><dt>Notes</dt><dd className="text-right text-[var(--text)]">{o.notes}</dd></div>
                  )}
                </dl>
                {o.pickupPhotoUrl && (
                  <figure className="mt-3">
                    <img
                      src={o.pickupPhotoUrl}
                      alt={`Photo of the item taken by the driver at pickup for order ${o.id}`}
                      className="max-h-64 w-full rounded-[var(--radius)] border border-[var(--border)] object-cover"
                    />
                    <figcaption className="mt-1 text-xs text-[var(--dim)]">
                      Photo of your item, taken by the driver at pickup.
                    </figcaption>
                  </figure>
                )}
                {o.deliveryPhotoUrl && (
                  <figure className="mt-3">
                    <img
                      src={o.deliveryPhotoUrl}
                      alt={`Photo taken by the driver at drop-off for order ${o.id}, as proof of delivery`}
                      className="max-h-64 w-full rounded-[var(--radius)] border border-[var(--border)] object-cover"
                    />
                    <figcaption className="mt-1 text-xs text-[var(--dim)]">
                      Proof of delivery — photo taken by the driver at drop-off.
                    </figcaption>
                  </figure>
                )}
                {o.status === "cancelled" && (
                  <p className="mt-3 rounded-[var(--radius)] bg-[var(--surface-alt)] px-3 py-2.5 text-sm text-[var(--text)]">
                    {o.cancelledBy === "driver"
                      ? `Cancelled by the driver${o.cancelReason ? ` — ${o.cancelReason}` : ""}.`
                      : o.cancelledBy === "customer"
                        ? "You cancelled this order."
                        : "This order was cancelled."}
                  </p>
                )}
                {o.driverName &&
                  (o.status === "accepted" ||
                    o.status === "at_pickup" ||
                    o.status === "picked_up" ||
                    o.status === "delivered") && (
                    <div className="mt-3">
                      <p className="font-display text-sm font-bold text-[var(--text)]">
                        Chat with your driver
                      </p>
                      <OrderChat orderId={o.id} role="customer" otherLabel={o.driverName} />
                    </div>
                  )}
                <div className="mt-3 flex flex-wrap gap-2">
                  <a
                    href={directionsUrl(o)}
                    target="_blank"
                    rel="noopener"
                    className="rounded-full border border-[var(--border)] px-4 py-2 font-display text-sm font-bold text-[var(--accent-dark)]"
                  >
                    Open route in Google Maps
                  </a>
                  {(o.status === "searching" || o.status === "accepted" || o.status === "at_pickup") && (
                    <button
                      type="button"
                      disabled={cancelling}
                      onClick={() => onCancel(o.id)}
                      className="rounded-full border border-red-300 px-4 py-2 font-display text-sm font-bold text-red-600 disabled:opacity-60 dark:border-red-800 dark:text-red-400"
                    >
                      Cancel order
                    </button>
                  )}
                </div>
              </div>
            )}
          </article>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Driver app tabs (Pickup / Record / Wallet / Mission / Profile)
// ---------------------------------------------------------------------------

type DriverTabKey = "pickup" | "record" | "wallet" | "mission" | "adminchat" | "profile";

// One expandable menu row, shared by the Wallet and Profile tabs: orange
// icon, label, optional sub-line and badge, chevron, and a panel that opens
// under the row.
function MenuRow({
  icon,
  label,
  sub,
  badge,
  expanded,
  onToggle,
  children,
}: {
  icon: ReactNode;
  label: string;
  sub?: string;
  badge?: string;
  expanded: boolean;
  onToggle: () => void;
  children?: ReactNode;
}) {
  return (
    <div className="border-b border-[var(--border)] last:border-b-0">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={onToggle}
        className="flex w-full items-center gap-3 px-4 py-3.5 text-left"
      >
        <span className="shrink-0 text-[var(--accent-dark)]">{icon}</span>
        <span className="min-w-0 flex-1">
          <span className="block font-display text-base font-bold text-[var(--text)]">{label}</span>
          {sub && <span className="block text-sm text-[var(--dim)]">{sub}</span>}
        </span>
        {badge && (
          <span className="shrink-0 rounded bg-[var(--accent)] px-1.5 py-0.5 text-xs font-extrabold text-white">
            {badge}
          </span>
        )}
        <span
          aria-hidden="true"
          className={`shrink-0 text-[var(--dim)] transition-transform ${expanded ? "rotate-90" : ""}`}
        >
          <ChevronRightIcon />
        </span>
      </button>
      {expanded && children && <div className="px-4 pb-4 pl-[52px]">{children}</div>}
    </div>
  );
}

// Record tab: the driver's order history in three lists, like the reference
// app — Ongoing (jobs being worked), Completed (delivered) and Canceled —
// with the same "No orders yet" empty state when a list is empty. This
// component remounts every time the Record tab opens, and on mount it pulls
// a fresh copy of the orders, so a job accepted moments ago on the Pickup
// tab can't be hidden here by a stale cached list. When the driver arrives
// here straight from accepting a job, a banner confirms it and that job's
// card is highlighted in Ongoing. Navigation to the pickup comes from
// tapping the card's pickup address row (or the route-map rows), which
// open Google Maps directions — so the driver works the accepted job
// here in Record and is never sent back to the Pickup tab (which is
// only for new incoming jobs and jobs nobody has taken yet).
// The stage flow for an accepted job: which advance step comes next and
// what its button says.
const NEXT_STAGE: Record<
  string,
  { stage: "at_pickup" | "picked_up" | "delivered"; label: string } | undefined
> = {
  accepted: { stage: "at_pickup", label: "I've arrived at pickup" },
  at_pickup: { stage: "picked_up", label: "Picked up — head to drop-off" },
  picked_up: { stage: "delivered", label: "Complete delivery" },
};

// The working controls for one accepted job, rendered on its card in
// Record → Ongoing — the only place accepted jobs live and are worked.
// (The Pickup tab lists only new incoming jobs and jobs nobody has taken
// yet.) Holds everything the job needs: pickup time and payment, Call
// customer / Call recipient, the route map, the stage buttons (arrived →
// picked up → complete), the required pickup photo and proof-of-delivery
// photo, live chat with the customer, and driver cancel with a reason.
function ActiveJobControls({ o, onChanged }: { o: Order; onChanged: () => void }) {
  const [actionError, setActionError] = useState("");
  const [photoError, setPhotoError] = useState("");
  const [deliveryPhotoError, setDeliveryPhotoError] = useState("");
  const [chatOpen, setChatOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [cancelError, setCancelError] = useState("");

  const advance = useMutation({
    mutationFn: async (args: { id: number; stage: "at_pickup" | "picked_up" | "delivered" }) =>
      await api.advanceOrder(args),
    onSuccess: () => {
      setActionError("");
      onChanged();
    },
    onError: (e) => setActionError(e instanceof Error ? e.message : "Could not update the job."),
  });

  const uploadPhoto = useMutation({
    mutationFn: async (args: { id: number; file: File }) => {
      const payload = await photoToPayload(args.file);
      return await api.uploadPickupPhoto({ id: args.id, ...payload });
    },
    onSuccess: () => {
      setPhotoError("");
      setActionError("");
      onChanged();
    },
    onError: (e) => setPhotoError(e instanceof Error ? e.message : "Could not upload the photo."),
  });

  const uploadDeliveryPhoto = useMutation({
    mutationFn: async (args: { id: number; file: File }) => {
      const payload = await photoToPayload(args.file);
      return await api.uploadDeliveryPhoto({ id: args.id, ...payload });
    },
    onSuccess: () => {
      setDeliveryPhotoError("");
      setActionError("");
      onChanged();
    },
    onError: (e) =>
      setDeliveryPhotoError(e instanceof Error ? e.message : "Could not upload the photo."),
  });

  const driverCancel = useMutation({
    mutationFn: async (args: { id: number; reason: string }) => await api.driverCancelOrder(args),
    onSuccess: () => {
      setCancelOpen(false);
      setCancelReason("");
      setCancelError("");
      setActionError("");
      onChanged();
    },
    onError: (e) => setCancelError(e instanceof Error ? e.message : "Could not cancel the job."),
  });

  const next = NEXT_STAGE[o.status];
  const needsPhoto = o.status === "at_pickup" && !o.pickupPhotoUrl;
  const needsDeliveryPhoto = o.status === "picked_up" && !o.deliveryPhotoUrl;
  const uploadingThis = uploadPhoto.isPending;
  const uploadingDeliveryThis = uploadDeliveryPhoto.isPending;
  const places = orderRoutePlaces(o);
  const ownPos =
    o.driverLat != null && o.driverLng != null
      ? { lat: o.driverLat, lng: o.driverLng, note: "Your position" }
      : null;

  return (
    <>
      <div className="mt-2 space-y-1 text-sm text-[var(--dim)]">
        <p>
          Pickup:{" "}
          <span className="font-medium text-[var(--text)]">
            {o.scheduleType === "later" && o.scheduledAt
              ? fmtTime(o.scheduledAt)
              : "As soon as possible"}
          </span>
          {" · "}
          {paymentNote(o)}
        </p>
        {(o.senderName || o.senderPhone) && (
          <p className="flex items-center justify-between gap-2">
            <span className="min-w-0">
              Pickup contact:{" "}
              <span className="font-medium text-[var(--text)]">
                {o.senderName || "Customer"}
                {o.senderPhone ? ` · ${o.senderPhone}` : ""}
              </span>
            </span>
            {o.senderPhone && (
              <a
                href={`tel:${o.senderPhone.replace(/[^+\d]/g, "")}`}
                aria-label={`Call pickup contact for order ${o.id}`}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-[var(--green)] px-3.5 py-1.5 font-display text-sm font-extrabold text-white"
              >
                <PhoneIcon /> Call customer
              </a>
            )}
          </p>
        )}
        {(o.recipientName || o.recipientPhone) && (
          <p className="flex items-center justify-between gap-2">
            <span className="min-w-0">
              Recipient:{" "}
              <span className="font-medium text-[var(--text)]">
                {o.recipientName || "—"}
                {o.recipientPhone ? ` · ${o.recipientPhone}` : ""}
              </span>
            </span>
            {o.recipientPhone && (
              <a
                href={`tel:${o.recipientPhone.replace(/[^+\d]/g, "")}`}
                aria-label={`Call recipient for order ${o.id}`}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--green)] px-3.5 py-1.5 font-display text-sm font-extrabold text-[var(--green)]"
              >
                <PhoneIcon /> Call recipient
              </a>
            )}
          </p>
        )}
        {!o.senderPhone && !o.recipientPhone && (
          <p>No phone numbers were provided for this order — use live chat below instead.</p>
        )}
        {o.notes && <p>Notes: <span className="text-[var(--text)]">{o.notes}</span></p>}
      </div>

      {places.length > 0 && (
        <RouteMap
          places={places}
          title={`Map of the route for job ${o.id}`}
          driver={ownPos}
          driverTarget={nextDestination(o)}
        />
      )}

      {o.status === "at_pickup" && (
        <div className="mt-3 rounded-[var(--radius)] border border-dashed border-[var(--border)] bg-[var(--surface-alt)] p-3">
          <p className="font-display text-sm font-bold text-[var(--text)]">
            {o.pickupPhotoUrl ? "Pickup photo saved" : "Take a photo of the item"}
          </p>
          <p className="mt-0.5 text-sm text-[var(--dim)]">
            {o.pickupPhotoUrl
              ? "You can head to the drop-off now. Retake the photo if it isn't clear."
              : "A photo of the item at pickup is required before you can head to the drop-off."}
          </p>
          {o.pickupPhotoUrl && (
            <img
              src={o.pickupPhotoUrl}
              alt={`Photo of the item for order ${o.id} taken at pickup`}
              className="mt-2 max-h-56 w-full rounded-[var(--radius)] border border-[var(--border)] object-cover"
            />
          )}
          <label
            className={`mt-2 inline-flex cursor-pointer items-center gap-2 rounded-full bg-[var(--accent)] px-4 py-2.5 font-display text-sm font-extrabold text-white ${uploadingThis ? "pointer-events-none opacity-60" : ""}`}
          >
            <CameraIcon />
            {uploadingThis ? "Uploading photo…" : o.pickupPhotoUrl ? "Retake photo" : "Take photo"}
            <input
              type="file"
              accept="image/*"
              capture="environment"
              className="sr-only"
              aria-label={`Take a photo of the item for order ${o.id}`}
              disabled={uploadingThis}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) uploadPhoto.mutate({ id: o.id, file });
              }}
            />
          </label>
          {photoError && (
            <p role="alert" className="mt-2 text-sm font-medium text-red-600 dark:text-red-400">{photoError}</p>
          )}
        </div>
      )}

      {o.status === "picked_up" && o.pickupPhotoUrl && (
        <img
          src={o.pickupPhotoUrl}
          alt={`Photo of the item for order ${o.id} taken at pickup`}
          className="mt-3 max-h-40 w-full rounded-[var(--radius)] border border-[var(--border)] object-cover"
        />
      )}

      {o.status === "picked_up" && (
        <div className="mt-3 rounded-[var(--radius)] border border-dashed border-[var(--border)] bg-[var(--surface-alt)] p-3">
          <p className="font-display text-sm font-bold text-[var(--text)]">
            {o.deliveryPhotoUrl
              ? "Proof of delivery saved"
              : "Proof of delivery required at drop-off"}
          </p>
          <p className="mt-0.5 text-sm text-[var(--dim)]">
            {o.deliveryPhotoUrl
              ? "You can complete the delivery now. Retake the photo if it isn't clear."
              : "Take a photo of the delivered item at the drop-off — the order can't be completed without it, and the customer sees it as proof of delivery."}
          </p>
          {o.deliveryPhotoUrl && (
            <img
              src={o.deliveryPhotoUrl}
              alt={`Proof of delivery photo for order ${o.id}`}
              className="mt-2 max-h-56 w-full rounded-[var(--radius)] border border-[var(--border)] object-cover"
            />
          )}
          <label
            className={`mt-2 inline-flex cursor-pointer items-center gap-2 rounded-full bg-[var(--accent)] px-4 py-2.5 font-display text-sm font-extrabold text-white ${uploadingDeliveryThis ? "pointer-events-none opacity-60" : ""}`}
          >
            <CameraIcon />
            {uploadingDeliveryThis
              ? "Uploading photo…"
              : o.deliveryPhotoUrl
                ? "Retake delivery photo"
                : "Take delivery photo"}
            <input
              type="file"
              accept="image/*"
              capture="environment"
              className="sr-only"
              aria-label={`Take a photo at drop-off as proof of delivery for order ${o.id}`}
              disabled={uploadingDeliveryThis}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) uploadDeliveryPhoto.mutate({ id: o.id, file });
              }}
            />
          </label>
          {deliveryPhotoError && (
            <p role="alert" className="mt-2 text-sm font-medium text-red-600 dark:text-red-400">{deliveryPhotoError}</p>
          )}
        </div>
      )}

      {(o.status === "accepted" || o.status === "at_pickup") && (
        <p className="mt-2 text-xs text-[var(--dim)]">
          Proof of delivery required at drop-off — you&rsquo;ll take a photo there
          before this order can be completed.
        </p>
      )}

      <div className="mt-3 flex flex-wrap gap-2">
        <a href={directionsUrl(o)} target="_blank" rel="noopener" className="rounded-full border border-[var(--border)] px-4 py-2 font-display text-sm font-bold text-[var(--accent-dark)]">
          Navigate in Google Maps
        </a>
        <button
          type="button"
          aria-expanded={chatOpen}
          aria-label={`Live chat with the customer for order ${o.id}`}
          onClick={() => setChatOpen((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] px-4 py-2 font-display text-sm font-bold text-[var(--accent-dark)]"
        >
          <ChatIcon /> Live chat
        </button>
        {next && (
          <button
            type="button"
            disabled={advance.isPending || needsPhoto || needsDeliveryPhoto}
            onClick={() => advance.mutate({ id: o.id, stage: next.stage })}
            className="rounded-full bg-[var(--green)] px-4 py-2 font-display text-sm font-extrabold text-white disabled:opacity-60"
          >
            {next.label}
          </button>
        )}
        {(o.status === "accepted" || o.status === "at_pickup") && (
          <button
            type="button"
            aria-expanded={cancelOpen}
            aria-label={`Cancel order ${o.id}`}
            onClick={() => {
              setCancelOpen((v) => !v);
              setCancelError("");
            }}
            className="rounded-full border border-red-300 px-4 py-2 font-display text-sm font-bold text-red-600 dark:border-red-800 dark:text-red-400"
          >
            Cancel order
          </button>
        )}
      </div>
      {actionError && (
        <p role="alert" className="mt-2 text-sm font-medium text-red-600 dark:text-red-400">{actionError}</p>
      )}
      {needsPhoto && (
        <p className="mt-2 text-sm text-[var(--dim)]">
          The “Picked up” button unlocks once the pickup photo is saved.
        </p>
      )}
      {needsDeliveryPhoto && (
        <p className="mt-2 text-sm text-[var(--dim)]">
          The “Complete delivery” button unlocks once the proof-of-delivery photo is
          saved.
        </p>
      )}
      {chatOpen && <OrderChat orderId={o.id} role="driver" otherLabel="Customer" />}
      {cancelOpen && (
        <div className="mt-3 rounded-[var(--radius)] border border-red-300 bg-red-50 p-3 dark:border-red-800 dark:bg-red-950">
          <label
            htmlFor={`cancel-reason-${o.id}`}
            className="font-display text-sm font-bold text-red-700 dark:text-red-300"
          >
            Cancel this order? Tell the customer why
          </label>
          <input
            {...FIELDS.driverCancelOrder.reason}
            id={`cancel-reason-${o.id}`}
            className="mt-1.5 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-base text-[var(--text)]"
            placeholder="e.g. Vehicle broke down, item is too large for my vehicle"
            value={cancelReason}
            onChange={(e) => setCancelReason(e.target.value)}
          />
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              disabled={driverCancel.isPending}
              onClick={() => {
                if (!cancelReason.trim()) {
                  setCancelError("Give the customer a short reason first.");
                  return;
                }
                driverCancel.mutate({ id: o.id, reason: cancelReason.trim() });
              }}
              className="rounded-full bg-red-600 px-4 py-2 font-display text-sm font-extrabold text-white disabled:opacity-60"
            >
              {driverCancel.isPending ? "Cancelling…" : "Confirm cancel"}
            </button>
            <button
              type="button"
              onClick={() => setCancelOpen(false)}
              className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 font-display text-sm font-bold text-[var(--text)]"
            >
              Keep the job
            </button>
          </div>
          {cancelError && (
            <p role="alert" className="mt-2 text-sm font-medium text-red-700 dark:text-red-300">{cancelError}</p>
          )}
        </div>
      )}
    </>
  );
}

function DriverRecord({
  orders,
  loading,
  refreshing,
  onRefresh,
  highlightId,
  onDismissHighlight,
}: {
  orders: Order[];
  loading: boolean;
  refreshing: boolean;
  onRefresh: () => void;
  highlightId: number | null;
  onDismissHighlight: () => void;
}) {
  const [sub, setSub] = useState<"ongoing" | "completed" | "canceled">("ongoing");
  const refreshRef = useRef(onRefresh);
  refreshRef.current = onRefresh;
  useEffect(() => {
    refreshRef.current();
  }, []);
  const spotId = highlightId;
  const scrolledRef = useRef<number | null>(null);
  useEffect(() => {
    if (spotId == null || scrolledRef.current === spotId) return;
    const el = document.getElementById(`record-order-${spotId}`);
    if (el) {
      scrolledRef.current = spotId;
      el.scrollIntoView({ block: "center" });
    }
  }, [spotId, orders]);
  const ongoing = orders.filter(
    (o) => o.status === "accepted" || o.status === "at_pickup" || o.status === "picked_up",
  );
  const completed = orders.filter((o) => o.status === "delivered");
  const canceled = orders.filter((o) => o.status === "cancelled");
  const list = sub === "ongoing" ? ongoing : sub === "completed" ? completed : canceled;
  const tabs = [
    ["ongoing", "Ongoing"],
    ["completed", "Completed"],
    ["canceled", "Canceled"],
  ] as const;
  return (
    <div>
      <div role="tablist" aria-label="Order record" className="flex border-b border-[var(--border)]">
        {tabs.map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={sub === key}
            onClick={() => setSub(key)}
            className={`flex-1 border-b-2 px-2 py-3 font-display text-base font-bold ${
              sub === key
                ? "border-[var(--accent)] text-[var(--text)]"
                : "border-transparent text-[var(--dim)]"
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      {highlightId != null && (
        <div
          role="status"
          className="mt-3 flex items-start gap-3 rounded-2xl border border-[var(--green)] bg-[var(--surface)] p-4"
        >
          <p className="flex-1 text-sm text-[var(--text)]">
            <span className="font-display font-extrabold">Job #{highlightId} accepted.</span>{" "}
            It&rsquo;s in Ongoing below — tap its pickup address when you&rsquo;re
            ready to head to the pickup.
          </p>
          <button
            type="button"
            aria-label="Dismiss job accepted message"
            onClick={onDismissHighlight}
            className="shrink-0 px-1 font-display text-lg leading-none font-extrabold text-[var(--dim)]"
          >
            ✕
          </button>
        </div>
      )}
      {(loading || (refreshing && list.length === 0)) && (
        <p className="mt-4 text-sm text-[var(--dim)]">Loading orders…</p>
      )}
      {!loading && !refreshing && list.length === 0 && (
        <div className="px-4 py-12 text-center">
          <img
            src={driverHeroImg}
            alt=""
            className="mx-auto w-full max-w-60"
          />
          <p className="mt-4 font-display text-xl font-extrabold text-[var(--text)]">No orders yet</p>
        </div>
      )}
      <div className="mt-3 space-y-2">
        {list.map((o) => (
          <article
            key={o.id}
            id={`record-order-${o.id}`}
            className={`rounded-2xl border bg-[var(--surface)] p-4 ${
              o.id === spotId
                ? "border-[var(--accent)] ring-2 ring-[var(--accent)]"
                : "border-[var(--border)]"
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="font-display text-base font-extrabold text-[var(--text)]">
                  #{o.id} · {VEHICLES.find((v) => v.key === o.vehicle)?.name ?? o.vehicle} · {speedName(o.speed)}
                </p>
                {/* On Ongoing cards the pickup address itself is a
                    navigation link: tapping it opens Google Maps
                    directions to the pickup. */}
                {sub === "ongoing" ? (
                  <a
                    href={pickupDirectionsUrl(o)}
                    target="_blank"
                    rel="noopener"
                    aria-label={`Navigate to the pickup for job ${o.id} in Google Maps`}
                    className="mt-0.5 flex items-center gap-1.5 text-sm text-[var(--dim)]"
                  >
                    <span className="min-w-0 underline decoration-[var(--accent)] decoration-2 underline-offset-2">
                      From: {addrWithUnit(o.pickupAddress, o.pickupUnit)}
                    </span>
                    <span aria-hidden="true" className="shrink-0 text-[var(--accent-dark)] [&>svg]:h-4 [&>svg]:w-4">
                      <NavArrowIcon />
                    </span>
                  </a>
                ) : (
                  <p className="mt-0.5 text-sm text-[var(--dim)]">From: {addrWithUnit(o.pickupAddress, o.pickupUnit)}</p>
                )}
                {o.stops.map((s, i) => (
                  <p key={i} className="text-sm text-[var(--dim)]">Stop {i + 1}: {addrWithUnit(s.address, s.unit)}</p>
                ))}
                <p className="text-sm text-[var(--dim)]">To: {addrWithUnit(o.dropoffAddress, o.dropoffUnit)}</p>
                {o.status === "delivered" && (
                  <p className="mt-1 text-sm text-[var(--dim)]">
                    Delivered {o.deliveredAt ? fmtTime(o.deliveredAt) : ""} ·{" "}
                    {o.paymentMethod === "Cash"
                      ? "Paid by cash"
                      : o.paymentMethod === "Card" && o.cardLast4
                        ? `Paid by card · ${o.cardBrand ?? "Card"} •••• ${o.cardLast4} via HitPay`
                        : `Paid by ${o.paymentMethod.toLowerCase()}`}
                  </p>
                )}
                {o.status === "cancelled" && (
                  <p className="mt-1 text-sm text-[var(--dim)]">
                    {o.cancelledBy === "driver"
                      ? `Cancelled by the driver${o.cancelReason ? ` — ${o.cancelReason}` : ""}`
                      : o.cancelledBy === "customer"
                        ? "Cancelled by the customer"
                        : "Cancelled"}
                  </p>
                )}
              </div>
              <div className="shrink-0 text-right">
                <p className="font-display text-lg font-extrabold text-[var(--accent-dark)]">{money(o.totalCents)}</p>
                <StatusChip status={o.status} />
              </div>
            </div>
            {/* The full working controls for the job — contacts and call
                buttons, route map, stage flow, pickup and delivery photos,
                live chat and cancel. Accepted jobs are worked only here,
                in Record → Ongoing; the Pickup tab never lists them. */}
            {sub === "ongoing" && <ActiveJobControls o={o} onChanged={onRefresh} />}
          </article>
        ))}
      </div>
    </div>
  );
}

// Banks the driver can pick for payouts: the Singapore local banks first,
// then the other banks operating in Singapore, plus "Other".
const SG_BANKS = [
  "DBS",
  "POSB",
  "OCBC",
  "UOB",
  "Standard Chartered",
  "HSBC",
  "Citibank",
  "Maybank",
  "CIMB",
  "Bank of China",
  "ICBC",
  "Bank of India",
  "Bank of East Asia",
  "RHB",
  "Hong Leong Finance",
  "Deutsche Bank",
  "BNP Paribas",
  "ANZ",
  "Bank of America",
  "JPMorgan Chase",
  "MUFG",
  "Mizuho",
  "Sumitomo Mitsui",
  "Other",
] as const;

// Wallet tab: orange balance header and the reference app's five rows. The
// balance is the driver's real earnings in this app — the fares of jobs
// they have completed (delivered). No deposit is held and nothing is under
// review, so both read S$0.00. Top up / cash out have no payment network
// behind them in this app, and their panels say so plainly.
// Pending / Paid / Rejected chip for withdrawal requests, shared by the
// driver's Wallet and the Admin Payments tab.
function WithdrawalStatusChip({ status }: { status: string }) {
  const styles =
    status === "paid"
      ? "bg-green-50 text-green-700 dark:bg-green-950 dark:text-green-300"
      : status === "rejected"
        ? "bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-300"
        : "bg-amber-50 text-amber-700 dark:bg-amber-950 dark:text-amber-300";
  const label = status === "paid" ? "Paid" : status === "rejected" ? "Rejected" : "Pending";
  return (
    <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-bold ${styles}`}>{label}</span>
  );
}

function DriverWallet({ orders, account }: { orders: Order[]; account: DriverAccount }) {
  const completed = orders.filter((o) => o.status === "delivered");
  // Gross fares of the completed jobs. These are NOT the driver's
  // balance — they appear only as the clearly labelled "Total fares"
  // line in Balance details. The driver's real money is each job's
  // payout: the fare minus the platform's 15% + S$0.50 (the same
  // platformFeeCents the server wallet uses), and the Balance card
  // itself shows the server wallet's available-to-withdraw figure.
  const faresTotalCents = completed.reduce((sum, o) => sum + o.totalCents, 0);
  const jobPayoutCents = (o: Order) =>
    o.totalCents - (Math.round(o.totalCents * 0.15) + 50);
  const [open, setOpen] = useState<string | null>(null);
  // The Payments page (activity + statements) replaces the Wallet
  // content while it is open; its back button returns here.
  const [paymentsOpen, setPaymentsOpen] = useState(false);
  const toggle = (key: string) => setOpen((cur) => (cur === key ? null : key));
  const [bank, setBank] = useState(() => {
    try {
      const raw = localStorage.getItem("driver-bank");
      if (raw) {
        const b = JSON.parse(raw) as { bankName?: string; accountName?: string; accountNumber?: string };
        return {
          bankName: b.bankName ?? "",
          accountName: b.accountName ?? "",
          accountNumber: b.accountNumber ?? "",
        };
      }
    } catch {
      /* ignore */
    }
    return { bankName: "", accountName: "", accountNumber: "" };
  });
  const [bankSaved, setBankSaved] = useState(false);

  // Wallet gateway: the driver's withdrawable balance and their
  // withdrawal requests, from the server (payout earnings minus amounts
  // held by pending requests and already paid out).
  const queryClient = useQueryClient();
  const wallet = useQuery({
    queryKey: ["driver-wallet", account.id],
    queryFn: () => api.getDriverWallet({ driverId: account.id }),
  });
  const walletData = wallet.data;
  const availableCents = walletData?.availableCents ?? 0;
  // Total payouts earned across the completed jobs, from the server
  // wallet; before it loads, the same figure summed from the jobs here.
  const earnedPayoutsCents =
    walletData?.earnedCents ??
    completed.reduce((sum, o) => sum + jobPayoutCents(o), 0);

  // Withdrawal form: the amount as typed in dollars, and the bank to pay
  // it to — prefilled from the driver's saved bank details (their account
  // record first, then the bank kept on this device in Bank details).
  const [wdAmount, setWdAmount] = useState("");
  const [wdBankName, setWdBankName] = useState(() => account.bankName || bank.bankName);
  const [wdAccount, setWdAccount] = useState(() => account.bankAccount || bank.accountNumber);
  const [wdError, setWdError] = useState("");
  const [wdDone, setWdDone] = useState(false);
  const withdraw = useMutation({
    mutationFn: async () =>
      await api.requestWithdrawal({
        driverId: account.id,
        amountCents: Math.round(Number(wdAmount) * 100),
        bankName: wdBankName,
        bankAccount: wdAccount.trim(),
      }),
    onSuccess: () => {
      setWdError("");
      setWdDone(true);
      setWdAmount("");
      void queryClient.invalidateQueries({ queryKey: ["driver-wallet", account.id] });
    },
    onError: (e) => {
      setWdDone(false);
      setWdError(e instanceof Error ? e.message : "Could not submit the withdrawal request.");
    },
  });

  function submitWithdrawal() {
    const amount = Number(wdAmount);
    if (!wdAmount.trim() || !Number.isFinite(amount) || amount < 1) {
      setWdError("Enter an amount of at least S$1.00.");
      return;
    }
    if (Math.round(amount * 100) > availableCents) {
      setWdError(`You can withdraw up to ${sgd(availableCents)} — your available wallet balance.`);
      return;
    }
    if (!wdBankName) {
      setWdError("Choose the bank to withdraw to.");
      return;
    }
    if (!wdAccount.trim()) {
      setWdError("Enter the bank account number.");
      return;
    }
    setWdError("");
    setWdDone(false);
    withdraw.mutate();
  }

  const downloadSlip = () => {
    const lines = [
      "Earnings slip",
      `Generated ${new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" }).format(new Date())}`,
      "",
      ...completed.map(
        (o) =>
          `#${o.id} · ${o.deliveredAt ? fmtTime(o.deliveredAt) : ""} · ${o.pickupAddress} → ${o.dropoffAddress} · Payout ${sgd(jobPayoutCents(o))}`,
      ),
      "",
      `Jobs completed: ${completed.length}`,
      `Total earned (payouts): ${sgd(earnedPayoutsCents)}`,
    ];
    const url = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "earnings-slip.txt";
    a.click();
    URL.revokeObjectURL(url);
  };

  const bankInputCls =
    "mt-1 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-base text-[var(--text)]";
  const bankLabelCls = "text-xs font-semibold tracking-wide text-[var(--dim)] uppercase";

  if (paymentsOpen) {
    return (
      <DriverPayments
        account={account}
        withdrawals={walletData?.withdrawals ?? []}
        onBack={() => setPaymentsOpen(false)}
      />
    );
  }

  return (
    <div className="space-y-5">
      <section aria-label="Wallet balance" className="rounded-2xl bg-[var(--accent)] p-5 text-white">
        <p className="text-sm font-semibold text-white/85">Balance</p>
        <p className="mt-1 font-display text-5xl font-extrabold">
          <span className="mr-1 align-top text-2xl font-bold">S$</span>
          {walletData ? (availableCents / 100).toFixed(2) : "—"}
        </p>
        <p className="mt-1 text-sm text-white/85">
          Available to withdraw · From {completed.length} completed job
          {completed.length === 1 ? "" : "s"} in this app
        </p>
        {wallet.isError ? (
          <p className="mt-3 text-sm text-white/85">
            Your wallet could not be loaded — close and reopen the Wallet to try again.
          </p>
        ) : (
          <div className="mt-5 space-y-3">
            <div>
              <p className="text-sm text-white/85">Earned payouts</p>
              <p className="font-display text-lg font-bold">
                {walletData ? sgd(walletData.earnedCents) : "…"}
              </p>
            </div>
            <div>
              <p className="text-sm text-white/85">Paid out</p>
              <p className="font-display text-lg font-bold">
                {walletData ? sgd(walletData.paidCents) : "…"}
              </p>
            </div>
            <div>
              <p className="text-sm text-white/85">Under review</p>
              <p className="font-display text-lg font-bold">
                {walletData ? sgd(walletData.pendingCents) : "…"}
              </p>
            </div>
          </div>
        )}
      </section>

      <section aria-label="Wallet menu" className="overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)]">
        <div className="border-b border-[var(--border)]">
          <button
            type="button"
            onClick={() => setPaymentsOpen(true)}
            className="flex w-full items-center gap-3 px-4 py-3.5 text-left"
          >
            <span className="shrink-0 text-[var(--accent-dark)]">
              <SlipIcon />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block font-display text-base font-bold text-[var(--text)]">Payments</span>
              <span className="block text-sm text-[var(--dim)]">
                Activity and statements for the last 90 days
              </span>
            </span>
            <span aria-hidden="true" className="shrink-0 text-[var(--dim)]">
              <ChevronRightIcon />
            </span>
          </button>
        </div>
        <MenuRow icon={<TopUpIcon />} label="Top up" expanded={open === "topup"} onToggle={() => toggle("topup")}>
          <p className="text-sm text-[var(--dim)]">
            Top-ups aren&rsquo;t connected in this app — there&rsquo;s no payment network behind
            it. Your balance grows on its own as you complete deliveries.
          </p>
        </MenuRow>
        <MenuRow
          icon={<CashOutIcon />}
          label="Cash out"
          sub={walletData && availableCents <= 0 ? "Insufficient balance for cashout, You can only see cashout records." : undefined}
          expanded={open === "cashout"}
          onToggle={() => toggle("cashout")}
        >
          <div className="space-y-3">
            <p className="text-sm text-[var(--dim)]">
              Withdraw your driver payouts to your bank. Your available balance is your completed
              jobs&rsquo; payouts (each fare minus the platform&rsquo;s 15% + S$0.50), less
              withdrawals already paid out or waiting for approval.
            </p>
            {wallet.isPending && <p className="text-sm text-[var(--dim)]">Loading your wallet…</p>}
            {wallet.isError && (
              <p role="alert" className="rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300">
                Your wallet could not be loaded. Close and reopen Cash out to try again.
              </p>
            )}
            {walletData && (
              <>
                <dl className="space-y-1.5 text-sm">
                  <div className="flex justify-between"><dt className="text-[var(--dim)]">Earned (payouts)</dt><dd className="font-semibold text-[var(--text)]">{sgd(walletData.earnedCents)}</dd></div>
                  <div className="flex justify-between"><dt className="text-[var(--dim)]">Pending withdrawals</dt><dd className="font-semibold text-[var(--text)]">−{sgd(walletData.pendingCents)}</dd></div>
                  <div className="flex justify-between"><dt className="text-[var(--dim)]">Paid out</dt><dd className="font-semibold text-[var(--text)]">−{sgd(walletData.paidCents)}</dd></div>
                  <div className="flex justify-between border-t border-[var(--border)] pt-1.5">
                    <dt className="font-semibold text-[var(--text)]">Available to withdraw</dt>
                    <dd className="font-display font-extrabold text-[var(--text)]">{sgd(walletData.availableCents)}</dd>
                  </div>
                </dl>
                <div>
                  <label htmlFor="wd-amount" className={bankLabelCls}>Amount (S$)</label>
                  <input
                    id="wd-amount"
                    maxLength={12}
                    inputMode="decimal"
                    className={bankInputCls}
                    placeholder="e.g. 50.00"
                    value={wdAmount}
                    onChange={(e) => { setWdAmount(e.target.value); setWdDone(false); }}
                  />
                </div>
                <div>
                  <label htmlFor="wd-bank" className={bankLabelCls}>Bank</label>
                  <select
                    id="wd-bank"
                    className={bankInputCls}
                    value={wdBankName}
                    onChange={(e) => setWdBankName(e.target.value)}
                  >
                    <option value="">Select your bank</option>
                    {wdBankName !== "" && !(SG_BANKS as readonly string[]).includes(wdBankName) && (
                      <option value={wdBankName}>{wdBankName}</option>
                    )}
                    {SG_BANKS.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="wd-account" className={bankLabelCls}>Account number</label>
                  <input
                    id="wd-account"
                    {...FIELDS.requestWithdrawal.bankAccount}
                    inputMode="numeric"
                    className={bankInputCls}
                    placeholder="Account number"
                    value={wdAccount}
                    onChange={(e) => setWdAccount(e.target.value)}
                  />
                </div>
                {wdError && (
                  <p role="alert" className="rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300">
                    {wdError}
                  </p>
                )}
                {wdDone && (
                  <p role="status" className="text-sm font-medium text-[var(--green)]">
                    Withdrawal request sent — it&rsquo;s Pending below, and the admin sees it in
                    Payments.
                  </p>
                )}
                <button
                  type="button"
                  onClick={submitWithdrawal}
                  disabled={withdraw.isPending || availableCents <= 0}
                  className="rounded-full bg-[var(--accent)] px-5 py-2.5 font-display text-sm font-extrabold text-white disabled:opacity-60"
                >
                  {withdraw.isPending ? "Sending request…" : "Request withdrawal"}
                </button>
                <div>
                  <p className="text-xs font-semibold tracking-wide text-[var(--dim)] uppercase">Your withdrawal requests</p>
                  {walletData.withdrawals.length === 0 ? (
                    <p className="mt-1.5 text-sm text-[var(--dim)]">Cashout records: none yet.</p>
                  ) : (
                    <ul className="mt-2 space-y-2">
                      {walletData.withdrawals.map((w) => (
                        <li key={w.id} className="flex items-start justify-between gap-3 text-sm">
                          <span className="min-w-0 text-[var(--dim)]">
                            <span className="font-semibold text-[var(--text)]">{sgd(w.amountCents)}</span>
                            {" · "}
                            {fmtTime(w.createdAt)}
                            <span className="block truncate">
                              {w.bankName} · {w.bankAccountMasked}
                            </span>
                            {w.hitpayTransferRef && (
                              <span className="block truncate">
                                Paid via HitPay · Ref {w.hitpayTransferRef} ·{" "}
                                {w.hitpayTransferStatus ?? "sent"}
                              </span>
                            )}
                          </span>
                          <WithdrawalStatusChip status={w.status} />
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </>
            )}
            <p className="text-xs text-[var(--dim)]">
              Prototype payout gateway — no real money moves yet. The request is recorded in this
              app only; an admin approves it here, and once it&rsquo;s marked Paid the amount stays
              deducted from your wallet balance. If it&rsquo;s rejected, the amount returns to your
              balance.
            </p>
          </div>
        </MenuRow>
        <MenuRow
          icon={<RecordNavIcon />}
          label="Balance details"
          expanded={open === "details"}
          onToggle={() => toggle("details")}
        >
          {completed.length === 0 ? (
            <p className="text-sm text-[var(--dim)]">
              No completed jobs yet — deliveries you finish will appear here with their payouts.
            </p>
          ) : (
            <ul className="space-y-2">
              {completed.map((o) => (
                <li key={o.id} className="flex items-start justify-between gap-3 text-sm">
                  <span className="min-w-0 text-[var(--dim)]">
                    <span className="font-semibold text-[var(--text)]">#{o.id}</span> ·{" "}
                    {o.deliveredAt ? fmtTime(o.deliveredAt) : ""}
                    <span className="block truncate">
                      {o.pickupAddress} → {o.dropoffAddress}
                    </span>
                  </span>
                  <span className="shrink-0 text-right">
                    <span className="block font-display font-extrabold text-[var(--green)]">
                      +{sgd(jobPayoutCents(o))}
                    </span>
                    <span className="block text-xs text-[var(--dim)]">Payout</span>
                  </span>
                </li>
              ))}
              <li className="flex justify-between border-t border-[var(--border)] pt-2 text-sm font-bold text-[var(--text)]">
                <span>Total payouts</span>
                <span>{sgd(earnedPayoutsCents)}</span>
              </li>
              <li className="flex justify-between text-sm text-[var(--dim)]">
                <span>Total fares</span>
                <span>{sgd(faresTotalCents)}</span>
              </li>
            </ul>
          )}
        </MenuRow>
        <MenuRow icon={<BankIcon />} label="Bank details" expanded={open === "bank"} onToggle={() => toggle("bank")}>
          <div className="space-y-3">
            <div>
              <label htmlFor="bank-name" className={bankLabelCls}>Bank name</label>
              <select
                id="bank-name"
                className={bankInputCls}
                value={bank.bankName}
                onChange={(e) => { setBank((b) => ({ ...b, bankName: e.target.value })); setBankSaved(false); }}
              >
                <option value="">Select your bank</option>
                {bank.bankName !== "" && !(SG_BANKS as readonly string[]).includes(bank.bankName) && (
                  <option value={bank.bankName}>{bank.bankName}</option>
                )}
                {SG_BANKS.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="bank-account-name" className={bankLabelCls}>Account holder name</label>
              <input
                id="bank-account-name"
                maxLength={80}
                className={bankInputCls}
                placeholder="Name on the account"
                value={bank.accountName}
                onChange={(e) => { setBank((b) => ({ ...b, accountName: e.target.value })); setBankSaved(false); }}
              />
            </div>
            <div>
              <label htmlFor="bank-account-number" className={bankLabelCls}>Account number</label>
              <input
                id="bank-account-number"
                maxLength={40}
                inputMode="numeric"
                className={bankInputCls}
                placeholder="Account number"
                value={bank.accountNumber}
                onChange={(e) => { setBank((b) => ({ ...b, accountNumber: e.target.value })); setBankSaved(false); }}
              />
            </div>
            <button
              type="button"
              onClick={() => {
                try {
                  localStorage.setItem("driver-bank", JSON.stringify(bank));
                } catch {
                  /* ignore */
                }
                setBankSaved(true);
              }}
              className="rounded-full bg-[var(--accent)] px-5 py-2.5 font-display text-sm font-extrabold text-white"
            >
              Save bank details
            </button>
            {bankSaved && (
              <p role="status" className="text-sm font-medium text-[var(--green)]">
                Saved on this device.
              </p>
            )}
            <p className="text-sm text-[var(--dim)]">
              Kept on this device only. To withdraw to this bank, use Cash out above.
            </p>
          </div>
        </MenuRow>
        <MenuRow icon={<SlipIcon />} label="Earnings slip" expanded={open === "slip"} onToggle={() => toggle("slip")}>
          {completed.length === 0 ? (
            <p className="text-sm text-[var(--dim)]">
              Nothing to show yet — your earnings slip is generated from completed jobs.
            </p>
          ) : (
            <div className="space-y-2 text-sm text-[var(--dim)]">
              <p>
                Jobs completed: <span className="font-semibold text-[var(--text)]">{completed.length}</span>
              </p>
              <p>
                Total earned (payouts):{" "}
                <span className="font-semibold text-[var(--text)]">{sgd(earnedPayoutsCents)}</span>
              </p>
              <p>
                Average per job:{" "}
                <span className="font-semibold text-[var(--text)]">
                  {sgd(Math.round(earnedPayoutsCents / completed.length))}
                </span>
              </p>
              <button
                type="button"
                onClick={downloadSlip}
                className="mt-1 rounded-full border border-[var(--border)] px-4 py-2 font-display text-sm font-extrabold text-[var(--accent-dark)]"
              >
                Download earnings slip (.txt)
              </button>
            </div>
          )}
        </MenuRow>
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Driver Payments page (opened from the Wallet): ACTIVITY and STATEMENTS
// tabs, like the reference driver apps. STATEMENTS summarises what the
// driver has been paid in the last 90 days, grouped into daily / weekly
// (Mon - Sun) / monthly periods; tapping a period opens its record —
// the period card, the Income breakdown, Deductions and adjustments,
// and Activity. Every amount comes from the driver's real completed
// jobs (getDriverStatements): Fees are the fares of the jobs completed
// in the period, the deductions are the platform's real share (15% of
// each fare + S$0.50 per job) and a "Withheld earnings for CPF" line —
// the worker CPF share from the proper monthly platform-worker CPF
// calculation (official 2025-2029 table, FEDA, thresholds; daily and
// weekly statements show the month-to-date estimate) — and the Total payment is
// Income minus both deductions. The CPF line is a statement figure
// only: it never touches the Wallet balance or the payout flow, and
// the statement says so. This app runs no quests or tips and tracks no
// hours online, so those lines read S$0.00 / "Not tracked" rather than
// invented figures.
// ---------------------------------------------------------------------------

type StmtEntry = ApiResponse<typeof api, "getDriverStatements">["entries"][number] & {
  dayMs: number;
};
type WalletWithdrawal = ApiResponse<typeof api, "getDriverWallet">["withdrawals"][number];
type StmtGranularity = "daily" | "weekly" | "monthly";

type StmtPeriod = {
  key: string;
  label: string;
  group: string;
  rangeLabel: string;
  start: number;
  end: number;
  inProgress: boolean;
  feesCents: number;
  deductionCents: number;
  payoutCents: number;
  deliveries: number;
};

const STMT_DAY_MS = 24 * 60 * 60 * 1000;
const STMT_MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];
const STMT_MONTHS_LONG = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const STMT_WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const sgDateFmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Singapore",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

// The Singapore calendar day an instant falls on, as a UTC-midnight
// timestamp of that date — statement periods are Singapore days, weeks
// and months whatever timezone the phone is in.
function sgDayMs(iso: string): number {
  const parts = sgDateFmt.formatToParts(new Date(iso));
  const part = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? "0");
  return Date.UTC(part("year"), part("month") - 1, part("day"));
}

function sgTodayMs(): number {
  return sgDayMs(new Date().toISOString());
}

// "Mon 9 Nov" for a Singapore-day timestamp.
function fmtStmtDay(dayMs: number): string {
  const d = new Date(dayMs);
  return `${STMT_WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${STMT_MONTHS[d.getUTCMonth()]}`;
}

function mondayOf(dayMs: number): number {
  const dow = (new Date(dayMs).getUTCDay() + 6) % 7; // Mon = 0
  return dayMs - dow * STMT_DAY_MS;
}

// ISO week number (the screenshot's "Week 47") of the week whose
// Monday is given.
function isoWeekNumber(mondayMs: number): number {
  const thursday = mondayMs + 3 * STMT_DAY_MS;
  const yearStart = Date.UTC(new Date(thursday).getUTCFullYear(), 0, 1);
  return Math.floor((thursday - yearStart) / (7 * STMT_DAY_MS)) + 1;
}

// Statement amounts with thousands separators, matching the reference
// app's "SGD 1,215.11" style (this app writes the currency as S$).
function sgdStmt(cents: number): string {
  return `S$${(cents / 100).toLocaleString("en-SG", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

// Platform-worker CPF, mirroring server/cpf.js exactly (official CPF
// table 2025-2029). Monthly Net Earnings (NE) = gross earnings after
// FEDA (car/MPV/van/lorry/towing 60%, courier/e-bike 35%, unknown
// 20%, per order vehicle). Gross per order = driver payout share +
// ERP; credited bonuses add to gross (FEDA at the driver's own
// vehicle rate). Cash and card both count. Increased cohort = born
// in/after 1995 (mandatory) or opted in; otherwise MediSave-only.
// Thresholds, phase-in, rounding (total nearest $, worker floor $,
// operator the difference) and the S$102,000 annual NE ceiling match
// the server. Unknown date of birth -> no figure is invented.
const CPF_INCREASED_RATES: Record<number, [number, number][]> = {
  // [total%, worker%] of NE > S$750, age bands <=35, 36-45, 46-50,
  // 51-55, 56-60, 61-65, 66-70, >70. Operator% = total - worker.
  2025: [[14, 10.5], [15, 11.5], [16, 12.5], [16.5, 13], [16.5, 13], [14, 10.5], [14, 10.5], [12.5, 9]],
  2026: [[20, 13], [21, 14], [22, 15], [22.5, 15.5], [22.5, 15.5], [19.5, 12.5], [16.5, 9.5], [12.5, 5.5]],
  2027: [[26, 15.5], [27, 16.5], [28, 17.5], [28.5, 18], [28.5, 18], [23.5, 13], [16.5, 7.5], [12.5, 5]],
  2028: [[32, 18], [33, 19], [34, 20], [34, 20], [34, 20], [26, 13], [16.5, 7.5], [12.5, 5]],
  2029: [[37, 20], [37, 20], [37, 20], [37, 20], [37, 20], [26, 13], [16.5, 7.5], [12.5, 5]],
};
const CPF_MEDISAVE_RATES: [number, number][] = [[8, 0.24], [9, 0.27], [10, 0.3], [10.5, 0.315]];

type CpfCohort = "mandatory" | "opt-in" | "medisave-only" | "unknown";

function cpfParseDob(value: string): { y: number; m: number; d: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((value || "").trim());
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const t = new Date(Date.UTC(y, mo - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return null;
  return { y, m: mo, d };
}

function cpfCohortFor(dateOfBirth: string, cpfOptIn: boolean, cpfOptInAt: string | null, atMs: number): CpfCohort {
  const dob = cpfParseDob(dateOfBirth);
  if (!dob) return "unknown";
  if (dob.y >= 1995) return "mandatory";
  if (cpfOptIn) {
    const optMs = cpfOptInAt ? new Date(cpfOptInAt).getTime() : NaN;
    if (!Number.isFinite(optMs) || optMs <= atMs) return "opt-in";
  }
  return "medisave-only";
}

function cpfFedaPercent(vehicle: string): number {
  const v = (vehicle || "").trim().toLowerCase().replace(/[\s_-]+/g, "");
  if (!v) return 20;
  if (v === "ebike" || v === "courier" || v === "motorcycle") return 35;
  if (["car", "mpv", "van17", "van24", "van1.7m", "van2.4m", "lorry10", "lorry14", "lorry24", "lorry10ft", "lorry14ft", "lorry24ft", "biketowing", "cartowing"].includes(v)) return 60;
  return 20;
}

type CpfMonthResult = {
  cohort: CpfCohort;
  age: number | null;
  totalRatePercent: number | null;
  workerRatePercent: number | null;
  operatorRatePercent: number | null;
  totalCents: number;
  workerCents: number;
  operatorCents: number;
};

function cpfForMonthClient(args: {
  dateOfBirth: string;
  cpfOptIn: boolean;
  cpfOptInAt: string | null;
  year: number;
  month: number; // 1-12
  netEarningsCents: number;
  annualNeBeforeCents: number;
}): CpfMonthResult {
  const monthEndDay = new Date(Date.UTC(args.year, args.month, 0)).getUTCDate();
  const monthEndMs = Date.UTC(args.year, args.month - 1, monthEndDay) + STMT_DAY_MS - 1;
  const cohort = cpfCohortFor(args.dateOfBirth, args.cpfOptIn, args.cpfOptInAt, monthEndMs);
  const base: CpfMonthResult = {
    cohort, age: null, totalRatePercent: null, workerRatePercent: null,
    operatorRatePercent: null, totalCents: 0, workerCents: 0, operatorCents: 0,
  };
  const dob = cpfParseDob(args.dateOfBirth);
  if (!dob || cohort === "unknown") return base;
  let age = args.year - dob.y;
  if (args.month < dob.m || (args.month === dob.m && monthEndDay < dob.d)) age -= 1;
  base.age = age;
  const neCents = Math.min(
    Math.max(0, Math.round(args.netEarningsCents || 0)),
    Math.max(0, 102000 * 100 - Math.max(0, args.annualNeBeforeCents || 0)),
  );
  if (neCents <= 0) return base;
  const ne = neCents / 100;
  if (cohort === "medisave-only") {
    const band = age <= 35 ? 0 : age <= 45 ? 1 : age <= 50 ? 2 : 3;
    const [rate, coeff] = CPF_MEDISAVE_RATES[band]!;
    base.totalRatePercent = rate;
    base.workerRatePercent = rate;
    base.operatorRatePercent = 0;
    let workerDollars = 0;
    if (ne > 750) workerDollars = (rate / 100) * ne;
    else if (ne > 500) workerDollars = coeff * (ne - 500);
    const worker = Math.floor(workerDollars);
    base.workerCents = worker * 100;
    base.totalCents = worker * 100;
    return base;
  }
  const tableYear = Math.min(2029, Math.max(2025, args.year));
  const limits = [35, 45, 50, 55, 60, 65, 70];
  let band = limits.findIndex((limit) => age <= limit);
  if (band === -1) band = 7;
  const [totalRate, workerRate] = CPF_INCREASED_RATES[tableYear]![band]!;
  const operatorRate = Math.round((totalRate - workerRate) * 10) / 10;
  base.totalRatePercent = totalRate;
  base.workerRatePercent = workerRate;
  base.operatorRatePercent = operatorRate;
  if (ne <= 50) return base;
  let totalDollars: number, workerDollars: number;
  if (ne <= 500) {
    workerDollars = 0;
    totalDollars = (operatorRate / 100) * ne;
  } else if (ne <= 750) {
    workerDollars = workerRate * 0.03 * (ne - 500);
    totalDollars = (operatorRate / 100) * ne + workerDollars;
  } else {
    workerDollars = (workerRate / 100) * ne;
    totalDollars = (totalRate / 100) * ne;
  }
  const total = Math.round(totalDollars);
  const worker = Math.floor(workerDollars);
  base.totalCents = total * 100;
  base.workerCents = worker * 100;
  base.operatorCents = (total - worker) * 100;
  return base;
}

function cpfCohortLabel(cohort: string): string {
  if (cohort === "mandatory") return "CPF mandatory (born 1995 or later)";
  if (cohort === "opt-in") return "CPF opted in";
  if (cohort === "medisave-only") return "CPF MediSave only";
  return "CPF — date of birth needed";
}

function buildStmtPeriods(entries: StmtEntry[], kind: StmtGranularity): StmtPeriod[] {
  const today = sgTodayMs();
  const windowStart = today - 89 * STMT_DAY_MS;
  const ranges: {
    key: string;
    label: string;
    group: string;
    rangeLabel: string;
    start: number;
    end: number;
    inProgress: boolean;
  }[] = [];
  if (kind === "weekly") {
    const firstMonday = mondayOf(windowStart);
    const lastMonday = mondayOf(today);
    for (let m = firstMonday; m <= lastMonday; m += 7 * STMT_DAY_MS) {
      const sunday = m + 6 * STMT_DAY_MS;
      ranges.push({
        key: `w-${m}`,
        label: `Week ${isoWeekNumber(m)}`,
        group: `${new Date(m).getUTCFullYear()} (Mon - Sun)`,
        rangeLabel: `${fmtStmtDay(m)} - ${fmtStmtDay(sunday)}`,
        start: m,
        end: sunday,
        inProgress: m === lastMonday,
      });
    }
  } else if (kind === "daily") {
    for (let t = windowStart; t <= today; t += STMT_DAY_MS) {
      const d = new Date(t);
      ranges.push({
        key: `d-${t}`,
        label: fmtStmtDay(t),
        group: `${STMT_MONTHS_LONG[d.getUTCMonth()]} ${d.getUTCFullYear()}`,
        rangeLabel: fmtStmtDay(t),
        start: t,
        end: t,
        inProgress: t === today,
      });
    }
  } else {
    const firstDate = new Date(windowStart);
    let cursor = Date.UTC(firstDate.getUTCFullYear(), firstDate.getUTCMonth(), 1);
    const todayDate = new Date(today);
    const lastCursor = Date.UTC(todayDate.getUTCFullYear(), todayDate.getUTCMonth(), 1);
    while (cursor <= lastCursor) {
      const d = new Date(cursor);
      const end = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0);
      ranges.push({
        key: `m-${cursor}`,
        label: STMT_MONTHS_LONG[d.getUTCMonth()] ?? "",
        group: `${d.getUTCFullYear()}`,
        rangeLabel: `${fmtStmtDay(cursor)} - ${fmtStmtDay(end)}`,
        start: cursor,
        end,
        inProgress: cursor === lastCursor,
      });
      cursor = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
    }
  }
  return ranges
    .map((r) => {
      const inRange = entries.filter((e) => e.dayMs >= r.start && e.dayMs <= r.end);
      return {
        key: r.key,
        label: r.label,
        group: r.group,
        rangeLabel: r.rangeLabel,
        start: r.start,
        end: r.end,
        inProgress: r.inProgress,
        feesCents: inRange.reduce((sum, e) => sum + e.fareCents, 0),
        deductionCents: inRange.reduce((sum, e) => sum + e.platformFeeCents, 0),
        payoutCents: inRange.reduce((sum, e) => sum + e.payoutCents, 0),
        deliveries: inRange.length,
      };
    })
    .sort((a, b) => b.start - a.start);
}

function PaymentsHeader({ onBack, backLabel }: { onBack: () => void; backLabel: string }) {
  return (
    <div className="flex items-center gap-2">
      <button
        type="button"
        aria-label={backLabel}
        onClick={onBack}
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] text-[var(--accent-dark)]"
      >
        <span aria-hidden="true" className="inline-block rotate-180">
          <ChevronRightIcon />
        </span>
      </button>
      <h2 className="font-display text-xl font-extrabold text-[var(--text)]">Payments</h2>
    </div>
  );
}

function StmtRow({
  label,
  value,
  sub,
  bold,
  green,
}: {
  label: string;
  value: string;
  sub?: string;
  bold?: boolean;
  green?: boolean;
}) {
  return (
    <div className="flex items-start justify-between gap-3 py-2">
      <span
        className={`min-w-0 ${
          bold ? "font-display font-bold text-[var(--text)]" : "text-[var(--text)]"
        }`}
      >
        {label}
        {sub && <span className="block text-sm font-normal text-[var(--dim)]">{sub}</span>}
      </span>
      <span
        className={`shrink-0 ${bold ? "font-display font-extrabold" : "font-semibold"} ${
          green ? "text-[var(--green)]" : "text-[var(--text)]"
        }`}
      >
        {value}
      </span>
    </div>
  );
}

// One statement period's record: the period card (range, Income,
// Deductions and adjustments, Total payment), then the Income
// breakdown, the deductions (platform fee + the worker CPF share),
// the monthly CPF calculation, and the period's Activity. CPF is a
// monthly calculation: a monthly statement uses that calendar month;
// daily / weekly statements show the month-to-date estimate up to the
// period's end, labelled as such. The worker share is shown as a
// deduction on the statement only — it never touches the Wallet
// balance, and the statement says no money is sent to CPF Board yet.
// The operator share is the company's, never deducted from the driver.
function StmtPeriodDetail({
  period,
  granularity,
  entries,
  bonuses,
  dateOfBirth,
  cpfOptIn,
  cpfOptInAt,
  annualNeBeforeByMonth,
  driverVehicle,
  onBack,
}: {
  period: StmtPeriod;
  granularity: StmtGranularity;
  entries: StmtEntry[];
  bonuses: { periodType: string; periodStart: string; bonusCents: number; creditedAt: string | null }[];
  dateOfBirth: string;
  cpfOptIn: boolean;
  cpfOptInAt: string | null;
  annualNeBeforeByMonth: Record<string, number>;
  driverVehicle: string;
  onBack: () => void;
}) {
  const deduction =
    period.deductionCents > 0 ? `−${sgdStmt(period.deductionCents)}` : sgdStmt(0);
  // CPF month: monthly = the period's month; daily/weekly = the month
  // containing the period end, month-to-date up to that end.
  const anchor = granularity === "monthly" ? period.start : period.end;
  const anchorDate = new Date(anchor);
  const year = anchorDate.getUTCFullYear();
  const month = anchorDate.getUTCMonth() + 1;
  const monthStart = Date.UTC(year, month - 1, 1);
  const monthEnd = Date.UTC(year, month, 0);
  const cpfThrough = granularity === "monthly" ? monthEnd : Math.min(period.end, monthEnd);
  const monthKey = `${year}-${String(month).padStart(2, "0")}`;
  const monthLabel = `${STMT_MONTHS_LONG[month - 1]} ${year}`;
  const isEstimate = granularity !== "monthly" || period.inProgress;
  let grossCents = 0;
  let neExact = 0;
  let fedaWeighted = 0;
  let cashCollectedCents = 0;
  let erpCents = 0;
  for (const e of entries) {
    if (e.dayMs < monthStart || e.dayMs > cpfThrough) continue;
    const erp = e.erpTotalCents ?? 0;
    const gross = e.payoutCents + erp;
    const feda = cpfFedaPercent(e.vehicle ?? "");
    grossCents += gross;
    erpCents += erp;
    neExact += (gross * (100 - feda)) / 100;
    fedaWeighted += gross * feda;
    if ((e.paymentMethod ?? "Cash") === "Cash") {
      cashCollectedCents += e.fareCents - (e.discountCents ?? 0) + erp;
    }
  }
  let bonusCents = 0;
  for (const b of bonuses) {
    const atIso = b.creditedAt || b.periodStart;
    if (!atIso) continue;
    const dayMs = sgDayMs(atIso.length === 10 ? `${atIso}T04:00:00Z` : atIso);
    if (dayMs < monthStart || dayMs > cpfThrough) continue;
    const feda = cpfFedaPercent(driverVehicle);
    bonusCents += b.bonusCents;
    grossCents += b.bonusCents;
    neExact += (b.bonusCents * (100 - feda)) / 100;
    fedaWeighted += b.bonusCents * feda;
  }
  const netEarningsCents = Math.round(neExact);
  const fedaPercent = grossCents > 0 ? Math.round((fedaWeighted / grossCents) * 10) / 10 : null;
  const cpf = cpfForMonthClient({
    dateOfBirth,
    cpfOptIn,
    cpfOptInAt,
    year,
    month,
    netEarningsCents,
    annualNeBeforeCents: annualNeBeforeByMonth[monthKey] ?? 0,
  });
  const cpfCents = cpf.workerCents;
  const cpfValue = cpfCents > 0 ? `−${sgdStmt(cpfCents)}` : sgdStmt(0);
  const totalDeductionCents = period.deductionCents + cpfCents;
  const totalDeduction =
    totalDeductionCents > 0 ? `−${sgdStmt(totalDeductionCents)}` : sgdStmt(0);
  const totalPaymentCents = period.feesCents - totalDeductionCents;
  return (
    <div className="space-y-6">
      <PaymentsHeader onBack={onBack} backLabel="Back to statements" />
      <section
        aria-label={`${period.label} summary`}
        className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5"
      >
        <p className="font-display text-lg font-extrabold text-[var(--text)]">{period.rangeLabel}</p>
        {period.inProgress && (
          <p className="mt-1 text-sm text-[var(--dim)]">
            This period is still in progress — these are the amounts so far.
          </p>
        )}
        <div className="mt-2">
          <StmtRow label="Income" value={sgdStmt(period.feesCents)} />
          <StmtRow label="Deductions and adjustments" value={totalDeduction} />
          <div className="mt-1 border-t border-[var(--border)] pt-1">
            <StmtRow label="Total payment" value={sgdStmt(totalPaymentCents)} bold green />
          </div>
        </div>
      </section>

      <section aria-label="Income breakdown">
        <h3 className="font-display text-lg font-extrabold text-[var(--text)]">Income</h3>
        <div className="mt-1">
          <StmtRow label="Fees" value={sgdStmt(period.feesCents)} />
          <StmtRow label="Quests" value={sgdStmt(0)} />
          <StmtRow label="Tip" value={sgdStmt(0)} />
          <StmtRow label="Adjustments" value={sgdStmt(0)} />
          <div className="border-t border-[var(--border)]">
            <StmtRow label="Total" value={sgdStmt(period.feesCents)} bold />
          </div>
        </div>
      </section>

      <section aria-label="Deductions and adjustments">
        <h3 className="font-display text-lg font-extrabold text-[var(--text)]">
          Deductions and adjustments
        </h3>
        <div className="mt-1">
          <StmtRow
            label="Platform fee"
            sub={`15% of each fare + S$0.50 per completed delivery · ${period.rangeLabel}`}
            value={deduction}
          />
          <StmtRow
            label={
              cpf.cohort === "unknown"
                ? "Withheld earnings for CPF"
                : `Withheld earnings for CPF · worker ${cpf.workerRatePercent}%`
            }
            sub={
              cpf.cohort === "unknown"
                ? "No date of birth on file — CPF cannot be calculated. Ask admin to record your date of birth."
                : `${cpfCohortLabel(cpf.cohort)} · ${monthLabel}${isEstimate ? " month-to-date estimate" : ""}`
            }
            value={cpfValue}
          />
          <div className="border-t border-[var(--border)]">
            <StmtRow label="Total" value={totalDeduction} bold />
          </div>
        </div>
        <p className="mt-3 text-sm text-[var(--dim)]">
          The CPF amount is shown for this statement only — SG Delivery does not send money
          to CPF Board yet.
        </p>
      </section>

      <section aria-label="CPF calculation">
        <h3 className="font-display text-lg font-extrabold text-[var(--text)]">
          CPF · {monthLabel}
          {isEstimate ? " (month-to-date estimate)" : ""}
        </h3>
        <p className="mt-1 text-sm text-[var(--dim)]">
          CPF is calculated monthly on Net Earnings.{" "}
          {granularity !== "monthly"
            ? "This daily/weekly statement shows the month-to-date estimate up to the end of this period. "
            : ""}
          {cpfCohortLabel(cpf.cohort)}
          {cpf.age !== null ? ` · age ${cpf.age}` : ""}.
        </p>
        <div className="mt-1">
          <StmtRow
            label="Gross earnings"
            sub={`Driver payout share + ERP ${sgdStmt(erpCents)}${bonusCents > 0 ? ` + bonus ${sgdStmt(bonusCents)}` : ""} · cash and card both count`}
            value={sgdStmt(grossCents)}
          />
          <StmtRow
            label="FEDA expense deduction"
            sub="Car/MPV/van/lorry/towing 60% · courier/e-bike 35% · unknown 20%, per job vehicle"
            value={fedaPercent !== null ? `${fedaPercent}%` : "—"}
          />
          <StmtRow label="Net Earnings (NE)" value={sgdStmt(netEarningsCents)} bold />
          <StmtRow
            label={`Worker CPF${cpf.workerRatePercent !== null ? ` · ${cpf.workerRatePercent}%` : ""}`}
            sub={cpf.cohort === "medisave-only" ? "MediSave only" : undefined}
            value={sgdStmt(cpf.workerCents)}
          />
          <StmtRow
            label={`Operator CPF (company)${cpf.operatorRatePercent !== null ? ` · ${cpf.operatorRatePercent}%` : ""}`}
            sub="Paid by the company — not deducted from you"
            value={sgdStmt(cpf.operatorCents)}
          />
          <div className="border-t border-[var(--border)]">
            <StmtRow label="Total CPF" value={sgdStmt(cpf.totalCents)} bold />
          </div>
          <StmtRow
            label="Cash collected"
            sub="Cash fares + ERP collected from customers this month"
            value={sgdStmt(cashCollectedCents)}
          />
        </div>
      </section>

      <section aria-label="Activity">
        <h3 className="font-display text-lg font-extrabold text-[var(--text)]">Activity</h3>
        <div className="mt-1">
          <StmtRow label="Hours online" value="Not tracked" />
          <StmtRow label="Average per hour" value="Not tracked" />
          <StmtRow label="Completed deliveries" value={String(period.deliveries)} />
        </div>
      </section>
    </div>
  );
}

type ActivityItem =
  | { kind: "delivery"; key: string; atMs: number; entry: StmtEntry }
  | { kind: "withdrawal"; key: string; atMs: number; withdrawal: WalletWithdrawal };

function DriverPayments({
  account,
  withdrawals,
  onBack,
}: {
  account: DriverAccount;
  withdrawals: WalletWithdrawal[];
  onBack: () => void;
}) {
  const [tab, setTab] = useState<"activity" | "statements">("statements");
  const [granularity, setGranularity] = useState<StmtGranularity>("weekly");
  const [selected, setSelected] = useState<StmtPeriod | null>(null);
  const stmt = useQuery({
    queryKey: ["driver-statements", account.id],
    queryFn: () => api.getDriverStatements({ driverId: account.id }),
  });
  const entries = useMemo<StmtEntry[]>(
    () => (stmt.data?.entries ?? []).map((e) => ({ ...e, dayMs: sgDayMs(e.deliveredAt) })),
    [stmt.data],
  );
  const periods = useMemo(
    () => buildStmtPeriods(entries, granularity),
    [entries, granularity],
  );
  const groupedPeriods = useMemo(() => {
    const groups: { group: string; periods: StmtPeriod[] }[] = [];
    for (const p of periods) {
      const last = groups[groups.length - 1];
      if (last && last.group === p.group) last.periods.push(p);
      else groups.push({ group: p.group, periods: [p] });
    }
    return groups;
  }, [periods]);
  const activityItems = useMemo<ActivityItem[]>(() => {
    const windowStart = sgTodayMs() - 89 * STMT_DAY_MS;
    const items: ActivityItem[] = [
      ...entries
        .filter((e) => e.dayMs >= windowStart)
        .map<ActivityItem>((e) => ({
          kind: "delivery",
          key: `d-${e.orderNumber}-${e.deliveredAt}`,
          atMs: new Date(e.deliveredAt).getTime(),
          entry: e,
        })),
      ...withdrawals.map<ActivityItem>((w) => ({
        kind: "withdrawal",
        key: `w-${w.id}`,
        atMs: new Date(w.createdAt).getTime(),
        withdrawal: w,
      })),
    ];
    return items.sort((a, b) => b.atMs - a.atMs);
  }, [entries, withdrawals]);

  if (selected) {
    return (
      <StmtPeriodDetail
        period={selected}
        granularity={granularity}
        entries={entries}
        bonuses={stmt.data?.bonuses ?? []}
        dateOfBirth={stmt.data?.dateOfBirth || account.dateOfBirth}
        cpfOptIn={stmt.data?.cpfOptIn ?? false}
        cpfOptInAt={stmt.data?.cpfOptInAt ?? null}
        annualNeBeforeByMonth={stmt.data?.cpfAnnualNeBeforeCentsByMonth ?? {}}
        driverVehicle={account.vehicle}
        onBack={() => setSelected(null)}
      />
    );
  }

  const tabPillCls = (active: boolean) =>
    `rounded-full px-5 py-2.5 font-display text-sm font-extrabold tracking-wide uppercase ${
      active
        ? "bg-[var(--accent)] text-white"
        : "bg-[var(--surface-alt)] text-[var(--dim)]"
    }`;
  const granPillCls = (active: boolean) =>
    `rounded-full px-4 py-2 font-display text-sm font-extrabold tracking-wide uppercase ${
      active
        ? "bg-[var(--text)] text-[var(--bg)]"
        : "bg-[var(--surface-alt)] text-[var(--dim)]"
    }`;

  return (
    <div className="space-y-5">
      <PaymentsHeader onBack={onBack} backLabel="Back to Wallet" />
      <div className="flex gap-2" aria-label="Payments views">
        <button
          type="button"
          aria-pressed={tab === "activity"}
          onClick={() => setTab("activity")}
          className={tabPillCls(tab === "activity")}
        >
          Activity
        </button>
        <button
          type="button"
          aria-pressed={tab === "statements"}
          onClick={() => setTab("statements")}
          className={tabPillCls(tab === "statements")}
        >
          Statements
        </button>
      </div>

      {stmt.isPending && <p className="text-sm text-[var(--dim)]">Loading your payments…</p>}
      {stmt.isError && (
        <p
          role="alert"
          className="rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300"
        >
          Your payments could not be loaded. Go back to the Wallet and open Payments again to
          try again.
        </p>
      )}

      {tab === "statements" && (
        <div>
          <h3 className="font-display text-2xl font-extrabold text-[var(--text)]">Statements</h3>
          <p className="mt-1 text-base text-[var(--dim)]">
            A summary of what you have been paid in the last 90 days
          </p>
          <div className="mt-4 flex gap-2" aria-label="Statement period">
            {(["daily", "weekly", "monthly"] as const).map((g) => (
              <button
                key={g}
                type="button"
                aria-pressed={granularity === g}
                onClick={() => setGranularity(g)}
                className={granPillCls(granularity === g)}
              >
                {g}
              </button>
            ))}
          </div>
          {groupedPeriods.map((g) => (
            <div key={g.group}>
              <h4 className="mt-6 font-display text-base font-bold text-[var(--text)]">{g.group}</h4>
              <div>
                {g.periods.map((p) => (
                  <button
                    key={p.key}
                    type="button"
                    onClick={() => setSelected(p)}
                    aria-label={`${p.label} statement, ${p.rangeLabel}`}
                    className="flex w-full items-center justify-between gap-3 border-b border-[var(--border)] py-4 text-left"
                  >
                    <span className="font-display text-base font-bold text-[var(--text)]">
                      {p.label}
                    </span>
                    {p.inProgress ? (
                      <span className="flex shrink-0 items-center gap-1.5 rounded-full bg-[var(--surface-alt)] px-3 py-1.5 text-xs font-extrabold tracking-wide text-[var(--dim)] uppercase">
                        <ClockIcon /> In progress
                      </span>
                    ) : p.deliveries > 0 ? (
                      <span className="flex shrink-0 items-center gap-1 font-display text-base font-extrabold text-[var(--green)]">
                        {sgdStmt(p.payoutCents)}
                        <span aria-hidden="true" className="text-[var(--dim)]">
                          <ChevronRightIcon />
                        </span>
                      </span>
                    ) : (
                      <span aria-hidden="true" className="shrink-0 text-[var(--dim)]">
                        <ChevronRightIcon />
                      </span>
                    )}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === "activity" && (
        <div>
          <h3 className="font-display text-2xl font-extrabold text-[var(--text)]">Activity</h3>
          <p className="mt-1 text-base text-[var(--dim)]">
            What you were paid for each completed delivery in the last 90 days, and your cash
            outs.
          </p>
          {!stmt.isPending && !stmt.isError && activityItems.length === 0 && (
            <p className="mt-4 text-sm text-[var(--dim)]">
              No payment activity yet — completed deliveries and cash outs will appear here.
            </p>
          )}
          <ul>
            {activityItems.map((item) =>
              item.kind === "delivery" ? (
                <li
                  key={item.key}
                  className="flex items-start justify-between gap-3 border-b border-[var(--border)] py-3.5"
                >
                  <span className="min-w-0 text-sm text-[var(--dim)]">
                    <span className="font-semibold text-[var(--text)]">
                      Delivery #{item.entry.orderNumber}
                    </span>{" "}
                    · {fmtTime(item.entry.deliveredAt)}
                    <span className="block truncate">
                      {item.entry.pickupAddress} → {item.entry.dropoffAddress}
                    </span>
                    <span className="block">
                      Fare {sgdStmt(item.entry.fareCents)} · Platform fee −
                      {sgdStmt(item.entry.platformFeeCents)}
                    </span>
                  </span>
                  <span className="shrink-0 font-display font-extrabold text-[var(--green)]">
                    +{sgdStmt(item.entry.payoutCents)}
                  </span>
                </li>
              ) : (
                <li
                  key={item.key}
                  className="flex items-start justify-between gap-3 border-b border-[var(--border)] py-3.5"
                >
                  <span className="min-w-0 text-sm text-[var(--dim)]">
                    <span className="font-semibold text-[var(--text)]">Cash out</span> ·{" "}
                    {fmtTime(item.withdrawal.createdAt)}
                    <span className="block truncate">
                      {item.withdrawal.bankName} · {item.withdrawal.bankAccountMasked}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-2">
                    <span className="font-display font-extrabold text-[var(--text)]">
                      −{sgdStmt(item.withdrawal.amountCents)}
                    </span>
                    <WithdrawalStatusChip status={item.withdrawal.status} />
                  </span>
                </li>
              ),
            )}
          </ul>
        </div>
      )}
    </div>
  );
}

// Mission tab: rewards header and the reference app's empty state. This app
// runs no missions yet, so the honest state is the empty one.
function DriverMission() {
  return (
    <div className="space-y-5">
      <section
        aria-label="Total rewards redeemed"
        className="flex items-center justify-between gap-3 rounded-2xl bg-[var(--surface-alt)] px-5 py-4"
      >
        <div>
          <p className="flex items-center gap-2 font-display text-3xl font-extrabold text-[var(--accent-dark)]">
            <CoinIcon /> S$0
          </p>
          <p className="mt-1 font-display text-base font-bold text-[var(--text)]">Total Rewards Redeemed</p>
        </div>
        <span className="shrink-0 text-[var(--accent-dark)]">
          <GiftIcon className="h-14 w-14" />
        </span>
      </section>
      <div className="px-4 py-10 text-center">
        <img src={driverHeroImg} alt="" className="mx-auto w-full max-w-60" />
        <p className="mt-4 font-display text-xl font-extrabold text-[var(--text)]">There are no missions yet.</p>
        <p className="mt-1 font-display text-xl font-extrabold text-[var(--text)]">Check back soon!</p>
      </div>
    </div>
  );
}

// Income statistics from the driver's real record in this app: delivered
// jobs are earnings, driver-cancelled jobs count against the total.
function IncomeStatsPanel({ orders }: { orders: Order[] }) {
  const completed = orders.filter((o) => o.status === "delivered");
  const totalCents = completed.reduce((sum, o) => sum + o.totalCents, 0);
  const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const weekCents = completed
    .filter((o) => o.deliveredAt && new Date(o.deliveredAt).getTime() >= weekAgo)
    .reduce((sum, o) => sum + o.totalCents, 0);
  const best = completed.reduce<Order | null>(
    (top, o) => (top === null || o.totalCents > top.totalCents ? o : top),
    null,
  );
  if (completed.length === 0) {
    return (
      <p className="text-sm text-[var(--dim)]">
        No completed jobs yet — your statistics build up as you finish deliveries.
      </p>
    );
  }
  const rows: [string, string][] = [
    ["Total earned", sgd(totalCents)],
    ["Jobs completed", String(completed.length)],
    ["Average per job", sgd(Math.round(totalCents / completed.length))],
    ["Earned in the last 7 days", sgd(weekCents)],
    ...(best ? [["Biggest job", `#${best.id} · ${sgd(best.totalCents)}`] as [string, string]] : []),
  ];
  return (
    <dl className="space-y-1.5 text-sm">
      {rows.map(([label, value]) => (
        <div key={label} className="flex justify-between gap-3">
          <dt className="text-[var(--dim)]">{label}</dt>
          <dd className="font-semibold text-[var(--text)]">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

// Diagnostics panel: checks this device and profile live — online state,
// whether the driver details are filled in, GPS support, and the browser's
// location-permission state — so the driver can fix setup before orders are
// missed.
function DiagnosticsPanel({ online, profileReady }: { online: boolean; profileReady: boolean }) {
  const [permission, setPermission] = useState("checking");
  useEffect(() => {
    let alive = true;
    const perms = navigator.permissions;
    if (!perms?.query) {
      setPermission("unknown");
      return;
    }
    perms
      .query({ name: "geolocation" as PermissionName })
      .then((s) => {
        if (alive) setPermission(s.state);
      })
      .catch(() => {
        if (alive) setPermission("unknown");
      });
    return () => {
      alive = false;
    };
  }, []);
  const gpsSupported = typeof navigator !== "undefined" && "geolocation" in navigator;
  const checks: { label: string; ok: boolean; note: string }[] = [
    {
      label: "Online status",
      ok: online,
      note: online ? "You're online and can accept jobs." : "You're offline — tap Go Online in the bar at the top of the Driver side.",
    },
    {
      label: "Driver details",
      ok: profileReady,
      note: profileReady
        ? "Name, vehicle and plate are filled in."
        : "Your name, vehicle and plate aren't filled in — ask the admin to add them with a profile-change request on the Profile tab.",
    },
    {
      label: "GPS on this device",
      ok: gpsSupported,
      note: gpsSupported
        ? "This device can report its location."
        : "GPS isn't available on this device.",
    },
    {
      label: "Location permission",
      ok: permission === "granted",
      note:
        permission === "granted"
          ? "Location access is allowed."
          : permission === "denied"
            ? "Location access is blocked — allow it in your browser settings for live tracking."
            : permission === "prompt"
              ? "Not granted yet — you'll be asked when you use a feature that needs your location."
              : permission === "checking"
                ? "Checking…"
                : "Couldn't be checked here — use a feature that needs your location to test it.",
    },
  ];
  return (
    <ul className="space-y-2.5">
      {checks.map((c) => (
        <li key={c.label} className="flex items-start justify-between gap-3 text-sm">
          <span className="min-w-0">
            <span className="block font-semibold text-[var(--text)]">{c.label}</span>
            <span className="block text-[var(--dim)]">{c.note}</span>
          </span>
          <span
            className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-bold text-white ${c.ok ? "bg-[var(--green)]" : "bg-neutral-400"}`}
          >
            {c.ok ? "Ready" : "Check"}
          </span>
        </li>
      ))}
    </ul>
  );
}

// The driver app's bottom navigation: Pickup, Record, Wallet, Admin, with
// the current tab in orange. Mission and Profile are not here — they live
// in the hamburger side bar instead.
function AdminChatNavIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-6 w-6" aria-hidden="true">
      <path
        className="stroke-current fill-none stroke-[1.8] stroke-linecap-round stroke-linejoin-round"
        d="M21 12a8 8 0 0 1-8 8H4l2.3-2.9A8 8 0 1 1 21 12Z"
      />
    </svg>
  );
}

function DriverBottomNav({
  tab,
  onChange,
  locked = false,
}: {
  tab: DriverTabKey;
  onChange: (tab: DriverTabKey) => void;
  // While the Message Admin chat has the page locked, every tab but the
  // current one is disabled — tapping does nothing.
  locked?: boolean;
}) {
  const items: { key: DriverTabKey; label: string; icon: ReactNode }[] = [
    { key: "pickup", label: "Pickup", icon: <PickupNavIcon /> },
    { key: "record", label: "Record", icon: <RecordNavIcon /> },
    { key: "wallet", label: "Wallet", icon: <WalletNavIcon /> },
    { key: "adminchat", label: "Admin", icon: <AdminChatNavIcon /> },
  ];
  return (
    <nav
      aria-label="Driver sections"
      className="fixed inset-x-0 bottom-0 z-30 border-t border-[var(--border)] bg-[var(--surface)]"
    >
      <div className="mx-auto flex max-w-2xl pb-[env(safe-area-inset-bottom)]">
        {items.map((item) => (
          <button
            key={item.key}
            type="button"
            aria-pressed={tab === item.key}
            aria-label={`${item.label} tab`}
            disabled={locked && tab !== item.key}
            onClick={() => onChange(item.key)}
            className={`flex flex-1 flex-col items-center gap-0.5 py-2 disabled:opacity-60 ${
              tab === item.key ? "text-[var(--accent)]" : "text-[var(--dim)]"
            }`}
          >
            {item.icon}
            <span className="text-xs font-semibold">{item.label}</span>
          </button>
        ))}
      </div>
    </nav>
  );
}

// ---------------------------------------------------------------------------
// Order Preferences (driver Pickup tab)
// ---------------------------------------------------------------------------

// The Order Preferences filter from the reference driver app. It only
// narrows which waiting jobs the Pickup list shows — it never affects
// order notifications, which keep arriving for every new order.
type OrderPrefs = {
  // Vehicle keys from the booking catalogue ("motorcycle" = Courier).
  services: string[];
  // "now" | "later_today" | "next_30_days"
  pickupTimes: string[];
  pickupWithinKm: number | null; // null = Any
  totalWithinKm: number | null; // null = Any
  // Where "distance to pick-up" is measured from, per order kind: the
  // driver's current location, or the final drop-off of their current
  // run (their active jobs).
  locImmediate: "current" | "final";
  locScheduled: "current" | "final";
};

const DEFAULT_ORDER_PREFS: OrderPrefs = {
  services: [],
  pickupTimes: [],
  pickupWithinKm: null,
  totalWithinKm: null,
  locImmediate: "current",
  locScheduled: "current",
};

// How many filters are switched on in a preferences set — the number the
// Apply button shows, e.g. "Apply (1)".
function orderPrefsCount(p: OrderPrefs): number {
  return (
    p.services.length +
    p.pickupTimes.length +
    (p.pickupWithinKm != null ? 1 : 0) +
    (p.totalWithinKm != null ? 1 : 0) +
    (p.locImmediate === "final" ? 1 : 0) +
    (p.locScheduled === "final" ? 1 : 0)
  );
}

function PrefChip({
  label,
  selected,
  onToggle,
}: {
  label: string;
  selected: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onToggle}
      className={`rounded-full border px-4 py-2 text-sm font-semibold ${
        selected
          ? "border-[var(--accent)] bg-[var(--accent)] text-white"
          : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
      }`}
    >
      {label}
    </button>
  );
}

function OrderPreferencesPanel({
  draft,
  onChange,
  onApply,
  onClose,
}: {
  draft: OrderPrefs;
  onChange: (p: OrderPrefs) => void;
  onApply: () => void;
  onClose: () => void;
}) {
  const count = orderPrefsCount(draft);
  const toggleIn = (list: string[], key: string) =>
    list.includes(key) ? list.filter((k) => k !== key) : [...list, key];
  const groupTitle = "font-display text-base font-bold text-[var(--text)]";
  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center sm:items-center"
      role="dialog"
      aria-modal="true"
      aria-label="Order Preferences"
    >
      <button
        type="button"
        aria-label="Close order preferences"
        onClick={onClose}
        className="absolute inset-0 min-h-0 bg-black/50"
      />
      <div className="relative flex max-h-[88vh] w-full max-w-lg flex-col rounded-t-3xl bg-[var(--surface)] shadow-xl sm:rounded-3xl">
        <div className="overflow-y-auto p-5 pb-3">
        <div className="flex items-start justify-between gap-3">
          <h2 className="font-display text-xl font-extrabold text-[var(--text)]">Order Preferences</h2>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="flex items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] p-1.5 text-[var(--text)]"
          >
            <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <line x1="5" y1="5" x2="19" y2="19" />
              <line x1="19" y1="5" x2="5" y2="19" />
            </svg>
          </button>
        </div>
        <p className="mt-1 text-sm text-[var(--dim)]">
          Filters help you find orders quickly without affecting any order notifications
        </p>

        <div className="mt-5">
          <h3 className={groupTitle}>Service type</h3>
          <div className="mt-2 flex flex-wrap gap-2">
            {VEHICLES.map((v) => (
              <PrefChip
                key={v.key}
                label={v.name}
                selected={draft.services.includes(v.key)}
                onToggle={() => onChange({ ...draft, services: toggleIn(draft.services, v.key) })}
              />
            ))}
          </div>
        </div>

        <div className="mt-5">
          <h3 className={groupTitle}>Pickup time</h3>
          <div className="mt-2 flex flex-wrap gap-2">
            <PrefChip
              label="Now"
              selected={draft.pickupTimes.includes("now")}
              onToggle={() => onChange({ ...draft, pickupTimes: toggleIn(draft.pickupTimes, "now") })}
            />
            <PrefChip
              label="Later today"
              selected={draft.pickupTimes.includes("later_today")}
              onToggle={() => onChange({ ...draft, pickupTimes: toggleIn(draft.pickupTimes, "later_today") })}
            />
            <PrefChip
              label="Next 30 days"
              selected={draft.pickupTimes.includes("next_30_days")}
              onToggle={() => onChange({ ...draft, pickupTimes: toggleIn(draft.pickupTimes, "next_30_days") })}
            />
          </div>
        </div>

        <div className="mt-5">
          <h3 className={groupTitle}>Distance to pick-up within</h3>
          <div className="mt-2 flex flex-wrap gap-2">
            {(
              [
                { label: "Any", value: null },
                { label: "2 km", value: 2 },
                { label: "5 km", value: 5 },
                { label: "10 km", value: 10 },
              ] as { label: string; value: number | null }[]
            ).map((opt) => (
              <PrefChip
                key={opt.label}
                label={opt.label}
                selected={draft.pickupWithinKm === opt.value}
                onToggle={() => onChange({ ...draft, pickupWithinKm: opt.value })}
              />
            ))}
          </div>
          <p className="mt-2 text-sm text-[var(--dim)]">
            Measured from your location while on duty, or from your final drop-off — see
            Location below.
          </p>
        </div>

        <div className="mt-5">
          <h3 className={groupTitle}>Total distance within</h3>
          <div className="mt-2 flex flex-wrap gap-2">
            {(
              [
                { label: "Any", value: null },
                { label: "5 km", value: 5 },
                { label: "10 km", value: 10 },
                { label: "20 km", value: 20 },
              ] as { label: string; value: number | null }[]
            ).map((opt) => (
              <PrefChip
                key={opt.label}
                label={opt.label}
                selected={draft.totalWithinKm === opt.value}
                onToggle={() => onChange({ ...draft, totalWithinKm: opt.value })}
              />
            ))}
          </div>
        </div>

        <div className="mt-5">
          <h3 className={groupTitle}>Location</h3>
          <p className="mt-3 text-sm font-semibold text-[var(--text)]">Immediate orders</p>
          <div className="mt-1.5 flex flex-wrap gap-2">
            <PrefChip
              label="Current location"
              selected={draft.locImmediate === "current"}
              onToggle={() => onChange({ ...draft, locImmediate: "current" })}
            />
            <PrefChip
              label="Final drop-off"
              selected={draft.locImmediate === "final"}
              onToggle={() => onChange({ ...draft, locImmediate: "final" })}
            />
          </div>
          <p className="mt-3 text-sm font-semibold text-[var(--text)]">Scheduled orders</p>
          <div className="mt-1.5 flex flex-wrap gap-2">
            <PrefChip
              label="Current location"
              selected={draft.locScheduled === "current"}
              onToggle={() => onChange({ ...draft, locScheduled: "current" })}
            />
            <PrefChip
              label="Final drop-off"
              selected={draft.locScheduled === "final"}
              onToggle={() => onChange({ ...draft, locScheduled: "final" })}
            />
          </div>
        </div>

        </div>

        <div className="flex items-center gap-3 border-t border-[var(--border)] px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <button
            type="button"
            onClick={() => onChange(DEFAULT_ORDER_PREFS)}
            className="rounded-full px-3 py-2 font-display text-sm font-bold text-[var(--accent-dark)]"
          >
            Reset
          </button>
          <button
            type="button"
            onClick={onApply}
            className="flex-1 rounded-full bg-[var(--accent)] py-3 font-display text-base font-extrabold text-white"
          >
            Apply{count > 0 ? ` (${count})` : ""}
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Pickup distance sidebar (driver Pickup tab)
// ---------------------------------------------------------------------------

// The driver's pickup-distance pick from the Pickup sidebar: how far a
// job's pickup may be from the driver's own current GPS position.
// "any" is no limit; "3" / "5" / "10" keep pickups within that many km;
// "30plus" keeps only pickups 30 km or further away. It sits alongside
// the Order Preferences filter above — both narrow the Available jobs
// list and neither overrides the other.
type PickupDistanceChoice = "any" | "3" | "5" | "10" | "30plus";

const PICKUP_DISTANCE_OPTIONS: { value: PickupDistanceChoice; label: string; hint: string }[] = [
  { value: "any", label: "Any distance", hint: "Show every pickup, near or far" },
  { value: "3", label: "Within 3 km", hint: "Pickups up to 3 km from you" },
  { value: "5", label: "Within 5 km", hint: "Pickups up to 5 km from you" },
  { value: "10", label: "Within 10 km", hint: "Pickups up to 10 km from you" },
  { value: "30plus", label: "30 km and above", hint: "Only pickups 30 km or more from you" },
];

function pickupDistanceShortLabel(choice: PickupDistanceChoice): string {
  switch (choice) {
    case "3":
      return "3 km";
    case "5":
      return "5 km";
    case "10":
      return "10 km";
    case "30plus":
      return "30 km +";
    default:
      return "Any";
  }
}

// A side panel that slides in from the left over the Pickup tab. A pick
// applies straight away (the parent saves it to the driver's account
// and closes the panel) — there is no Apply step. While the driver has
// no GPS fix the panel says so plainly: the pick is saved, but nothing
// is filtered by distance until a real position exists — a location is
// never guessed.
function PickupDistanceSidebar({
  choice,
  hasGps,
  online,
  onPick,
  onClose,
}: {
  choice: PickupDistanceChoice;
  hasGps: boolean;
  online: boolean;
  onPick: (c: PickupDistanceChoice) => void;
  onClose: () => void;
}) {
  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label="Pickup distance">
      <button
        type="button"
        aria-label="Close pickup distance"
        onClick={onClose}
        className="absolute inset-0 min-h-0 bg-black/50"
      />
      <div className="sidebar-panel absolute inset-y-0 left-0 flex w-[85vw] max-w-xs flex-col bg-[var(--surface)] shadow-xl">
        <div className="flex items-start justify-between gap-3 p-5 pb-3">
          <h2 className="font-display text-xl font-extrabold text-[var(--text)]">Pickup distance</h2>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="flex items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] p-1.5 text-[var(--text)]"
          >
            <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <line x1="5" y1="5" x2="19" y2="19" />
              <line x1="19" y1="5" x2="5" y2="19" />
            </svg>
          </button>
        </div>
        <p className="px-5 text-sm text-[var(--dim)]">
          How far away a job&apos;s pickup can be, measured from your current location. Your pick
          is saved to your driver account and applies straight away.
        </p>

        <div className="mt-4 flex-1 space-y-2 overflow-y-auto px-5" role="radiogroup" aria-label="Pickup distance options">
          {PICKUP_DISTANCE_OPTIONS.map((opt) => {
            const selected = choice === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => onPick(opt.value)}
                className={`flex w-full items-center gap-3 rounded-[var(--radius)] border px-4 py-3 text-left ${
                  selected
                    ? "border-[var(--accent)] bg-[var(--surface-alt)]"
                    : "border-[var(--border)] bg-[var(--surface)]"
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 ${
                    selected ? "border-[var(--accent)]" : "border-[var(--dim)]"
                  }`}
                >
                  {selected && <span className="h-2.5 w-2.5 rounded-full bg-[var(--accent)]" />}
                </span>
                <span className="min-w-0">
                  <span className="block font-display text-base font-bold text-[var(--text)]">{opt.label}</span>
                  <span className="block text-sm text-[var(--dim)]">{opt.hint}</span>
                </span>
              </button>
            );
          })}
        </div>

        <div className="border-t border-[var(--border)] p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
          {hasGps ? (
            <p className="text-sm text-[var(--dim)]">
              Distances are measured from your current location. This works together with the
              Filter (Order Preferences) — both apply.
            </p>
          ) : (
            <p className="text-sm font-medium text-[var(--text)]">
              {online
                ? "We don't have your location yet, so jobs aren't being filtered by distance. Once your location comes through, your pick applies from your real position."
                : "You're offline, so we don't have your location and jobs aren't being filtered by distance. Go On Duty and your pick will apply from your real position."}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Driver menu sidebar (the three-line ≡ button in the driver top bar)
// ---------------------------------------------------------------------------

// The driver side's main menu: a side bar that slides in from the left
// over whichever Driver tab is open, opened by the hamburger button in
// the locked duty bar. It lists the driver's pages (the same six as the
// bottom tab bar, which stays as it is) plus their tools — My Job
// Types, Heading home and Distance — and Sign out. Tapping an item
// goes to that page or opens that panel and closes the side bar;
// tapping the dimmed backdrop or the close button closes it without
// going anywhere. It only navigates: every destination keeps its own
// behaviour (the Message Admin chat lock still blocks leaving that tab,
// because the parent closes over changeDriverTab / handleSignOut).
function DriverMenuSidebar({
  driverName,
  vehicleLabel,
  tab,
  destinationLabel,
  distanceLabel,
  onGoTab,
  onOpenJobTypes,
  onOpenDestination,
  onOpenDistance,
  onSignOut,
  onClose,
}: {
  driverName: string;
  vehicleLabel: string;
  tab: DriverTabKey;
  destinationLabel: string | null;
  distanceLabel: string;
  onGoTab: (tab: DriverTabKey) => void;
  onOpenJobTypes: () => void;
  onOpenDestination: () => void;
  onOpenDistance: () => void;
  onSignOut: () => void;
  onClose: () => void;
}) {
  const tabItems: { key: DriverTabKey; label: string; icon: ReactNode }[] = [
    { key: "pickup", label: "Pickup", icon: <PickupNavIcon /> },
    { key: "record", label: "Record", icon: <RecordNavIcon /> },
    { key: "wallet", label: "Wallet", icon: <WalletNavIcon /> },
    { key: "mission", label: "Mission", icon: <MissionNavIcon /> },
    { key: "adminchat", label: "Admin", icon: <AdminChatNavIcon /> },
    { key: "profile", label: "Profile", icon: <ProfileNavIcon /> },
  ];
  const rowClass = (active: boolean) =>
    `flex w-full items-center gap-3 px-5 py-3 text-left ${
      active ? "bg-[var(--surface-alt)]" : ""
    }`;
  const labelClass = (active: boolean) =>
    `block font-display text-base font-bold ${active ? "text-[var(--accent-dark)]" : "text-[var(--text)]"}`;
  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label="Driver menu">
      <button
        type="button"
        aria-label="Close menu"
        onClick={onClose}
        className="absolute inset-0 min-h-0 bg-black/50"
      />
      <div className="sidebar-panel absolute inset-y-0 left-0 flex w-[85vw] max-w-xs flex-col bg-[var(--surface)] shadow-xl">
        <div className="flex items-start justify-between gap-3 p-5 pb-3">
          <div className="min-w-0">
            <h2 className="truncate font-display text-xl font-extrabold text-[var(--text)]">
              {driverName.trim() || "Driver"}
            </h2>
            {vehicleLabel && <p className="mt-0.5 truncate text-sm text-[var(--dim)]">{vehicleLabel}</p>}
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="flex shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] p-1.5 text-[var(--text)]"
          >
            <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <line x1="5" y1="5" x2="19" y2="19" />
              <line x1="19" y1="5" x2="5" y2="19" />
            </svg>
          </button>
        </div>

        <nav aria-label="Driver pages and tools" className="flex-1 overflow-y-auto pb-3">
          {tabItems.map((item) => {
            const active = tab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => onGoTab(item.key)}
                className={rowClass(active)}
              >
                <span aria-hidden="true" className={`shrink-0 ${active ? "text-[var(--accent)]" : "text-[var(--dim)]"}`}>
                  {item.icon}
                </span>
                <span className="min-w-0 flex-1">
                  <span className={labelClass(active)}>{item.label}</span>
                </span>
              </button>
            );
          })}

          <div className="my-2 border-t border-[var(--border)]" />

          <button type="button" onClick={onOpenJobTypes} className={rowClass(false)}>
            <span aria-hidden="true" className="shrink-0 text-[var(--dim)]">
              <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M2.5 6h12v10h-12z" />
                <path d="M14.5 10h3.2a1.5 1.5 0 0 1 1.2.6l2.1 2.8V16h-6.5" />
                <circle cx="7" cy="17.8" r="1.8" />
                <circle cx="17.5" cy="17.8" r="1.8" />
                <path d="M2.5 17.8h2.7M8.8 17.8h6.9M19.3 17.8h2.2" />
              </svg>
            </span>
            <span className="min-w-0 flex-1">
              <span className={labelClass(false)}>My Job Types</span>
            </span>
            <span aria-hidden="true" className="shrink-0 text-[var(--dim)]">
              <ChevronRightIcon />
            </span>
          </button>

          <button type="button" onClick={onOpenDestination} className={rowClass(false)}>
            <span aria-hidden="true" className="flex h-6 w-6 shrink-0 items-center justify-center text-[var(--dim)]">
              <svg viewBox="0 0 24 24" className="h-5 w-5" aria-hidden="true">
                <path fill="currentColor" d="M12 3l9 8h-3v9a1 1 0 0 1-1 1h-3v-6h-4v6H7a1 1 0 0 1-1-1v-9H3l9-8z" />
              </svg>
            </span>
            <span className="min-w-0 flex-1">
              <span className={labelClass(false)}>Heading home</span>
              <span className="block truncate text-sm text-[var(--dim)]">
                {destinationLabel ?? "Not set"}
              </span>
            </span>
            <span aria-hidden="true" className="shrink-0 text-[var(--dim)]">
              <ChevronRightIcon />
            </span>
          </button>

          <button type="button" onClick={onOpenDistance} className={rowClass(false)}>
            <span aria-hidden="true" className="flex h-6 w-6 shrink-0 items-center justify-center text-[var(--dim)]">
              <svg viewBox="0 0 24 24" className="h-5 w-5" aria-hidden="true">
                <path
                  fill="currentColor"
                  d="M12 2a7 7 0 0 0-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 0 0-7-7Zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5Z"
                />
              </svg>
            </span>
            <span className="min-w-0 flex-1">
              <span className={labelClass(false)}>Distance</span>
              <span className="block text-sm text-[var(--dim)]">{distanceLabel}</span>
            </span>
            <span aria-hidden="true" className="shrink-0 text-[var(--dim)]">
              <ChevronRightIcon />
            </span>
          </button>
        </nav>

        <div className="border-t border-[var(--border)] p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
          <button
            type="button"
            onClick={onSignOut}
            className="flex w-full items-center gap-3 text-left font-display text-base font-extrabold text-red-600 dark:text-red-400"
          >
            <span aria-hidden="true" className="shrink-0">
              <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M9 21H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3" />
                <path d="M16 17l5-5-5-5" />
                <path d="M21 12H9" />
              </svg>
            </span>
            Sign out
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// "Heading home" destination (driver Pickup tab)
// ---------------------------------------------------------------------------

// Where a driver wants to end up — their home, or any address they
// choose. Once set (with coordinates), the Available jobs list shows
// only jobs whose final drop-off is near it, nearest first. The
// coordinates come from picking a search suggestion, or — when the
// driver saves an address they typed themselves — from resolving
// that typed text through the same address search in the background
// when they tap Save, so a typed address filters jobs exactly like a
// picked suggestion. If the typed address cannot be found at all,
// nothing is saved: the panel says so plainly and stays open so the
// driver can pick a suggestion instead. (Destinations saved as typed
// text alone before that resolving existed can still be read back
// with no coordinates; they filter nothing, and the panel and the
// status strip say so.) Clearing the destination brings back the
// full list. The destination only filters what this driver sees —
// it never changes any order's real drop-off.
type DriverDestination = { address: string; lat: number | null; lng: number | null };

// How close a job's final drop-off has to be to the driver's
// destination for the job to count as "heading that way" — the same
// road-factor distance the job cards show.
const DESTINATION_NEAR_KM = 5;

// The sheet where a driver sets, changes or clears their heading-home
// destination. The address box uses the same live search as the
// booking page (the searchAddress action: OneMap & OpenStreetMap
// suggestions as they type); picking a suggestion pins the place's
// coordinates, and "Use this address as typed" is always offered so
// any address of their own can be entered exactly as typed — saving
// typed text resolves it through that same search (see handleSave),
// so it pins and filters just like a picked suggestion.
function DestinationPanel({
  current,
  onSave,
  onClear,
  onClose,
}: {
  current: DriverDestination | null;
  onSave: (d: DriverDestination) => void;
  onClear: () => void;
  onClose: () => void;
}) {
  const [text, setText] = useState(current?.address ?? "");
  const [confirmed, setConfirmed] = useState<{ lat: number; lng: number } | null>(
    current && current.lat != null && current.lng != null
      ? { lat: current.lat, lng: current.lng }
      : null,
  );
  const [open, setOpen] = useState(false);
  // Saving an address the driver typed (no picked suggestion) first
  // resolves it in the background; `resolving` covers that lookup, and
  // `notFound` is set when the lookup finds nothing at all — the save
  // then does not happen and the panel stays open with a plain note.
  const [resolving, setResolving] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const [debounced, setDebounced] = useState(text);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(text), 250);
    return () => clearTimeout(t);
  }, [text]);

  // Same autocomplete behaviour as the booking page's address fields:
  // suggestions stream in as the driver types, and the previous list
  // stays visible while the next one loads.
  const search = useQuery({
    queryKey: ["address-search", debounced],
    // The saved address may run to 300 characters; the search itself
    // caps its query at 120, so only the head of the text is searched.
    queryFn: () => api.searchAddress({ query: debounced.trim().slice(0, 120) }),
    enabled: open && debounced.trim().length >= 2 && confirmed == null,
    staleTime: 60_000,
    placeholderData: keepPreviousData,
  });
  const results = search.data?.results ?? [];
  const showPanel = open && text.trim().length >= 2 && confirmed == null;

  // Keyboard navigation through the suggestion list, the same as the
  // booking page's address fields: ArrowUp/ArrowDown move the
  // highlight, Enter picks the highlighted suggestion (or the first
  // one), Escape closes the panel.
  const [activeIdx, setActiveIdx] = useState(-1);
  useEffect(() => {
    setActiveIdx(-1);
  }, [debounced]);
  function pickResult(r: (typeof results)[number]) {
    setText(r.address);
    setConfirmed({ lat: r.lat, lng: r.lng });
    setOpen(false);
  }
  function onSearchKeyDown(e: ReactKeyboardEvent) {
    if (e.key === "Escape") {
      setOpen(false);
      return;
    }
    if (!showPanel) return;
    if (e.key === "ArrowDown" && results.length > 0) {
      e.preventDefault();
      setActiveIdx((i) => (i + 1) % results.length);
    } else if (e.key === "ArrowUp" && results.length > 0) {
      e.preventDefault();
      setActiveIdx((i) => (i <= 0 ? results.length - 1 : i - 1));
    } else if (e.key === "Enter" && results.length > 0) {
      e.preventDefault();
      const target = results[activeIdx >= 0 ? activeIdx : 0] ?? results[0];
      if (target) pickResult(target);
    }
  }

  // Tapping anywhere outside the search box and its suggestions
  // closes the panel, like the booking page's address fields, so the
  // Save / Clear buttons below stay reachable.
  const searchRootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    function onPointerDown(e: PointerEvent) {
      if (searchRootRef.current && !searchRootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open]);

  // Save the destination. A picked suggestion already carries its
  // coordinates, so it saves straight away. An address the driver
  // typed themselves is resolved first, in the background, through
  // the same searchAddress lookup the box above uses (the saved
  // address may run to 300 characters; the search caps its query at
  // 120, so only the head of the text is searched — the same slice
  // the live suggestions use): the top match's coordinates are pinned
  // onto the driver's own typed address, so the job list filters to
  // drop-offs near it, nearest first, exactly as for a picked
  // suggestion. If the search finds nothing at all (or cannot be
  // reached), the destination is NOT saved — the panel stays open,
  // says plainly that the address could not be found, and leaves the
  // suggestions there for the driver to pick from instead.
  const handleSave = async () => {
    const address = text.trim();
    if (address === "") return;
    if (confirmed != null) {
      onSave({ address, lat: confirmed.lat, lng: confirmed.lng });
      return;
    }
    setNotFound(false);
    setResolving(true);
    try {
      const res = await api.searchAddress({ query: address.slice(0, 120) });
      const top = res.results[0];
      if (top) {
        onSave({ address, lat: top.lat, lng: top.lng });
        return;
      }
      setNotFound(true);
      setOpen(true);
    } catch {
      setNotFound(true);
      setOpen(true);
    } finally {
      setResolving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center sm:items-center"
      role="dialog"
      aria-modal="true"
      aria-label="Heading home"
    >
      <button
        type="button"
        aria-label="Close heading home"
        onClick={onClose}
        className="absolute inset-0 min-h-0 bg-black/50"
      />
      <div className="relative flex max-h-[88vh] w-full max-w-lg flex-col rounded-t-3xl bg-[var(--surface)] shadow-xl sm:rounded-3xl">
        <div className="overflow-y-auto p-5 pb-3">
          <div className="flex items-start justify-between gap-3">
            <h2 className="font-display text-xl font-extrabold text-[var(--text)]">Heading home</h2>
            <button
              type="button"
              aria-label="Close"
              onClick={onClose}
              className="flex items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] p-1.5 text-[var(--text)]"
            >
              <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <line x1="5" y1="5" x2="19" y2="19" />
                <line x1="19" y1="5" x2="5" y2="19" />
              </svg>
            </button>
          </div>
          <p className="mt-1 text-sm text-[var(--dim)]">
            Set where you want to end up — home, or anywhere you&apos;re heading. You&apos;ll then
            see only jobs whose final drop-off is within about {DESTINATION_NEAR_KM} km of it,
            nearest first. It only changes what you see — never a job&apos;s real drop-off.
          </p>

          {current && (
            <p className="mt-3 rounded-[var(--radius)] bg-[var(--surface-alt)] px-3 py-2.5 text-sm text-[var(--text)]">
              <span className="font-semibold">Now heading to:</span> {current.address}
              {current.lat == null &&
                " — saved as typed, so jobs aren't filtered by distance to it yet. Tap Save destination below and we'll find the place from the address."}
            </p>
          )}

          <div
            ref={searchRootRef}
            className="mt-4"
            onKeyDown={onSearchKeyDown}
            onBlur={(e) => {
              if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node)) {
                setOpen(false);
              }
            }}
          >
            <label htmlFor="driver-destination" className="text-sm font-semibold text-[var(--dim)]">
              Where do you want to end up?
            </label>
            <div className="mt-1.5 flex items-start gap-1.5 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-1">
              <span className="mt-1 flex h-7 w-7 shrink-0 items-center justify-center text-[var(--accent)]" aria-hidden="true">
                <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                  <circle cx="11" cy="11" r="7" />
                  <line x1="16.5" y1="16.5" x2="21" y2="21" />
                </svg>
              </span>
              <input
                {...FIELDS.saveDriverDestination.address}
                id="driver-destination"
                type="text"
                autoComplete="off"
                placeholder="Search for any address — home or anywhere"
                value={text}
                onFocus={() => setOpen(true)}
                onChange={(e) => {
                  setText(e.target.value);
                  setConfirmed(null);
                  setNotFound(false);
                  setOpen(true);
                }}
                className="min-w-0 flex-1 border-0 bg-transparent px-0 py-1.5 text-base font-semibold text-[var(--text)] outline-none placeholder:font-medium placeholder:text-[var(--dim)]"
              />
              {text.trim() !== "" && (
                <button
                  type="button"
                  aria-label="Clear destination address"
                  className="mt-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[var(--dim)] hover:bg-[var(--surface-alt)]"
                  onClick={() => {
                    setText("");
                    setConfirmed(null);
                    setNotFound(false);
                    setOpen(false);
                  }}
                >
                  <svg viewBox="0 0 24 24" className="h-4.5 w-4.5" aria-hidden="true">
                    <g className="stroke-current fill-none stroke-[2.2] stroke-linecap-round">
                      <path d="M6 6l12 12M18 6L6 18" />
                    </g>
                  </svg>
                </button>
              )}
            </div>
            {confirmed != null ? (
              <p className="mt-1.5 text-sm font-medium text-[var(--green)]">
                Place pinned from the search — jobs will be measured to this spot.
              </p>
            ) : text.trim().length >= 2 ? (
              <p className="mt-1.5 text-sm text-[var(--dim)]">
                Pick a suggestion to pin the place, or tap Save destination and we&apos;ll pin
                the place from the address you typed.
              </p>
            ) : (
              <p className="mt-1.5 text-sm text-[var(--dim)]">
                Start typing — addresses from OneMap &amp; OpenStreetMap appear as you type.
                Pick one to pin the place, or type the full address and tap Save destination.
              </p>
            )}
            {notFound && (
              <p
                role="alert"
                className="mt-2 rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300"
              >
                We couldn&apos;t find &ldquo;{text.trim()}&rdquo;, so it can&apos;t filter your
                jobs. Pick one of the suggestions below instead, or check the address and try
                again.
              </p>
            )}
            {showPanel && (
              <div
                role="listbox"
                aria-label="Destination suggestions"
                className="mt-2 max-h-72 overflow-y-auto rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] py-1 shadow-lg"
              >
                {(results.length > 0 || search.isFetching || !search.data) && (
                  <button
                    type="button"
                    aria-label="Use this address as typed"
                    className="flex w-full items-start gap-2.5 border-b border-[var(--border)] px-3 py-2.5 text-left hover:bg-[var(--surface-alt)]"
                    onClick={() => setOpen(false)}
                  >
                    <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--surface-alt)] text-[var(--accent-dark)] [&>svg]:h-4 [&>svg]:w-4">
                      <DropoffPin />
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate text-[15px] font-semibold text-[var(--text)]">
                        {text.trim()}
                      </span>
                      <span className="block text-xs font-semibold text-[var(--accent-dark)]">
                        Use this address as typed
                      </span>
                    </span>
                  </button>
                )}
                {search.isFetching && results.length === 0 && (
                  <p className="px-3 py-2.5 text-sm text-[var(--dim)]">Searching…</p>
                )}
                {!search.isFetching && results.length === 0 && search.data && (
                  <div className="px-3 py-2.5">
                    <p className="text-sm text-[var(--dim)]">
                      No matches for this address — check it, or try a nearby road or postal code.
                    </p>
                  </div>
                )}
                {results.map((r, i) => (
                  <button
                    key={r.address}
                    type="button"
                    role="option"
                    aria-selected={i === activeIdx}
                    className={`flex w-full items-start gap-2.5 px-3 py-2.5 text-left ${
                      i === activeIdx ? "bg-[var(--surface-alt)]" : "hover:bg-[var(--surface-alt)]"
                    }`}
                    onMouseEnter={() => setActiveIdx(i)}
                    onClick={() => pickResult(r)}
                  >
                    <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--surface-alt)] text-[var(--dim)] [&>svg]:h-4 [&>svg]:w-4">
                      <DropoffPin />
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate text-[15px] text-[var(--text)]">
                        {highlightMatch(r.title, debounced)}
                      </span>
                      <span className="block truncate text-xs text-[var(--dim)]">{r.detail}</span>
                    </span>
                  </button>
                ))}
                <p className="border-t border-[var(--border)] px-3 py-1.5 text-right text-[11px] text-[var(--dim)]">
                  Suggestions by OneMap &amp; OpenStreetMap
                </p>
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center gap-3 border-t border-[var(--border)] px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          {current && (
            <button
              type="button"
              onClick={onClear}
              className="rounded-full px-3 py-2 font-display text-sm font-bold text-[var(--accent-dark)]"
            >
              Clear destination
            </button>
          )}
          <button
            type="button"
            disabled={text.trim() === "" || resolving}
            onClick={() => void handleSave()}
            className="flex-1 rounded-full bg-[var(--accent)] py-3 font-display text-base font-extrabold text-white disabled:opacity-50"
          >
            {resolving ? "Finding that address…" : "Save destination"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// The shared sign-in page: the Customer and Admin logins together on
// one page, with two big tabs pinned at the top — the same pattern as
// the staff login page's Subagent / Admin tabs. The login id +
// password being typed live here, not inside the two forms, so what
// was typed carries over when switching between the Customer and
// Admin tabs. A customer login typed into the Admin form can never
// match the admin account (and the other way round), so switching
// sides must never make the person retype, and a refused login offers
// the other side directly.
// ---------------------------------------------------------------------------

// The brand heading on the standalone Admin login: plain "SG DELIVERY"
// text. (A company logo banner sat here briefly; the user asked for it
// to be taken off again and the plain text branding put back. The
// shared Customer/Admin sign-in page no longer shows this heading at
// all — the user asked for it off there too, so that page opens
// straight onto the Customer/Admin tabs.)
function BrandHeading() {
  return (
    <p className="font-display text-4xl font-extrabold tracking-tight text-[var(--text)]">
      SG <span className="text-[var(--accent)]">DELIVERY</span>
    </p>
  );
}

// The brand mark in the orange Admin/Subagent headers: a truck icon
// beside the plain "SGDELIVERY" text, as the headers read before the
// company logo emblem was tried there.
function HeaderBrand() {
  return (
    <span className="flex items-center gap-2">
      <svg viewBox="0 0 24 24" className="h-6 w-6 shrink-0 text-white" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M5 18H3c-.6 0-1-.4-1-1V7c0-.6.4-1 1-1h10c.6 0 1 .4 1 1v11" />
        <path d="M14 9h4l4 4v4c0 .6-.4 1-1 1h-2" />
        <circle cx="7" cy="18" r="2" />
        <path d="M9 18h6" />
        <circle cx="17" cy="18" r="2" />
      </svg>
      <span className="font-display text-lg font-extrabold tracking-tight text-white">SGDELIVERY</span>
    </span>
  );
}

function SignInAuth({
  onCustomerSignedIn,
  onAdminSignedIn,
}: {
  onCustomerSignedIn: (session: { customer: CustomerAccount; token: string }) => void;
  onAdminSignedIn: (session: { username: string; token: string }) => void;
}) {
  const [side, setSide] = useState<"customer" | "admin">("customer");
  const [loginId, setLoginId] = useState("");
  const [password, setPassword] = useState("");
  return (
    <div>
      <div className="sticky top-0 z-20 mx-auto max-w-md bg-[var(--bg)] pt-2 pb-2">
        <div className="flex gap-1.5" role="group" aria-label="Choose who is logging in">
          {(
            [
              ["customer", "Customer", "Customer account"],
              ["admin", "Admin", "Admin account"],
            ] as ["customer" | "admin", string, string][]
          ).map(([key, label, hint]) => (
            <button
              key={key}
              type="button"
              aria-pressed={side === key}
              onClick={() => setSide(key)}
              className={`flex-1 rounded-2xl px-2 py-2.5 ${
                side === key
                  ? "bg-[var(--accent)] text-white"
                  : "bg-[var(--surface)] text-[var(--text)] border border-[var(--border)]"
              }`}
            >
              <span className="block font-display text-base leading-tight font-extrabold">{label}</span>
              <span
                className={`block text-[11px] font-medium ${
                  side === key ? "text-white/85" : "text-[var(--dim)]"
                }`}
              >
                {hint}
              </span>
            </button>
          ))}
        </div>
      </div>
      {side === "customer" ? (
        <CustomerAuth
          onSignedIn={onCustomerSignedIn}
          loginId={loginId}
          loginPassword={password}
          onCredentialsChange={(id, p) => {
            setLoginId(id);
            setPassword(p);
          }}
          onSwitchToAdmin={() => setSide("admin")}
        />
      ) : (
        <AdminAuth
          onSignedIn={onAdminSignedIn}
          username={loginId}
          password={password}
          onCredentialsChange={(u, p) => {
            setLoginId(u);
            setPassword(p);
          }}
          onSwitchToCustomer={() => setSide("customer")}
        />
      )}
    </div>
  );
}

// Customer login, sign-up and password reset. The Customer side only
// opens for a logged-in customer, like a personal Lalamove account:
// accounts are created with the sign-up form (name, phone number,
// email, password — all starting empty) and saved by the
// registerCustomer action, so the customer can log in afterwards with
// their phone number or email plus their password. Bookings and My
// Orders belong to the logged-in customer only.
// ---------------------------------------------------------------------------

function CustomerAuth({
  onSignedIn,
  loginId,
  loginPassword,
  onCredentialsChange,
  onSwitchToAdmin,
}: {
  onSignedIn: (session: { customer: CustomerAccount; token: string }) => void;
  // The login id + password are held by the caller (the shared sign-in
  // page) so they carry over when switching to the Admin tab.
  loginId: string;
  loginPassword: string;
  onCredentialsChange: (loginId: string, password: string) => void;
  // When the caller shares the page with the Admin login, a refused
  // login offers the jump to the Admin tab.
  onSwitchToAdmin?: () => void;
}) {
  const [view, setView] = useState<"login" | "signup" | "forgot">("login");
  const [notice, setNotice] = useState("");
  const setLoginId = (value: string) => onCredentialsChange(value, loginPassword);
  const setLoginPassword = (value: string) => onCredentialsChange(loginId, value);

  // Login — phone number or email, plus the password.
  const [loginError, setLoginError] = useState("");
  // True only when the server itself refused the login — the "wrong
  // side?" jump to the Admin login is offered then, not for a plain
  // empty-field correction.
  const [loginRefused, setLoginRefused] = useState(false);
  const login = useMutation({
    mutationFn: async () => await api.loginCustomer({ loginId, password: loginPassword }),
    onSuccess: (res) => onSignedIn({ customer: res.customer, token: res.token }),
    onError: (e) => {
      setLoginRefused(true);
      setLoginError(e instanceof Error ? e.message : "Could not log in. Please try again.");
    },
  });
  function submitLogin() {
    setLoginRefused(false);
    if (!loginId.trim()) {
      setLoginError("Enter your phone number or email address.");
      return;
    }
    if (!loginPassword) {
      setLoginError("Enter your password.");
      return;
    }
    setLoginError("");
    login.mutate();
  }

  // Sign up — name, phone number, email and password, all starting empty.
  const [signupName, setSignupName] = useState("");
  const [signupPhone, setSignupPhone] = useState("");
  const [signupEmail, setSignupEmail] = useState("");
  const [signupPassword, setSignupPassword] = useState("");
  const [signupError, setSignupError] = useState("");
  const register = useMutation({
    mutationFn: async () =>
      await api.registerCustomer({
        name: signupName,
        phone: signupPhone,
        email: signupEmail,
        password: signupPassword,
      }),
    onSuccess: (res) => onSignedIn({ customer: res.customer, token: res.token }),
    onError: (e) => setSignupError(e instanceof Error ? e.message : "Could not sign up. Please try again."),
  });
  function submitSignup() {
    if (!signupName.trim()) {
      setSignupError("Enter your name.");
      return;
    }
    if (!signupPhone.trim()) {
      setSignupError("Enter your phone number — you can log in with it.");
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(signupEmail.trim())) {
      setSignupError("Enter a valid email address — you can log in with it.");
      return;
    }
    if (signupPassword.length < 6) {
      setSignupError("Use a password of at least 6 characters.");
      return;
    }
    setSignupError("");
    register.mutate();
  }

  // Password reset — email a single-use reset link (2026-12-23).
  const [resetLoginId, setResetLoginId] = useState("");
  const [resetError, setResetError] = useState("");
  const reset = useMutation({
    mutationFn: async () =>
      await api.requestPasswordReset({ role: "customer", loginId: resetLoginId }),
    onSuccess: () => {
      setResetError("");
      setLoginId(resetLoginId);
      setNotice("If an account matches, we have emailed a password reset link. Please check your email (including spam). The link expires in 30 minutes.");
      setView("login");
    },
    onError: (e) => setResetError(e instanceof Error ? e.message : "Could not reset your password. Please try again."),
  });
  function submitReset() {
    if (!resetLoginId.trim()) {
      setResetError("Enter the phone number or email on your customer account.");
      return;
    }
    setResetError("");
    reset.mutate();
  }

  const errorCls =
    "rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300";

  return (
    <div className="mx-auto max-w-md space-y-5 pt-4 pb-24">
      {view === "login" && (
        <section aria-label="Customer login" className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
          <h1 className="font-display text-2xl font-extrabold text-[var(--text)]">Customer login</h1>
          <p className="mt-1 text-sm text-[var(--dim)]">
            Log in with the phone number or email address and password on your customer account
            to book a delivery and see your orders.
          </p>
          {notice && (
            <p className="mt-3 rounded-[var(--radius)] bg-emerald-50 px-3 py-2.5 text-sm font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
              {notice}
            </p>
          )}
          <div className="mt-4 space-y-3">
            <RecordField id="customer-login-id" label="Phone number or email">
              <input {...FIELDS.loginCustomer.loginId} id="customer-login-id" className={recordInputCls} autoComplete="username" placeholder="Your phone number or email" value={loginId} onChange={(e) => setLoginId(e.target.value)} />
            </RecordField>
            <RecordField id="customer-login-password" label="Password">
              <input {...FIELDS.loginCustomer.password} id="customer-login-password" type="password" className={recordInputCls} autoComplete="current-password" placeholder="Your password" value={loginPassword} onChange={(e) => setLoginPassword(e.target.value)} />
            </RecordField>
          </div>
          {loginError && (
            <p role="alert" className={`mt-3 ${errorCls}`}>{loginError}</p>
          )}
          {loginError && loginRefused && onSwitchToAdmin && (
            <div className="mt-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-alt)] px-3 py-3">
              <p className="text-sm text-[var(--text)]">
                Admin account? Admins log in on the Admin side — the phone number or
                email and password you typed carry over.
              </p>
              <button
                type="button"
                onClick={onSwitchToAdmin}
                className="mt-2 w-full rounded-full border border-[var(--accent)] py-2.5 font-display text-sm font-extrabold text-[var(--accent-dark)]"
              >
                Go to Admin login →
              </button>
            </div>
          )}
          <button
            type="button"
            onClick={submitLogin}
            disabled={login.isPending}
            className="mt-4 w-full rounded-full bg-[var(--accent)] py-3 font-display text-base font-extrabold text-white disabled:opacity-60"
          >
            {login.isPending ? "Logging in…" : "Log in"}
          </button>
          <button
            type="button"
            onClick={() => {
              setResetLoginId(loginId);
              setResetError("");
              setView("forgot");
            }}
            className="mt-2 w-full py-2 text-sm font-semibold text-[var(--accent-dark)]"
          >
            Forgot password?
          </button>
          <div className="mt-3 border-t border-[var(--border)] pt-4">
            <p className="text-sm text-[var(--dim)]">New customer? Create your customer account first.</p>
            <button
              type="button"
              onClick={() => {
                setSignupError("");
                setView("signup");
              }}
              className="mt-2 w-full rounded-full border border-[var(--accent)] py-3 font-display text-base font-extrabold text-[var(--accent-dark)]"
            >
              Sign up new customer
            </button>
          </div>
        </section>
      )}

      {view === "signup" && (
        <section aria-label="Sign up new customer" className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
          <button
            type="button"
            onClick={() => setView("login")}
            className="text-sm font-semibold text-[var(--accent-dark)]"
          >
            ← Back to login
          </button>
          <h1 className="mt-2 font-display text-2xl font-extrabold text-[var(--text)]">Sign up new customer</h1>
          <p className="mt-1 text-sm text-[var(--dim)]">
            Create your personal customer account — you&rsquo;ll book deliveries and track them
            under this account.
          </p>
          <div className="mt-4 space-y-3">
            <RecordField id="customer-signup-name" label="Name *">
              <input {...FIELDS.registerCustomer.name} id="customer-signup-name" className={recordInputCls} autoComplete="name" placeholder="Your full name" value={signupName} onChange={(e) => setSignupName(e.target.value)} />
            </RecordField>
            <RecordField id="customer-signup-phone" label="Phone number *">
              <input {...FIELDS.registerCustomer.phone} id="customer-signup-phone" type="tel" className={recordInputCls} autoComplete="tel" placeholder="e.g. 9123 4567" value={signupPhone} onChange={(e) => setSignupPhone(e.target.value)} />
            </RecordField>
            <RecordField id="customer-signup-email" label="Email *">
              <input {...FIELDS.registerCustomer.email} id="customer-signup-email" type="email" className={recordInputCls} autoComplete="email" placeholder="you@example.com" value={signupEmail} onChange={(e) => setSignupEmail(e.target.value)} />
            </RecordField>
            <RecordField id="customer-signup-password" label="Password *">
              <input {...FIELDS.registerCustomer.password} id="customer-signup-password" type="password" className={recordInputCls} autoComplete="new-password" placeholder="At least 6 characters" value={signupPassword} onChange={(e) => setSignupPassword(e.target.value)} />
            </RecordField>
          </div>
          {signupError && (
            <p role="alert" className={`mt-3 ${errorCls}`}>{signupError}</p>
          )}
          <button
            type="button"
            onClick={submitSignup}
            disabled={register.isPending}
            className="mt-4 w-full rounded-full bg-[var(--accent)] py-3 font-display text-base font-extrabold text-white disabled:opacity-60"
          >
            {register.isPending ? "Saving…" : "Save"}
          </button>
          <p className="mt-2 text-center text-xs text-[var(--dim)]">
            Saving creates your account and logs you in.
          </p>
        </section>
      )}

      {view === "forgot" && (
        <section aria-label="Reset your password" className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
          <button
            type="button"
            onClick={() => setView("login")}
            className="text-sm font-semibold text-[var(--accent-dark)]"
          >
            ← Back to login
          </button>
          <h1 className="mt-2 font-display text-2xl font-extrabold text-[var(--text)]">Reset your password</h1>
          <p className="mt-1 text-sm text-[var(--dim)]">
            Enter the phone number or email address on your customer account. We will email a
            reset link to the email address on your account.
          </p>
          <div className="mt-4 space-y-3">
            <RecordField id="customer-reset-id" label="Registered phone number or email">
              <input id="customer-reset-id" className={recordInputCls} autoComplete="username" placeholder="Your registered phone number or email" value={resetLoginId} onChange={(e) => setResetLoginId(e.target.value)} />
            </RecordField>
          </div>
          {resetError && (
            <p role="alert" className={`mt-3 ${errorCls}`}>{resetError}</p>
          )}
          <button
            type="button"
            onClick={submitReset}
            disabled={reset.isPending}
            className="mt-4 w-full rounded-full bg-[var(--accent)] py-3 font-display text-base font-extrabold text-white disabled:opacity-60"
          >
            {reset.isPending ? "Sending…" : "Email me a reset link"}
          </button>
          <p className="mt-3 text-sm text-[var(--dim)]">
            No account yet?{" "}
            <button
              type="button"
              onClick={() => setView("signup")}
              className="font-semibold text-[var(--accent-dark)]"
            >
              Sign up as a new customer
            </button>
          </p>
        </section>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Driver login, sign-up and password reset. The Driver side only opens for
// a logged-in driver: accounts are created with the manual sign-up form
// (the full driver record below) and saved by the registerDriver action, so
// the driver can log in with their phone number or email address and
// password afterwards.
// ---------------------------------------------------------------------------

// The editable driver record (sign-up / Profile forms). The My Job
// Types lists are deliberately not part of it — they are edited on the
// My Job Types page and through the admin / subagent unlock controls,
// never in the record form.
type DriverRecordDraft = Omit<DriverAccount, "id" | "jobTypesUnlocked" | "jobTypesEnabled">;

const EMPTY_DRIVER_RECORD: DriverRecordDraft = {
  name: "",
  surname: "",
  gender: "",
  dateOfBirth: "",
  email: "",
  phone: "",
  homeAddress: "",
  postalCode: "",
  nric: "",
  referralCode: "",
  referredBy: "",
  vehicle: "",
  plate: "",
  licenceClasses: "",
  jobType: "",
  bankName: "",
  bankAccount: "",
};

function draftFromAccount(account: DriverAccount): DriverRecordDraft {
  const { id: _id, ...record } = account;
  return record;
}

// The subagent's record is the same shape as the driver record, so the
// subagent sign-up and Profile forms reuse DriverRecordFormFields with a
// draft picked out of the subagent account (dropping the login username,
// the subagent code and the id, which the record form does not edit).
function subagentDraftFromAccount(account: SubagentAccount): DriverRecordDraft {
  return {
    name: account.name,
    surname: account.surname,
    gender: account.gender,
    dateOfBirth: account.dateOfBirth,
    email: account.email,
    phone: account.phone,
    homeAddress: account.homeAddress,
    postalCode: account.postalCode,
    nric: account.nric,
    referralCode: account.referralCode,
    referredBy: account.referredBy,
    vehicle: account.vehicle,
    plate: account.plate,
    licenceClasses: account.licenceClasses,
    jobType: account.jobType,
    bankName: account.bankName,
    bankAccount: account.bankAccount,
  };
}

const recordInputCls =
  "w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-base text-[var(--text)]";

// The login pages' field size: compact boxes, well down from the
// tall reference-login sizing, so the whole sign-in face — heading,
// fields, Log in, Forgot password and the sign-up button — fits on
// one phone screen without scrolling. Used only by the sign-in forms
// (StaffAuth's Subagent / Admin logins and the standalone Admin
// login), never by the in-app record forms.
const loginInputCls =
  "w-full rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2 text-base text-[var(--text)]";

// The login pages' primary button size: a full-width bar with bold
// type, matching the login fields above.
const loginButtonCls =
  "w-full rounded-2xl bg-[var(--accent)] py-2.5 font-display text-base font-extrabold text-white disabled:opacity-60";
const loginOutlineButtonCls =
  "w-full rounded-2xl border border-[var(--accent)] py-2.5 font-display text-base font-extrabold text-[var(--accent-dark)]";

function RecordField({
  id,
  label,
  children,
  big,
}: {
  id: string;
  label: string;
  children: ReactNode;
  // Login pages only: a bigger label to match the big login fields.
  big?: boolean;
}) {
  return (
    <div>
      <label
        htmlFor={id}
        className={
          big
            ? "text-xs font-bold tracking-wide text-[var(--dim)] uppercase"
            : "text-xs font-semibold tracking-wide text-[var(--dim)] uppercase"
        }
      >
        {label}
      </label>
      <div className={big ? "mt-1" : "mt-1"}>{children}</div>
    </div>
  );
}

// The "MY REFERRAL CODE" card from the reference: the person's own
// system-generated referral code in big type, with a copy button.
// Shown on the Driver Profile tab and the Subagent Profile tab. While
// the code is still on its way back from the server (an older account
// being given one), the card says so instead of showing a blank.
function ReferralCodeCard({ code, note }: { code: string; note?: string }) {
  const [copied, setCopied] = useState(false);
  async function copyCode() {
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
    } catch {
      // Clipboard API unavailable (older webview): fall back to a
      // temporary text field the browser can copy from.
      const ta = document.createElement("textarea");
      ta.value = code;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand("copy");
      } catch {
        /* nothing more to try — the code stays on screen to copy by hand */
      }
      document.body.removeChild(ta);
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  }
  return (
    <section aria-label="My referral code" className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-semibold tracking-widest text-[var(--dim)] uppercase">My Referral Code</p>
          {code ? (
            <p className="mt-1 font-display text-2xl font-extrabold break-all text-[var(--text)]">{code}</p>
          ) : (
            <p className="mt-1 text-base text-[var(--dim)]">Generating your referral code…</p>
          )}
        </div>
        {code && (
          <button
            type="button"
            onClick={copyCode}
            aria-label={copied ? "Referral code copied" : "Copy referral code"}
            className="shrink-0 rounded-full border border-[var(--border)] p-2.5 text-[var(--text)]"
          >
            {copied ? (
              <svg viewBox="0 0 24 24" className="h-6 w-6 text-[var(--green)]" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M4 12.5l5 5L20 6.5" />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="9" y="9" width="11" height="11" rx="2" />
                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
              </svg>
            )}
          </button>
        )}
      </div>
      {copied && <p className="mt-1 text-sm font-medium text-[var(--green)]">Copied — share it with anyone you refer.</p>}
      {note && <p className="mt-1 text-sm text-[var(--dim)]">{note}</p>}
    </section>
  );
}

// The full driver record, laid out like the reference My Profile record:
// personal details, referral, mode of transport, bank details. Used
// by the sign-up page (all fields start empty for the new driver to fill
// in), by the subagent forms (same record shape), by the driver's Profile
// tab — where the profile fieldsets are locked (view-only) and only the
// bank details stay editable — and by the Admin page's driver editor,
// where the bank fieldset is hidden (the admin never edits bank details).
// A person's own referral code is generated by the system, never typed,
// so the sign-up / profile forms hide that input (hideOwnReferral) and
// the Profile pages show the code on its own card instead; only the
// Admin page's driver editor still shows the field, as before.
function DriverRecordFormFields({
  idPrefix,
  value,
  onChange,
  lockProfile = false,
  hideBank = false,
  hideOwnReferral = false,
  optionalVehiclePlate = false,
  bankAccountReplaceOnly = false,
}: {
  idPrefix: string;
  value: DriverRecordDraft;
  onChange: (next: DriverRecordDraft) => void;
  lockProfile?: boolean;
  hideBank?: boolean;
  hideOwnReferral?: boolean;
  // Admin Edit driver: imported drivers may have no vehicle/plate yet.
  optionalVehiclePlate?: boolean;
  // Admin Edit driver: full bank account never leaves the server, so
  // the field starts blank and blank keeps the stored number.
  bankAccountReplaceOnly?: boolean;
}) {
  const set = (patch: Partial<DriverRecordDraft>) => onChange({ ...value, ...patch });
  const fid = (name: string) => `${idPrefix}-${name}`;
  return (
    <div className="space-y-5">
      <fieldset className="space-y-3" disabled={lockProfile}>
        <legend className="font-display text-base font-extrabold text-[var(--text)]">Personal details</legend>
        <RecordField id={fid("name")} label="Full name *">
          <input {...FIELDS.registerDriver.name} id={fid("name")} className={recordInputCls} autoComplete="name" placeholder="Your full name" value={value.name} onChange={(e) => set({ name: e.target.value })} />
        </RecordField>
        <RecordField id={fid("surname")} label="Surname">
          <input {...FIELDS.registerDriver.surname} id={fid("surname")} className={recordInputCls} placeholder="Surname" value={value.surname} onChange={(e) => set({ surname: e.target.value })} />
        </RecordField>
        <div className="grid grid-cols-2 gap-3">
          <RecordField id={fid("gender")} label="Gender">
            <select id={fid("gender")} className={recordInputCls} value={value.gender} onChange={(e) => set({ gender: e.target.value })}>
              <option value="">Select gender</option>
              <option value="Male">Male</option>
              <option value="Female">Female</option>
              <option value="Other">Other</option>
            </select>
          </RecordField>
          <RecordField id={fid("dob")} label="Date of birth">
            <input id={fid("dob")} type="date" className={recordInputCls} value={value.dateOfBirth} onChange={(e) => set({ dateOfBirth: e.target.value })} />
          </RecordField>
        </div>
        <RecordField id={fid("email")} label="Email">
          <input {...FIELDS.registerDriver.email} id={fid("email")} type="email" className={recordInputCls} autoComplete="email" placeholder="you@example.com" value={value.email} onChange={(e) => set({ email: e.target.value })} />
        </RecordField>
        <RecordField id={fid("phone")} label="Phone number *">
          <input {...FIELDS.registerDriver.phone} id={fid("phone")} type="tel" className={recordInputCls} autoComplete="tel" placeholder="e.g. 9123 4567" value={value.phone} onChange={(e) => set({ phone: e.target.value })} />
        </RecordField>
        <RecordField id={fid("address")} label="Home address">
          <input {...FIELDS.registerDriver.homeAddress} id={fid("address")} className={recordInputCls} autoComplete="street-address" placeholder="Block, street, unit" value={value.homeAddress} onChange={(e) => set({ homeAddress: e.target.value })} />
        </RecordField>
        <RecordField id={fid("postal")} label="Postal code">
          <input {...FIELDS.registerDriver.postalCode} id={fid("postal")} inputMode="numeric" className={recordInputCls} autoComplete="postal-code" placeholder="e.g. 640852" value={value.postalCode} onChange={(e) => set({ postalCode: e.target.value })} />
        </RecordField>
        <RecordField id={fid("nric")} label="NRIC / ID number">
          <input {...FIELDS.registerDriver.nric} id={fid("nric")} className={recordInputCls} placeholder="NRIC / FIN / ID number — type new number to replace" value={value.nric} onChange={(e) => set({ nric: e.target.value })} />
        </RecordField>
      </fieldset>

      <fieldset className="space-y-3" disabled={lockProfile}>
        <legend className="font-display text-base font-extrabold text-[var(--text)]">Referral</legend>
        {!hideOwnReferral && (
          <RecordField id={fid("referral")} label="My Referral Code">
            <input {...FIELDS.registerDriver.referralCode} id={fid("referral")} className={recordInputCls} placeholder="Your referral code" value={value.referralCode} onChange={(e) => set({ referralCode: e.target.value })} />
          </RecordField>
        )}
        <RecordField id={fid("referredby")} label="Referred By">
          <input {...FIELDS.registerDriver.referredBy} id={fid("referredby")} className={recordInputCls} placeholder="Referral code of the driver who referred you" value={value.referredBy} onChange={(e) => set({ referredBy: e.target.value })} />
        </RecordField>
      </fieldset>

      <fieldset className="space-y-3" disabled={lockProfile}>
        <legend className="font-display text-base font-extrabold text-[var(--text)]">Mode of Transport</legend>
        <RecordField id={fid("vehicle")} label={optionalVehiclePlate ? "Vehicle type" : "Vehicle type *"}>
          <select id={fid("vehicle")} className={recordInputCls} value={value.vehicle} onChange={(e) => set({ vehicle: e.target.value })}>
            <option value="">{optionalVehiclePlate ? "Not recorded yet" : "Choose your vehicle type"}</option>
            {VEHICLES.map((v) => (
              <option key={v.key} value={v.name}>
                {v.name}
              </option>
            ))}
          </select>
        </RecordField>
        <RecordField id={fid("plate")} label={optionalVehiclePlate ? "Vehicle plate number" : "Vehicle plate number *"}>
          <input {...FIELDS.registerDriver.plate} id={fid("plate")} className={recordInputCls} placeholder="e.g. GBE 1234 A" value={value.plate} onChange={(e) => set({ plate: e.target.value })} />
        </RecordField>
        <RecordField id={fid("licence")} label="Qualified Driving Licences">
          <input {...FIELDS.registerDriver.licenceClasses} id={fid("licence")} className={recordInputCls} placeholder="e.g. 3A" value={value.licenceClasses} onChange={(e) => set({ licenceClasses: e.target.value })} />
        </RecordField>
        <div>
          <span className="text-xs font-semibold tracking-wide text-[var(--dim)] uppercase">Job Type</span>
          <div className="mt-1 grid grid-cols-2 gap-2" role="group" aria-label="Job Type">
            {(["Part Time", "Full Time"] as const).map((jt) => (
              <button
                key={jt}
                type="button"
                aria-pressed={value.jobType === jt}
                onClick={() => set({ jobType: value.jobType === jt ? "" : jt })}
                className={`rounded-[var(--radius)] border px-3 py-2.5 font-display text-sm font-bold ${
                  value.jobType === jt
                    ? "border-[var(--accent)] bg-[var(--surface-alt)] text-[var(--accent-dark)]"
                    : "border-[var(--border)] bg-[var(--surface)] text-[var(--dim)]"
                }`}
              >
                {jt}
              </button>
            ))}
          </div>
        </div>
      </fieldset>

      {!hideBank && (
      <fieldset className="space-y-3">
        <legend className="font-display text-base font-extrabold text-[var(--text)]">Bank details</legend>
        <RecordField id={fid("bank")} label="Bank name">
          <select id={fid("bank")} className={recordInputCls} value={value.bankName} onChange={(e) => set({ bankName: e.target.value })}>
            <option value="">Select your bank</option>
            {value.bankName !== "" && !(SG_BANKS as readonly string[]).includes(value.bankName) && (
              <option value={value.bankName}>{value.bankName}</option>
            )}
            {SG_BANKS.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </RecordField>
        <RecordField id={fid("bankacct")} label={bankAccountReplaceOnly ? "Bank account number (type new number to replace)" : "Bank account number"}>
          <input {...FIELDS.registerDriver.bankAccount} id={fid("bankacct")} inputMode="numeric" className={recordInputCls} placeholder={bankAccountReplaceOnly ? "Leave blank to keep current account" : "Your bank account number"} value={value.bankAccount} onChange={(e) => set({ bankAccount: e.target.value })} />
        </RecordField>
      </fieldset>
      )}
    </div>
  );
}

function DriverAuth({
  onSignedIn,
  initialNotice,
}: {
  onSignedIn: (session: { driver: DriverAccount; token: string }) => void;
  // Shown above the login form when the app itself has something to
  // explain — e.g. a stale saved login was dropped by the session
  // check in App, so the driver knows why they were signed out.
  initialNotice?: string;
}) {
  const [view, setView] = useState<"login" | "signup" | "forgot">("login");
  const [notice, setNotice] = useState(initialNotice ?? "");

  // Login — the driver can log in with their phone number or their
  // email address, plus their password.
  const [loginId, setLoginId] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [loginError, setLoginError] = useState("");
  const login = useMutation({
    mutationFn: async () => await api.loginDriver({ loginId, password: loginPassword }),
    onSuccess: (res) => onSignedIn({ driver: res.driver, token: res.sessionToken }),
    onError: (e) => setLoginError(e instanceof Error ? e.message : "Could not log in. Please try again."),
  });
  function submitLogin() {
    if (!loginId.trim()) {
      setLoginError("Enter your phone number or email address.");
      return;
    }
    if (!loginPassword) {
      setLoginError("Enter your password.");
      return;
    }
    setLoginError("");
    login.mutate();
  }

  // Sign up (manual) — the full driver record, all starting empty.
  const [record, setRecord] = useState<DriverRecordDraft>(EMPTY_DRIVER_RECORD);
  const [signupPassword, setSignupPassword] = useState("");
  // Optional: the code of the subagent this driver signs up under.
  const [signupSubagentCode, setSignupSubagentCode] = useState("");
  const [signupError, setSignupError] = useState("");
  const [singpassNotice, setSingpassNotice] = useState(false);
  const register = useMutation({
    mutationFn: async () =>
      await api.registerDriver({ ...record, password: signupPassword, subagentCode: signupSubagentCode }),
    onSuccess: (res) => onSignedIn({ driver: res.driver, token: res.sessionToken }),
    onError: (e) => setSignupError(e instanceof Error ? e.message : "Could not sign up. Please try again."),
  });
  function submitSignup() {
    if (!record.name.trim()) {
      setSignupError("Enter your full name.");
      return;
    }
    if (!record.phone.trim()) {
      setSignupError("Enter your phone number — you'll log in with it.");
      return;
    }
    if (!record.vehicle) {
      setSignupError("Choose your mode of transport (vehicle type).");
      return;
    }
    if (!record.plate.trim()) {
      setSignupError("Enter your vehicle plate number.");
      return;
    }
    if (signupPassword.length < 6) {
      setSignupError("Use a password of at least 6 characters.");
      return;
    }
    setSignupError("");
    register.mutate();
  }

  // Password reset — email a single-use reset link (2026-12-23).
  const [resetPhone, setResetPhone] = useState("");
  const [resetError, setResetError] = useState("");
  const reset = useMutation({
    mutationFn: async () =>
      await api.requestPasswordReset({ role: "driver", loginId: resetPhone }),
    onSuccess: () => {
      setResetError("");
      setLoginId(resetPhone);
      setNotice("If an account matches, we have emailed a password reset link. Please check your email (including spam). The link expires in 30 minutes.");
      setView("login");
    },
    onError: (e) => setResetError(e instanceof Error ? e.message : "Could not reset your password. Please try again."),
  });
  function submitReset() {
    if (!resetPhone.trim()) {
      setResetError("Enter the phone number or email on your driver account.");
      return;
    }
    setResetError("");
    reset.mutate();
  }

  const errorCls =
    "rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300";

  return (
    <div className="mx-auto max-w-md space-y-5 pt-4 pb-24">
      {view === "login" && (
        <section aria-label="Driver login" className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
          <h1 className="font-display text-2xl font-extrabold text-[var(--text)]">Driver login</h1>
          <p className="mt-1 text-sm text-[var(--dim)]">
            Log in with the phone number or email address and password on your driver account to open the Driver side.
          </p>
          {notice && (
            <p className="mt-3 rounded-[var(--radius)] bg-emerald-50 px-3 py-2.5 text-sm font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
              {notice}
            </p>
          )}
          <div className="mt-4 space-y-3">
            <RecordField id="login-id" label="Phone number or email">
              <input {...FIELDS.loginDriver.loginId} id="login-id" className={recordInputCls} autoComplete="username" placeholder="Your phone number or email" value={loginId} onChange={(e) => setLoginId(e.target.value)} />
            </RecordField>
            <RecordField id="login-password" label="Password">
              <input {...FIELDS.loginDriver.password} id="login-password" type="password" className={recordInputCls} autoComplete="current-password" placeholder="Your password" value={loginPassword} onChange={(e) => setLoginPassword(e.target.value)} />
            </RecordField>
          </div>
          {loginError && (
            <p role="alert" className={`mt-3 ${errorCls}`}>{loginError}</p>
          )}
          <button
            type="button"
            onClick={submitLogin}
            disabled={login.isPending}
            className="mt-4 w-full rounded-full bg-[var(--accent)] py-3 font-display text-base font-extrabold text-white disabled:opacity-60"
          >
            {login.isPending ? "Logging in…" : "Log in"}
          </button>
          <button
            type="button"
            onClick={() => {
              // Password reset works by registered phone number, so
              // only carry the login box over when it holds a phone
              // number, not an email address.
              setResetPhone(loginId.includes("@") ? "" : loginId);
              setResetError("");
              setView("forgot");
            }}
            className="mt-2 w-full py-2 text-sm font-semibold text-[var(--accent-dark)]"
          >
            Forgot password?
          </button>
          <div className="mt-3 border-t border-[var(--border)] pt-4">
            <p className="text-sm text-[var(--dim)]">New driver? Create your driver account first.</p>
            <button
              type="button"
              onClick={() => {
                setSignupError("");
                setView("signup");
              }}
              className="mt-2 w-full rounded-full border border-[var(--accent)] py-3 font-display text-base font-extrabold text-[var(--accent-dark)]"
            >
              Sign up new driver
            </button>
          </div>
        </section>
      )}

      {view === "signup" && (
        <section aria-label="Sign up new driver" className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
          <button
            type="button"
            onClick={() => setView("login")}
            className="text-sm font-semibold text-[var(--accent-dark)]"
          >
            ← Back to login
          </button>
          <h1 className="mt-2 font-display text-2xl font-extrabold text-[var(--text)]">Sign up new driver</h1>
          <p className="mt-1 text-sm text-[var(--dim)]">
            Fill in your driver record below — it&rsquo;s saved to your account and shows on your Profile page.
          </p>

          <button
            type="button"
            onClick={() => setSingpassNotice(true)}
            aria-expanded={singpassNotice}
            className="mt-4 w-full rounded-full border-2 border-red-600 py-3 font-display text-base font-extrabold text-red-700 dark:text-red-400"
          >
            Sign up with SingPass
          </button>
          {singpassNotice && (
            <div className="mt-3 rounded-[var(--radius)] bg-amber-50 px-3 py-2.5 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200">
              <p className="font-semibold">SingPass sign-up isn&rsquo;t connected in this prototype.</p>
              <p className="mt-1">
                Real SingPass sign-up needs an official SingPass integration — a registered
                SingPass app with approval from SingPass — which this prototype doesn&rsquo;t
                have, so there&rsquo;s no real SingPass login here. Use the manual sign-up form
                below instead: it creates the same driver account, and you&rsquo;ll log in with
                your phone number and password.
              </p>
            </div>
          )}

          <div className="mt-5">
            <DriverRecordFormFields idPrefix="signup" value={record} onChange={setRecord} hideOwnReferral />
          </div>
          <div className="mt-5 space-y-3 border-t border-[var(--border)] pt-4">
            <RecordField id="signup-subagent-code" label="Subagent code (if you have one)">
              <input {...FIELDS.registerDriver.subagentCode} id="signup-subagent-code" className={recordInputCls} autoComplete="off" placeholder="e.g. SUB-7K3QX9 — leave blank if none" value={signupSubagentCode} onChange={(e) => setSignupSubagentCode(e.target.value)} />
            </RecordField>
            <p className="text-xs text-[var(--dim)]">
              Signing up under a subagent? Enter their code and you&rsquo;ll be one of their
              drivers. Leave it blank to sign up on your own.
            </p>
            <RecordField id="signup-password" label="Password *">
              <input {...FIELDS.registerDriver.password} id="signup-password" type="password" className={recordInputCls} autoComplete="new-password" placeholder="At least 6 characters" value={signupPassword} onChange={(e) => setSignupPassword(e.target.value)} />
            </RecordField>
          </div>
          {signupError && (
            <p role="alert" className={`mt-3 ${errorCls}`}>{signupError}</p>
          )}
          <button
            type="button"
            onClick={submitSignup}
            disabled={register.isPending}
            className="mt-4 w-full rounded-full bg-[var(--accent)] py-3 font-display text-base font-extrabold text-white disabled:opacity-60"
          >
            {register.isPending ? "Saving…" : "Save"}
          </button>
          <p className="mt-2 text-center text-xs text-[var(--dim)]">
            Saving creates your account and logs you in.
          </p>
        </section>
      )}

      {view === "forgot" && (
        <section aria-label="Reset your password" className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
          <button
            type="button"
            onClick={() => setView("login")}
            className="text-sm font-semibold text-[var(--accent-dark)]"
          >
            ← Back to login
          </button>
          <h1 className="mt-2 font-display text-2xl font-extrabold text-[var(--text)]">Reset your password</h1>
          <p className="mt-1 text-sm text-[var(--dim)]">
            Enter the phone number or email address on your driver account. We will email a reset
            link to the email address on your account.
          </p>
          <div className="mt-4 space-y-3">
            <RecordField id="reset-phone" label="Registered phone number or email">
              <input id="reset-phone" type="tel" className={recordInputCls} autoComplete="tel" placeholder="Your registered phone number or email" value={resetPhone} onChange={(e) => setResetPhone(e.target.value)} />
            </RecordField>
          </div>
          {resetError && (
            <p role="alert" className={`mt-3 ${errorCls}`}>{resetError}</p>
          )}
          <button
            type="button"
            onClick={submitReset}
            disabled={reset.isPending}
            className="mt-4 w-full rounded-full bg-[var(--accent)] py-3 font-display text-base font-extrabold text-white disabled:opacity-60"
          >
            {reset.isPending ? "Sending…" : "Email me a reset link"}
          </button>
          <p className="mt-3 text-sm text-[var(--dim)]">
            No account yet?{" "}
            <button
              type="button"
              onClick={() => setView("signup")}
              className="font-semibold text-[var(--accent-dark)]"
            >
              Sign up as a new driver
            </button>
          </p>
        </section>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// My Job Types (Driver side)
// ---------------------------------------------------------------------------

// The ON/OFF switch from the reference My Job Types screen: an orange
// pill with the knob on the right and "ON" showing when on, a grey pill
// with the knob on the left and "OFF" when off. A locked type's switch
// is disabled — the driver cannot turn it on.
function JobTypeSwitch({
  on,
  disabled,
  label,
  onToggle,
}: {
  on: boolean;
  disabled?: boolean;
  label: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={onToggle}
      className={`relative h-10 w-[76px] shrink-0 rounded-full transition-colors ${
        on ? "bg-[var(--accent)]" : "bg-neutral-300 dark:bg-neutral-600"
      } ${disabled ? "cursor-not-allowed opacity-50" : ""}`}
    >
      <span
        aria-hidden="true"
        className={`absolute top-1 flex h-8 w-8 items-center justify-center rounded-full bg-white text-[10px] font-extrabold text-neutral-700 shadow ${
          on ? "right-1" : "left-1"
        }`}
      >
        {on ? "ON" : "OFF"}
      </span>
    </button>
  );
}

// The My Job Types page, like the reference screen: a master "Any / All
// Jobs" switch over one ON/OFF switch per vehicle type in the app.
// Every change saves straight to the driver's account, and Dispatch
// (the Pickup tab) only ever shows jobs whose type is ON. A type the
// admin (or the driver's subagent) hasn't unlocked for this driver is
// locked: it stays OFF and its switch can't be used — the row says who
// can unlock it.
function DriverJobTypesPage({
  account,
  onAccountChange,
  onJobTypesSaved,
  onBackToDispatch,
  onBackToProfile,
}: {
  account: DriverAccount;
  onAccountChange: (driver: DriverAccount) => void;
  // Called on every successful save, so the Driver side can stamp the
  // save time and refuse to merge any account refresh whose request
  // started before it (its lists may predate the save).
  onJobTypesSaved: () => void;
  onBackToDispatch: () => void;
  onBackToProfile: () => void;
}) {
  const queryClient = useQueryClient();
  const unlocked = account.jobTypesUnlocked ?? [];
  const [enabled, setEnabled] = useState<string[]>(account.jobTypesEnabled ?? []);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  // The ON list from this page's most recent successful save. Until
  // the account catches up with it, the sync below will not take any
  // other list from the account — a refresh that raced the save can
  // briefly put the pre-save lists back on the account, and following
  // it would flip the switches the driver just set back again.
  const savedListsRef = useRef<string[] | null>(null);
  // If the account is refreshed underneath the page (e.g. an unlock
  // change lands), follow it — but never while a save is in flight,
  // whose own result is about to set the same state.
  const save = useMutation({
    mutationFn: async (next: string[]) =>
      await api.setDriverJobTypes({ driverId: account.id, enabled: next }),
    onSuccess: (res) => {
      savedListsRef.current = res.jobTypesEnabled;
      setEnabled(res.jobTypesEnabled);
      // Refresh the Driver side's account query so it re-reads the
      // just-saved lists; its flip-back guard keeps a fetch that
      // started before this save from being merged, so the save can't
      // be reverted by a pre-save fetch.
      void queryClient.invalidateQueries({ queryKey: ["driver-account", account.id] });
      onJobTypesSaved();
      onAccountChange({
        ...account,
        jobTypesUnlocked: res.jobTypesUnlocked,
        jobTypesEnabled: res.jobTypesEnabled,
      });
      setError("");
      setSaved(true);
    },
    onError: (e) => {
      setSaved(false);
      setEnabled(account.jobTypesEnabled ?? []);
      setError(e instanceof Error ? e.message : "Could not save your job types.");
    },
  });
  useEffect(() => {
    if (save.isPending) return;
    const next = account.jobTypesEnabled ?? [];
    // Until the account has caught up with this page's last save, do
    // not follow it: a refresh that raced the save can briefly carry
    // the pre-save lists, and syncing from them would flip the
    // switches back ON after the driver turned them OFF. Once the
    // account shows the saved lists, the guard clears and later
    // changes (e.g. an admin unlock change) sync as before.
    if (
      savedListsRef.current &&
      JSON.stringify(next) !== JSON.stringify(savedListsRef.current)
    ) {
      return;
    }
    savedListsRef.current = null;
    setEnabled(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account.jobTypesEnabled]);
  const apply = (next: string[]) => {
    setSaved(false);
    setError("");
    setEnabled(next);
    save.mutate(next);
  };
  const toggleType = (key: string, on: boolean) => {
    if (!unlocked.includes(key)) return; // locked types can never turn ON
    apply(
      on
        ? VEHICLES.filter((v) => v.key === key || enabled.includes(v.key)).map((v) => v.key)
        : enabled.filter((k) => k !== key),
    );
  };
  const allOn = unlocked.length > 0 && unlocked.every((k) => enabled.includes(k));
  const toggleMaster = (on: boolean) => apply(on ? [...unlocked] : []);
  const onCount = VEHICLES.filter((v) => enabled.includes(v.key)).length;

  return (
    <div className="pt-2 pb-10">
      <div className="flex items-start justify-between gap-3">
        <h2 className="font-display text-2xl font-extrabold text-[var(--text)]">My Job Types</h2>
        <span className="shrink-0 rounded-full bg-[var(--surface-alt)] px-3 py-1 text-sm font-bold text-[var(--accent-dark)]">
          {onCount} of {VEHICLES.length} ON
        </span>
      </div>
      <p className="mt-1.5 text-base text-[var(--text)]">
        Turn ON the jobs you want to receive. Dispatch shows only ON types.
      </p>

      {/* Master switch, in its highlighted card like the reference. */}
      <div className="mt-4 rounded-2xl border-2 border-[var(--accent)] bg-[var(--surface-alt)] p-3">
        <div className="flex items-center gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
          <span className="min-w-0 flex-1 font-display text-lg font-extrabold text-[var(--text)]">
            Any / All Jobs
          </span>
          <JobTypeSwitch
            on={allOn}
            disabled={save.isPending}
            label="Any / All Jobs master switch"
            onToggle={() => toggleMaster(!allOn)}
          />
        </div>
        <p className="px-1 pt-2.5 text-sm font-medium text-[var(--text)]">
          Master switch — ON turns every type ON, OFF turns every type OFF.
          {unlocked.length < VEHICLES.length &&
            " It can only turn ON the types unlocked for you below."}
        </p>
      </div>

      <div className="mt-4 space-y-3">
        {VEHICLES.map((v) => {
          const isUnlocked = unlocked.includes(v.key);
          const isOn = isUnlocked && enabled.includes(v.key);
          return (
            <div
              key={v.key}
              className={`flex items-center gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3 ${
                isUnlocked ? "" : "opacity-70"
              }`}
            >
              <img
                src={v.img}
                alt=""
                className="h-11 w-14 shrink-0 rounded-lg object-cover"
              />
              <span className="min-w-0 flex-1">
                <span className="block font-display text-lg font-extrabold text-[var(--text)]">
                  {v.name}
                </span>
                {!isUnlocked && (
                  <span className="flex items-center gap-1 text-xs font-medium text-[var(--dim)]">
                    <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                      <rect x="5" y="11" width="14" height="9" rx="2" />
                      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
                    </svg>
                    Locked — your admin or subagent can unlock this type for you
                  </span>
                )}
              </span>
              <JobTypeSwitch
                on={isOn}
                disabled={!isUnlocked || save.isPending}
                label={`${v.name} jobs`}
                onToggle={() => toggleType(v.key, !isOn)}
              />
            </div>
          );
        })}
      </div>

      {error && (
        <p role="alert" className="mt-4 rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300">{error}</p>
      )}
      {saved && !error && (
        <p className="mt-4 text-sm font-medium text-emerald-700 dark:text-emerald-300">
          Saved — Dispatch will only show your ON types.
        </p>
      )}
      {save.isPending && <p className="mt-4 text-sm text-[var(--dim)]">Saving…</p>}

      <p className="mt-5 text-center text-sm text-[var(--dim)]">
        Dispatch only shows incoming jobs for vehicle types that are ON. If a type is OFF, no
        jobs of that type appear.
      </p>

      <div className="mt-5 grid grid-cols-2 gap-3">
        <button
          type="button"
          onClick={onBackToProfile}
          className="rounded-full border border-[var(--border)] bg-[var(--surface)] py-3 font-display text-base font-extrabold text-[var(--text)]"
        >
          Back to Profile
        </button>
        <button
          type="button"
          onClick={onBackToDispatch}
          className="rounded-full bg-neutral-900 py-3 font-display text-base font-extrabold text-white dark:bg-white dark:text-neutral-900"
        >
          Back to Dispatch
        </button>
      </div>
    </div>
  );
}

// The "Assign to subagent" control on the Admin page's Drivers tab:
// pick the subagent this driver belongs to, for drivers who signed up
// without entering a subagent's code. Saving goes through the admin
// session (adminAssignDriverSubagent writes delivery_drivers.subagent_id,
// the same link the sign-up code sets), so the driver then shows in that
// subagent's Drivers list and their completed orders pay the subagent
// 5% of the fare. Choosing "No subagent" — or the Remove assignment
// button — clears the link again.
function AdminDriverSubagentPicker({
  token,
  driverId,
  currentSubagentId,
  subagents,
  onSaved,
}: {
  token: string;
  driverId: number;
  currentSubagentId: number | null;
  subagents: { id: number; name: string; code: string }[];
  onSaved: () => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const savedValue = currentSubagentId != null ? String(currentSubagentId) : "";
  const value = draft ?? savedValue;
  const changed = value !== savedValue;
  const assign = useMutation({
    mutationFn: async (subagentId: number | null) =>
      await api.adminAssignDriverSubagent({ token, driverId, subagentId }),
    onSuccess: () => {
      setDraft(null);
      setError("");
      setSaved(true);
      onSaved();
    },
    onError: (e) => {
      setSaved(false);
      setError(e instanceof Error ? e.message : "Could not save the assignment.");
    },
  });
  return (
    <div className="mt-3 border-t border-[var(--border)] pt-3">
      <p className="text-sm font-semibold text-[var(--text)]">Assign to subagent</p>
      <p className="mt-0.5 text-xs text-[var(--dim)]">
        For drivers who signed up without a subagent&rsquo;s code. Once assigned, the
        driver shows in that subagent&rsquo;s Drivers list and their completed orders
        pay the subagent 5% of the fare.
      </p>
      {subagents.length === 0 ? (
        <p className="mt-2 text-sm text-[var(--dim)]">
          No subagents yet — a subagent appears here once they sign up from the start
          screen&rsquo;s &ldquo;I&rsquo;m a subagent&rdquo; choice.
        </p>
      ) : (
        <>
          <label className="mt-2.5 block">
            <span className="sr-only">Subagent for this driver</span>
            <select
              className={recordInputCls}
              value={value}
              disabled={assign.isPending}
              onChange={(e) => {
                setSaved(false);
                setError("");
                setDraft(e.target.value);
              }}
            >
              <option value="">No subagent</option>
              {subagents.map((s) => (
                <option key={s.id} value={String(s.id)}>
                  {s.name} · {s.code}
                </option>
              ))}
            </select>
          </label>
          {error && (
            <p role="alert" className="mt-2 rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300">{error}</p>
          )}
          {saved && !changed && (
            <p className="mt-2 text-sm font-medium text-emerald-700 dark:text-emerald-300">Assignment saved.</p>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => assign.mutate(value === "" ? null : Number(value))}
              disabled={!changed || assign.isPending}
              className="rounded-full bg-[var(--accent)] px-5 py-2 font-display text-sm font-extrabold text-white disabled:opacity-50"
            >
              {assign.isPending ? "Saving…" : "Save assignment"}
            </button>
            {currentSubagentId != null && (
              <button
                type="button"
                onClick={() => {
                  setDraft(null);
                  assign.mutate(null);
                }}
                disabled={assign.isPending}
                className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-5 py-2 font-display text-sm font-extrabold text-[var(--text)] disabled:opacity-50"
              >
                Remove assignment
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

// The Approve button on the Admin page's Drivers tab "Waiting for
// approval" list: approving goes through the admin session
// (adminApproveDriver sets delivery_drivers.approved = true), after
// which the driver can go on duty and take jobs. Until then the driver
// stays in the waiting list and cannot drive.
function AdminDriverApproveButton({
  token,
  driverId,
  driverName,
  onApproved,
}: {
  token: string;
  driverId: number;
  driverName: string;
  onApproved: () => void;
}) {
  const [error, setError] = useState("");
  const approve = useMutation({
    mutationFn: async () => await api.adminApproveDriver({ token, driverId }),
    onSuccess: () => {
      setError("");
      onApproved();
    },
    onError: (e) => {
      setError(e instanceof Error ? e.message : "Could not approve this driver.");
    },
  });
  return (
    <div className="shrink-0">
      {error && (
        <p role="alert" className="mb-2 rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300">{error}</p>
      )}
      <button
        type="button"
        onClick={() => approve.mutate()}
        disabled={approve.isPending}
        aria-label={`Approve driver ${driverName}`}
        className="rounded-full bg-[var(--accent)] px-5 py-2 font-display text-sm font-extrabold text-white disabled:opacity-50"
      >
        {approve.isPending ? "Approving…" : "Approve"}
      </button>
    </div>
  );
}

// Call / WhatsApp buttons for a driver or customer card, using the
// phone number on file: Call opens the phone dialer (tel:), WhatsApp
// opens a chat with that number (wa.me — a Singapore number saved
// without its country code gets 65 put in front, as WhatsApp needs
// the full international number). Renders nothing when there is no
// phone number on file.
function ContactButtons({ phone, name }: { phone: string; name: string }) {
  const trimmed = phone.trim();
  if (!trimmed) return null;
  const telHref = `tel:${trimmed.replace(/[\s()-]/g, "")}`;
  let digits = trimmed.replace(/\D/g, "");
  if (digits.length === 8) digits = `65${digits}`;
  const displayName = name.trim() || "this contact";
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      <a
        href={telHref}
        aria-label={`Call ${displayName}`}
        className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-1.5 font-display text-sm font-extrabold text-[var(--text)]"
      >
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z" />
        </svg>
        Call
      </a>
      {digits && (
        <a
          href={`https://wa.me/${digits}`}
          target="_blank"
          rel="noreferrer"
          aria-label={`WhatsApp ${displayName}`}
          className="inline-flex items-center gap-1.5 rounded-full border border-emerald-300 bg-[var(--surface)] px-4 py-1.5 font-display text-sm font-extrabold text-emerald-700 dark:border-emerald-800 dark:text-emerald-300"
        >
          <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
          </svg>
          WhatsApp
        </a>
      )}
    </div>
  );
}

// The red "Suspended" pill shown on a suspended driver's card.
function SuspendedPill() {
  return (
    <span className="inline-flex shrink-0 items-center rounded-full bg-red-100 px-2.5 py-1 text-xs font-bold text-red-700 dark:bg-red-950 dark:text-red-300">
      Suspended
    </span>
  );
}

// The suspend / reinstate control on the Admin page's driver cards
// (admin-only — it only renders on the Admin page). Suspending asks
// for a reason, which is saved on the driver's record and in their
// suspension history; a suspended driver instead sees why and since
// when, with a Reinstate button. Both go through the admin session
// (adminSuspendDriver / adminReinstateDriver).
function AdminDriverSuspensionControls({
  token,
  driver,
  onChanged,
}: {
  token: string;
  driver: AdminDriver;
  onChanged: () => void;
}) {
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState("");
  const [error, setError] = useState("");
  const suspend = useMutation({
    mutationFn: async () =>
      await api.adminSuspendDriver({ token, driverId: driver.id, reason: reason.trim() }),
    onSuccess: () => {
      setReason("");
      setReasonError("");
      setError("");
      onChanged();
    },
    onError: (e) =>
      setError(e instanceof Error ? e.message : "Could not suspend this driver."),
  });
  const reinstate = useMutation({
    mutationFn: async () => await api.adminReinstateDriver({ token, driverId: driver.id }),
    onSuccess: () => {
      setError("");
      onChanged();
    },
    onError: (e) =>
      setError(e instanceof Error ? e.message : "Could not reinstate this driver."),
  });
  const busy = suspend.isPending || reinstate.isPending;
  return (
    <div className="mt-3 border-t border-[var(--border)] pt-3">
      <p className="text-sm font-semibold text-[var(--text)]">Suspension</p>
      {error && (
        <p role="alert" className="mt-2 rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300">{error}</p>
      )}
      {driver.suspended ? (
        <div className="mt-2">
          <p className="text-sm text-[var(--text)]">
            This driver is suspended
            {driver.suspendedAt ? ` since ${fmtAdminDate(driver.suspendedAt)}` : ""}.
          </p>
          {driver.suspendedReason && (
            <p className="mt-0.5 text-sm text-[var(--dim)]">Reason: {driver.suspendedReason}</p>
          )}
          <button
            type="button"
            onClick={() => reinstate.mutate()}
            disabled={busy}
            aria-label={`Reinstate driver ${driver.name}`}
            className="mt-2.5 rounded-full bg-[var(--green)] px-5 py-2 font-display text-sm font-extrabold text-white disabled:opacity-50"
          >
            {reinstate.isPending ? "Reinstating…" : "Reinstate driver"}
          </button>
        </div>
      ) : (
        <div className="mt-2">
          <label className="block">
            <span className="sr-only">Reason for suspending {driver.name}</span>
            <input
              {...FIELDS.adminSuspendDriver.reason}
              type="text"
              value={reason}
              disabled={busy}
              onChange={(e) => {
                setReason(e.target.value);
                setReasonError("");
              }}
              placeholder="Reason for suspending"
              className={recordInputCls}
            />
          </label>
          {reasonError && (
            <p role="alert" className="mt-1.5 text-sm font-medium text-red-700 dark:text-red-300">{reasonError}</p>
          )}
          <button
            type="button"
            onClick={() => {
              if (!reason.trim()) {
                setReasonError("Write the reason for the suspension first.");
                return;
              }
              suspend.mutate();
            }}
            disabled={busy}
            aria-label={`Suspend driver ${driver.name}`}
            className="mt-2.5 rounded-full bg-red-600 px-5 py-2 font-display text-sm font-extrabold text-white disabled:opacity-50"
          >
            {suspend.isPending ? "Suspending…" : "Suspend driver"}
          </button>
        </div>
      )}
    </div>
  );
}

// One driver's suspension timeline on the Admin page's Drivers tab:
// every suspend / reinstate event for this driver, newest first, with
// its date and the reason — a reinstatement keeps the reason of the
// suspension it lifted, so the timeline always shows why the driver
// had been suspended.
function AdminDriverSuspensionHistory({
  entries,
}: {
  entries: AdminOverview["suspensionHistory"];
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-3 border-t border-[var(--border)] pt-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-semibold text-[var(--text)]">Suspension history</p>
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          className="rounded-full border border-[var(--border)] px-4 py-1.5 font-display text-sm font-extrabold text-[var(--text)]"
        >
          {open ? "Hide" : entries.length > 0 ? `Show ${entries.length}` : "Show"}
        </button>
      </div>
      <p className="mt-0.5 text-xs text-[var(--dim)]">
        Every time this driver was suspended or reinstated, with the date and the reason.
      </p>
      {open &&
        (entries.length === 0 ? (
          <p className="mt-2 text-sm text-[var(--dim)]">
            This driver has never been suspended.
          </p>
        ) : (
          <ul className="mt-2.5 space-y-2.5">
            {entries.map((h) => (
              <li
                key={h.id}
                className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-alt)] px-3 py-2.5"
              >
                <p className="text-xs font-semibold text-[var(--dim)]">{fmtAdminDate(h.createdAt)}</p>
                {h.action === "suspended" ? (
                  <p className="mt-1 text-sm text-[var(--text)]">
                    <span className="font-semibold text-red-700 dark:text-red-300">Suspended</span>
                    {h.reason ? ` — ${h.reason}` : ""}
                  </p>
                ) : (
                  <p className="mt-1 text-sm text-[var(--text)]">
                    <span className="font-semibold text-emerald-700 dark:text-emerald-300">Reinstated</span>
                    {h.reason ? ` — had been suspended for: ${h.reason}` : ""}
                  </p>
                )}
              </li>
            ))}
          </ul>
        ))}
    </div>
  );
}

// The accounts search + filter pills on the Drivers and Customers
// tabs (Admin and Subagent pages): a search box over the tab's
// accounts, with the filter pills under it. Purely a view filter —
// the lists it narrows are the ones the server already sent.
function AccountsFilterBar({
  searchLabel,
  searchPlaceholder,
  searchValue,
  onSearchChange,
  pills,
  activePill,
  onPillChange,
}: {
  searchLabel: string;
  searchPlaceholder: string;
  searchValue: string;
  onSearchChange: (value: string) => void;
  pills: { key: string; label: string }[];
  activePill: string;
  onPillChange: (key: string) => void;
}) {
  return (
    <div className="mt-4">
      <label className="block">
        <span className="sr-only">{searchLabel}</span>
        <input
          type="search"
          value={searchValue}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder={searchPlaceholder}
          className={recordInputCls}
        />
      </label>
      <div className="mt-2.5 flex flex-wrap gap-2" role="group" aria-label="Filter accounts">
        {pills.map((p) => (
          <button
            key={p.key}
            type="button"
            aria-pressed={activePill === p.key}
            onClick={() => onPillChange(p.key)}
            className={`rounded-full px-4 py-1.5 font-display text-sm font-extrabold ${
              activePill === p.key
                ? "bg-[var(--accent)] text-white"
                : "border border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
            }`}
          >
            {p.label}
          </button>
        ))}
      </div>
    </div>
  );
}

// The full driver detail on the Admin page's Drivers tab, opened from
// both the "Waiting for approval" list — so staff see everything from
// the driver's sign-up record before they approve — and the All
// drivers list. Every sign-up field is shown in full except the bank
// account number, which stays masked to its last 4 digits, exactly as
// it appears on the payout cards.
function AdminDriverFullDetails({ driver }: { driver: AdminDriver }) {
  const [open, setOpen] = useState(false);
  const rows: { label: string; value: string }[] = [
    { label: "Full name", value: driver.name },
    { label: "Surname", value: driver.surname },
    { label: "Gender", value: driver.gender },
    { label: "Date of birth", value: driver.dateOfBirth },
    {
      label: "CPF",
      value: `${cpfCohortLabel(driver.cpfCohort || "unknown")}${driver.cpfOptInAt ? ` · opted in ${fmtAdminDate(driver.cpfOptInAt)}` : ""}`,
    },
    { label: "Email", value: driver.email },
    { label: "Phone", value: driver.phone },
    { label: "Home address", value: driver.homeAddress },
    { label: "Postal code", value: driver.postalCode },
    { label: "NRIC / ID", value: maskNric(driver.nric) },
    { label: "Referred by", value: driver.referredBy },
    { label: "Mode of transport", value: vehicleNameFor(driver.vehicle) },
    { label: "Plate number", value: driver.plate },
    { label: "Driving licences", value: driver.licenceClasses },
    { label: "Job type", value: driver.jobType },
    { label: "Bank", value: driver.bankName },
    { label: "Bank account", value: driver.bankAccountMasked },
    { label: "Referral code", value: driver.referralCode },
    {
      label: "Subagent",
      value: driver.subagentName ? `${driver.subagentName} · ${driver.subagentCode}` : "",
    },
    {
      label: "Job types unlocked",
      value: driver.jobTypesUnlocked.map((k) => vehicleNameFor(k)).join(", "),
    },
    {
      label: "Job types on",
      value: driver.jobTypesEnabled.map((k) => vehicleNameFor(k)).join(", "),
    },
    { label: "On duty", value: driver.onDuty ? "On duty" : "Offline" },
    { label: "Approval", value: driver.approved ? "Approved" : "Waiting for approval" },
    {
      label: "Suspension",
      value: driver.suspended
        ? `Suspended${driver.suspendedAt ? ` since ${fmtAdminDate(driver.suspendedAt)}` : ""}${driver.suspendedReason ? ` — ${driver.suspendedReason}` : ""}`
        : "Not suspended",
    },
  ];
  return (
    <div className="mt-3 border-t border-[var(--border)] pt-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-semibold text-[var(--text)]">Full details</p>
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          aria-label={`${open ? "Hide" : "View"} full details for ${driver.name}`}
          className="shrink-0 rounded-full border border-[var(--border)] px-4 py-1.5 font-display text-sm font-extrabold text-[var(--text)]"
        >
          {open ? "Close" : "View full details"}
        </button>
      </div>
      {open && (
        <dl className="mt-3 space-y-2">
          {rows.map((r) => (
            <div key={r.label} className="flex gap-3 text-sm">
              <dt className="w-36 shrink-0 font-semibold text-[var(--dim)]">{r.label}</dt>
              <dd className="min-w-0 flex-1 break-words text-[var(--text)]">{r.value || "—"}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}


// GoRide-style driver card for the Admin Drivers tab: status, contact,
// vehicle, document/record status, and Approve / Reject / Suspend /
// Delete / View details actions. NRIC is only ever shown masked.
function driverStatus(d: AdminDriver): "pending" | "approved" | "rejected" | "suspended" {
  if (d.suspended) return "suspended";
  if (d.rejected) return "rejected";
  if (d.approved) return "approved";
  return "pending";
}
function maskNric(nric: string): string {
  const t = (nric || "").trim();
  if (!t) return "Not recorded";
  // The overview already sends the masked form (••••1234).
  return `Recorded ····${t.slice(-4)}`;
}

// Admin document upload payload: same handling as the Driver app —
// images downscaled to JPEG (max 1600px), PDFs sent as-is, 8 MB cap.
// The server sniffs the real type from the bytes either way.
async function fileToAdminDocumentPayload(file: File): Promise<string> {
  const MAX_BYTES = 8 * 1024 * 1024;
  if (file.type === "application/pdf" || /\.pdf$/i.test(file.name || "")) {
    if (file.size > MAX_BYTES) throw new Error("That PDF is too large (max 8 MB).");
    return (await fileToBase64(file)).dataBase64;
  }
  if (!/^image\//.test(file.type)) {
    throw new Error("Please choose a photo (JPG/PNG) or a PDF.");
  }
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) throw new Error("That photo format is not supported — please retake it.");
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.82);
}

// Admin-only document viewer: fetches short-lived signed URLs (and the
// full NRIC) only when the admin deliberately taps View documents.
// Missing documents are shown honestly as Missing. Each box also has
// an Upload / Replace button so the admin can add a document the
// driver sent another way, into the same private storage.
function AdminDriverDocuments({ token, driver, onChanged }: { token: string; driver: AdminDriver; onChanged?: () => void }) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busyType, setBusyType] = useState("");
  const [data, setData] = useState<any>(null);
  const statuses = data?.documents ?? driver.documents ?? [];
  const uploadedCount = statuses.filter((x: any) => x.uploaded).length;
  const missing = statuses.filter((x: any) => !x.uploaded).map((x: any) => x.label);
  async function toggle() {
    if (open) { setOpen(false); return; }
    setOpen(true);
    if (data) return;
    setLoading(true);
    setError("");
    try {
      setData(await api.adminDriverDocuments({ token, driverId: driver.id }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the documents.");
    } finally {
      setLoading(false);
    }
  }
  async function upload(doc: any, file: File) {
    setError("");
    setNotice("");
    setBusyType(doc.type);
    try {
      const dataBase64 = await fileToAdminDocumentPayload(file);
      setData(await api.adminUploadDriverDocument({ token, driverId: driver.id, docType: doc.type, dataBase64 }));
      setNotice(`${doc.label} uploaded.`);
      onChanged?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not upload that document.");
    } finally {
      setBusyType("");
    }
  }
  return (
    <div className="mt-3 border-t border-[var(--border)] pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold text-[var(--text)]">
          Documents {uploadedCount}/{statuses.length || 8} uploaded
          {missing.length > 0 && (
            <span className="font-normal text-[var(--dim)]"> · Missing: {missing.join(", ")}</span>
          )}
        </p>
        <button
          type="button"
          onClick={() => void toggle()}
          aria-expanded={open}
          aria-label={`${open ? "Hide" : "View"} documents for ${driver.name}`}
          className="shrink-0 rounded-full bg-neutral-800 px-4 py-1.5 font-display text-sm font-extrabold text-white dark:bg-neutral-700"
        >
          {open ? "Hide documents" : "View documents"}
        </button>
      </div>
      {open && (
        <div className="mt-3">
          {loading && <p className="text-sm text-[var(--dim)]">Loading documents…</p>}
          {error && (
            <p role="alert" className="rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300">{error}</p>
          )}
          {notice && (
            <p role="status" className="rounded-[var(--radius)] bg-green-50 px-3 py-2.5 text-sm font-medium text-green-700 dark:bg-green-950 dark:text-green-300">{notice}</p>
          )}
          {data?.setupRequired && (
            <p className="rounded-[var(--radius)] bg-amber-50 px-3 py-2.5 text-sm font-medium text-amber-800 dark:bg-amber-950 dark:text-amber-200">
              Document storage is not set up yet — run supabase-schema-delivery-driver-documents.sql once in Supabase, then drivers can upload from sign-up / Profile.
            </p>
          )}
          {data && (
            <>
              <p className="text-sm text-[var(--text)]">
                NRIC / ID (full, admin only): <span className="font-semibold">{data.nricFull || "Not recorded"}</span>
              </p>
              <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
                {data.documents.map((doc: any) => (
                  <div key={doc.type} className="rounded-xl border border-[var(--border)] p-2">
                    <p className="text-xs font-semibold text-[var(--text)]">{doc.label}</p>
                    {doc.uploaded && doc.url ? (
                      doc.mimeType === "application/pdf" ? (
                        <a href={doc.url} target="_blank" rel="noreferrer" className="mt-2 flex h-28 items-center justify-center rounded-lg bg-neutral-100 text-sm font-bold text-[var(--accent)] dark:bg-neutral-800">
                          Open PDF
                        </a>
                      ) : (
                        <a href={doc.url} target="_blank" rel="noreferrer">
                          <img src={doc.url} alt={`${doc.label} for ${driver.name}`} className="mt-2 h-28 w-full rounded-lg object-cover" loading="lazy" />
                        </a>
                      )
                    ) : (
                      <div className="mt-2 flex h-28 items-center justify-center rounded-lg bg-neutral-100 text-sm font-semibold text-[var(--dim)] dark:bg-neutral-800">
                        Missing
                      </div>
                    )}
                    <p className="mt-1.5 text-xs text-[var(--dim)]">
                      {doc.uploaded
                        ? `Uploaded${doc.uploadedAt ? ` ${fmtAdminDate(doc.uploadedAt)}` : ""} · tap to enlarge`
                        : "Not uploaded yet"}
                    </p>
                    <label
                      className={`mt-2 flex cursor-pointer items-center justify-center rounded-full px-3 py-1.5 text-center font-display text-sm font-extrabold ${
                        busyType === doc.type
                          ? "bg-neutral-300 text-neutral-600"
                          : "bg-neutral-800 text-white dark:bg-neutral-700"
                      }`}
                    >
                      {busyType === doc.type ? "Uploading…" : doc.uploaded ? "Replace" : "Upload"}
                      <input
                        type="file"
                        accept="image/*,.pdf,application/pdf"
                        className="hidden"
                        disabled={busyType !== ""}
                        aria-label={`${doc.uploaded ? "Replace" : "Upload"} ${doc.label} for ${driver.name}`}
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          e.target.value = "";
                          if (file) void upload(doc, file);
                        }}
                      />
                    </label>
                  </div>
                ))}
              </div>
              <p className="mt-2 text-xs text-[var(--dim)]">Links expire in 10 minutes. Close and reopen to refresh them.</p>
            </>
          )}
        </div>
      )}
    </div>
  );
}

// Admin CPF editor for one driver: date of birth + CPF opt-in
// (adminSetDriverCpf), plus this calendar month's CPF figures from
// the overview (gross / NE / worker / operator / cash collected).
// Opt-in is irreversible: ticking it asks for an explicit confirm
// before saving, and once saved the box is locked on. Drivers born
// in/after 1995 are mandatory — the opt-in box does not apply.
function AdminDriverCpfEditor({
  token,
  driver: d,
  onChanged,
}: {
  token: string;
  driver: AdminDriver;
  onChanged: () => void;
}) {
  const [dob, setDob] = useState(d.dateOfBirth || "");
  const [optIn, setOptIn] = useState(d.cpfOptIn === true);
  const [confirmingOptIn, setConfirmingOptIn] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const alreadyOptedIn = d.cpfOptIn === true;
  const mandatory = d.cpfCohort === "mandatory";
  const changed = dob !== (d.dateOfBirth || "") || optIn !== alreadyOptedIn;
  const save = useMutation({
    mutationFn: async () =>
      await api.adminSetDriverCpf({ token, driverId: d.id, dateOfBirth: dob, cpfOptIn: optIn }),
    onSuccess: () => {
      setError("");
      setSaved(true);
      setConfirmingOptIn(false);
      onChanged();
    },
    onError: (e) => {
      setSaved(false);
      setConfirmingOptIn(false);
      setError(e instanceof Error ? e.message : "Could not save the CPF record.");
    },
  });
  const c = d.cpfCurrentMonth;
  const rows: { label: string; value: string }[] = c
    ? [
        { label: "Gross earnings", value: sgd(c.grossCents) },
        ...(c.bonusCents > 0 ? [{ label: "incl. bonus", value: sgd(c.bonusCents) }] : []),
        { label: "FEDA", value: c.fedaPercent !== null && c.fedaPercent !== undefined ? `${c.fedaPercent}%` : "—" },
        { label: "Net Earnings (NE)", value: sgd(c.netEarningsCents) },
        { label: `Worker CPF${c.workerRatePercent != null ? ` · ${c.workerRatePercent}%` : ""}`, value: sgd(c.workerCents) },
        { label: `Operator CPF${c.operatorRatePercent != null ? ` · ${c.operatorRatePercent}%` : ""}`, value: sgd(c.operatorCents) },
        { label: "Total CPF", value: sgd(c.totalCents) },
        { label: "Cash collected", value: sgd(c.cashCollectedCents) },
      ]
    : [];
  return (
    <div className="mt-3 border-t border-[var(--border)] pt-3">
      <p className="text-sm font-semibold text-[var(--text)]">
        CPF · {cpfCohortLabel(d.cpfCohort || "unknown")}
        {alreadyOptedIn && d.cpfOptInAt ? ` · opted in ${fmtAdminDate(d.cpfOptInAt)}` : ""}
      </p>
      {c && (
        <>
          <p className="mt-0.5 text-xs text-[var(--dim)]">
            This month ({c.month}) so far — cash and card jobs both count.
            {d.cpfCohort === "unknown" ? " Record the date of birth to calculate CPF." : ""}
          </p>
          <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
            {rows.map((x) => (
              <div key={x.label}>
                <dt className="text-xs font-semibold text-[var(--dim)]">{x.label}</dt>
                <dd className="text-sm text-[var(--text)]">{x.value}</dd>
              </div>
            ))}
          </dl>
        </>
      )}
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <label className="block">
          <span className="text-xs font-semibold text-[var(--dim)]">Date of birth</span>
          <input
            {...FIELDS.adminSetDriverCpf.dateOfBirth}
            type="date"
            aria-label={`Date of birth for ${d.name}`}
            className={recordInputCls}
            value={dob}
            onChange={(e) => { setDob(e.target.value); setSaved(false); }}
          />
        </label>
        <label className="flex cursor-pointer items-center gap-2 pb-2.5 text-sm text-[var(--text)]">
          <input
            type="checkbox"
            checked={mandatory ? true : optIn}
            disabled={alreadyOptedIn || mandatory}
            aria-label={`CPF opt-in for ${d.name}`}
            className="h-4 w-4 shrink-0 accent-[var(--accent)]"
            onChange={(e) => { setOptIn(e.target.checked); setSaved(false); setConfirmingOptIn(false); }}
          />
          {mandatory
            ? "CPF mandatory (born 1995 or later)"
            : alreadyOptedIn
              ? "Opted in — cannot be undone"
              : "Opt in to CPF (irreversible)"}
        </label>
      </div>
      {error && (
        <p role="alert" className="mt-2 rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300">{error}</p>
      )}
      {saved && !changed && (
        <p className="mt-2 text-sm font-medium text-emerald-700 dark:text-emerald-300">CPF record saved.</p>
      )}
      {confirmingOptIn ? (
        <div className="mt-3 rounded-[var(--radius)] bg-amber-50 px-3 py-2.5 dark:bg-amber-950">
          <p className="text-sm font-semibold text-amber-800 dark:text-amber-200">
            Confirm CPF opt-in for {d.name}? Opt-in is irreversible — it can never be
            switched off again.
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={save.isPending}
              onClick={() => save.mutate()}
              className="rounded-full bg-amber-700 px-5 py-2 font-display text-sm font-extrabold text-white disabled:opacity-50"
            >
              {save.isPending ? "Saving…" : "Yes, opt in and save"}
            </button>
            <button
              type="button"
              disabled={save.isPending}
              onClick={() => setConfirmingOptIn(false)}
              className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-5 py-2 font-display text-sm font-extrabold text-[var(--text)]"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          disabled={!changed || save.isPending}
          onClick={() => {
            if (optIn && !alreadyOptedIn && !mandatory) setConfirmingOptIn(true);
            else save.mutate();
          }}
          className="mt-3 rounded-full bg-[var(--accent)] px-5 py-2 font-display text-sm font-extrabold text-white disabled:opacity-50"
        >
          {save.isPending ? "Saving…" : "Save CPF record"}
        </button>
      )}
    </div>
  );
}

function AdminDriverCard({
  token,
  driver: d,
  subagents,
  profileHistory,
  suspensionHistory,
  onChanged,
}: {
  token: string;
  driver: AdminDriver;
  subagents: { id: number; name: string; code: string }[];
  profileHistory: AdminOverview["profileHistory"];
  suspensionHistory: AdminOverview["suspensionHistory"];
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState("");
  const status = driverStatus(d);
  const act = useMutation({
    mutationFn: async (kind: "approve" | "reject" | "delete") =>
      kind === "approve"
        ? await api.adminApproveDriver({ token, driverId: d.id })
        : kind === "reject"
          ? await api.adminRejectDriver({ token, driverId: d.id })
          : await api.adminDeleteDriver({ token, driverId: d.id }),
    onSuccess: () => { setError(""); setConfirmDelete(false); onChanged(); },
    onError: (e) => setError(e instanceof Error ? e.message : "Could not save that."),
  });
  const docs: { label: string; value: string }[] = [
    { label: "NRIC / ID", value: maskNric(d.nric) },
    { label: "Driving licence", value: d.licenceClasses || "Not recorded" },
    { label: "Vehicle", value: d.plate ? `${vehicleNameFor(d.vehicle)} · ${d.plate}` : "Not recorded" },
    { label: "Home address", value: d.homeAddress ? "Recorded" : "Not recorded" },
    { label: "Bank account", value: d.bankAccountMasked ? `${d.bankName || "Bank"} · ${d.bankAccountMasked}` : "Not recorded" },
    { label: "Job type", value: d.jobType || "Not recorded" },
  ];
  const recorded = docs.filter((x) => x.value !== "Not recorded").length;
  const pill =
    status === "approved" ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
    : status === "pending" ? "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300"
    : "bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300";
  return (
    <li className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="flex flex-wrap items-center gap-2">
        <p className="font-display text-base font-extrabold text-[var(--text)]">{d.name}</p>
        <span className={`rounded-full px-2.5 py-1 text-xs font-bold capitalize ${pill}`}>{status}</span>
        <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${d.onDuty ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300" : "bg-neutral-100 text-neutral-500 dark:bg-neutral-800 dark:text-neutral-300"}`}>
          {d.onDuty ? "Online" : "Offline"}
        </span>
        <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${d.nric ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300" : "bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-300"}`}>
          {d.nric ? "Identity recorded" : "Identity not recorded"}
        </span>
        <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${d.emailVerified !== false ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300" : "bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-300"}`}>
          {d.emailVerified !== false ? "Email verified" : "Email not verified"}
        </span>
        <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${d.cpfCohort === "unknown" || !d.cpfCohort ? "bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-300" : d.cpfCohort === "medisave-only" ? "bg-amber-50 text-amber-700 dark:bg-amber-950 dark:text-amber-300" : "bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300"}`}>
          {d.cpfCohort === "mandatory" ? "CPF mandatory" : d.cpfCohort === "opt-in" ? "CPF opted in" : d.cpfCohort === "medisave-only" ? "CPF MediSave only" : "CPF DOB needed"}
          {d.cpfCurrentMonth ? ` · worker ${sgd(d.cpfCurrentMonth.workerCents)} / operator ${sgd(d.cpfCurrentMonth.operatorCents)} this month` : ""}
        </span>
      </div>
      <p className="mt-1.5 text-sm text-[var(--dim)]">
        {d.phone}{d.email ? ` · ${d.email}` : ""}
      </p>
      <p className="text-sm text-[var(--dim)]">
        {d.homeAddress ? `${d.homeAddress}${d.postalCode ? ` S(${d.postalCode})` : ""}` : "Address not recorded"}
      </p>
      <p className="text-sm text-[var(--dim)]">
        NRIC: {maskNric(d.nric)}
      </p>
      <p className="text-sm text-[var(--text)]">
        {vehicleNameFor(d.vehicle)}{d.plate ? ` · Plate: ${d.plate}` : ""}
        {d.subagentName ? ` · Subagent: ${d.subagentName} · ${d.subagentCode}` : " · No subagent"}
      </p>
      <p className="mt-0.5 text-xs text-[var(--dim)]">
        {d.createdAt ? `Signed up ${fmtAdminDate(d.createdAt)} · ` : ""}Record {recorded}/{docs.length} · Documents {(d.documents ?? []).filter((x: any) => x.uploaded).length}/{(d.documents ?? []).length || 8} uploaded · {d.deliveredJobs} completed job{d.deliveredJobs === 1 ? "" : "s"} · {sgd(d.payoutCents)} earned
      </p>
      <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
        {docs.map((x) => (
          <div key={x.label}>
            <dt className="text-xs font-semibold text-[var(--dim)]">{x.label}</dt>
            <dd className={`text-sm ${x.value === "Not recorded" ? "text-[var(--dim)]" : "text-[var(--text)]"}`}>{x.value}</dd>
          </div>
        ))}
      </dl>
      <AdminDriverDocuments token={token} driver={d} onChanged={onChanged} />
      <ContactButtons phone={d.phone} name={d.name} />
      {error && (
        <p role="alert" className="mt-2 rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300">{error}</p>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[var(--border)] pt-3">
        <span className="text-sm font-semibold capitalize text-[var(--dim)]">Approval: {status}</span>
        {status !== "approved" && (
          <button type="button" disabled={act.isPending} onClick={() => act.mutate("approve")} aria-label={`Approve driver ${d.name}`} className="rounded-full bg-emerald-700 px-4 py-1.5 font-display text-sm font-extrabold text-white disabled:opacity-50">Approve</button>
        )}
        {status !== "rejected" && (
          <button type="button" disabled={act.isPending} onClick={() => act.mutate("reject")} aria-label={`Reject driver ${d.name}`} className="rounded-full bg-red-600 px-4 py-1.5 font-display text-sm font-extrabold text-white disabled:opacity-50">Reject</button>
        )}
        <button type="button" onClick={() => setOpen(true)} aria-label={`${d.suspended ? "Reinstate" : "Suspend"} driver ${d.name}`} className="rounded-full bg-neutral-800 px-4 py-1.5 font-display text-sm font-extrabold text-white dark:bg-neutral-700">
          {d.suspended ? "Reinstate" : "Suspend"}
        </button>
        {!confirmDelete ? (
          <button type="button" disabled={act.isPending} onClick={() => setConfirmDelete(true)} aria-label={`Delete driver ${d.name}`} className="rounded-full border border-red-300 px-4 py-1.5 font-display text-sm font-extrabold text-red-700 dark:border-red-800 dark:text-red-300 disabled:opacity-50">Delete</button>
        ) : (
          <>
            <span className="text-sm font-semibold text-red-700 dark:text-red-300">Delete this driver account?</span>
            <button type="button" disabled={act.isPending} onClick={() => act.mutate("delete")} className="rounded-full bg-red-700 px-4 py-1.5 font-display text-sm font-extrabold text-white disabled:opacity-50">{act.isPending ? "Deleting…" : "Yes, delete"}</button>
            <button type="button" onClick={() => setConfirmDelete(false)} className="rounded-full border border-[var(--border)] px-4 py-1.5 font-display text-sm font-extrabold text-[var(--text)]">Cancel</button>
          </>
        )}
        <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} aria-label={`${open ? "Hide" : "View"} details for ${d.name}`} className="rounded-full bg-neutral-800 px-4 py-1.5 font-display text-sm font-extrabold text-white dark:bg-neutral-700">
          {open ? "Hide details" : "View details"}
        </button>
      </div>
      {open && (
        <div>
          <AdminDriverProfileEditor token={token} driver={d} onChanged={onChanged} />
          <AdminDriverFullDetails driver={d} />
          <AdminDriverSubagentPicker token={token} driverId={d.id} currentSubagentId={d.subagentId} subagents={subagents} onSaved={onChanged} />
          <DriverJobUnlockEditor
            savedUnlocked={d.jobTypesUnlocked}
            enabledNow={d.jobTypesEnabled}
            saveUnlocks={async (unlocked) => await api.setDriverJobTypeUnlocks({ token, driverId: d.id, unlocked })}
            onSaved={onChanged}
          />
          <AdminDriverCpfEditor
            key={`${d.id}-${d.dateOfBirth}-${d.cpfOptIn === true}`}
            token={token}
            driver={d}
            onChanged={onChanged}
          />
          <AdminDriverProfileHistory entries={profileHistory} />
          <AdminDriverSuspensionControls token={token} driver={d} onChanged={onChanged} />
          <AdminDriverSuspensionHistory entries={suspensionHistory} />
        </div>
      )}
    </li>
  );
}

// The unlock control shown on the Admin page's Drivers tab (for every
// driver) and on the Subagent page's Drivers tab (for their own drivers
// only): tick the vehicle types this driver is allowed to use. The
// driver can only turn ON ticked types on their My Job Types page;
// unticking a type turns it OFF for them too. Saving goes through the
// caller's own action — admin session for Admin, subagent session for
// the Subagent page — and the parent refreshes its overview on success.
function DriverJobUnlockEditor({
  savedUnlocked,
  enabledNow,
  saveUnlocks,
  onSaved,
}: {
  savedUnlocked: string[];
  enabledNow: string[];
  saveUnlocks: (unlocked: string[]) => Promise<unknown>;
  onSaved: () => void;
}) {
  const [draft, setDraft] = useState<string[] | null>(null);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const current = draft ?? savedUnlocked;
  const changed = VEHICLES.some(
    (v) => current.includes(v.key) !== savedUnlocked.includes(v.key),
  );
  const save = useMutation({
    mutationFn: async () => await saveUnlocks(current),
    onSuccess: () => {
      setDraft(null);
      setError("");
      setSaved(true);
      onSaved();
    },
    onError: (e) => {
      setSaved(false);
      setError(e instanceof Error ? e.message : "Could not save the unlocks.");
    },
  });
  function toggle(key: string, on: boolean) {
    setSaved(false);
    setError("");
    setDraft(
      on
        ? [...current.filter((k) => k !== key), key]
        : current.filter((k) => k !== key),
    );
  }
  const onNames = VEHICLES.filter((v) => enabledNow.includes(v.key)).map((v) => v.name);
  return (
    <div className="mt-3 border-t border-[var(--border)] pt-3">
      <p className="text-sm font-semibold text-[var(--text)]">Job types unlocked for this driver</p>
      <p className="mt-0.5 text-xs text-[var(--dim)]">
        Tick the vehicle types this driver may take jobs for. They can only turn ON a ticked
        type in My Job Types — unticking a type locks it and turns it OFF for them.
      </p>
      <div className="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-2">
        {VEHICLES.map((v) => (
          <label key={v.key} className="flex cursor-pointer items-center gap-2 text-sm text-[var(--text)]">
            <input
              type="checkbox"
              checked={current.includes(v.key)}
              onChange={(e) => toggle(v.key, e.target.checked)}
              className="h-4 w-4 shrink-0 accent-[var(--accent)]"
            />
            {v.name}
          </label>
        ))}
      </div>
      <p className="mt-2 text-xs text-[var(--dim)]">
        ON now: {onNames.length > 0 ? onNames.join(" · ") : "nothing"}
      </p>
      {error && (
        <p role="alert" className="mt-2 rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300">{error}</p>
      )}
      {saved && !changed && (
        <p className="mt-2 text-sm font-medium text-emerald-700 dark:text-emerald-300">Unlocks saved.</p>
      )}
      <button
        type="button"
        onClick={() => save.mutate()}
        disabled={!changed || save.isPending}
        className="mt-3 rounded-full bg-[var(--accent)] px-5 py-2 font-display text-sm font-extrabold text-white disabled:opacity-50"
      >
        {save.isPending ? "Saving…" : "Save unlocks"}
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Driver tab
// ---------------------------------------------------------------------------

function DriverTab({
  orders,
  loading,
  refreshing,
  onChanged,
  account,
  sessionToken,
  onAccountChange,
  onSignOut,
}: {
  orders: Order[];
  loading: boolean;
  refreshing: boolean;
  onChanged: () => void;
  account: DriverAccount;
  // This driver's session token from login / sign-up ("" for a login
  // saved before tokens existed). The account refresh presents it so
  // the server will serve the personal profile fields; without it only
  // the job-type lists and referral code come back.
  sessionToken: string;
  onAccountChange: (driver: DriverAccount) => void;
  onSignOut: () => void;
}) {
  // The details jobs are accepted under come from the logged-in driver's
  // account record (name, mode of transport, plate) — the same record the
  // Profile tab shows below (view-only there; only the admin can change
  // it, and only the bank details are the driver's to edit).
  const profile = { name: account.name, vehicle: account.vehicle, plate: account.plate };
  // Profile tab: the driver's record is locked after sign-up — the form
  // shows it view-only and the only save is the bank details, through
  // updateDriverBankDetails (the server writes nothing else). The draft
  // still holds the whole record so the form can display it; its
  // profile fields can never be edited in the UI (locked fieldsets).
  const [recordDraft, setRecordDraft] = useState<DriverRecordDraft>(() => draftFromAccount(account));
  const [bankError, setBankError] = useState("");
  const [bankSaved, setBankSaved] = useState(false);
  const saveBank = useMutation({
    mutationFn: async () =>
      await api.updateDriverBankDetails({
        driverId: account.id,
        bankName: recordDraft.bankName,
        bankAccount: recordDraft.bankAccount,
      }),
    onSuccess: (res) => {
      // Stamp the save for the account refresh's flip-back guard (the
      // ref is declared with that refresh below; this only runs on a
      // save, long after the page has rendered).
      jobTypesSaveAtRef.current = Date.now();
      onAccountChange(res.driver);
      setRecordDraft(draftFromAccount(res.driver));
      setBankError("");
      setBankSaved(true);
    },
    onError: (e) => {
      setBankSaved(false);
      setBankError(e instanceof Error ? e.message : "Could not save your bank details.");
    },
  });
  // Request a profile change: the driver writes what they want changed
  // and sends it to the admin, who applies it from the Admin page.
  const [changeText, setChangeText] = useState("");
  const [changeError, setChangeError] = useState("");
  const [changeSent, setChangeSent] = useState(false);
  const sendChangeRequest = useMutation({
    mutationFn: async () =>
      await api.requestProfileChange({ driverId: account.id, message: changeText }),
    onSuccess: () => {
      setChangeText("");
      setChangeError("");
      setChangeSent(true);
    },
    onError: (e) => {
      setChangeSent(false);
      setChangeError(e instanceof Error ? e.message : "Could not send your request. Please try again.");
    },
  });
  function submitChangeRequest() {
    if (!changeText.trim()) {
      setChangeError("Write what you want changed first — for example your new phone number or address.");
      return;
    }
    setChangeError("");
    sendChangeRequest.mutate();
  }
  // My Job Types: the vehicle types this driver has ON, and the types
  // unlocked for them. The account arrives from login and is kept on this
  // device, so re-read it from the server whenever the Driver side opens
  // — an admin or the driver's subagent may have unlocked (or locked)
  // types for them since they logged in, and Pickup must use the
  // current lists every time it opens.
  const [jobTypesOpen, setJobTypesOpen] = useState(false);
  // Flip-back guard for the refresh below. A refresh whose request
  // STARTED before the driver's last own save (My Job Types, or their
  // bank details) can return the pre-save record (its read raced the
  // save's write); merging that would flip back what the driver just
  // saved. So each fetch is stamped with its start time, the page
  // stamps each successful save, and a refresh that predates the last
  // save is never merged — a fresh one is fetched instead, which
  // starts after the save and returns the saved record.
  const jobTypesSaveAtRef = useRef(0);
  const jobTypesFetchRef = useRef<{
    startedAt: number;
    data: ApiResponse<typeof api, "getDriverAccount">;
  } | null>(null);
  // The account refresh re-reads the changeable fields of the driver's
  // record from the server: when the page opens, every 30 seconds
  // while it stays open, and again whenever the Profile tab is opened
  // (see the effect by the tab state below). That is how changes saved
  // since login reach the driver without a sign-out: My Job Types
  // unlocks from the admin or their subagent, and profile changes the
  // admin applied from a profile-change request — the Profile page
  // then shows the new phone number, address or plate straight away.
  const accountRefresh = useQuery({
    queryKey: ["driver-account", account.id, sessionToken],
    queryFn: async () => {
      const startedAt = Date.now();
      const res = await api.getDriverAccount({ driverId: account.id, token: sessionToken });
      jobTypesFetchRef.current = { startedAt, data: res };
      return res;
    },
    refetchInterval: 30_000,
  });
  const accountFetchedAt = accountRefresh.dataUpdatedAt;
  useEffect(() => {
    const fresh = accountRefresh.data?.driver;
    if (!fresh) return;
    const fetched = jobTypesFetchRef.current;
    if (
      fetched &&
      fetched.data.driver === fresh &&
      fetched.startedAt < jobTypesSaveAtRef.current
    ) {
      void accountRefresh.refetch();
      return;
    }
    // Build what the account would look like with this refresh merged
    // in: the job-type lists and referral code always land; the
    // personal profile fields land only when the server served them
    // (non-null — it does so only for this driver's own session
    // token). The fields the refresh never carries (NRIC, bank
    // details) keep the values from login / the driver's bank save.
    const merged: DriverAccount = {
      ...account,
      jobTypesUnlocked: fresh.jobTypesUnlocked,
      jobTypesEnabled: fresh.jobTypesEnabled,
      // The referral code never changes once the system has generated
      // it; an empty one from the server never wipes a code the
      // account already shows.
      referralCode: fresh.referralCode || account.referralCode || "",
    };
    if (fresh.name !== null) merged.name = fresh.name;
    if (fresh.surname !== null) merged.surname = fresh.surname;
    if (fresh.gender !== null) merged.gender = fresh.gender;
    if (fresh.dateOfBirth !== null) merged.dateOfBirth = fresh.dateOfBirth;
    if (fresh.email !== null) merged.email = fresh.email;
    if (fresh.phone !== null) merged.phone = fresh.phone;
    if (fresh.homeAddress !== null) merged.homeAddress = fresh.homeAddress;
    if (fresh.postalCode !== null) merged.postalCode = fresh.postalCode;
    if (fresh.referredBy !== null) merged.referredBy = fresh.referredBy;
    if (fresh.vehicle !== null) merged.vehicle = fresh.vehicle;
    if (fresh.plate !== null) merged.plate = fresh.plate;
    if (fresh.licenceClasses !== null) merged.licenceClasses = fresh.licenceClasses;
    if (fresh.jobType !== null) merged.jobType = fresh.jobType;
    if (JSON.stringify(merged) === JSON.stringify(account)) return;
    onAccountChange(merged);
    // Only merge when a new fetch actually lands (dataUpdatedAt
    // changes) — re-running on every account change would let a stale
    // fetch fight the driver's own saves and flip their record back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountRefresh.data, accountFetchedAt]);
  // The Profile tab renders recordDraft, captured from the account
  // when this page opened. When the refresh above brings back a
  // changed record (the admin applied a profile change), re-sync the
  // draft's locked profile fields from the account so the driver sees
  // the new details straight away — the bank boxes keep whatever the
  // driver has typed into them, since those are theirs to edit.
  useEffect(() => {
    setRecordDraft((prev) => ({
      ...draftFromAccount(account),
      bankName: prev.bankName,
      bankAccount: prev.bankAccount,
    }));
  }, [account]);
  const jobTypesOn = account.jobTypesEnabled ?? [];
  const [online, setOnline] = useState(false);
  // Going on or off duty is also saved to the driver's account, so the
  // Admin page's driver list and "Active Drivers" count can show who is
  // on duty right now. Signing out takes the driver off duty too.
  const duty = useMutation({
    mutationFn: async (onDuty: boolean) =>
      await api.setDriverDuty({ driverId: account.id, onDuty }),
  });
  // Saving this driver's own GPS position while On Duty, so the Admin
  // live driver map can show them from the moment they go On Duty. This
  // is silent and tied only to the On Duty state — there is no sharing
  // card or button for it anywhere on the Driver side. A failed save
  // never interrupts the driver (no error is shown); the next scheduled
  // save retries with a fresher fix.
  const dutyLocation = useMutation({
    mutationFn: async (pos: { lat: number; lng: number }) =>
      await api.saveDriverDutyLocation({
        driverId: account.id,
        lat: pos.lat,
        lng: pos.lng,
      }),
    onError: () => {},
  });
  const toggleOnline = () => {
    const next = !online;
    // Going online is a user tap: unlock the alert sound here so the
    // new-job chime can play later without another gesture.
    if (next) primeNewJobAudio();
    setOnline(next);
    duty.mutate(next);
  };
  const handleSignOut = () => {
    duty.mutate(false);
    onSignOut();
  };
  const [driverTab, setDriverTab] = useState<DriverTabKey>("pickup");
  // Opening the Profile tab re-reads the account record at once, so a
  // profile change the admin just applied is already there when the
  // driver looks — no sign-out, no waiting for the 30-second refresh.
  useEffect(() => {
    if (driverTab === "profile") void accountRefresh.refetch();
    // accountRefresh is the query object; only the tab change matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [driverTab]);
  // "Message Admin" chat lock: while the driver is mid-message on the
  // Admin tab (unsent text, sending, or waiting for the reply), every
  // way off the tab — the bottom tab bar, the top-bar menu button,
  // the new-job banner's "View job" — does nothing, so they can't leave
  // the conversation by accident. The chat's own "Leave chat" button is
  // the deliberate way out; it clears this and goes back to Pickup.
  const [driverChatBusy, setDriverChatBusy] = useState(false);
  const driverChatLocked = driverTab === "adminchat" && driverChatBusy;
  const changeDriverTab = (next: DriverTabKey) => {
    if (driverChatLocked && next !== "adminchat") return;
    setDriverTab(next);
  };
  // The job most recently accepted from the Pickup list. Accepting a job
  // jumps straight to Record → Ongoing with this id set, so the driver sees
  // the job land there (banner + highlighted card) instead of wondering
  // where it went. Cleared when they leave the Record tab or dismiss it.
  const [justAcceptedId, setJustAcceptedId] = useState<number | null>(null);
  useEffect(() => {
    if (driverTab !== "record") setJustAcceptedId(null);
  }, [driverTab]);
  // Accepted jobs live only in Record → Ongoing, where each card carries
  // the full working controls (stage flow, photos, chat, calls, cancel).
  // Nothing lists or works an accepted job on the Pickup
  // tab — Pickup is only for new incoming jobs and jobs nobody has
  // taken yet.
  const [profileRow, setProfileRow] = useState<string | null>(null);
  const [driverError, setDriverError] = useState("");
  // Incoming-job list state: which card has its details open.
  const [expandedJob, setExpandedJob] = useState<number | null>(null);
  // Order Preferences: the applied filters narrow the Available jobs list
  // only — order notifications are never affected. The panel edits a draft
  // copy, so nothing changes until Apply is tapped.
  const [prefs, setPrefs] = useState<OrderPrefs>(DEFAULT_ORDER_PREFS);
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [prefsDraft, setPrefsDraft] = useState<OrderPrefs>(DEFAULT_ORDER_PREFS);
  useEffect(() => {
    if (!prefsOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPrefsOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [prefsOpen]);
  // Pickup distance sidebar: the driver's own pick of how far away a
  // job's pickup may be, saved to their account (getDriverPickupDistance
  // / saveDriverPickupDistance) so the same pick is there for every
  // driver next time they open the app. It filters from this device's
  // live GPS fix only (see matchesPickupDistance below) — never from
  // the Order Preferences reference point, and not at all without a
  // fix, so the two filters sit alongside each other without fighting.
  const [pickupDistChoice, setPickupDistChoice] = useState<PickupDistanceChoice>("any");
  const [pickupDistOpen, setPickupDistOpen] = useState(false);
  // Driver menu sidebar: opened by the hamburger (≡) button in the duty
  // bar; it lists the driver's pages and tools and closes onto whatever
  // the driver taps (see DriverMenuSidebar).
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menuOpen]);
  // Flip-back guard, same shape as the My Job Types one above: a read
  // that STARTED before the driver's last save can return the pre-save
  // pick; merging it would flip their choice back. Reads are stamped
  // with their start time and saves stamp the save time; a read older
  // than the last save is dropped and re-fetched instead.
  const pickupDistSaveAtRef = useRef(0);
  const pickupDistFetchRef = useRef<{
    startedAt: number;
    data: ApiResponse<typeof api, "getDriverPickupDistance">;
  } | null>(null);
  const pickupDistQuery = useQuery({
    queryKey: ["driver-pickup-distance", account.id],
    queryFn: async () => {
      const startedAt = Date.now();
      const res = await api.getDriverPickupDistance({ driverId: account.id });
      pickupDistFetchRef.current = { startedAt, data: res };
      return res;
    },
  });
  const pickupDistFetchedAt = pickupDistQuery.dataUpdatedAt;
  useEffect(() => {
    const fresh = pickupDistQuery.data;
    if (!fresh) return;
    const fetched = pickupDistFetchRef.current;
    if (
      fetched &&
      fetched.data === fresh &&
      fetched.startedAt < pickupDistSaveAtRef.current
    ) {
      void pickupDistQuery.refetch();
      return;
    }
    setPickupDistChoice(fresh.choice);
    // Only merge when a new fetch actually lands (dataUpdatedAt
    // changes), like the account refresh above — re-running on every
    // render would fight the driver's own picks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickupDistQuery.data, pickupDistFetchedAt]);
  const savePickupDist = useMutation({
    mutationFn: async (choice: PickupDistanceChoice) =>
      await api.saveDriverPickupDistance({ driverId: account.id, choice }),
    onSuccess: () => {
      pickupDistSaveAtRef.current = Date.now();
    },
    onError: (e) =>
      setDriverError(e instanceof Error ? e.message : "Could not save your pickup distance."),
  });
  const pickPickupDistance = (choice: PickupDistanceChoice) => {
    // Applies straight away: the list re-filters on this pick now, the
    // save runs behind it, and the sidebar closes onto the result.
    setPickupDistChoice(choice);
    setPickupDistOpen(false);
    savePickupDist.mutate(choice);
  };
  useEffect(() => {
    if (!pickupDistOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPickupDistOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pickupDistOpen]);
  // "Heading home" destination: where this driver wants to end up,
  // saved to their account (getDriverDestination /
  // saveDriverDestination) so it is still set next time they open the
  // app. With coordinates saved, the Available jobs list below shows
  // only jobs whose final drop-off is near it, nearest first (see
  // matchesDestination); it sits on top of the Order Preferences and
  // the pickup-distance pick — all of them must pass.
  // The same flip-back guard as the pickup-distance pick above keeps
  // a slow pre-save read from undoing a fresh save.
  const [destination, setDestination] = useState<DriverDestination | null>(null);
  const [destinationOpen, setDestinationOpen] = useState(false);
  const destSaveAtRef = useRef(0);
  const destFetchRef = useRef<{
    startedAt: number;
    data: ApiResponse<typeof api, "getDriverDestination">;
  } | null>(null);
  const destinationQuery = useQuery({
    queryKey: ["driver-destination", account.id],
    queryFn: async () => {
      const startedAt = Date.now();
      const res = await api.getDriverDestination({ driverId: account.id });
      destFetchRef.current = { startedAt, data: res };
      return res;
    },
  });
  const destinationFetchedAt = destinationQuery.dataUpdatedAt;
  useEffect(() => {
    const fresh = destinationQuery.data;
    if (!fresh) return;
    const fetched = destFetchRef.current;
    if (fetched && fetched.data === fresh && fetched.startedAt < destSaveAtRef.current) {
      void destinationQuery.refetch();
      return;
    }
    setDestination(
      fresh.address.trim() === ""
        ? null
        : { address: fresh.address, lat: fresh.lat, lng: fresh.lng },
    );
    // Only merge when a new fetch actually lands (dataUpdatedAt
    // changes), like the pickup-distance pick above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [destinationQuery.data, destinationFetchedAt]);
  const saveDestination = useMutation({
    mutationFn: async (dest: DriverDestination | null) =>
      await api.saveDriverDestination({
        driverId: account.id,
        address: dest?.address ?? "",
        lat: dest?.lat ?? null,
        lng: dest?.lng ?? null,
      }),
    onSuccess: () => {
      destSaveAtRef.current = Date.now();
    },
    onError: (e) =>
      setDriverError(e instanceof Error ? e.message : "Could not save your destination."),
  });
  const applyDestination = (dest: DriverDestination | null) => {
    // Applies straight away: the list re-filters on it now, the save
    // runs behind it, and the panel closes onto the result.
    setDestination(dest);
    setDestinationOpen(false);
    saveDestination.mutate(dest);
  };
  useEffect(() => {
    if (!destinationOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDestinationOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [destinationOpen]);
  // This device's own GPS position while on duty. It drives the
  // "(~X km)" distance-to-pickup on incoming job cards, and while the
  // driver stays On Duty each fix is also saved to the server
  // (saveDriverDutyLocation), so the Admin live driver map shows them
  // from the moment they go On Duty and their marker stays current.
  // The watch runs only while On Duty: going Offline clears it and
  // stops every save, and the driver disappears from the Admin map with
  // their duty state, exactly as before. If permission is denied or GPS
  // is unavailable, nothing is saved and the job cards simply leave the
  // distance out — a position is never guessed.
  const [driverPos, setDriverPos] = useState<{ lat: number; lng: number } | null>(null);

  useEffect(() => {
    if (!online || !("geolocation" in navigator)) return;
    let lastFix: { lat: number; lng: number } | null = null;
    let lastSaveAt = 0;
    const saveNow = () => {
      if (!lastFix) return;
      lastSaveAt = Date.now();
      dutyLocation.mutate(lastFix);
    };
    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        lastFix = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        setDriverPos(lastFix);
        // The first fix is saved at once — the Admin map shows the
        // driver as soon as they go On Duty — then at most every 30
        // seconds while new fixes keep arriving.
        if (lastSaveAt === 0 || Date.now() - lastSaveAt >= 30_000) saveNow();
      },
      () => {},
      { maximumAge: 30_000, timeout: 15_000 },
    );
    // A stationary driver produces no new fixes, so the last known fix
    // is re-saved every 30 seconds for as long as they stay On Duty —
    // the Admin map's "updated … ago" then stays fresh instead of the
    // marker going stale where they parked.
    const timer = window.setInterval(saveNow, 30_000);
    return () => {
      navigator.geolocation.clearWatch(watchId);
      window.clearInterval(timer);
    };
    // dutyLocation.mutate is stable across renders; the watch is tied
    // to the On Duty state alone.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [online]);

  const accept = useMutation({
    mutationFn: async (id: number) =>
      await api.acceptOrder({
        id,
        driverName: profile.name.trim(),
        driverVehicle: profile.vehicle.trim(),
        driverPlate: profile.plate.trim(),
      }),
    onSuccess: (_res, id) => {
      setDriverError("");
      // Straight to Record → Ongoing, where the accepted job now lives;
      // DriverRecord refreshes the list on open and highlights this job.
      setJustAcceptedId(id);
      setDriverTab("record");
      onChanged();
    },
    onError: (e) => setDriverError(e instanceof Error ? e.message : "Could not accept the job."),
  });

  const queue = orders.filter((o) => o.status === "searching");
  // My Job Types gate, applied before every other Pickup filter:
  // Dispatch shows only ON types, so a waiting job whose vehicle type is
  // OFF (or locked) for this driver never appears in the list at all.
  const typeQueue = queue.filter((o) => jobTypesOn.includes(o.vehicle));
  const myJobs = orders.filter((o) => o.status === "accepted" || o.status === "at_pickup" || o.status === "picked_up");

  // Order Preferences, applied on top of the waiting-jobs list above. The final
  // drop-off of the driver's current run: the drop-off of their most
  // recently accepted active job that has confirmed coordinates.
  const finalDropoffJob = myJobs.find((j) => j.dropoffLat != null && j.dropoffLng != null);
  const finalDropoffPoint =
    finalDropoffJob && finalDropoffJob.dropoffLat != null && finalDropoffJob.dropoffLng != null
      ? { lat: finalDropoffJob.dropoffLat, lng: finalDropoffJob.dropoffLng }
      : null;
  // Distance from the driver's reference point to this job's pickup, with
  // the fare model's road factor; null when either end has no coordinates.
  // The reference point is the driver's GPS position, or — when the
  // Location preference says so — the final drop-off of their current run.
  const pickupDistanceKm = (o: Order): number | null => {
    const useFinal =
      o.scheduleType === "later" ? prefs.locScheduled === "final" : prefs.locImmediate === "final";
    const ref = useFinal && finalDropoffPoint ? finalDropoffPoint : driverPos;
    if (!ref || o.pickupLat == null || o.pickupLng == null) return null;
    return Math.round(haversineKm(ref, { lat: o.pickupLat, lng: o.pickupLng }) * 1.3 * 10) / 10;
  };
  const matchesPrefs = (o: Order): boolean => {
    if (prefs.services.length > 0 && !prefs.services.includes(o.vehicle)) return false;
    if (prefs.pickupTimes.length > 0) {
      const at = o.scheduledAt ? new Date(o.scheduledAt) : null;
      const now = new Date();
      const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
      const matchesTime =
        (prefs.pickupTimes.includes("now") && o.scheduleType === "now") ||
        (prefs.pickupTimes.includes("later_today") &&
          o.scheduleType === "later" &&
          at != null &&
          at.getTime() >= startOfToday &&
          at.getTime() < startOfToday + 24 * 60 * 60 * 1000) ||
        (prefs.pickupTimes.includes("next_30_days") &&
          o.scheduleType === "later" &&
          at != null &&
          at.getTime() >= startOfToday &&
          at.getTime() <= now.getTime() + 30 * 24 * 60 * 60 * 1000);
      if (!matchesTime) return false;
    }
    if (prefs.pickupWithinKm != null) {
      const d = pickupDistanceKm(o);
      if (d == null || d > prefs.pickupWithinKm) return false;
    }
    if (prefs.totalWithinKm != null && o.distanceKm > prefs.totalWithinKm) return false;
    return true;
  };
  // Pickup distance sidebar pick, applied on top of Order Preferences:
  // both must pass, so the two never fight. The distance is measured
  // from this device's GPS fix only — the Order Preferences "final
  // drop-off" reference never applies here — with the same road factor
  // as the distances the job cards show. With no GPS fix the pick
  // filters nothing at all (a location is never guessed); with a fix, a
  // job whose pickup has no coordinates cannot be shown to be within
  // the picked distance, so it is left out, exactly as the Order
  // Preferences distance filter treats it.
  const gpsPickupDistanceKm = (o: Order): number | null => {
    if (!driverPos || o.pickupLat == null || o.pickupLng == null) return null;
    return Math.round(haversineKm(driverPos, { lat: o.pickupLat, lng: o.pickupLng }) * 1.3 * 10) / 10;
  };
  const matchesPickupDistance = (o: Order): boolean => {
    if (pickupDistChoice === "any" || !driverPos) return true;
    const d = gpsPickupDistanceKm(o);
    if (d == null) return false;
    return pickupDistChoice === "30plus" ? d >= 30 : d <= Number(pickupDistChoice);
  };
  const prefsOnlyJobs = typeQueue.filter(matchesPrefs);
  const distanceJobs = prefsOnlyJobs.filter(matchesPickupDistance);
  // "Heading home" destination, applied on top of everything above:
  // when the driver has set one with coordinates, only jobs whose
  // final drop-off is near it stay, ordered nearest to the destination
  // first. The distance is the job's real drop-off to the destination
  // with the fare model's road factor — the destination never changes
  // the drop-off itself. A destination saved as typed text alone
  // before typed saves were resolved automatically has no coordinates,
  // so nothing can be measured to it and the list is
  // left as it was. A job whose drop-off has no coordinates cannot be
  // shown to end near the destination, so it is left out while a
  // pinned destination is set.
  const destinationPoint =
    destination && destination.lat != null && destination.lng != null
      ? { lat: destination.lat, lng: destination.lng }
      : null;
  const dropoffDistanceKm = (o: Order): number | null => {
    if (!destinationPoint || o.dropoffLat == null || o.dropoffLng == null) return null;
    return (
      Math.round(
        haversineKm(destinationPoint, { lat: o.dropoffLat, lng: o.dropoffLng }) * 1.3 * 10,
      ) / 10
    );
  };
  const matchesDestination = (o: Order): boolean => {
    if (!destinationPoint) return true;
    const d = dropoffDistanceKm(o);
    return d != null && d <= DESTINATION_NEAR_KM;
  };
  const visibleJobs = destinationPoint
    ? distanceJobs
        .filter(matchesDestination)
        .sort((a, b) => (dropoffDistanceKm(a) ?? 0) - (dropoffDistanceKm(b) ?? 0))
    : distanceJobs;
  // True when jobs exist that pass everything else and only the
  // sidebar's distance pick hides them — the empty-list message below
  // then points at Distance rather than at the other filters.
  const distanceFilteredAll =
    pickupDistChoice !== "any" &&
    driverPos != null &&
    prefsOnlyJobs.length > 0 &&
    distanceJobs.length === 0;
  // Same idea for the destination: jobs pass everything else and only
  // the heading-home destination hides them, so the empty-list message
  // points at Heading home.
  const destinationFilteredAll =
    destinationPoint != null && distanceJobs.length > 0 && visibleJobs.length === 0;
  const activePrefs = orderPrefsCount(prefs);
  const profileReady = profile.name.trim() && profile.vehicle.trim() && profile.plate.trim();

  // Profile-tab rating, from this driver's real record in the app: jobs
  // completed vs jobs they cancelled. With no finished jobs yet, the tier
  // starts at "Fair", as in the reference app.
  const completedJobs = orders.filter((o) => o.status === "delivered");
  const driverCancelledJobs = orders.filter(
    (o) => o.status === "cancelled" && o.cancelledBy === "driver",
  );
  const finishedJobs = completedJobs.length + driverCancelledJobs.length;
  const completionRate = finishedJobs === 0 ? 1 : completedJobs.length / finishedJobs;
  const rating =
    finishedJobs === 0
      ? { label: "Fair", filled: 2 }
      : completionRate >= 0.95
        ? { label: "Excellent", filled: 4 }
        : completionRate >= 0.85
          ? { label: "Good", filled: 3 }
          : completionRate >= 0.6
            ? { label: "Fair", filled: 2 }
            : { label: "Needs improvement", filled: 1 };
  const initials = profile.name.trim()
    ? profile.name
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map((w) => w[0]?.toUpperCase() ?? "")
        .join("")
    : "";

  // New-job alerts (Driver side only). While the driver is On Duty, watch
  // the incoming jobs: the moment a job appears that this driver can
  // actually take — status "searching" and its vehicle type ON in My Job
  // Types — play the alert sound, vibrate where the device supports it,
  // and show the "New job!" banner. Alerting never accepts anything:
  // accepting stays the driver's own tap on the job card, exactly as
  // before. Jobs already waiting when the driver goes On Duty form the
  // baseline and never alert; every job id is remembered once seen, so a
  // job can never alert twice; going Offline clears the banner and
  // resets the baseline, and nothing alerts while Offline.
  const [newJobAlert, setNewJobAlert] = useState<Order | null>(null);
  const seenJobIdsRef = useRef<Set<number> | null>(null);
  // While On Duty, keep the shared orders list polling every few seconds
  // so a new job is spotted as soon as it appears, even when nothing
  // else is refreshing the list.
  useQuery({
    queryKey: ["orders"],
    queryFn: () => api.listOrders({ limit: 50 }),
    enabled: online,
    refetchInterval: online ? 5000 : false,
  });
  useEffect(() => {
    if (!online) {
      seenJobIdsRef.current = null;
      setNewJobAlert(null);
      return;
    }
    const eligible = orders.filter(
      (o) => o.status === "searching" && jobTypesOn.includes(o.vehicle),
    );
    if (seenJobIdsRef.current === null) {
      seenJobIdsRef.current = new Set(eligible.map((o) => o.id));
      return;
    }
    const seen = seenJobIdsRef.current;
    const fresh = eligible.filter((o) => !seen.has(o.id));
    for (const o of eligible) seen.add(o.id);
    if (fresh.length === 0) return;
    const newest = fresh.reduce((a, b) => (b.id > a.id ? b : a));
    setNewJobAlert(newest);
    playNewJobAlertSound();
    if ("vibrate" in navigator) navigator.vibrate([200, 100, 200, 100, 300]);
  }, [online, orders, jobTypesOn]);
  // If the alerted job is taken by someone else or cancelled while the
  // banner is up, there is nothing left to view — clear the banner.
  useEffect(() => {
    if (
      newJobAlert &&
      !orders.some((o) => o.id === newJobAlert.id && o.status === "searching")
    ) {
      setNewJobAlert(null);
    }
  }, [orders, newJobAlert]);
  const viewAlertJob = () => {
    if (!newJobAlert) return;
    // While the Message Admin chat has the page locked, "View job"
    // would walk away mid-message — it does nothing (the banner stays
    // up) until the chat is finished or left on purpose.
    if (driverChatLocked) return;
    setExpandedJob(newJobAlert.id);
    setNewJobAlert(null);
    setDriverTab("pickup");
  };
  const newJobBanner = newJobAlert ? (
    <section
      aria-label="New job alert"
      role="alert"
      className="rounded-2xl bg-[var(--accent)] p-4 text-white shadow-lg"
    >
      <p className="flex items-center gap-2 font-display text-xl font-extrabold">
        <svg viewBox="0 0 24 24" className="h-6 w-6 shrink-0" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
          <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
        </svg>
        New job!
      </p>
      <p className="mt-1.5 text-base">
        <span className="font-display font-extrabold">
          {VEHICLES.find((v) => v.key === newJobAlert.vehicle)?.name ?? newJobAlert.vehicle}
        </span>
        {" · "}
        <span className="font-display font-extrabold">{money(newJobAlert.totalCents)}</span>
      </p>
      <p className="mt-0.5 text-sm text-white/90">
        {shortArea(newJobAlert.pickupAddress)} → {shortArea(newJobAlert.dropoffAddress)}
      </p>
      <p className="mt-1 text-sm text-white/80">
        It&rsquo;s waiting on Pickup — accepting it is up to you.
      </p>
      <div className="mt-3 flex gap-2">
        <button
          type="button"
          onClick={viewAlertJob}
          className="flex-1 rounded-full bg-white py-2.5 font-display text-base font-extrabold text-[var(--accent-dark)]"
        >
          View job
        </button>
        <button
          type="button"
          onClick={() => setNewJobAlert(null)}
          className="flex-1 rounded-full border border-white/70 py-2.5 font-display text-base font-extrabold text-white"
        >
          Dismiss
        </button>
      </div>
    </section>
  ) : null;

  // My Job Types is a full page of its own, like the reference screen:
  // it replaces the tab content until the driver goes back to Dispatch
  // (the Pickup tab) or back to the Profile menu it is opened from.
  if (jobTypesOpen) {
    return (
      <>
        {newJobBanner && <div className="pt-2 pb-4">{newJobBanner}</div>}
        <DriverJobTypesPage
          account={account}
          onAccountChange={onAccountChange}
          onJobTypesSaved={() => {
            jobTypesSaveAtRef.current = Date.now();
          }}
          onBackToDispatch={() => {
            setJobTypesOpen(false);
            setDriverTab("pickup");
          }}
          onBackToProfile={() => {
            setJobTypesOpen(false);
            setDriverTab("profile");
          }}
        />
      </>
    );
  }

  return (
    // On the Admin tab the page becomes a column pinned to the
    // viewport itself (position: fixed, inset 0 — the same anchor the
    // fixed bottom nav uses, since the Driver side has no page header
    // above it), so the duty bar sits on top, the "Message Admin"
    // chat fills the rest down to just above the fixed bottom nav
    // (its height is reserved as bottom padding), and the page itself
    // never scrolls: only the chat's messages do. Sizing the column
    // from 100dvh instead left it short on the phone: dvh there
    // under-measures the visible height, so the chat panel ended well
    // above the bottom nav with a big empty gap under it. Every other
    // tab keeps the normal scrolling column.
    <div
      className={
        driverTab === "adminchat"
          ? "fixed inset-0 z-10 mx-auto flex w-full max-w-2xl flex-col gap-5 bg-[var(--bg)] px-4"
          : "space-y-5 pb-24"
      }
      style={
        driverTab === "adminchat"
          ? {
              paddingTop: "env(safe-area-inset-top, 0px)",
              paddingBottom: "calc(env(safe-area-inset-bottom, 0px) + 4.5rem)",
            }
          : undefined
      }
    >
      {/* Locked top bar for the whole Driver side, like the reference
          driver app: the duty row (menu button and status pill on the
          left, the orange "Driver" badge in the centre, Go offline /
          Go Online on the right) is the first
          thing at the very
          top of the page — flush under the safe area, with no header
          or gap above it — and stays pinned on every Driver tab, so
          the driver can go online from anywhere without scrolling.
          The Profile tab (where the driver details are kept) is
          reached from the side bar and the bottom navigation. */}
      <div
        className="sticky z-20 -mx-4 border-b border-[var(--border)] bg-[var(--bg)]/95 px-4 pt-1 pb-2 backdrop-blur"
        style={{ top: "env(safe-area-inset-top, 0px)" }}
      >
        <div className="flex items-center gap-2">
          {/* Hamburger (≡) button: opens the driver menu side bar with
              the driver's pages and tools. It does nothing while the
              Message Admin chat has the page locked. */}
          <button
            type="button"
            aria-label="Open menu"
            aria-expanded={menuOpen}
            disabled={driverChatLocked}
            onClick={() => setMenuOpen(true)}
            className="flex shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] p-2 text-[var(--text)] disabled:opacity-60"
          >
            <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
              <line x1="4" y1="6" x2="20" y2="6" />
              <line x1="4" y1="12" x2="20" y2="12" />
              <line x1="4" y1="18" x2="20" y2="18" />
            </svg>
          </button>
          <span
            className={`inline-flex shrink-0 items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-sm font-semibold ${online ? "text-[var(--green)]" : "text-[var(--dim)]"}`}
          >
            <span aria-hidden="true" className={`h-2 w-2 rounded-full ${online ? "bg-[var(--green)]" : "bg-neutral-400"}`} />
            {online ? "On Duty" : "Offline"}
          </span>
          {/* Orange "Driver" badge in the centre of the duty row, as in
              the reference driver app screenshot. */}
          <span className="flex flex-1 justify-center">
            <span className="rounded-lg bg-[var(--accent)] px-4 py-1.5 font-display text-xl font-extrabold text-white">
              Driver
            </span>
          </span>
          <span className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              aria-pressed={online}
              onClick={toggleOnline}
              className={`rounded-full px-4 py-2 font-display text-sm font-extrabold text-white ${online ? "bg-neutral-500" : "bg-[var(--accent)]"}`}
            >
              {online ? "Go offline" : "Go Online"}
            </button>
          </span>
        </div>
      </div>

      {/* New-job alert banner: shows on every Driver tab (it sits under
          the pinned duty bar, above whichever tab is open) whenever a
          new job this driver can take has just come in. */}
      {newJobBanner}

      {driverTab === "pickup" && (
        <>
      {driverError && (
        <p role="alert" className="rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300">{driverError}</p>
      )}

      <section aria-label="Available jobs">
        {/* Heading-home status: while a destination is set, the driver
            sees where they're heading and can clear it from here too.
            A pinned destination filters the list to jobs ending near
            it; a legacy one saved as typed text alone (before typed
            saves were resolved and pinned automatically) does not,
            and says so. */}
        {destination && (
          <div className="mt-3 flex items-center gap-2 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5">
            <svg viewBox="0 0 24 24" className="h-4.5 w-4.5 shrink-0 text-[var(--accent)]" aria-hidden="true">
              <path fill="currentColor" d="M12 3l9 8h-3v9a1 1 0 0 1-1 1h-3v-6h-4v6H7a1 1 0 0 1-1-1v-9H3l9-8z" />
            </svg>
            <p className="min-w-0 flex-1 text-sm text-[var(--text)]">
              <span className="font-semibold">Heading to:</span>{" "}
              <span className="font-medium">{destination.address}</span>
              <span className="block text-[var(--dim)]">
                {destinationPoint
                  ? "Showing jobs that end near it, nearest first."
                  : "Saved as typed before typed addresses were pinned automatically — open Heading home and tap Save destination to pin the place and filter jobs by it."}
              </span>
            </p>
            <button
              type="button"
              onClick={() => applyDestination(null)}
              className="shrink-0 rounded-full border border-[var(--border)] px-3 py-1.5 text-sm font-semibold text-[var(--accent-dark)]"
            >
              Clear
            </button>
          </div>
        )}
        {loading && <p className="mt-3 text-sm text-[var(--dim)]">Loading jobs…</p>}
        {!loading && queue.length === 0 && (
          <p className="mt-3 text-sm text-[var(--dim)]">No open jobs right now. Place an order on the Customer page and it will show up here.</p>
        )}
        {!loading && queue.length > 0 && visibleJobs.length === 0 && typeQueue.length === 0 && (
          <div className="mt-3">
            <p className="text-sm text-[var(--dim)]">
              {queue.length} job{queue.length === 1 ? " is" : "s are"} waiting, but none of them
              are for the vehicle types you have ON. Dispatch only shows ON types — turn more
              types ON in My Job Types to see them.
            </p>
            <button
              type="button"
              onClick={() => setJobTypesOpen(true)}
              className="mt-2.5 rounded-full bg-[var(--accent)] px-5 py-2 font-display text-sm font-extrabold text-white"
            >
              Open My Job Types
            </button>
          </div>
        )}
        {!loading && queue.length > 0 && visibleJobs.length === 0 && typeQueue.length > 0 && (
          <p className="mt-3 text-sm text-[var(--dim)]">
            {destinationFilteredAll
              ? "No jobs end near your destination right now — tap Heading home in the bar above to change it, or Clear to see every job again."
              : distanceFilteredAll
              ? pickupDistChoice === "30plus"
                ? "No jobs have a pickup 30 km or more from you right now — tap Distance in the bar above to change your pick."
                : `No jobs have a pickup within ${pickupDistanceShortLabel(pickupDistChoice)} of you right now — tap Distance in the bar above to change your pick.`
              : activePrefs > 0 && typeQueue.length > 0
              ? "No jobs match your Order Preferences filters — tap Filter in the bar above to adjust them."
              : "No jobs match your filters right now."}
          </p>
        )}
        <div className="mt-3 space-y-3">
          {visibleJobs.map((o) => {
            // Distance to the pickup from the driver's reference point
            // (this device's GPS fix, or the final drop-off of their
            // current run when the Order Preferences Location choice says
            // so); null when either end has no coordinates, in which case
            // the band leaves it out.
            const pickupDistKm = pickupDistanceKm(o);
            // How far this job's final drop-off lands from the driver's
            // heading-home destination, when one is pinned; null when
            // either end has no coordinates, in which case the card
            // leaves it out.
            const destDistKm = dropoffDistanceKm(o);
            const expanded = expandedJob === o.id;
            return (
              <article key={o.id} className="overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-sm">
                {/* Orange band like the reference incoming-job card: how far
                    the pickup is (when a GPS fix is known) and when to pick
                    up — now, or the customer's scheduled time. */}
                <div className="bg-[var(--accent)] px-4 py-2.5 font-display text-base font-extrabold text-white">
                  {pickupDistKm != null ? `(~${pickupDistKm.toFixed(1)} km) ` : ""}
                  {o.scheduleType === "later" && o.scheduledAt
                    ? `Pick Up · ${fmtTime(o.scheduledAt)}`
                    : "Pick Up Now"}
                </div>
                <div className="p-4 pt-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <span className="inline-block rounded-md bg-[var(--surface-alt)] px-2 py-0.5 text-sm font-medium text-[var(--dim)]">
                        {speedName(o.speed)}
                      </span>
                      {/* Route in short area names, like the reference card:
                          hollow orange ring for pickup, a small dot and
                          "N stop(s)" when the job has extra stops, orange
                          pin for drop-off. */}
                      <div className="mt-2.5 space-y-1.5">
                        {/* The pickup row itself is a navigation link:
                            tapping it opens Google Maps directions from
                            the driver's current position to the pickup. */}
                        <a
                          href={pickupDirectionsUrl(o)}
                          target="_blank"
                          rel="noopener"
                          aria-label={`Navigate to the pickup for job ${o.id} in Google Maps`}
                          className="flex items-center gap-2.5"
                        >
                          <span aria-hidden="true" className="flex w-4 shrink-0 justify-center">
                            <span className="h-3.5 w-3.5 rounded-full border-[2.5px] border-[var(--accent)]" />
                          </span>
                          <span className="min-w-0 flex-1 truncate font-display text-base font-bold text-[var(--text)] underline decoration-[var(--accent)] decoration-2 underline-offset-4">
                            {shortArea(o.pickupAddress)}
                          </span>
                          <span aria-hidden="true" className="shrink-0 text-[var(--accent-dark)] [&>svg]:h-4 [&>svg]:w-4">
                            <NavArrowIcon />
                          </span>
                        </a>
                        {o.stops.length > 0 && (
                          <p className="flex items-center gap-2.5">
                            <span aria-hidden="true" className="flex w-4 shrink-0 justify-center">
                              <span className="h-1.5 w-1.5 rounded-full bg-[var(--dim)]" />
                            </span>
                            <span className="text-sm text-[var(--dim)]">
                              {o.stops.length} stop{o.stops.length === 1 ? "" : "s"}
                            </span>
                          </p>
                        )}
                        <p className="flex items-center gap-2.5">
                          <span aria-hidden="true" className="flex w-4 shrink-0 justify-center text-[var(--accent)]">
                            <svg viewBox="0 0 24 24" className="h-4 w-4">
                              <path
                                fill="currentColor"
                                d="M12 2a7 7 0 0 0-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 0 0-7-7Zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5Z"
                              />
                            </svg>
                          </span>
                          <span className="truncate font-display text-base font-bold text-[var(--text)]">
                            {shortArea(o.dropoffAddress)}
                          </span>
                        </p>
                        {destDistKm != null && destination && (
                          <p className="flex items-center gap-2.5">
                            <span aria-hidden="true" className="flex w-4 shrink-0 justify-center">
                              <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 text-[var(--green)]">
                                <path fill="currentColor" d="M12 3l9 8h-3v9a1 1 0 0 1-1 1h-3v-6h-4v6H7a1 1 0 0 1-1-1v-9H3l9-8z" />
                              </svg>
                            </span>
                            <span className="text-sm font-medium text-[var(--green)]">
                              Ends ~{destDistKm.toFixed(1)} km from your destination
                            </span>
                          </p>
                        )}
                      </div>
                    </div>
                    <p className="shrink-0 pt-9 text-base text-[var(--dim)]">
                      {VEHICLES.find((v) => v.key === o.vehicle)?.name ?? o.vehicle}
                    </p>
                  </div>
                  {/* Bottom row, like the reference card: payment icon on the
                      left, big fare on the right. Priority fares carry the
                      green up-arrow — their fare is boosted (+40%). */}
                  <div className="mt-2 flex items-end justify-between gap-3">
                    <span className="flex items-center gap-1.5 text-[var(--accent-dark)]">
                      {o.paymentMethod === "Cash" ? (
                        <CashIcon />
                      ) : o.paymentMethod === "Card" ? (
                        <CardPayIcon />
                      ) : (
                        <WalletNavIcon />
                      )}
                      <span className="text-sm font-medium">{paymentShortLabel(o)}</span>
                    </span>
                    <p className="flex items-center gap-1 font-display text-2xl font-extrabold text-[var(--text)]">
                      {o.speed === "priority" && (
                        <span className="text-[var(--green)]">
                          <BoostArrowIcon />
                        </span>
                      )}
                      {sgd(o.totalCents)}
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-expanded={expanded}
                    onClick={() => setExpandedJob(expanded ? null : o.id)}
                    className="mt-1.5 flex items-center gap-1 text-sm font-semibold text-[var(--accent-dark)]"
                  >
                    {expanded ? "Hide job details" : "Job details"}
                    <span aria-hidden="true" className={expanded ? "rotate-180" : ""}>
                      <ChevronDownIcon />
                    </span>
                  </button>
                  {expanded && (
                    <div className="mt-2 space-y-1 border-t border-[var(--border)] pt-2.5 text-sm text-[var(--dim)]">
                      <p>
                        #{o.id} · {o.distanceKm.toFixed(1)} km trip
                        {o.distanceEstimated ? " (distance estimated)" : ""}
                      </p>
                      {/* The full pickup address is a navigation link too:
                          tapping it opens Google Maps directions from the
                          driver's current position to the pickup. */}
                      <a
                        href={pickupDirectionsUrl(o)}
                        target="_blank"
                        rel="noopener"
                        aria-label={`Navigate to the pickup for job ${o.id} in Google Maps`}
                        className="flex items-center gap-1.5"
                      >
                        <span className="min-w-0 underline decoration-[var(--accent)] decoration-2 underline-offset-2">
                          From: {addrWithUnit(o.pickupAddress, o.pickupUnit)}
                        </span>
                        <span aria-hidden="true" className="shrink-0 text-[var(--accent-dark)] [&>svg]:h-4 [&>svg]:w-4">
                          <NavArrowIcon />
                        </span>
                      </a>
                      {o.stops.map((s, i) => (
                        <p key={i}>Stop {i + 1}: {addrWithUnit(s.address, s.unit)}</p>
                      ))}
                      <p>To: {addrWithUnit(o.dropoffAddress, o.dropoffUnit)}</p>
                      {destDistKm != null && destination && (
                        <p>
                          This drop-off ends ~{destDistKm.toFixed(1)} km from your
                          destination ({destination.address})
                        </p>
                      )}
                      <p>
                        {o.itemType}
                        {o.itemWeight ? ` · ${o.itemWeight}` : ""}
                        {o.addons.length
                          ? ` · ${o.addons.length} extra service${o.addons.length > 1 ? "s" : ""}`
                          : ""}
                      </p>
                      <p>
                        Pickup:{" "}
                        <span className="font-medium text-[var(--text)]">
                          {o.scheduleType === "later" && o.scheduledAt
                            ? fmtTime(o.scheduledAt)
                            : "As soon as possible"}
                        </span>
                        {o.senderName ? ` · Client: ${o.senderName}` : ""}
                      </p>
                      <p>
                        {o.paymentMethod === "Cash"
                          ? "Fare collected from the customer in cash"
                          : paymentNote(o)}
                        {" · "}Proof of delivery photo required at drop-off
                      </p>
                    </div>
                  )}
                  <button
                    type="button"
                    disabled={!online || !profileReady || accept.isPending}
                    onClick={() => accept.mutate(o.id)}
                    className="mt-3 w-full rounded-full bg-[var(--accent)] py-3 font-display text-base font-extrabold text-white disabled:opacity-50"
                  >
                    {!online ? "Go online to accept jobs" : !profileReady ? "Add your driver details in the Profile tab to accept" : "Accept job"}
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      </section>

        </>
      )}

      {prefsOpen && (
        <OrderPreferencesPanel
          draft={prefsDraft}
          onChange={setPrefsDraft}
          onApply={() => {
            setPrefs(prefsDraft);
            setPrefsOpen(false);
          }}
          onClose={() => setPrefsOpen(false)}
        />
      )}

      {pickupDistOpen && (
        <PickupDistanceSidebar
          choice={pickupDistChoice}
          hasGps={driverPos != null}
          online={online}
          onPick={pickPickupDistance}
          onClose={() => setPickupDistOpen(false)}
        />
      )}

      {destinationOpen && (
        <DestinationPanel
          current={destination}
          onSave={(d) => applyDestination(d)}
          onClear={() => applyDestination(null)}
          onClose={() => setDestinationOpen(false)}
        />
      )}

      {menuOpen && (
        <DriverMenuSidebar
          driverName={account.name}
          vehicleLabel={[vehicleNameFor(account.vehicle), account.plate]
            .filter((s) => s.trim() !== "")
            .join(" · ")}
          tab={driverTab}
          destinationLabel={destination ? shortArea(destination.address) : null}
          distanceLabel={pickupDistanceShortLabel(pickupDistChoice)}
          onGoTab={(t) => {
            setMenuOpen(false);
            changeDriverTab(t);
          }}
          onOpenJobTypes={() => {
            setMenuOpen(false);
            setJobTypesOpen(true);
          }}
          onOpenDestination={() => {
            setMenuOpen(false);
            changeDriverTab("pickup");
            setDestinationOpen(true);
          }}
          onOpenDistance={() => {
            setMenuOpen(false);
            changeDriverTab("pickup");
            setPickupDistOpen(true);
          }}
          onSignOut={() => {
            setMenuOpen(false);
            handleSignOut();
          }}
          onClose={() => setMenuOpen(false)}
        />
      )}

      {driverTab === "record" && (
        <DriverRecord
          orders={orders}
          loading={loading}
          refreshing={refreshing}
          onRefresh={onChanged}
          highlightId={justAcceptedId}
          onDismissHighlight={() => setJustAcceptedId(null)}
        />
      )}

      {driverTab === "wallet" && <DriverWallet orders={orders} account={account} />}

      {driverTab === "mission" && <DriverMission />}

      {driverTab === "adminchat" && (
        <DriverAdminChat
          driverId={account.id}
          onBusyChange={setDriverChatBusy}
          onLeaveChat={() => {
            setDriverChatBusy(false);
            setDriverTab("pickup");
          }}
        />
      )}

      {driverTab === "profile" && (
        <>
          {/* Profile header, laid out like the reference app: photo (the
              driver's initials here — this app stores no photo), name from
              the driver details saved in this app, Singapore, fans, and the
              star-rating tier computed from their finished jobs. */}
          <section aria-label="Your driver profile" className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-6 text-center">
            <div
              aria-hidden="true"
              className="mx-auto flex h-20 w-20 items-center justify-center rounded-full bg-[var(--surface-alt)] font-display text-2xl font-extrabold text-[var(--accent-dark)]"
            >
              {initials || <ProfileNavIcon />}
            </div>
            <h2 className="mt-3 font-display text-2xl font-extrabold text-[var(--text)]">
              {profile.name.trim() || "Your name isn't set yet"}
            </h2>
            <p className="mt-1.5 flex items-center justify-center gap-1.5 text-sm text-[var(--dim)]">
              <PinSmallIcon /> Singapore
            </p>
            <p className="mt-1 flex items-center justify-center gap-1.5 text-sm text-[var(--dim)]">
              <PersonSmallIcon /> 0 Fan(s)
            </p>
            {(profile.vehicle.trim() || profile.plate.trim()) && (
              <p className="mt-1 text-sm text-[var(--dim)]">
                {[profile.vehicle.trim(), profile.plate.trim()].filter(Boolean).join(" · ")}
              </p>
            )}
            {!profileReady && (
              <p className="mt-2 text-sm text-[var(--dim)]">
                Your name, vehicle and plate aren&rsquo;t filled in — jobs can only be
                accepted once they are. Ask the admin to add them with a profile-change
                request under My Profile below.
              </p>
            )}
            <div className="mt-4">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-1.5 font-display text-base font-extrabold text-[var(--text)] shadow-sm">
                <span className="text-amber-500">
                  <StarIcon />
                </span>
                {rating.label}
              </span>
              <div aria-hidden="true" className="mx-auto mt-2.5 flex max-w-56 gap-1">
                {[0, 1, 2, 3].map((i) => (
                  <span
                    key={i}
                    className={`h-2 flex-1 rounded-full ${i < rating.filled ? "bg-amber-500" : "bg-[var(--border)]"}`}
                  />
                ))}
              </div>
              <p className="mt-1.5 text-xs text-[var(--dim)]">
                Based on {finishedJobs} finished job{finishedJobs === 1 ? "" : "s"} in this app
              </p>
            </div>
          </section>

          {/* The driver's own referral code, generated by the system —
              they give it to anyone they refer, who types it into
              "Referred By" when they sign up. */}
          <ReferralCodeCard
            code={account.referralCode ?? ""}
            note="Give this code to anyone you refer — they enter it in “Referred By” when they sign up."
          />

          <section aria-label="Profile menu" className="overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)]">
            {/* My Job Types: opens the page where the driver turns
                vehicle types ON or OFF — only types unlocked for them
                by the admin or their subagent can be turned ON, and
                Dispatch (Pickup) shows only ON types. */}
            <div className="border-b border-[var(--border)]">
              <button
                type="button"
                onClick={() => setJobTypesOpen(true)}
                className="flex w-full items-center gap-3 px-4 py-3.5 text-left"
              >
                <span className="shrink-0 text-[var(--accent-dark)]">
                  <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M2.5 6h12v10h-12z" />
                    <path d="M14.5 10h3.2a1.5 1.5 0 0 1 1.2.6l2.1 2.8V16h-6.5" />
                    <circle cx="7" cy="17.8" r="1.8" />
                    <circle cx="17.5" cy="17.8" r="1.8" />
                    <path d="M2.5 17.8h2.7M8.8 17.8h6.9M19.3 17.8h2.2" />
                  </svg>
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block font-display text-base font-bold text-[var(--text)]">My Job Types</span>
                  <span className="block text-sm text-[var(--dim)]">
                    {jobTypesOn.length} of {VEHICLES.length} types ON — Dispatch shows only ON types
                  </span>
                </span>
                <span aria-hidden="true" className="shrink-0 text-[var(--dim)]">
                  <ChevronRightIcon />
                </span>
              </button>
            </div>
            <MenuRow
              icon={<DiagnosticsIcon />}
              label="Diagnostics"
              sub="Check device and app setup to avoid missing orders"
              expanded={profileRow === "diagnostics"}
              onToggle={() => setProfileRow(profileRow === "diagnostics" ? null : "diagnostics")}
            >
              <DiagnosticsPanel online={online} profileReady={!!profileReady} />
            </MenuRow>
            <MenuRow
              icon={<GiftIcon />}
              label="Refer friends, get rewards"
              expanded={profileRow === "refer"}
              onToggle={() => setProfileRow(profileRow === "refer" ? null : "refer")}
            >
              <p className="text-sm text-[var(--dim)]">
                Your referral code is on this page, above — give it to friends and they enter
                it in &ldquo;Referred By&rdquo; when they sign up. Referral rewards aren&rsquo;t
                running in this app yet.
              </p>
            </MenuRow>
            <MenuRow
              icon={<StickerIcon />}
              label="Sticker"
              expanded={profileRow === "sticker"}
              onToggle={() => setProfileRow(profileRow === "sticker" ? null : "sticker")}
            >
              <p className="text-sm text-[var(--dim)]">
                No sticker issued — this app doesn&rsquo;t run a vehicle sticker scheme, so
                there&rsquo;s nothing to apply for here.
              </p>
            </MenuRow>
            <MenuRow
              icon={<KitIcon />}
              label="Lalakit"
              expanded={profileRow === "kit"}
              onToggle={() => setProfileRow(profileRow === "kit" ? null : "kit")}
            >
              <p className="text-sm text-[var(--dim)]">
                Lalakit is the driver starter kit — bag, shirt and phone holder. This app
                doesn&rsquo;t sell or hand out kits.
              </p>
            </MenuRow>
            <MenuRow
              icon={<HelpIcon />}
              label="Help Center"
              expanded={profileRow === "help"}
              onToggle={() => setProfileRow(profileRow === "help" ? null : "help")}
            >
              <ul className="list-disc space-y-1.5 pl-4 text-sm text-[var(--dim)]">
                <li>Accepting a job: go online from the bar at the top of the Driver side, make sure your driver details are filled in, then tap Accept job on an order on the Pickup tab.</li>
                <li>Photos: a photo of the item at pickup is required before you can head to drop-off, and a photo at drop-off before the order can be completed.</li>
                <li>Talking to the customer: use Live chat on the job card, or the Call buttons when the customer left a phone number.</li>
                <li>Cancelling: you can cancel a job before pickup from its card — the customer sees who cancelled and why.</li>
                <li>Live tracking: while a job is in progress, the customer can follow its status on their order&rsquo;s tracking view.</li>
              </ul>
            </MenuRow>
            <MenuRow
              icon={<StatsIcon />}
              label="Income Statistics"
              badge="New"
              expanded={profileRow === "stats"}
              onToggle={() => setProfileRow(profileRow === "stats" ? null : "stats")}
            >
              <IncomeStatsPanel orders={orders} />
            </MenuRow>
          </section>

          <section aria-label="My Profile" className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <h2 className="font-display text-lg font-extrabold text-[var(--text)]">My Profile</h2>
            <p className="mt-1 text-sm text-[var(--dim)]">
              Your driver record from sign-up. Your profile is locked — you can&rsquo;t change
              it here, and your name, vehicle and plate here are what jobs are accepted under.
              The one thing you can still update yourself is your bank details below. To change
              anything else, send a request to the admin under &ldquo;Request a profile
              change&rdquo;.
            </p>
            <div className="mt-4">
              <DriverRecordFormFields
                idPrefix="profile"
                value={recordDraft}
                lockProfile
                hideOwnReferral
                onChange={(next) => {
                  setRecordDraft(next);
                  setBankSaved(false);
                }}
              />
            </div>
            {bankError && (
              <p role="alert" className="mt-3 rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300">{bankError}</p>
            )}
            {bankSaved && (
              <p className="mt-3 rounded-[var(--radius)] bg-emerald-50 px-3 py-2.5 text-sm font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
                Saved — your bank details are up to date.
              </p>
            )}
            <button
              type="button"
              onClick={() => saveBank.mutate()}
              disabled={saveBank.isPending}
              className="mt-4 w-full rounded-full bg-[var(--accent)] py-3 font-display text-base font-extrabold text-white disabled:opacity-60"
            >
              {saveBank.isPending ? "Saving…" : "Save bank details"}
            </button>
            {driverError && (
              <p role="alert" className="mt-3 rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300">{driverError}</p>
            )}
          </section>

          <section aria-label="Request a profile change" className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <h2 className="font-display text-lg font-extrabold text-[var(--text)]">Request a profile change</h2>
            <p className="mt-1 text-sm text-[var(--dim)]">
              Need something on your profile changed — a new phone number, address or plate?
              Write it here and send it to the admin. The admin updates your profile for you.
            </p>
            <div className="mt-3">
              <label htmlFor="profile-change-message" className="text-xs font-semibold tracking-wide text-[var(--dim)] uppercase">
                What do you want changed?
              </label>
              <textarea
                {...FIELDS.requestProfileChange.message}
                id="profile-change-message"
                rows={4}
                className={`${recordInputCls} mt-1`}
                placeholder="e.g. Please change my phone number to 9123 4567"
                value={changeText}
                onChange={(e) => {
                  setChangeText(e.target.value);
                  setChangeSent(false);
                }}
              />
            </div>
            {changeError && (
              <p role="alert" className="mt-3 rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300">{changeError}</p>
            )}
            {changeSent && (
              <p className="mt-3 rounded-[var(--radius)] bg-emerald-50 px-3 py-2.5 text-sm font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
                Sent to the admin — they&rsquo;ll update your profile and mark your request done.
              </p>
            )}
            <button
              type="button"
              onClick={submitChangeRequest}
              disabled={sendChangeRequest.isPending}
              className="mt-4 w-full rounded-full bg-[var(--accent)] py-3 font-display text-base font-extrabold text-white disabled:opacity-60"
            >
              {sendChangeRequest.isPending ? "Sending…" : "Send to admin"}
            </button>
          </section>

          <section aria-label="Sign out" className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <p className="text-sm text-[var(--dim)]">
              Signed in as <span className="font-semibold text-[var(--text)]">{account.name}</span>
              {" · "}
              {account.phone}
            </p>
            <button
              type="button"
              onClick={handleSignOut}
              className="mt-3 w-full rounded-full border border-[var(--border)] py-3 font-display text-base font-extrabold text-red-600 dark:text-red-400"
            >
              Sign out
            </button>
          </section>
        </>
      )}

      <DriverBottomNav tab={driverTab} onChange={changeDriverTab} locked={driverChatLocked} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Staff login — the one login page for subagents and the admin, reached
// from the start screen's "I'm a subagent" card (the start screen has no
// separate admin entry). Two big tabs sit in a bar pinned to the top of
// the page: "Subagent" (the subagent login / sign-up / password reset
// below) and "Admin" (the admin login, including first-time admin
// account setup). Each side keeps its own account, session and landing
// page — the tab only chooses which login form shows: an admin signs in
// to the full Admin page, a subagent to their scoped Subagent page.
// The two accounts are separate, so admin details typed into the
// Subagent form can never log in (that mix-up read as "can't log in
// admin side"): the typed username + password are held here and carry
// over when switching tabs, each form says which side it is for, and a
// failed login offers a one-tap jump to the other side.
// ---------------------------------------------------------------------------

function StaffAuth({
  mode,
  onModeChange,
  onSubagentSignedIn,
  onAdminSignedIn,
}: {
  mode: "subagent" | "admin";
  onModeChange: (mode: "subagent" | "admin") => void;
  onSubagentSignedIn: (session: { subagent: SubagentAccount; token: string }) => void;
  onAdminSignedIn: (session: { username: string; token: string }) => void;
}) {
  // The username + password being typed live here, not inside the two
  // forms, so what was typed carries over when switching between the
  // Subagent and Admin tabs. Admin details typed into the Subagent form
  // can never match a subagent account (and the other way round) — that
  // mix-up is what made the admin login look broken — so switching sides
  // must never make the person retype, and a failed login offers the
  // other side directly.
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  // Whether the form below the tabs is a tall one (the subagent
  // sign-up form) that cannot fit the screen and so needs its own
  // scroller. The login and forgot-password forms are NOT scrollable
  // at all — see the form area below.
  const [tallView, setTallView] = useState(false);
  return (
    <div className="mx-auto flex min-h-0 w-full max-w-xl flex-1 flex-col">
      {/* The sign-in screen is ONE fixed page: the app shell is
          pinned to the viewport while signed out, and the "Who is
          logging in?" line, the Subagent / Admin tabs and the form
          sit together in this single column — one width, one
          container, nothing pinned separately, so the pieces can
          never drift apart or slide against each other. On the login
          and forgot-password views the form area is not a scroller
          at all (overflow hidden): those forms are sized to fit the
          screen, so on those views nothing can move. Only the
          sign-up form — taller than any phone screen — gets the
          scroller, inside its own area below the tabs, and the form
          reports that through onViewChange. */}
      <div className="flex-none pt-1 pb-1">
        <p className="px-1 pb-1 text-xs font-semibold text-[var(--dim)]">
          Who is logging in? Each side has its own account.
        </p>
        <div className="flex gap-2" role="group" aria-label="Choose who is logging in">
            {(
              [
                ["subagent", "Subagent", "Subagent account"],
                ["admin", "Admin", "Admin account"],
              ] as ["subagent" | "admin", string, string][]
            ).map(([key, label, hint]) => (
              <button
                key={key}
                type="button"
                aria-pressed={mode === key}
                onClick={() => onModeChange(key)}
                className={`flex-1 rounded-2xl px-3 py-2 ${
                  mode === key
                    ? "bg-[var(--accent)] text-white"
                    : "bg-[var(--surface)] text-[var(--text)] border border-[var(--border)]"
                }`}
              >
                <span className="block font-display text-base leading-tight font-extrabold">{label}</span>
                <span
                  className={`block text-xs font-medium ${
                    mode === key ? "text-white/85" : "text-[var(--dim)]"
                  }`}
                >
                  {hint}
                </span>
              </button>
            ))}
        </div>
      </div>
      <div
        className={
          tallView
            ? "min-h-0 flex-1 overflow-y-auto overscroll-contain"
            : "min-h-0 flex-1 overflow-hidden"
        }
      >
        {mode === "subagent" ? (
          <SubagentAuth
            onSignedIn={onSubagentSignedIn}
            username={username}
            password={password}
            onCredentialsChange={(u, p) => {
              setUsername(u);
              setPassword(p);
            }}
            onSwitchToAdmin={() => onModeChange("admin")}
            onViewChange={setTallView}
          />
        ) : (
          <AdminAuth
            onSignedIn={onAdminSignedIn}
            username={username}
            password={password}
            onCredentialsChange={(u, p) => {
              setUsername(u);
              setPassword(p);
            }}
            onSwitchToSubagent={() => onModeChange("subagent")}
            onViewChange={setTallView}
          />
        )}
      </div>
    </div>
  );
}

// Subagent — its own login form, working exactly like the Admin login
// (username + password, "Forgot password?" reset, "Sign up new
// subagent", Sign out), separate from the driver login and shown on the
// staff login page's "Subagent" tab. A subagent signs up with a username and password plus the same
// full record as the driver sign-up (personal details, referral codes,
// mode of transport and plate, licence classes, job type, bank details —
// all starting empty), and gets their own subagent code; drivers join
// them by entering that code at driver sign-up, or the subagent adds
// drivers under them here.
// The Subagent page shows the subagent's code, their drivers, their
// drivers' completed orders and the subagent's 5% earnings — 5% of the
// fare on each completed order, taken out of the platform's 15% share
// (the platform keeps 10% of the fare plus the full S$0.50). A Profile
// tab shows the subagent's own record, editable with Save.
// ---------------------------------------------------------------------------

function SubagentAuth({
  onSignedIn,
  username: loginUsername,
  password: loginPassword,
  onCredentialsChange,
  onSwitchToAdmin,
  onViewChange,
}: {
  onSignedIn: (session: { subagent: SubagentAccount; token: string }) => void;
  // The login username + password are held by StaffAuth so they carry
  // over when switching to the Admin tab and back.
  username: string;
  password: string;
  onCredentialsChange: (username: string, password: string) => void;
  onSwitchToAdmin: () => void;
  // Reports whether the current view is the tall sign-up form (true)
  // or a screen-fitting one — login / forgot password (false) — so
  // StaffAuth only gives the form area a scroller for the sign-up
  // form; the other views sit on the fixed one-page sign-in screen
  // with no scroller at all.
  onViewChange?: (tall: boolean) => void;
}) {
  const [view, setView] = useState<"login" | "signup" | "forgot">("login");
  useEffect(() => {
    onViewChange?.(view === "signup");
  }, [view, onViewChange]);
  const [notice, setNotice] = useState("");

  // Login — username or email + password, like the customer and
  // driver logins: either the subagent's username or the email
  // address on their account works as the login id.
  const setLoginUsername = (value: string) => onCredentialsChange(value, loginPassword);
  const setLoginPassword = (value: string) => onCredentialsChange(loginUsername, value);
  const [loginError, setLoginError] = useState("");
  // True only when the server itself refused the login — the "wrong
  // side?" jump to the Admin login is offered then, not for a plain
  // empty-field correction.
  const [loginRefused, setLoginRefused] = useState(false);
  const login = useMutation({
    mutationFn: async () => await api.loginSubagent({ loginId: loginUsername, password: loginPassword }),
    onSuccess: (res) => onSignedIn({ subagent: res.subagent, token: res.token }),
    onError: (e) => {
      setLoginRefused(true);
      setLoginError(e instanceof Error ? e.message : "Could not log in. Please try again.");
    },
  });
  function submitLogin() {
    setLoginRefused(false);
    if (!loginUsername.trim()) {
      setLoginError("Enter your username or email address.");
      return;
    }
    if (!loginPassword) {
      setLoginError("Enter your password.");
      return;
    }
    setLoginError("");
    login.mutate();
  }

  // Sign up — the full subagent record, all starting empty: a username
  // and password for login (like the admin side) plus the same record
  // as the driver sign-up — personal details, referral codes, mode of
  // transport and plate, licence classes, job type, bank details.
  // Nothing is prefilled; the new subagent fills it all in themselves.
  const [record, setRecord] = useState<DriverRecordDraft>(EMPTY_DRIVER_RECORD);
  const [signupUsername, setSignupUsername] = useState("");
  const [signupPassword, setSignupPassword] = useState("");
  const [signupError, setSignupError] = useState("");
  const register = useMutation({
    mutationFn: async () =>
      await api.registerSubagent({
        username: signupUsername,
        ...record,
        password: signupPassword,
      }),
    onSuccess: (res) => onSignedIn({ subagent: res.subagent, token: res.token }),
    onError: (e) => setSignupError(e instanceof Error ? e.message : "Could not sign up. Please try again."),
  });
  function submitSignup() {
    if (!signupUsername.trim()) {
      setSignupError("Choose a username — you'll log in with it.");
      return;
    }
    if (!record.name.trim()) {
      setSignupError("Enter your full name.");
      return;
    }
    if (!record.phone.trim()) {
      setSignupError("Enter your phone number.");
      return;
    }
    if (!record.vehicle) {
      setSignupError("Choose your mode of transport (vehicle type).");
      return;
    }
    if (!record.plate.trim()) {
      setSignupError("Enter your vehicle plate number.");
      return;
    }
    if (signupPassword.length < 6) {
      setSignupError("Use a password of at least 6 characters.");
      return;
    }
    setSignupError("");
    register.mutate();
  }

  // Password reset — email a single-use reset link (2026-12-23).
  const [resetUsername, setResetUsername] = useState("");
  const [resetError, setResetError] = useState("");
  const reset = useMutation({
    mutationFn: async () =>
      await api.requestPasswordReset({ role: "subagent", loginId: resetUsername }),
    onSuccess: () => {
      setResetError("");
      setLoginUsername(resetUsername);
      setNotice("If an account matches, we have emailed a password reset link. Please check your email (including spam). The link expires in 30 minutes.");
      setView("login");
    },
    onError: (e) => setResetError(e instanceof Error ? e.message : "Could not reset your password. Please try again."),
  });
  function submitReset() {
    if (!resetUsername.trim()) {
      setResetError("Enter the username or email address on your subagent account.");
      return;
    }
    setResetError("");
    reset.mutate();
  }

  const errorCls =
    "rounded-[var(--radius)] bg-red-50 px-4 py-3 text-base font-medium text-red-700 dark:bg-red-950 dark:text-red-300";

  return (
    // On the login and forgot-password views the card stretches to
    // the bottom of the fixed sign-in screen (the root fills the form
    // area's height and the card grows with flex-1), so no band of
    // sky blue is left under it. The sign-up view keeps its natural
    // height — that form is taller than the screen and scrolls.
    <div
      className={
        view === "signup"
          ? "mx-auto max-w-xl space-y-3 pt-1 pb-1.5"
          : "mx-auto flex h-full max-w-xl flex-col pt-1 pb-1.5"
      }
    >
      {view === "login" && (
        <section aria-label="Subagent login" className="flex-1 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <h1 className="font-display text-xl font-extrabold text-[var(--text)]">Subagent login</h1>
          <p className="mt-1 text-sm text-[var(--dim)]">
            Log in with your subagent username or the email address on your account, and
            your password, to see your drivers and your 5% earnings.
          </p>
          <p className="mt-1 text-sm font-medium text-[var(--text)]">
            Admin? Use the <span className="font-display font-extrabold">Admin</span> tab
            at the top.
          </p>
          {notice && (
            <p className="mt-3 rounded-[var(--radius)] bg-emerald-50 px-4 py-3 text-base font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
              {notice}
            </p>
          )}
          <div className="mt-2.5 space-y-2">
            <RecordField big id="subagent-login-username" label="Username or email">
              <input {...FIELDS.loginSubagent.loginId} id="subagent-login-username" className={loginInputCls} autoComplete="username" placeholder="Your username or email" value={loginUsername} onChange={(e) => setLoginUsername(e.target.value)} />
            </RecordField>
            <RecordField big id="subagent-login-password" label="Password">
              <input {...FIELDS.loginSubagent.password} id="subagent-login-password" type="password" className={loginInputCls} autoComplete="current-password" placeholder="Your password" value={loginPassword} onChange={(e) => setLoginPassword(e.target.value)} />
            </RecordField>
          </div>
          {loginError && (
            <p role="alert" className={`mt-3 ${errorCls}`}>{loginError}</p>
          )}
          {loginError && loginRefused && (
            <div className="mt-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-alt)] px-4 py-3">
              <p className="text-sm text-[var(--text)]">
                Admin account? Admins log in on the Admin side — the username or
                email and password you typed carry over.
              </p>
              <button
                type="button"
                onClick={onSwitchToAdmin}
                className="mt-2 w-full rounded-2xl border border-[var(--accent)] py-2.5 font-display text-base font-extrabold text-[var(--accent-dark)]"
              >
                Go to Admin login →
              </button>
            </div>
          )}
          <button
            type="button"
            onClick={submitLogin}
            disabled={login.isPending}
            className={`mt-2.5 ${loginButtonCls}`}
          >
            {login.isPending ? "Logging in…" : "Log in"}
          </button>
          <button
            type="button"
            onClick={() => {
              setResetUsername(loginUsername);
              setResetError("");
              setView("forgot");
            }}
            className="mt-0.5 w-full py-1.5 text-sm font-bold text-[var(--accent-dark)]"
          >
            Forgot password?
          </button>
          <div className="mt-1.5 border-t border-[var(--border)] pt-3">
            <p className="text-sm text-[var(--dim)]">New subagent? Create your account first.</p>
            <button
              type="button"
              onClick={() => {
                setSignupError("");
                setView("signup");
              }}
              className={`mt-1.5 ${loginOutlineButtonCls}`}
            >
              Sign up new subagent
            </button>
          </div>
        </section>
      )}

      {view === "signup" && (
        <section aria-label="Sign up new subagent" className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <button
            type="button"
            onClick={() => setView("login")}
            className="py-1 text-sm font-semibold text-[var(--accent-dark)]"
          >
            ← Back to login
          </button>
          <h1 className="mt-1.5 font-display text-xl font-extrabold text-[var(--text)]">Sign up new subagent</h1>
          <p className="mt-1 text-sm text-[var(--dim)]">
            Fill in your details below — every box starts empty. You&rsquo;ll get your own
            subagent code — drivers enter it when they sign up to join you, and you earn 5% of
            the fare on every order they complete. Afterwards you can log in with your
            username or the email address you enter below.
          </p>
          <div className="mt-4">
            <fieldset className="space-y-3">
              <legend className="font-display text-lg font-extrabold text-[var(--text)]">Login details</legend>
              <RecordField big id="subagent-signup-username" label="Username *">
                <input {...FIELDS.registerSubagent.username} id="subagent-signup-username" className={loginInputCls} autoComplete="username" placeholder="Choose a username — you log in with it" value={signupUsername} onChange={(e) => setSignupUsername(e.target.value)} />
              </RecordField>
              <RecordField big id="subagent-signup-password" label="Password *">
                <input {...FIELDS.registerSubagent.password} id="subagent-signup-password" type="password" className={loginInputCls} autoComplete="new-password" placeholder="At least 6 characters" value={signupPassword} onChange={(e) => setSignupPassword(e.target.value)} />
              </RecordField>
            </fieldset>
            <div className="mt-4">
              <DriverRecordFormFields idPrefix="subagent-signup" value={record} onChange={setRecord} hideOwnReferral />
            </div>
          </div>
          {signupError && (
            <p role="alert" className={`mt-3 ${errorCls}`}>{signupError}</p>
          )}
          <button
            type="button"
            onClick={submitSignup}
            disabled={register.isPending}
            className={`mt-3 ${loginButtonCls}`}
          >
            {register.isPending ? "Saving…" : "Save"}
          </button>
          <p className="mt-3 text-center text-sm text-[var(--dim)]">
            Saving creates your account, gives you your subagent code and logs you in.
          </p>
        </section>
      )}

      {view === "forgot" && (
        <section aria-label="Reset your password" className="flex-1 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <button
            type="button"
            onClick={() => setView("login")}
            className="py-1 text-sm font-semibold text-[var(--accent-dark)]"
          >
            ← Back to login
          </button>
          <h1 className="mt-1.5 font-display text-xl font-extrabold text-[var(--text)]">Reset your password</h1>
          <p className="mt-1 text-sm text-[var(--dim)]">
            Enter the username or email address on your subagent account. We will email a reset
            link to the email address on your account.
          </p>
          <div className="mt-3 space-y-2.5">
            <RecordField big id="subagent-reset-username" label="Username or email">
              <input id="subagent-reset-username" className={loginInputCls} autoComplete="username" placeholder="Your username or email" value={resetUsername} onChange={(e) => setResetUsername(e.target.value)} />
            </RecordField>
          </div>
          {resetError && (
            <p role="alert" className={`mt-4 ${errorCls}`}>{resetError}</p>
          )}
          <button
            type="button"
            onClick={submitReset}
            disabled={reset.isPending}
            className={`mt-3 ${loginButtonCls}`}
          >
            {reset.isPending ? "Sending…" : "Email me a reset link"}
          </button>
          <p className="mt-3 text-sm text-[var(--dim)]">
            No account yet?{" "}
            <button
              type="button"
              onClick={() => setView("signup")}
              className="font-semibold text-[var(--accent-dark)]"
            >
              Sign up as a new subagent
            </button>
          </p>
        </section>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Feedback tab (Admin and Subagent pages) — what customers and drivers
// sent from the feedback buttons in their apps, newest first, in two
// lists: Customer feedback and Driver feedback. Read-only: there is
// deliberately no reply box here; replies go through the Message Admin
// chat. The server scopes the lists (the admin sees everything; a
// subagent only their own drivers' feedback and customer feedback
// about their drivers' orders) and returns two empty lists until the
// delivery_feedback table exists, so an empty list simply reads
// "No feedback yet."
// ---------------------------------------------------------------------------

type FeedbackEntry = ApiResponse<typeof api, "getAdminFeedback">["customerFeedback"][number];

function FeedbackStars({ rating }: { rating: number | null }) {
  if (rating == null) {
    return <span className="text-sm text-[var(--dim)]">No star rating</span>;
  }
  return (
    <span role="img" aria-label={`Rated ${rating} out of 5 stars`} className="text-lg leading-none">
      {[1, 2, 3, 4, 5].map((i) => (
        <span key={i} aria-hidden="true" className={i <= rating ? "text-amber-500" : "text-[var(--border)]"}>
          ★
        </span>
      ))}
    </span>
  );
}

function FeedbackCard({ entry }: { entry: FeedbackEntry }) {
  return (
    <li className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="flex items-start justify-between gap-3">
        <FeedbackStars rating={entry.rating} />
        <span className="shrink-0 text-xs text-[var(--dim)]">{fmtAdminDate(entry.createdAt)}</span>
      </div>
      <p className="mt-2 text-sm whitespace-pre-wrap text-[var(--text)]">{entry.message}</p>
      <p className="mt-2 text-sm text-[var(--dim)]">
        {entry.fromName || "—"}
        {entry.fromPhone ? ` · ${entry.fromPhone}` : ""}
      </p>
      {entry.orderNumber != null && (
        <p className="mt-0.5 text-sm font-semibold text-[var(--text)]">
          About order {orderNo(entry.orderNumber)}
        </p>
      )}
    </li>
  );
}

function FeedbackList({ title, entries }: { title: string; entries: FeedbackEntry[] }) {
  return (
    <div className="mt-6">
      <h3 className="font-display text-lg font-extrabold text-[var(--text)]">{title}</h3>
      {entries.length === 0 ? (
        <p className="mt-2 text-sm text-[var(--dim)]">No feedback yet.</p>
      ) : (
        <ul className="mt-3 space-y-3">
          {entries.map((e) => (
            <FeedbackCard key={e.id} entry={e} />
          ))}
        </ul>
      )}
    </div>
  );
}

function FeedbackSection({
  note,
  isPending,
  isError,
  errorMessage,
  onRetry,
  customerFeedback,
  driverFeedback,
}: {
  note: string;
  isPending: boolean;
  isError: boolean;
  errorMessage: string;
  onRetry: () => void;
  customerFeedback: FeedbackEntry[];
  driverFeedback: FeedbackEntry[];
}) {
  return (
    <div>
      <h2 className="mt-5 font-display text-2xl font-extrabold text-[var(--text)]">Feedback</h2>
      <p className="mt-1 text-sm text-[var(--dim)]">{note}</p>
      {isPending && <p className="mt-4 text-sm text-[var(--dim)]">Loading feedback…</p>}
      {isError && (
        <div className="mt-4">
          <p role="alert" className="rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300">
            {errorMessage}
          </p>
          <button
            type="button"
            onClick={onRetry}
            className="mt-3 rounded-full bg-[var(--accent)] px-5 py-2.5 font-display text-sm font-extrabold text-white"
          >
            Try again
          </button>
        </div>
      )}
      {!isPending && !isError && (
        <>
          <FeedbackList title="Customer feedback" entries={customerFeedback} />
          <FeedbackList title="Driver feedback" entries={driverFeedback} />
        </>
      )}
    </div>
  );
}

type SubagentTab = "dashboard" | "orders" | "drivers" | "customers" | "payments" | "feedback" | "add" | "profile";

// The Subagent page mirrors the Admin page's tabs — Dashboard, Orders,
// Drivers, Customers, Payments — scoped to the subagent's own drivers,
// then Feedback (also scoped, and not one of the admin-ticked sections:
// it always shows), then the subagent's own Add driver and Profile
// tabs.
const SUBAGENT_TABS: { key: SubagentTab; label: string }[] = [
  { key: "dashboard", label: "Dashboard" },
  { key: "orders", label: "Orders" },
  { key: "drivers", label: "Drivers" },
  { key: "customers", label: "Customers" },
  { key: "payments", label: "Payments" },
  { key: "feedback", label: "Feedback" },
  { key: "add", label: "Add driver" },
  { key: "profile", label: "Profile" },
];

function SubagentPage({
  session,
  onSignOut,
  onSubagentChange,
}: {
  session: { subagent: SubagentAccount; token: string };
  onSignOut: () => void;
  onSubagentChange: (subagent: SubagentAccount) => void;
}) {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<SubagentTab>("dashboard");
  const [welcome, setWelcome] = useState(true);
  // Accounts search + filter pills on the Drivers and Customers tabs,
  // same as the Admin page's — over this subagent's own drivers and
  // customers only (the server scopes the lists; this only narrows
  // what is shown).
  const [driverSearch, setDriverSearch] = useState("");
  const [driverFilter, setDriverFilter] = useState("all");
  const [customerSearch, setCustomerSearch] = useState("");
  const [customerFilter, setCustomerFilter] = useState("all");
  const overview = useQuery({
    queryKey: ["subagent-overview"],
    queryFn: () => api.getSubagentOverview({ token: session.token }),
    refetchInterval: 15_000,
  });
  const data = overview.data;
  const sub = data?.subagent ?? session.subagent;
  const stats = data?.stats;
  const liveOrders = (data?.orders ?? []).slice(0, 8);
  // The Drivers / Customers tab lists after the search box and filter
  // pills are applied.
  const subDriverQuery = driverSearch.trim().toLowerCase();
  const visibleSubDrivers = (data?.drivers ?? []).filter((d) => {
    if (driverFilter === "drivers" && d.suspended) return false;
    if (driverFilter === "suspended" && !d.suspended) return false;
    // The Customers pill matches no entry in this list — every entry
    // here is a driver — so it empties the list, like the Drivers and
    // Suspended pills do on the Customers tab.
    if (driverFilter === "customers") return false;
    if (!subDriverQuery) return true;
    return (
      d.name.toLowerCase().includes(subDriverQuery) ||
      d.phone.toLowerCase().includes(subDriverQuery) ||
      d.plate.toLowerCase().includes(subDriverQuery)
    );
  });
  const subCustomerQuery = customerSearch.trim().toLowerCase();
  const visibleSubCustomers = (data?.customers ?? []).filter((c) => {
    // The Drivers and Suspended pills match no entry in this list —
    // every entry here is a customer, and the suspended flag belongs
    // to drivers — so they empty the list, like the Customers pill
    // does on the Drivers tab. All and Customers show every customer.
    if (customerFilter === "drivers" || customerFilter === "suspended") return false;
    if (!subCustomerQuery) return true;
    return (
      c.name.toLowerCase().includes(subCustomerQuery) ||
      c.phone.toLowerCase().includes(subCustomerQuery)
    );
  });

  // The admin ticks which sections this subagent may see; only ticked
  // sections get a tab here. The server enforces the same list, so an
  // unticked section's data never reaches this page at all. If the
  // admin unticks the section being viewed, fall back to the first
  // ticked one. Feedback is the one exception: it is not a ticked
  // section — it always shows, with the server scoping its lists to
  // this subagent's drivers.
  const permissions: string[] = sub.permissions ?? [];
  const can = (key: SubagentTab) => permissions.includes(key);
  const visibleTabs = SUBAGENT_TABS.filter(
    (t) => t.key === "feedback" || permissions.includes(t.key),
  );
  const firstTabKey = visibleTabs[0]?.key;
  useEffect(() => {
    if (firstTabKey && tab !== "feedback" && !permissions.includes(tab)) {
      setTab(firstTabKey);
    }
  }, [firstTabKey, permissions, tab]);

  // The Feedback tab's lists, fetched on their own action (not the
  // overview): the server scopes them to this subagent's drivers and
  // returns empty lists until the delivery_feedback table exists.
  const feedback = useQuery({
    queryKey: ["subagent-feedback"],
    queryFn: () => api.getSubagentFeedback({ token: session.token }),
    enabled: tab === "feedback",
    refetchInterval: tab === "feedback" ? 30_000 : false,
  });

  // Profile-tab record editing: a draft of the subagent's own record,
  // seeded from the account once the overview loads (and re-seeded when
  // a save returns the updated record), saved back through
  // updateSubagentProfile so the changes stick to the account.
  const [profileDraft, setProfileDraft] = useState<DriverRecordDraft | null>(null);
  const [profileError, setProfileError] = useState("");
  const [profileSaved, setProfileSaved] = useState(false);
  useEffect(() => {
    if (data && profileDraft === null) {
      setProfileDraft(subagentDraftFromAccount(data.subagent));
    }
  }, [data, profileDraft]);
  const saveProfile = useMutation({
    mutationFn: async () =>
      await api.updateSubagentProfile({ token: session.token, ...(profileDraft as DriverRecordDraft) }),
    onSuccess: (res) => {
      onSubagentChange(res.subagent);
      setProfileDraft(subagentDraftFromAccount(res.subagent));
      setProfileError("");
      setProfileSaved(true);
      void queryClient.invalidateQueries({ queryKey: ["subagent-overview"] });
    },
    onError: (e) => {
      setProfileSaved(false);
      setProfileError(e instanceof Error ? e.message : "Could not save your details.");
    },
  });
  function submitProfile() {
    if (!profileDraft) return;
    if (!profileDraft.name.trim()) {
      setProfileError("Enter your full name.");
      return;
    }
    if (!profileDraft.phone.trim()) {
      setProfileError("Enter your phone number.");
      return;
    }
    if (!profileDraft.vehicle) {
      setProfileError("Choose your mode of transport (vehicle type).");
      return;
    }
    if (!profileDraft.plate.trim()) {
      setProfileError("Enter your vehicle plate number.");
      return;
    }
    setProfileError("");
    setProfileSaved(false);
    saveProfile.mutate();
  }

  // Delete my account (Profile tab): a two-step confirm — the section
  // first explains what happens, then asks for the account password
  // before the server deletes anything. On success the account is gone
  // and every session is revoked server-side, so the page just clears
  // the saved session locally and returns to the sign-in screen.
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deletePassword, setDeletePassword] = useState("");
  const [deleteError, setDeleteError] = useState("");
  const deleteAccount = useMutation({
    mutationFn: async () =>
      await api.deleteSubagentAccount({ token: session.token, password: deletePassword }),
    onSuccess: () => {
      setDeletePassword("");
      setDeleteError("");
      // The deletion already revoked every session server-side, so
      // this just clears the saved session on this device and returns
      // to the sign-in screen (its logout call finds nothing to revoke).
      onSignOut();
    },
    onError: (e) => {
      setDeleteError(e instanceof Error ? e.message : "Could not delete your account. Please try again.");
    },
  });
  function submitDeleteAccount() {
    if (!deletePassword) {
      setDeleteError("Enter your password to confirm.");
      return;
    }
    setDeleteError("");
    deleteAccount.mutate();
  }

  // Add a driver under this subagent — the full driver record, starting
  // empty, plus a password the driver will log in with on the Driver side.
  const [record, setRecord] = useState<DriverRecordDraft>(EMPTY_DRIVER_RECORD);
  const [addPassword, setAddPassword] = useState("");
  const [addError, setAddError] = useState("");
  const [addNotice, setAddNotice] = useState("");
  const addDriver = useMutation({
    mutationFn: async () =>
      await api.subagentAddDriver({ token: session.token, ...record, password: addPassword }),
    onSuccess: (res) => {
      setAddError("");
      setAddNotice(
        `${res.driver.name} is now one of your drivers — they log in on the Driver side with ${res.driver.phone} and the password you set.`,
      );
      setRecord(EMPTY_DRIVER_RECORD);
      setAddPassword("");
      void queryClient.invalidateQueries({ queryKey: ["subagent-overview"] });
    },
    onError: (e) => {
      setAddNotice("");
      setAddError(e instanceof Error ? e.message : "Could not add the driver. Please try again.");
    },
  });
  function submitAddDriver() {
    if (!record.name.trim()) {
      setAddError("Enter the driver's full name.");
      return;
    }
    if (!record.phone.trim()) {
      setAddError("Enter the driver's phone number — they'll log in with it.");
      return;
    }
    if (!record.vehicle) {
      setAddError("Choose the driver's mode of transport (vehicle type).");
      return;
    }
    if (!record.plate.trim()) {
      setAddError("Enter the driver's vehicle plate number.");
      return;
    }
    if (addPassword.length < 6) {
      setAddError("Set a password of at least 6 characters for the driver.");
      return;
    }
    setAddError("");
    setAddNotice("");
    addDriver.mutate();
  }

  return (
    <div className="pb-24">
      {/* Orange header, like the Admin page: SGDELIVERY wordmark,
          Subagent badge and Log Out on the top row, the section tabs
          under it. */}
      <div className="-mx-4 bg-[var(--accent)] px-4 pt-4 pb-3">
        <div className="flex items-center gap-2">
          <HeaderBrand />
          <span className="rounded-full bg-white/25 px-2.5 py-0.5 text-xs font-bold text-white">Subagent</span>
          <button
            type="button"
            onClick={onSignOut}
            className="ml-auto inline-flex shrink-0 items-center gap-1.5 rounded-full bg-black/25 px-4 py-2 font-display text-sm font-extrabold text-white"
          >
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
              <path d="M16 17l5-5-5-5" />
              <path d="M21 12H9" />
            </svg>
            Log Out
          </button>
        </div>
        <div role="tablist" aria-label="Subagent sections" className="mt-3 flex gap-2 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {visibleTabs.map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={tab === t.key}
              onClick={() => setTab(t.key)}
              className={`shrink-0 rounded-full px-4 py-2 font-display text-sm font-bold whitespace-nowrap ${
                tab === t.key ? "bg-white text-[var(--accent-dark)]" : "bg-white/20 text-white"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {overview.isPending && (
        <p className="pt-6 text-sm text-[var(--dim)]">Loading your subagent page…</p>
      )}
      {overview.isError && (
        <div className="pt-6">
          <p role="alert" className="rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300">
            {overview.error instanceof Error ? overview.error.message : "Your subagent data could not be loaded."}
          </p>
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              onClick={() => overview.refetch()}
              className="rounded-full bg-[var(--accent)] px-5 py-2.5 font-display text-sm font-extrabold text-white"
            >
              Try again
            </button>
            <button
              type="button"
              onClick={onSignOut}
              className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-5 py-2.5 font-display text-sm font-extrabold text-[var(--text)]"
            >
              Back to subagent login
            </button>
          </div>
        </div>
      )}

      {data && permissions.length === 0 && (
        <div className="mt-6 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
          <h2 className="font-display text-xl font-extrabold text-[var(--text)]">No sections open yet</h2>
          <p className="mt-1 text-sm text-[var(--dim)]">
            The admin hasn&rsquo;t ticked any sections for your account yet, so there is
            nothing to show here for now. Your subagent code is{" "}
            <span className="font-semibold text-[var(--text)]">{sub.code}</span> — drivers can
            still sign up under you with it. Ask the admin to tick the sections you need.
          </p>
        </div>
      )}

      {data && stats && can("dashboard") && tab === "dashboard" && (
        <div>
          {welcome && (
            <div className="mt-4 flex items-center gap-2 rounded-[var(--radius)] border border-[var(--accent)] bg-[var(--surface)] px-3 py-2.5">
              <svg viewBox="0 0 24 24" className="h-5 w-5 shrink-0 text-[var(--accent)]" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
                <line x1="12" y1="9" x2="12" y2="13" />
                <line x1="12" y1="17" x2="12.01" y2="17" />
              </svg>
              <p className="min-w-0 flex-1 text-sm font-medium text-[var(--text)]">Welcome back, {sub.name}.</p>
              <button
                type="button"
                aria-label="Dismiss welcome message"
                onClick={() => setWelcome(false)}
                className="shrink-0 px-1 text-lg leading-none text-[var(--dim)]"
              >
                ×
              </button>
            </div>
          )}
          <h2 className="mt-5 font-display text-2xl font-extrabold text-[var(--text)]">Today at a glance</h2>
          <p className="mt-1 text-sm text-[var(--dim)]">
            Live operations for your drivers only. You earn 5% of the fare on every order your
            drivers complete — it comes out of the platform&rsquo;s 15% share, so your drivers
            keep their full payout.
          </p>
          <div className="mt-4 grid grid-cols-2 gap-3">
            <AdminStatCard label="Total Orders today" value={String(stats.ordersToday)} sub="All statuses · your drivers" />
            <AdminStatCard label="My Earnings (5%)" value={sgd(stats.earningsCents)} sub="5% of fare / completed order" />
            <AdminStatCard
              label="Driver Payouts Pending"
              value={sgd(stats.payoutsPendingCents)}
              sub={`${stats.payoutRequestCount} request${stats.payoutRequestCount === 1 ? "" : "s"}`}
            />
            <AdminStatCard label="Active Drivers" value={String(stats.activeDrivers)} sub={`of ${stats.totalDrivers} drivers`} />
          </div>

          <div className="mt-4 rounded-2xl border-2 border-[var(--accent)] bg-[var(--surface)] p-4">
            <p className="text-sm text-[var(--dim)]">Your subagent code — drivers enter this when they sign up</p>
            <p className="mt-1 font-display text-3xl font-extrabold tracking-wide text-[var(--text)]">{sub.code}</p>
            {can("add") && (
              <p className="mt-1 text-sm text-[var(--dim)]">
                Or add drivers yourself from the Add driver tab — they&rsquo;re linked to you either way.
              </p>
            )}
          </div>

          <h3 className="mt-6 font-display text-lg font-extrabold text-[var(--text)]">Live Orders</h3>
          {liveOrders.length === 0 ? (
            <p className="mt-2 text-sm text-[var(--dim)]">No orders from your drivers yet — their orders appear here as they take jobs.</p>
          ) : (
            <ul className="mt-3 space-y-3">
              {liveOrders.map((o) => (
                <li key={o.id} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
                  <div className="flex items-center gap-2">
                    <AdminStatusPill status={o.status} />
                    <span className={`ml-auto rounded-full px-2.5 py-1 text-xs font-bold ${
                      o.status === "delivered"
                        ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300"
                        : o.status === "cancelled"
                          ? "bg-neutral-100 text-neutral-500 dark:bg-neutral-800 dark:text-neutral-300"
                          : "bg-[var(--surface-alt)] text-[var(--accent-dark)]"
                    }`}>
                      {STATUS_LABEL[o.status] ?? o.status}
                    </span>
                  </div>
                  <div className="mt-2.5 flex items-baseline justify-between gap-2">
                    <p className="font-display text-base font-extrabold text-[var(--text)]">{orderNo(o.id)}</p>
                    <p className="font-display text-base font-extrabold text-[var(--accent-dark)]">{money(orderFareCents(o.status, o.totalCents))}</p>
                  </div>
                  <p className="mt-1 text-sm text-[var(--dim)]">
                    {shortArea(o.pickupAddress)} → {shortArea(o.dropoffAddress)}
                  </p>
                  <p className="mt-0.5 text-xs text-[var(--dim)]">
                    {vehicleNameFor(o.vehicle)} · {o.driverName ? `Driver: ${o.driverName}` : "Waiting for a driver"} · {fmtAdminDate(o.createdAt)}
                  </p>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-6 text-center text-xs text-[var(--dim)]">
            Signed in as {sub.name} · {sub.username} · {sub.phone}
          </p>
        </div>
      )}

      {data && can("drivers") && tab === "drivers" && (
        <div>
          <h2 className="mt-5 font-display text-2xl font-extrabold text-[var(--text)]">Drivers</h2>
          <p className="mt-1 text-sm text-[var(--dim)]">
            {stats?.activeDrivers ?? 0} of {data.drivers.length} driver{data.drivers.length === 1 ? "" : "s"} under
            you on duty now. They joined with your code {sub.code}, or you added them from the Add
            driver tab.
          </p>
          <AccountsFilterBar
            searchLabel="Search your drivers by name, phone or plate"
            searchPlaceholder="🔍 Search name, phone, plate"
            searchValue={driverSearch}
            onSearchChange={setDriverSearch}
            pills={[
              { key: "all", label: "All" },
              { key: "drivers", label: "Drivers" },
              { key: "customers", label: "Customers" },
              { key: "suspended", label: "Suspended" },
            ]}
            activePill={driverFilter}
            onPillChange={setDriverFilter}
          />
          {data.drivers.length === 0 ? (
            <p className="mt-3 text-sm text-[var(--dim)]">
              No drivers under you yet. Share your subagent code {sub.code} — drivers enter it on
              the driver sign-up page — or add a driver from the Add driver tab.
            </p>
          ) : visibleSubDrivers.length === 0 ? (
            <p className="mt-3 text-sm text-[var(--dim)]">
              No drivers match your search or filter.
            </p>
          ) : (
            <ul className="mt-4 space-y-3">
              {visibleSubDrivers.map((d) => (
                <li key={d.id} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
                  <div className="flex gap-3">
                    <span aria-hidden="true" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--surface-alt)] font-display text-base font-extrabold text-[var(--accent-dark)]">
                      {d.name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("") || "?"}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <p className="min-w-0 flex-1 truncate font-display text-base font-extrabold text-[var(--text)]">{d.name}</p>
                        <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-bold ${d.onDuty ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300" : "bg-neutral-100 text-neutral-500 dark:bg-neutral-800 dark:text-neutral-300"}`}>
                          <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${d.onDuty ? "bg-[var(--green)]" : "bg-neutral-400"}`} />
                          {d.onDuty ? "On duty" : "Offline"}
                        </span>
                        {d.suspended && <SuspendedPill />}
                      </div>
                      <p className="mt-0.5 text-sm text-[var(--dim)]">{d.phone}</p>
                      <p className="text-sm text-[var(--dim)]">
                        {vehicleNameFor(d.vehicle)} · {d.plate}
                      </p>
                      <p className="mt-1 text-xs text-[var(--dim)]">
                        {d.deliveredJobs} completed job{d.deliveredJobs === 1 ? "" : "s"} · {sgd(d.payoutCents)} earned · your 5%: {sgd(d.shareCents)}
                      </p>
                    </div>
                  </div>
                  <ContactButtons phone={d.phone} name={d.name} />
                  <DriverJobUnlockEditor
                    savedUnlocked={d.jobTypesUnlocked}
                    enabledNow={d.jobTypesEnabled}
                    saveUnlocks={async (unlocked) =>
                      await api.subagentSetDriverJobTypeUnlocks({
                        token: session.token,
                        driverId: d.id,
                        unlocked,
                      })
                    }
                    onSaved={() =>
                      void queryClient.invalidateQueries({ queryKey: ["subagent-overview"] })
                    }
                  />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {data && can("orders") && tab === "orders" && (
        <div>
          <h2 className="mt-5 font-display text-2xl font-extrabold text-[var(--text)]">Orders</h2>
          <p className="mt-1 text-sm text-[var(--dim)]">
            {data.orders.length} order{data.orders.length === 1 ? "" : "s"} taken by your drivers, newest first.
          </p>
          {data.orders.length === 0 ? (
            <p className="mt-3 text-sm text-[var(--dim)]">No orders from your drivers yet — orders appear here once one of your drivers takes a job.</p>
          ) : (
            <ul className="mt-4 space-y-3">
              {data.orders.map((o) => (
                <li key={o.id} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
                  <div className="flex items-center gap-2">
                    <p className="font-display text-base font-extrabold text-[var(--text)]">{orderNo(o.id)}</p>
                    <span className="ml-auto">
                      <StatusChip status={o.status} />
                    </span>
                  </div>
                  <p className="mt-2 text-sm text-[var(--text)]">
                    <span className="font-semibold">From:</span> {addrWithUnit(o.pickupAddress, o.pickupUnit)}
                  </p>
                  <p className="mt-0.5 text-sm text-[var(--text)]">
                    <span className="font-semibold">To:</span> {addrWithUnit(o.dropoffAddress, o.dropoffUnit)}
                  </p>
                  <p className="mt-2 text-sm text-[var(--dim)]">
                    {vehicleNameFor(o.vehicle)} · {speedName(o.speed)} · {o.distanceKm.toFixed(1)} km · {fmtAdminDate(o.createdAt)}
                  </p>
                  <p className="mt-0.5 text-sm text-[var(--dim)]">
                    Customer: {o.senderName || "—"}{o.senderPhone ? ` · ${o.senderPhone}` : ""}
                  </p>
                  <div className="mt-2 flex items-baseline justify-between gap-2 border-t border-[var(--border)] pt-2">
                    <p className="text-sm text-[var(--dim)]">
                      {o.driverName
                        ? `Driver: ${o.driverName}${o.driverPlate ? ` · ${o.driverPlate}` : ""}`
                        : "No driver yet"}
                    </p>
                    <p className="font-display text-base font-extrabold text-[var(--accent-dark)]">{money(orderFareCents(o.status, o.totalCents))}</p>
                  </div>
                  <OrderParcelDetails order={o} />
                  <OrderItemPhotos orderId={o.id} pickupPhotoUrl={o.pickupPhotoUrl} deliveryPhotoUrl={o.deliveryPhotoUrl} />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {data && can("customers") && tab === "customers" && (
        <div>
          <h2 className="mt-5 font-display text-2xl font-extrabold text-[var(--text)]">Customers</h2>
          <p className="mt-1 text-sm text-[var(--dim)]">
            {data.customers.length} customer{data.customers.length === 1 ? "" : "s"} from your drivers&rsquo; orders.
            Tap a customer to see all their orders, newest first — tap an order to see its item photos.
          </p>
          <AccountsFilterBar
            searchLabel="Search customers by name or phone"
            searchPlaceholder="Search name or phone"
            searchValue={customerSearch}
            onSearchChange={setCustomerSearch}
            pills={[
              { key: "all", label: "All" },
              { key: "drivers", label: "Drivers" },
              { key: "customers", label: "Customers" },
              { key: "suspended", label: "Suspended" },
            ]}
            activePill={customerFilter}
            onPillChange={setCustomerFilter}
          />
          {data.customers.length === 0 ? (
            <p className="mt-3 text-sm text-[var(--dim)]">No customers yet — customers appear here once your drivers take orders.</p>
          ) : visibleSubCustomers.length === 0 ? (
            <p className="mt-3 text-sm text-[var(--dim)]">No customers match your search or filter.</p>
          ) : (
            <ul className="mt-4 space-y-3">
              {visibleSubCustomers.map((c, i) => (
                <CustomerCard key={`${c.phone}-${c.name}-${i}`} customer={c} />
              ))}
            </ul>
          )}
        </div>
      )}

      {data && stats && can("payments") && tab === "payments" && (
        <div>
          <h2 className="mt-5 font-display text-2xl font-extrabold text-[var(--text)]">Payments</h2>
          <p className="mt-1 text-sm text-[var(--dim)]">
            Your drivers&rsquo; payouts and your own 5% earnings from their completed orders. Per
            order the platform takes 15% of the fare + S$0.50; your 5% of the fare comes out of
            that share, so your drivers keep their full payout.
          </p>
          <div className="mt-4 grid grid-cols-2 gap-3">
            <AdminStatCard label="My earnings (5%)" value={sgd(stats.earningsCents)} sub="5% of fare / completed order" />
            <AdminStatCard
              label="Driver payouts pending"
              value={sgd(stats.payoutsPendingCents)}
              sub={`${stats.payoutRequestCount} request${stats.payoutRequestCount === 1 ? "" : "s"}`}
            />
            <AdminStatCard label="Completed orders" value={String(data.totals.completedOrders)} sub="By your drivers" />
            <AdminStatCard label="My drivers" value={String(stats.totalDrivers)} sub="Signed up under you" />
          </div>

          <h3 className="mt-6 font-display text-lg font-extrabold text-[var(--text)]">Withdrawal requests</h3>
          <p className="mt-1 text-sm text-[var(--dim)]">
            Your drivers cashing out their wallet balance to their bank. Admin approves or
            rejects these on the Admin page.
          </p>
          {data.withdrawals.length === 0 ? (
            <p className="mt-2 text-sm text-[var(--dim)]">No withdrawal requests from your drivers yet.</p>
          ) : (
            <ul className="mt-3 space-y-3">
              {data.withdrawals.map((w) => (
                <li key={w.id} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
                  <div className="flex items-center gap-2">
                    <p className="min-w-0 flex-1 truncate font-display text-base font-extrabold text-[var(--text)]">{w.driverName}</p>
                    <WithdrawalStatusChip status={w.status} />
                  </div>
                  <p className="mt-0.5 text-sm text-[var(--dim)]">
                    {w.driverPlate ? `${w.driverPlate} · ` : ""}Requested {fmtAdminDate(w.createdAt)}
                  </p>
                  <p className="text-sm text-[var(--dim)]">
                    {w.bankName} · {w.bankAccountMasked}
                  </p>
                  <p className="mt-2 font-display text-2xl font-extrabold text-[var(--text)]">{sgd(w.amountCents)}</p>
                  {w.status !== "pending" && w.decidedAt && (
                    <p className="mt-1 text-xs text-[var(--dim)]">
                      {w.status === "paid" ? "Paid" : "Rejected"} {fmtAdminDate(w.decidedAt)}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}

          <h3 className="mt-6 font-display text-lg font-extrabold text-[var(--text)]">Payout requests</h3>
          {data.payouts.length === 0 ? (
            <p className="mt-2 text-sm text-[var(--dim)]">No payouts pending — a driver&rsquo;s payout appears here once they complete a delivery.</p>
          ) : (
            <ul className="mt-3 space-y-3">
              {data.payouts.map((p) => (
                <li key={p.driverId != null ? `driver-${p.driverId}` : `${p.driverName}-${p.driverPlate}`} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
                  <div className="flex items-center gap-2">
                    <p className="min-w-0 flex-1 truncate font-display text-base font-extrabold text-[var(--text)]">{p.driverName}</p>
                    <WithdrawalStatusChip status={p.status} />
                  </div>
                  <p className="mt-0.5 text-sm text-[var(--dim)]">
                    {p.jobs} completed job{p.jobs === 1 ? "" : "s"}
                    {p.driverVehicle ? ` · ${vehicleNameFor(p.driverVehicle)}` : ""}
                    {p.driverPlate ? ` · ${p.driverPlate}` : ""}
                  </p>
                  <p className="text-sm text-[var(--dim)]">
                    {p.bankName && p.bankAccountMasked ? `${p.bankName} · ${p.bankAccountMasked}` : "Bank details not on file"}
                  </p>
                  <p className="mt-2 font-display text-2xl font-extrabold text-[var(--text)]">
                    {sgd(p.status === "paid" ? p.earnedCents : p.amountCents)}
                  </p>
                  {p.status === "paid" ? (
                    <p className="mt-1 text-sm font-medium text-[var(--green)]">
                      Paid{p.paidAt ? ` ${fmtAdminDate(p.paidAt)}` : ""}
                    </p>
                  ) : (
                    p.paidCents > 0 && (
                      <p className="mt-1 text-sm text-[var(--dim)]">
                        {sgd(p.paidCents)} already paid out · {sgd(p.amountCents)} still to pay
                      </p>
                    )
                  )}
                </li>
              ))}
            </ul>
          )}

          <h3 className="mt-6 font-display text-lg font-extrabold text-[var(--text)]">My earnings by order</h3>
          {data.earnings.length === 0 ? (
            <p className="mt-2 text-sm text-[var(--dim)]">No completed orders yet — your 5% appears here once one of your drivers finishes a delivery.</p>
          ) : (
            <ul className="mt-3 space-y-3">
              {data.earnings.map((e) => (
                <li key={e.orderId} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
                  <div className="flex items-baseline justify-between gap-2">
                    <p className="font-display text-base font-extrabold text-[var(--text)]">{orderNo(e.orderId)}</p>
                    <p className="text-xs text-[var(--dim)]">{e.deliveredAt ? fmtAdminDate(e.deliveredAt) : ""}</p>
                  </div>
                  <p className="mt-0.5 text-sm text-[var(--dim)]">Driver: {e.driverName || "—"}</p>
                  <p className="mt-1.5 text-sm text-[var(--text)]">
                    Fare {money(e.totalCents)}{e.discountCents > 0 ? ` · ${e.promoCode || "SG15"} -${money(e.discountCents)}` : ""} · Driver payout{" "}
                    <span className="font-semibold">{money(e.payoutCents)}</span>
                  </p>
                  <p className="mt-0.5 text-sm text-[var(--text)]">
                    Your 5%: <span className="font-semibold">{money(e.shareCents)}</span>
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {tab === "feedback" && (
        <FeedbackSection
          note="Feedback from your own drivers, and customer feedback about orders your drivers took — newest first. Read-only."
          isPending={feedback.isPending}
          isError={feedback.isError}
          errorMessage={
            feedback.error instanceof Error ? feedback.error.message : "The feedback could not be loaded."
          }
          onRetry={() => void feedback.refetch()}
          customerFeedback={feedback.data?.customerFeedback ?? []}
          driverFeedback={feedback.data?.driverFeedback ?? []}
        />
      )}

      {can("add") && tab === "add" && (
        <div>
          <h2 className="mt-5 font-display text-2xl font-extrabold text-[var(--text)]">Add a driver under you</h2>
          <p className="mt-1 text-sm text-[var(--dim)]">
            Fill in the driver&rsquo;s record and set their password. The account is created
            already linked to you ({sub.code}), and the driver logs in on the Driver side with
            their phone number and this password.
          </p>
          {addNotice && (
            <p className="mt-3 rounded-[var(--radius)] bg-emerald-50 px-3 py-2.5 text-sm font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
              {addNotice}
            </p>
          )}
          <div className="mt-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
            <DriverRecordFormFields idPrefix="subagent-add" value={record} onChange={setRecord} hideOwnReferral />
            <div className="mt-5 space-y-3 border-t border-[var(--border)] pt-4">
              <RecordField id="subagent-add-password" label="Driver's password *">
                <input {...FIELDS.subagentAddDriver.password} id="subagent-add-password" type="password" className={recordInputCls} autoComplete="new-password" placeholder="At least 6 characters" value={addPassword} onChange={(e) => setAddPassword(e.target.value)} />
              </RecordField>
            </div>
            {addError && (
              <p role="alert" className="mt-3 rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300">{addError}</p>
            )}
            <button
              type="button"
              onClick={submitAddDriver}
              disabled={addDriver.isPending}
              className="mt-4 w-full rounded-full bg-[var(--accent)] py-3 font-display text-base font-extrabold text-white disabled:opacity-60"
            >
              {addDriver.isPending ? "Saving…" : "Save driver"}
            </button>
          </div>
        </div>
      )}

      {can("profile") && tab === "profile" && (
        <div>
          <h2 className="mt-5 font-display text-2xl font-extrabold text-[var(--text)]">My profile</h2>
          <p className="mt-1 text-sm text-[var(--dim)]">
            Your subagent record — the details you filled in when you signed up. Edit anything
            that changes and tap Save.
          </p>
          <div className="mt-4 space-y-3">
            <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
              <p className="text-sm text-[var(--dim)]">Username — you log in with this</p>
              <p className="mt-0.5 font-display text-lg font-extrabold text-[var(--text)]">{sub.username}</p>
              <p className="mt-2 text-sm text-[var(--dim)]">Your subagent code — drivers enter this when they sign up</p>
              <p className="mt-0.5 font-display text-lg font-extrabold text-[var(--text)]">{sub.code}</p>
            </div>
            {/* The subagent's own referral code, generated by the system
                — separate from the subagent join code above: the join
                code links drivers to this subagent, the referral code
                is the subagent's personal code to hand out. */}
            <ReferralCodeCard
              code={sub.referralCode ?? ""}
              note="Your own referral code, made for you by the system — different from your subagent code above, which drivers use to join you."
            />
          </div>
          {profileSaved && (
            <p className="mt-3 rounded-[var(--radius)] bg-emerald-50 px-3 py-2.5 text-sm font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
              Your details have been saved.
            </p>
          )}
          <div className="mt-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
            {profileDraft ? (
              <>
                <DriverRecordFormFields idPrefix="subagent-profile" value={profileDraft} hideOwnReferral onChange={(next) => { setProfileDraft(next); setProfileSaved(false); }} />
                {profileError && (
                  <p role="alert" className="mt-3 rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300">{profileError}</p>
                )}
                <button
                  type="button"
                  onClick={submitProfile}
                  disabled={saveProfile.isPending}
                  className="mt-4 w-full rounded-full bg-[var(--accent)] py-3 font-display text-base font-extrabold text-white disabled:opacity-60"
                >
                  {saveProfile.isPending ? "Saving…" : "Save"}
                </button>
              </>
            ) : (
              <p className="text-sm text-[var(--dim)]">Loading your details…</p>
            )}
          </div>

          {/* Delete my account — permanent. The confirm step asks for
              the account password before anything is deleted. */}
          <div className="mt-4 rounded-2xl border border-red-300 bg-[var(--surface)] p-5 dark:border-red-900">
            <h3 className="font-display text-lg font-extrabold text-red-700 dark:text-red-400">Delete my account</h3>
            <p className="mt-1 text-sm text-[var(--dim)]">
              This permanently deletes your subagent account and signs you out. Your drivers
              keep their own accounts, orders and payouts — they just won&rsquo;t be linked to
              you any more. Past orders and payouts stay in the admin&rsquo;s records without
              your name, phone number or bank details. This can&rsquo;t be undone.
            </p>
            {!deleteOpen ? (
              <button
                type="button"
                onClick={() => {
                  setDeleteError("");
                  setDeleteOpen(true);
                }}
                className="mt-4 w-full rounded-full border border-red-600 py-3 font-display text-base font-extrabold text-red-700 dark:border-red-500 dark:text-red-400"
              >
                Delete my account
              </button>
            ) : (
              <div className="mt-4">
                <label htmlFor="subagent-delete-password" className="text-sm font-semibold text-[var(--text)]">
                  Enter your password to confirm
                </label>
                <input
                  {...FIELDS.deleteSubagentAccount.password}
                  id="subagent-delete-password"
                  type="password"
                  autoComplete="current-password"
                  placeholder="Your password"
                  value={deletePassword}
                  onChange={(e) => setDeletePassword(e.target.value)}
                  className="mt-1.5 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-base text-[var(--text)]"
                />
                {deleteError && (
                  <p role="alert" className="mt-3 rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300">{deleteError}</p>
                )}
                <div className="mt-4 flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setDeleteOpen(false);
                      setDeletePassword("");
                      setDeleteError("");
                    }}
                    disabled={deleteAccount.isPending}
                    className="flex-1 rounded-full border border-[var(--border)] bg-[var(--surface)] py-3 font-display text-base font-extrabold text-[var(--text)] disabled:opacity-60"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={submitDeleteAccount}
                    disabled={deleteAccount.isPending}
                    className="flex-1 rounded-full bg-red-600 py-3 font-display text-base font-extrabold text-white disabled:opacity-60"
                  >
                    {deleteAccount.isPending ? "Deleting…" : "Yes, delete my account"}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Admin — the SGDELIVERY backend-staff page, modelled on the screenshot the
// user shared: an orange SGDELIVERY header with an Admin badge and a Log
// Out button, tabs for Dashboard, Orders, Drivers, Subagents, Customers
// and Payments,
// and a "Today at a glance" dashboard. Everything on it is computed by the
// getAdminOverview action from this app's real orders and driver accounts.
// It sits behind its own admin login (admin username + password), separate
// from the driver login.
// ---------------------------------------------------------------------------

type AdminOverview = ApiResponse<typeof api, "getAdminOverview">;
type AdminOrder = AdminOverview["orders"][number];
type AdminDriver = AdminOverview["drivers"][number];
type AdminPayout = AdminOverview["payouts"][number];
type AdminProfileRequest = AdminOverview["profileRequests"][number];
type AdminTab =
  | "dashboard"
  | "orders"
  | "drivers"
  | "customers"
  | "subagents"
  | "vehicles"
  | "payments"
  | "missions"
  | "inbox"
  | "feedback"
  | "settings";

// The Admin console's sidebar sections, in the order they appear down
// the sidebar. "payments" keeps its long-standing key; its sidebar
// name is Earnings & Payouts. The icons are small inline line icons in
// the same stroke style as the rest of the app.
function adminNavIcon(path: ReactNode) {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5 shrink-0" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {path}
    </svg>
  );
}

const ADMIN_NAV: { key: AdminTab; label: string; icon: ReactNode }[] = [
  {
    key: "dashboard",
    label: "Dashboard",
    icon: adminNavIcon(
      <>
        <rect x="3" y="3" width="7" height="9" rx="1" />
        <rect x="14" y="3" width="7" height="5" rx="1" />
        <rect x="14" y="12" width="7" height="9" rx="1" />
        <rect x="3" y="16" width="7" height="5" rx="1" />
      </>,
    ),
  },
  {
    key: "orders",
    label: "Orders",
    icon: adminNavIcon(
      <>
        <path d="M21 8l-9-5-9 5v8l9 5 9-5V8z" />
        <path d="M3 8l9 5 9-5" />
        <path d="M12 13v8" />
      </>,
    ),
  },
  {
    key: "drivers",
    label: "Drivers",
    icon: adminNavIcon(
      <>
        <circle cx="9" cy="8" r="3.5" />
        <path d="M2.5 20c.8-3.2 3.4-5 6.5-5s5.7 1.8 6.5 5" />
        <path d="M16 5.2a3.5 3.5 0 0 1 0 5.6" />
        <path d="M17.8 15.4c2 .6 3.2 2 3.7 4.6" />
      </>,
    ),
  },
  {
    key: "customers",
    label: "Customers",
    icon: adminNavIcon(
      <>
        <circle cx="12" cy="8" r="4" />
        <path d="M4 21c.9-3.9 4-6 8-6s7.1 2.1 8 6" />
      </>,
    ),
  },
  {
    key: "subagents",
    label: "Subagents",
    icon: adminNavIcon(
      <>
        <circle cx="6" cy="6" r="2.5" />
        <circle cx="18" cy="6" r="2.5" />
        <circle cx="12" cy="18" r="2.5" />
        <path d="M8 7.5l2.5 8" />
        <path d="M16 7.5l-2.5 8" />
        <path d="M8.5 6h7" />
      </>,
    ),
  },
  {
    key: "vehicles",
    label: "Vehicles & Pricing",
    icon: adminNavIcon(
      <>
        <path d="M5 18H3c-.6 0-1-.4-1-1V7c0-.6.4-1 1-1h10c.6 0 1 .4 1 1v11" />
        <path d="M14 9h4l4 4v4c0 .6-.4 1-1 1h-2" />
        <circle cx="7" cy="18" r="2" />
        <path d="M9 18h6" />
        <circle cx="17" cy="18" r="2" />
      </>,
    ),
  },
  {
    key: "payments",
    label: "Earnings & Payouts",
    icon: adminNavIcon(
      <>
        <path d="M21 12V7H5a2 2 0 0 1 0-4h14v4" />
        <path d="M3 5v14a2 2 0 0 0 2 2h16v-5" />
        <path d="M18 12a2 2 0 0 0 0 4h4v-4z" />
      </>,
    ),
  },
  {
    key: "missions",
    label: "Missions & Promos",
    icon: adminNavIcon(
      <>
        <circle cx="12" cy="12" r="9" />
        <circle cx="12" cy="12" r="5" />
        <circle cx="12" cy="12" r="1" />
      </>,
    ),
  },
  {
    key: "inbox",
    label: "Inbox",
    icon: adminNavIcon(
      <>
        <path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5c-1.5 0-3-.4-4.2-1.1L3 20l1.1-5.3A8.5 8.5 0 1 1 21 11.5z" />
      </>,
    ),
  },
  {
    key: "feedback",
    label: "Feedback",
    icon: adminNavIcon(
      <>
        <path d="M12 3l2.7 5.6 6.1.8-4.5 4.2 1.1 6-5.4-3-5.4 3 1.1-6L3.2 9.4l6.1-.8L12 3z" />
      </>,
    ),
  },
  {
    key: "settings",
    label: "Settings",
    icon: adminNavIcon(
      <>
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.11-1.55 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.64 8.9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34h0A1.7 1.7 0 0 0 10 3.09V3a2 2 0 1 1 4 0v.09c0 .68.4 1.3 1 1.55.61.26 1.32.1 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87v0c.26.61.87 1 1.55 1H21a2 2 0 1 1 0 4h-.09c-.68 0-1.3.4-1.51 1z" />
      </>,
    ),
  },
];

// Order numbers as the backend shows them: SG-00014 for order #14.
function orderNo(id: number): string {
  return `SG-${String(id).padStart(5, "0")}`;
}

function vehicleNameFor(key: string): string {
  return VEHICLES.find((v) => v.key === key)?.name ?? key;
}

function fmtAdminDate(iso: string): string {
  const d = new Date(iso);
  return (
    d.toLocaleDateString("en-SG", { day: "numeric", month: "short" }) +
    ", " +
    d.toLocaleTimeString("en-SG", { hour: "numeric", minute: "2-digit" })
  );
}

// The bold uppercase status pill from the backend screenshot (DELIVERED,
// DRIVER ASSIGNED, …), green for delivered, grey for cancelled.
function AdminStatusPill({ status }: { status: string }) {
  const cls =
    status === "delivered"
      ? "bg-[var(--green)] text-white"
      : status === "cancelled"
        ? "bg-neutral-400 text-white"
        : status === "searching"
          ? "bg-amber-500 text-white"
          : "bg-[var(--accent)] text-white";
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 font-display text-xs font-extrabold tracking-wide ${cls}`}>
      {status === "delivered" && (
        <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4 12.5l5 5L20 6.5" />
        </svg>
      )}
      {(STATUS_LABEL[status] ?? status).toUpperCase()}
    </span>
  );
}

function AdminStatCard({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
      <p className="text-sm text-[var(--dim)]">{label}</p>
      <p className="mt-1 font-display text-3xl font-extrabold text-[var(--text)]">{value}</p>
      <p className="mt-1 text-sm text-[var(--dim)]">{sub}</p>
    </div>
  );
}

// The pickup and delivery photos for one order — the evidence of what
// item was sent when admin needs to investigate a case. Orders carry
// no typed item description, so these photos are what shows the item:
// the photo the driver took at pickup, and the proof-of-delivery photo
// at drop-off. A stage with no photo yet says so plainly.
function OrderPhotosFigures({
  orderId,
  pickupPhotoUrl,
  deliveryPhotoUrl,
}: {
  orderId: number;
  pickupPhotoUrl: string | null;
  deliveryPhotoUrl: string | null;
}) {
  if (!pickupPhotoUrl && !deliveryPhotoUrl) {
    return (
      <p className="mt-2 text-sm text-[var(--dim)]">
        No photos for this order yet — the pickup photo appears once the driver photographs the
        item at pickup, and the delivery photo at drop-off.
      </p>
    );
  }
  return (
    <div className="mt-2 space-y-3">
      {pickupPhotoUrl ? (
        <figure>
          <img
            src={pickupPhotoUrl}
            alt={`Photo of the item taken by the driver at pickup for order ${orderNo(orderId)}`}
            className="max-h-64 w-full rounded-[var(--radius)] border border-[var(--border)] object-cover"
          />
          <figcaption className="mt-1 text-xs text-[var(--dim)]">
            Pickup photo — the item the customer sent, photographed by the driver at pickup.
          </figcaption>
        </figure>
      ) : (
        <p className="text-sm text-[var(--dim)]">No pickup photo for this order yet.</p>
      )}
      {deliveryPhotoUrl ? (
        <figure>
          <img
            src={deliveryPhotoUrl}
            alt={`Photo taken by the driver at drop-off for order ${orderNo(orderId)}, as proof of delivery`}
            className="max-h-64 w-full rounded-[var(--radius)] border border-[var(--border)] object-cover"
          />
          <figcaption className="mt-1 text-xs text-[var(--dim)]">
            Delivery photo — proof of delivery, photographed by the driver at drop-off.
          </figcaption>
        </figure>
      ) : (
        <p className="text-sm text-[var(--dim)]">No delivery photo for this order yet.</p>
      )}
    </div>
  );
}

// A "Show item photos" toggle for an order card on the Orders tab:
// opening it shows the order's pickup and delivery photos, so admin
// can check what item was sent when there is a case to investigate.
// The ERP pass-through block on an admin order card: every gantry the
// driver crossed after pickup (gantry name, crossing time, amount),
// the ERP total, and how it is collected. ERP sits on top of the fare
// and goes 100% to the driver — it is never part of the fare split
// (driver 85% / subagent 5% / admin 10% applies to the fare only).
// Renders nothing when the order has no ERP charges, which includes
// every order from before the ERP columns were added to the database.
function OrderErpCharges({ order }: { order: AdminOrder }) {
  if (order.erpTotalCents <= 0 && order.erpCharges.length === 0) return null;
  return (
    <div className="mt-3 rounded-xl bg-[var(--surface-alt)] p-3">
      <div className="flex items-baseline justify-between gap-2">
        <p className="font-display text-sm font-extrabold text-[var(--text)]">
          <span className="mr-2 rounded bg-[var(--accent)] px-1.5 py-0.5 text-xs font-extrabold text-[var(--on-accent)]">
            ERP
          </span>
          ERP charges
        </p>
        <p className="font-display text-sm font-extrabold text-[var(--text)]">
          {money(order.erpTotalCents)}
        </p>
      </div>
      {order.erpCharges.length > 0 && (
        <ul className="mt-2 space-y-1">
          {order.erpCharges.map((c, i) => (
            <li key={`${c.gantryId}-${c.crossedAt}-${i}`} className="flex items-baseline justify-between gap-2 text-sm">
              <span className="min-w-0 text-[var(--text)]">
                {c.gantryName || c.gantryId || "ERP gantry"}
                {c.crossedAt && (
                  <span className="text-[var(--dim)]"> · {fmtAdminDate(c.crossedAt)}</span>
                )}
              </span>
              <span className="shrink-0 font-semibold text-[var(--text)]">{money(c.amountCents)}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-2 text-xs text-[var(--dim)]">
        Pass-through on top of the fare — 100% to the driver, not part of the fare split.
      </p>
      {order.paymentMethod === "Cash" && (
        <p className="mt-1 text-xs text-[var(--dim)]">
          Collected in cash on delivery: fare after discount {money(order.discountedFareCents ?? order.totalCents)} + ERP{" "}
          {money(order.erpTotalCents)} = {money((order.discountedFareCents ?? order.totalCents) + order.erpTotalCents)}.
        </p>
      )}
      {order.paymentMethod === "Card" && (
        <p className="mt-1 text-xs text-[var(--dim)]">
          Fare already charged by card at booking. ERP {money(order.erpTotalCents)} is an
          additional amount due in cash on delivery.
        </p>
      )}
    </div>
  );
}


function OrderParcelDetails({ order: o }: { order: { itemType?: string; itemLengthCm?: number | null; itemWidthCm?: number | null; itemHeightCm?: number | null; itemWeightKg?: number | null; pickupWindowStart?: string | null; pickupWindowEnd?: string | null; deliveryWindowStart?: string | null; deliveryWindowEnd?: string | null } }) {
  const dims = [o.itemLengthCm, o.itemWidthCm, o.itemHeightCm];
  const size = dims.every((v) => v != null) ? `${dims.join(" × ")} cm (L×W×H)` : dims.some((v) => v != null) ? dims.map((v, i) => v != null ? `${["L","W","H"][i]} ${v} cm` : "").filter(Boolean).join(" · ") : "";
  const win = (a?: string | null, b?: string | null) => a && b ? `${fmtAdminDate(a)} – ${fmtAdminDate(b)}` : "";
  const pickupWindow = win(o.pickupWindowStart, o.pickupWindowEnd);
  const deliveryWindow = win(o.deliveryWindowStart, o.deliveryWindowEnd);
  if (!size && o.itemWeightKg == null && !pickupWindow && !deliveryWindow) return null;
  return (
    <p className="mt-1 text-sm text-[var(--dim)]">
      {[o.itemType && o.itemType !== "Parcel" ? o.itemType : "", size, o.itemWeightKg != null ? `max ${o.itemWeightKg}kg` : "", pickupWindow ? `Pickup ${pickupWindow}` : "", deliveryWindow ? `Delivery ${deliveryWindow}` : ""].filter(Boolean).join(" · ")}
    </p>
  );
}

function OrderItemPhotos({
  orderId,
  pickupPhotoUrl,
  deliveryPhotoUrl,
}: {
  orderId: number;
  pickupPhotoUrl: string | null;
  deliveryPhotoUrl: string | null;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-3 border-t border-[var(--border)] pt-3">
      <button
        type="button"
        aria-expanded={open}
        aria-label={`${open ? "Hide" : "Show"} item photos for order ${orderNo(orderId)}`}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center justify-between gap-2 text-left"
      >
        <span className="font-display text-sm font-extrabold text-[var(--text)]">
          Item photos
          <span className="ml-2 text-xs font-bold text-[var(--dim)]">
            Pickup {pickupPhotoUrl ? "photo saved" : "no photo yet"} · Delivery{" "}
            {deliveryPhotoUrl ? "photo saved" : "no photo yet"}
          </span>
        </span>
        <span aria-hidden="true" className="shrink-0 font-display text-lg font-extrabold text-[var(--accent-dark)]">
          {open ? "▾" : "›"}
        </span>
      </button>
      {open && (
        <OrderPhotosFigures
          orderId={orderId}
          pickupPhotoUrl={pickupPhotoUrl}
          deliveryPhotoUrl={deliveryPhotoUrl}
        />
      )}
    </div>
  );
}

type CustomerSummary = ApiResponse<typeof api, "getAdminOverview">["customers"][number];

// One customer on the Customers tab (Admin and Subagent pages share
// this card; the server scopes the data — a subagent's customers and
// orders come from their own drivers only). Tapping the customer opens
// every order they have done, newest first: order number, date, pickup
// and drop-off, vehicle, fare and status. Tapping an order in that
// list opens its detail with the pickup and delivery photos, so the
// item the customer sent can be checked when there is a case.
function CustomerCard({ customer }: { customer: CustomerSummary }) {
  const [open, setOpen] = useState(false);
  const [openOrderId, setOpenOrderId] = useState<number | null>(null);
  const displayName = customer.name || "Unnamed customer";
  return (
    <li className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
      <button
        type="button"
        aria-expanded={open}
        aria-label={`${open ? "Hide" : "Show"} orders for ${displayName}`}
        onClick={() => setOpen(!open)}
        className="block w-full text-left"
      >
        <div className="flex items-baseline justify-between gap-2">
          <p className="min-w-0 font-display text-base font-extrabold text-[var(--text)]">{displayName}</p>
          <p className="shrink-0 font-display text-base font-extrabold text-[var(--accent-dark)]">{sgd(customer.totalSpentCents)}</p>
        </div>
        <p className="mt-0.5 text-sm text-[var(--dim)]">{customer.phone || "No phone number"}</p>
        <p className="mt-1 flex items-center justify-between gap-2 text-xs text-[var(--dim)]">
          <span>
            {customer.orderCount} order{customer.orderCount === 1 ? "" : "s"}
            {customer.lastOrderAt ? ` · last order ${fmtAdminDate(customer.lastOrderAt)}` : ""}
          </span>
          <span className="shrink-0 font-display text-xs font-extrabold text-[var(--accent-dark)]">
            {open ? "Hide orders ▾" : "See orders ›"}
          </span>
        </p>
      </button>
      <ContactButtons phone={customer.phone} name={displayName} />
      {open && (
        <div className="mt-3 border-t border-[var(--border)] pt-3">
          {customer.orders.length === 0 ? (
            <p className="text-sm text-[var(--dim)]">No orders for this customer yet.</p>
          ) : (
            <ul className="space-y-3">
              {customer.orders.map((o) => {
                const orderOpen = openOrderId === o.id;
                return (
                  <li key={o.id} className="rounded-xl border border-[var(--border)] bg-[var(--surface-alt)] p-3">
                    <button
                      type="button"
                      aria-expanded={orderOpen}
                      aria-label={`${orderOpen ? "Hide" : "Show"} details and item photos for order ${orderNo(o.id)}`}
                      onClick={() => setOpenOrderId(orderOpen ? null : o.id)}
                      className="block w-full text-left"
                    >
                      <div className="flex items-center gap-2">
                        <p className="font-display text-base font-extrabold text-[var(--text)]">{orderNo(o.id)}</p>
                        <span className="ml-auto">
                          <StatusChip status={o.status} />
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-[var(--dim)]">{fmtAdminDate(o.createdAt)}</p>
                      <p className="mt-2 text-sm text-[var(--text)]">
                        <span className="font-semibold">From:</span> {addrWithUnit(o.pickupAddress, o.pickupUnit)}
                      </p>
                      <p className="mt-0.5 text-sm text-[var(--text)]">
                        <span className="font-semibold">To:</span> {addrWithUnit(o.dropoffAddress, o.dropoffUnit)}
                      </p>
                      <p className="mt-2 flex items-baseline justify-between gap-2">
                        <span className="text-sm text-[var(--dim)]">{vehicleNameFor(o.vehicle)}</span>
                        <span className="font-display text-base font-extrabold text-[var(--accent-dark)]">{sgd(orderFareCents(o.status, o.totalCents))}</span>
                      </p>
                      <p className="mt-1 text-xs font-bold text-[var(--accent-dark)]">
                        {orderOpen ? "Hide item photos ▾" : "See item photos ›"}
                      </p>
                    </button>
                    {orderOpen && (
                      <div className="mt-2 border-t border-[var(--border)] pt-2">
                        <p className="font-display text-sm font-extrabold text-[var(--text)]">Item photos</p>
                        <OrderPhotosFigures
                          orderId={o.id}
                          pickupPhotoUrl={o.pickupPhotoUrl}
                          deliveryPhotoUrl={o.deliveryPhotoUrl}
                        />
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </li>
  );
}

type AdminFleetDriver = ApiResponse<typeof api, "getAdminDriverLocations">["drivers"][number];

// The Admin Dashboard's live driver map: every driver currently On Duty
// on a map of Singapore, from the positions the app records for them
// while they are On Duty — saved from the moment they go On Duty and
// refreshed while they stay On Duty (getAdminDriverLocations, admin
// session only). The section polls every 10 seconds and shows when it
// last refreshed. The map itself is always shown once locations have
// loaded — with no positions recorded yet it shows Singapore with no
// markers, and markers appear as positions come in. A driver whose
// position has never been recorded is listed under the map as
// "Location not known yet" — nobody is ever pinned at a guessed spot.
// Tapping a marker or a driver row selects that driver and shows their
// details. An on-duty driver with no recorded position has a
// "Set location" button: the admin taps a point on the map to drop a
// pin for them (adminSetDriverLocation), and the driver's own app
// replaces it with their live position when they next share one.
function AdminDriverMapSection({
  token,
  expanded,
  onExpandedChange,
}: {
  token: string;
  // Full-screen overlay state, owned by the Admin page so both the
  // "Open live map" button above this section and the "Expand map"
  // button on the section itself open the same overlay.
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const locations = useQuery({
    queryKey: ["admin-driver-locations"],
    queryFn: () => api.getAdminDriverLocations({ token }),
    refetchInterval: 10_000,
  });
  // "Set location" flow: the admin picks a point on the map for one
  // on-duty driver who has no recorded position yet. pickingFor is that
  // driver's id while the picker is open; picked is the tapped point,
  // shown as coordinates and only saved on the confirm tap.
  const [pickingFor, setPickingFor] = useState<number | null>(null);
  const [picked, setPicked] = useState<{ lat: number; lng: number } | null>(null);
  const [saveError, setSaveError] = useState("");
  const [savedNote, setSavedNote] = useState("");
  const saveLocation = useMutation({
    mutationFn: async (args: { driverId: number; lat: number; lng: number }) =>
      await api.adminSetDriverLocation({
        token,
        driverId: args.driverId,
        lat: args.lat,
        lng: args.lng,
      }),
    onSuccess: () => {
      setSaveError("");
      setSavedNote("Location saved — the driver's pin is on the map.");
      setPickingFor(null);
      setPicked(null);
      void queryClient.invalidateQueries({ queryKey: ["admin-driver-locations"] });
    },
    onError: (e) =>
      setSaveError(e instanceof Error ? e.message : "Could not save that location."),
  });
  const startPicking = (driverId: number) => {
    setSelectedId(driverId);
    setPickingFor(driverId);
    setPicked(null);
    setSaveError("");
    setSavedNote("");
  };
  const stopPicking = () => {
    setPickingFor(null);
    setPicked(null);
    setSaveError("");
  };
  // Keep the "updated … ago" labels and the refresh clock honest between
  // polls: tick once a second while the section is on screen.
  useEffect(() => {
    const t = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);

  // Full-screen overlay behaviour: Esc closes it, the page behind it
  // does not scroll while it is open (so closing returns to the
  // Dashboard exactly where the admin was), and focus lands on the
  // overlay's Close button when it opens and returns to the Expand
  // button when it closes. The callback is read through a ref so this
  // effect only runs when the overlay opens or closes — not on the
  // once-a-second tick above.
  const onExpandedChangeRef = useRef(onExpandedChange);
  onExpandedChangeRef.current = onExpandedChange;
  const expandButtonRef = useRef<HTMLButtonElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const closeExpanded = () => {
    onExpandedChangeRef.current(false);
    window.setTimeout(() => expandButtonRef.current?.focus(), 0);
  };
  useEffect(() => {
    if (!expanded) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onExpandedChangeRef.current(false);
        window.setTimeout(() => expandButtonRef.current?.focus(), 0);
      }
    };
    document.addEventListener("keydown", onKey);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeButtonRef.current?.focus();
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previousOverflow;
    };
  }, [expanded]);

  const drivers = locations.data?.drivers ?? [];
  const located = drivers.filter(
    (d): d is AdminFleetDriver & { lat: number; lng: number } => d.lat != null && d.lng != null,
  );
  const selected = drivers.find((d) => d.id === selectedId) ?? null;
  const pickingDriver = pickingFor != null ? (drivers.find((d) => d.id === pickingFor) ?? null) : null;
  // If the driver being placed goes off duty (or a refresh shows they
  // now have a position of their own), the picker no longer applies —
  // close it rather than save a point for the wrong state.
  useEffect(() => {
    if (pickingFor == null) return;
    const target = drivers.find((d) => d.id === pickingFor);
    if (locations.data && (!target || target.lat != null)) stopPicking();
    // stopPicking only clears picker state; drivers/pickingFor are the
    // inputs that decide.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drivers, pickingFor, locations.data]);
  const refreshedAt =
    locations.dataUpdatedAt > 0
      ? new Date(locations.dataUpdatedAt).toLocaleTimeString("en-SG", {
          hour: "numeric",
          minute: "2-digit",
          second: "2-digit",
        })
      : null;

  // The pieces under the map — the saved note, the Set location
  // confirm panel, the selected-driver card and the driver list — are
  // rendered by these helpers so the section on the page and the
  // full-screen overlay share the one live state above: same pins,
  // same selection, same picker, same 10-second query.
  const refreshedLabel = locations.isFetching
    ? "Refreshing…"
    : refreshedAt
      ? `Refreshed ${refreshedAt}`
      : "Refreshing…";
  const renderOnDutyPill = () => (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">
      <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-[var(--green)]" />
      {drivers.length} on duty
    </span>
  );
  const renderLoadState = () => (
    <>
      {locations.isPending && (
        <p className="mt-3 text-sm text-[var(--dim)]">Loading driver locations…</p>
      )}
      {locations.isError && (
        <div className="mt-3">
          <p role="alert" className="rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300">
            {locations.error instanceof Error
              ? locations.error.message
              : "The driver locations could not be loaded."}
          </p>
          <button
            type="button"
            onClick={() => locations.refetch()}
            className="mt-2 rounded-full bg-[var(--accent)] px-5 py-2.5 font-display text-sm font-extrabold text-white"
          >
            Try again
          </button>
        </div>
      )}
    </>
  );
  const renderMap = (large: boolean) =>
    locations.data ? (
      <div className="mt-3">
        {pickingDriver ? (
          <FleetMapPicker
            key={pickingDriver.id}
            drivers={located.map((d) => ({ id: d.id, name: d.name, lat: d.lat, lng: d.lng }))}
            picked={picked}
            onPick={(point) => {
              setPicked(point);
              setSaveError("");
            }}
            large={large}
          />
        ) : (
          <FleetMap
            drivers={located.map((d) => ({ id: d.id, name: d.name, lat: d.lat, lng: d.lng }))}
            selectedId={selectedId}
            onSelect={setSelectedId}
            large={large}
          />
        )}
      </div>
    ) : null;
  const renderSavedNote = () =>
    savedNote && !pickingDriver ? (
      <p role="status" className="mt-3 rounded-[var(--radius)] bg-emerald-50 px-3 py-2.5 text-sm font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
        {savedNote}
      </p>
    ) : null;
  const renderPickerPanel = () =>
    pickingDriver ? (
      <div className="mt-3 rounded-2xl border-2 border-[var(--accent)] bg-[var(--surface)] p-4">
        <p className="font-display text-base font-extrabold text-[var(--text)]">
          Set location for {pickingDriver.name || "Driver"}
        </p>
        <p className="mt-1 text-sm text-[var(--dim)]">
          Tap a point on the map above to drop the pin where this driver is.
        </p>
        {picked ? (
          <p className="mt-2 text-sm text-[var(--text)]">
            Picked point:{" "}
            <span className="font-semibold">
              {picked.lat.toFixed(5)}, {picked.lng.toFixed(5)}
            </span>
          </p>
        ) : (
          <p className="mt-2 text-sm text-[var(--dim)]">No point picked yet.</p>
        )}
        {saveError && (
          <p role="alert" className="mt-2 rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300">
            {saveError}
          </p>
        )}
        <div className="mt-3 flex gap-2">
          <button
            type="button"
            disabled={!picked || saveLocation.isPending}
            onClick={() =>
              picked &&
              saveLocation.mutate({
                driverId: pickingDriver.id,
                lat: picked.lat,
                lng: picked.lng,
              })
            }
            className="flex-1 rounded-full bg-[var(--accent)] py-2.5 font-display text-sm font-extrabold text-white disabled:opacity-60"
          >
            {saveLocation.isPending ? "Saving…" : "Set location"}
          </button>
          <button
            type="button"
            disabled={saveLocation.isPending}
            onClick={stopPicking}
            className="rounded-full border border-[var(--border)] px-5 py-2.5 font-display text-sm font-extrabold text-[var(--dim)] disabled:opacity-60"
          >
            Cancel
          </button>
        </div>
        <p className="mt-2 text-xs text-[var(--dim)]">
          The driver&rsquo;s own app will replace this with their live position when they
          next share one.
        </p>
      </div>
    ) : null;
  const renderBelowMap = () =>
    locations.data ? (
      <>
        {drivers.length === 0 && (
          <p className="mt-3 rounded-[var(--radius)] bg-[var(--surface-alt)] px-3 py-2.5 text-sm text-[var(--dim)]">
            No drivers are on duty right now — drivers appear here as soon as they go online.
          </p>
        )}

        {drivers.length > 0 && (
          <>
            {located.length === 0 && (
              <p className="mt-3 rounded-[var(--radius)] bg-[var(--surface-alt)] px-3 py-2.5 text-sm text-[var(--dim)]">
                No positions recorded yet for the drivers on duty — they are listed below, and
                their markers appear on the map as soon as a position is recorded.
              </p>
            )}

            {selected && (
              <div className="mt-3 rounded-2xl border-2 border-[var(--green)] bg-[var(--surface)] p-4">
                <div className="flex items-center gap-2">
                  <p className="min-w-0 flex-1 truncate font-display text-base font-extrabold text-[var(--text)]">
                    {selected.name || "Driver"}
                  </p>
                  <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">
                    <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-[var(--green)]" />
                    On duty
                  </span>
                  <button
                    type="button"
                    aria-label={`Close details for ${selected.name || "this driver"}`}
                    onClick={() => setSelectedId(null)}
                    className="shrink-0 px-1 text-lg leading-none text-[var(--dim)]"
                  >
                    ×
                  </button>
                </div>
                <p className="mt-1 text-sm text-[var(--dim)]">
                  {vehicleNameFor(selected.vehicle)}
                  {selected.plate ? ` · ${selected.plate}` : ""}
                </p>
                <p className="mt-0.5 text-sm text-[var(--dim)]">
                  {selected.locationUpdatedAt
                    ? `Last location recorded ${timeAgo(selected.locationUpdatedAt, nowMs)} · ${fmtAdminDate(selected.locationUpdatedAt)}`
                    : "Location not known yet — no position has been recorded for this driver."}
                </p>
                {selected.lat == null && pickingFor !== selected.id && (
                  <button
                    type="button"
                    onClick={() => startPicking(selected.id)}
                    className="mt-3 rounded-full bg-[var(--accent)] px-5 py-2.5 font-display text-sm font-extrabold text-white"
                  >
                    Set location
                  </button>
                )}
              </div>
            )}

            <ul className="mt-3 space-y-2">
              {drivers.map((d) => {
                const isSelected = d.id === selectedId;
                return (
                  <li key={d.id}>
                    <button
                      type="button"
                      aria-pressed={isSelected}
                      aria-label={`Show details for ${d.name || "driver"} — ${vehicleNameFor(d.vehicle)}${d.plate ? `, plate ${d.plate}` : ""}, on duty, ${
                        d.locationUpdatedAt
                          ? `location last recorded ${timeAgo(d.locationUpdatedAt, nowMs)}`
                          : "location not known yet"
                      }`}
                      onClick={() => setSelectedId(isSelected ? null : d.id)}
                      className={`flex w-full items-center gap-3 rounded-2xl border bg-[var(--surface)] px-3 py-2.5 text-left ${
                        isSelected ? "border-[var(--green)]" : "border-[var(--border)]"
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--surface-alt)] font-display text-sm font-extrabold text-[var(--accent-dark)]"
                      >
                        {d.name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("") || "?"}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-bold text-[var(--text)]">
                          {d.name || "Driver"}
                        </span>
                        <span className="block truncate text-sm text-[var(--dim)]">
                          {vehicleNameFor(d.vehicle)}
                          {d.plate ? ` · ${d.plate}` : ""}
                        </span>
                      </span>
                      <span className="shrink-0 text-right text-xs font-medium text-[var(--dim)]">
                        {d.locationUpdatedAt ? (
                          <>
                            <span className="block font-bold text-[var(--green)]">On duty</span>
                            <span className="block">Updated {timeAgo(d.locationUpdatedAt, nowMs)}</span>
                          </>
                        ) : (
                          <>
                            <span className="block font-bold text-[var(--green)]">On duty</span>
                            <span className="block">Location not known yet</span>
                          </>
                        )}
                      </span>
                    </button>
                    {d.lat == null &&
                      (pickingFor === d.id ? (
                        <p className="mt-1.5 px-1 text-xs font-medium text-[var(--dim)]">
                          Setting location — tap a point on the map above.
                        </p>
                      ) : (
                        <button
                          type="button"
                          aria-label={`Set location for ${d.name || "driver"}`}
                          onClick={() => startPicking(d.id)}
                          className="mt-1.5 w-full rounded-full border border-[var(--accent)] py-2 font-display text-sm font-extrabold text-[var(--accent-dark)]"
                        >
                          Set location
                        </button>
                      ))}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </>
    ) : null;

  return (
    <section aria-label="Live driver map" className="mt-6">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-display text-lg font-extrabold text-[var(--text)]">Live driver map</h3>
        {renderOnDutyPill()}
        <span className="ml-auto shrink-0 text-xs text-[var(--dim)]">{refreshedLabel}</span>
        <button
          type="button"
          ref={expandButtonRef}
          onClick={() => onExpandedChange(true)}
          aria-haspopup="dialog"
          aria-expanded={expanded}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-[var(--accent)] px-4 py-2 font-display text-sm font-extrabold text-white"
        >
          <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M15 3h6v6" />
            <path d="M9 21H3v-6" />
            <path d="M21 3l-7 7" />
            <path d="M3 21l7-7" />
          </svg>
          Expand map
        </button>
      </div>
      <p className="mt-1 text-sm text-[var(--dim)]">
        Where the vehicles online now are, from the positions recorded while they are
        on duty. Refreshes on its own every 10 seconds.
      </p>

      {renderLoadState()}
      {renderMap(false)}
      {renderSavedNote()}
      {renderPickerPanel()}

      {renderBelowMap()}

      {expanded && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Live driver map, full screen"
          className="fixed inset-0 z-[90] flex flex-col bg-[var(--bg)]"
        >
          <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border)] bg-[var(--surface)] px-4 py-3 sm:px-6">
            <h3 className="font-display text-lg font-extrabold text-[var(--text)]">Live driver map</h3>
            {renderOnDutyPill()}
            <span className="ml-auto shrink-0 text-xs text-[var(--dim)]">{refreshedLabel}</span>
            <button
              type="button"
              ref={closeButtonRef}
              onClick={closeExpanded}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-[var(--accent)] px-4 py-2 font-display text-sm font-extrabold text-white"
            >
              <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
                <path d="M6 6l12 12" />
                <path d="M18 6L6 18" />
              </svg>
              Close
            </button>
          </div>
          <div className="flex-1 overflow-y-auto px-4 py-4 sm:px-6">
            <div className="mx-auto w-full max-w-6xl">
              <p className="text-sm text-[var(--dim)]">
                Where the vehicles online now are, from the positions recorded while they are
                on duty. Refreshes on its own every 10 seconds.
              </p>
              {renderLoadState()}
              {renderMap(true)}
              {renderSavedNote()}
              {renderPickerPanel()}
              {renderBelowMap()}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

// One driver's profile-change request on the Admin Drivers tab. Pending
// requests wait on the admin: apply the change with the profile editor
// on the driver's card below, then mark the request done here.
// The Admin Payments tab's payout approval for one driver. Tapping
// Approve payout opens a confirm step naming the driver, the amount and
// where the money will go — the driver's saved bank account, or a clear
// warning when they have no bank details on file. When HitPay is
// connected and the driver has bank details on file, approving sends
// the money through HitPay to that bank account (from the HitPay
// balance) and the confirm step says so; otherwise approving records
// the payout as Paid in the app only, and the confirm step says plainly
// that no HitPay transfer will be sent and why. If HitPay refuses the
// transfer, the server records nothing — the error shows here and the
// payout stays pending.
function AdminPayoutActions({
  token,
  payout,
  hitpaySaved,
}: {
  token: string;
  payout: AdminPayout;
  hitpaySaved: boolean;
}) {
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const approve = useMutation({
    mutationFn: async () =>
      await api.approvePayout({ token, driverId: payout.driverId ?? 0 }),
    onSuccess: (res) => {
      setError("");
      setDone(
        res.hitpaySent
          ? `Payout of ${sgd(res.amountCents)} sent through HitPay — transfer ${res.hitpayRef ?? ""} (${res.hitpayStatus ?? "sent"}).`
          : `Payout of ${sgd(res.amountCents)} approved — recorded as paid in the app. ${res.note}`,
      );
      setConfirming(false);
      void queryClient.invalidateQueries({ queryKey: ["admin-overview"] });
    },
    onError: (e) =>
      setError(e instanceof Error ? e.message : "Could not approve this payout."),
  });
  const hasBank = payout.bankName !== "" && payout.bankAccountMasked !== "";
  const willSendHitPay = hitpaySaved && hasBank;
  return (
    <div className="mt-3 border-t border-[var(--border)] pt-3">
      {done && (
        <p role="status" className="mb-2 rounded-[var(--radius)] bg-emerald-50 px-3 py-2.5 text-sm font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
          {done}
        </p>
      )}
      {error && (
        <p role="alert" className="mb-2 rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300">
          {error}
        </p>
      )}
      {!confirming ? (
        <button
          type="button"
          onClick={() => {
            setConfirming(true);
            setError("");
            setDone("");
          }}
          className="w-full rounded-full bg-[var(--green)] py-2.5 font-display text-sm font-extrabold text-white"
        >
          Approve payout
        </button>
      ) : (
        <div>
          <p className="text-sm text-[var(--text)]">
            Approve a payout of{" "}
            <span className="font-display font-extrabold">{sgd(payout.amountCents)}</span> to{" "}
            <span className="font-semibold">{payout.driverName}</span>?
          </p>
          {hasBank ? (
            <p className="mt-1.5 text-sm text-[var(--dim)]">
              It will go to the driver&rsquo;s saved bank account:{" "}
              <span className="font-semibold text-[var(--text)]">
                {payout.bankName} · {payout.bankAccountMasked}
              </span>
            </p>
          ) : (
            <p role="alert" className="mt-2 rounded-[var(--radius)] bg-amber-50 px-3 py-2.5 text-sm font-medium text-amber-800 dark:bg-amber-950 dark:text-amber-200">
              No bank account on file for this driver — there is no bank account to send this
              payout to. The driver must save their bank details first (Driver side → Wallet →
              Bank details) before any real payout can reach them.
            </p>
          )}
          {willSendHitPay ? (
            <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
              Approving sends this money through HitPay to the driver&rsquo;s bank account via
              FAST — it comes out of your HitPay balance — and records the payout as paid.
              HitPay&rsquo;s transfer reference will show on this card and in the
              driver&rsquo;s Wallet. If HitPay refuses the transfer, nothing is recorded as
              paid and the payout stays pending.
            </p>
          ) : (
            <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
              Approving records this payout as paid in this app only — no HitPay transfer will
              be sent
              {!hitpaySaved && (
                <>, because HitPay isn&rsquo;t connected yet (Settings → HitPay connection)</>
              )}
              {hitpaySaved && !hasBank && (
                <>, because this driver has no bank details on file</>
              )}
              .
            </p>
          )}
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              disabled={approve.isPending}
              onClick={() => approve.mutate()}
              className="flex-1 rounded-full bg-[var(--green)] py-2.5 font-display text-sm font-extrabold text-white disabled:opacity-60"
            >
              {approve.isPending
                ? willSendHitPay
                  ? "Sending via HitPay…"
                  : "Approving…"
                : willSendHitPay
                  ? "Confirm — send via HitPay"
                  : "Confirm — approve payout"}
            </button>
            <button
              type="button"
              disabled={approve.isPending}
              onClick={() => setConfirming(false)}
              className="rounded-full border border-[var(--border)] px-5 py-2.5 font-display text-sm font-extrabold text-[var(--dim)] disabled:opacity-60"
            >
              Back
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// The Admin Orders tab's job controls for one order: Reassign moves the
// job to another registered driver (it becomes that driver's accepted
// job, with the route, fare and payment unchanged), and Cancel cancels
// the job after a confirm step. Shown only while the job is still live
// (searching, accepted, at pickup, picked up) — delivered and cancelled
// orders get no controls, and the server refuses them too.
function AdminOrderActions({
  token,
  order,
  drivers,
  assignLabel = "Reassign",
}: {
  token: string;
  order: AdminOrder;
  drivers: AdminDriver[];
  assignLabel?: string;
}) {
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<"none" | "reassign" | "cancel">("none");
  const [driverId, setDriverId] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const reassign = useMutation({
    mutationFn: async (id: number) =>
      await api.adminReassignOrder({ token, orderId: order.id, driverId: id }),
    onSuccess: (_res, id) => {
      const d = drivers.find((x) => x.id === id);
      setError("");
      setDone(`Job assigned to ${d ? d.name : "the new driver"}.`);
      setMode("none");
      setDriverId("");
      void queryClient.invalidateQueries({ queryKey: ["admin-overview"] });
    },
    onError: (e) =>
      setError(e instanceof Error ? e.message : "Could not reassign this job."),
  });
  const cancel = useMutation({
    mutationFn: async () => await api.adminCancelOrder({ token, orderId: order.id }),
    onSuccess: () => {
      setError("");
      setDone("Job cancelled.");
      setMode("none");
      void queryClient.invalidateQueries({ queryKey: ["admin-overview"] });
    },
    onError: (e) =>
      setError(e instanceof Error ? e.message : "Could not cancel this job."),
  });
  const busy = reassign.isPending || cancel.isPending;
  // The driver currently on the job, matched the same way the server
  // attributes orders (same plate, else same name) — they are listed in
  // the picker but can't be picked again.
  const currentDriver = order.driverName
    ? (drivers.find(
        (d) =>
          order.driverPlate &&
          d.plate &&
          d.plate.toLowerCase() === order.driverPlate.toLowerCase(),
      ) ??
      drivers.find((d) => d.name.toLowerCase() === (order.driverName ?? "").toLowerCase()))
    : undefined;
  return (
    <div className="mt-3 border-t border-[var(--border)] pt-3">
      {done && (
        <p role="status" className="mb-2 rounded-[var(--radius)] bg-emerald-50 px-3 py-2.5 text-sm font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
          {done}
        </p>
      )}
      {error && (
        <p role="alert" className="mb-2 rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300">
          {error}
        </p>
      )}
      {mode === "none" && (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => {
              setMode("reassign");
              setError("");
              setDone("");
            }}
            className="rounded-full border border-[var(--accent)] px-4 py-2 font-display text-sm font-extrabold text-[var(--accent-dark)]"
          >
            {assignLabel}
          </button>
          <button
            type="button"
            onClick={() => {
              setMode("cancel");
              setError("");
              setDone("");
            }}
            className="rounded-full border border-red-300 px-4 py-2 font-display text-sm font-extrabold text-red-600 dark:border-red-800 dark:text-red-400"
          >
            Cancel job
          </button>
        </div>
      )}
      {mode === "reassign" && (
        <div>
          <label htmlFor={`reassign-driver-${order.id}`} className="text-sm font-semibold text-[var(--text)]">
            {assignLabel} this job to
          </label>
          {drivers.length === 0 ? (
            <p className="mt-1 text-sm text-[var(--dim)]">
              No drivers have signed up yet — a driver appears here once they register on the Driver side.
            </p>
          ) : (
            <select
              id={`reassign-driver-${order.id}`}
              value={driverId}
              onChange={(e) => setDriverId(e.target.value)}
              className="mt-1.5 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-base text-[var(--text)]"
            >
              <option value="">Choose a driver…</option>
              {drivers.map((d) => (
                <option key={d.id} value={d.id} disabled={currentDriver?.id === d.id}>
                  {d.name} · {vehicleNameFor(d.vehicle)} · {d.plate}
                  {d.onDuty ? " · On duty" : " · Offline"}
                  {currentDriver?.id === d.id ? " (current driver)" : ""}
                </option>
              ))}
            </select>
          )}
          <div className="mt-2.5 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy || driverId === ""}
              onClick={() => reassign.mutate(Number(driverId))}
              className="rounded-full bg-[var(--accent)] px-5 py-2 font-display text-sm font-extrabold text-white disabled:opacity-50"
            >
              {reassign.isPending ? "Saving…" : `Confirm ${assignLabel.toLowerCase()}`}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setMode("none")}
              className="rounded-full border border-[var(--border)] px-5 py-2 font-display text-sm font-extrabold text-[var(--dim)] disabled:opacity-50"
            >
              Back
            </button>
          </div>
        </div>
      )}
      {mode === "cancel" && (
        <div>
          <p className="text-sm text-[var(--text)]">
            Cancel {orderNo(order.id)}? It leaves the driver&rsquo;s lists and the
            customer sees it as cancelled. This can&rsquo;t be undone.
          </p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => cancel.mutate()}
              className="rounded-full bg-red-600 px-5 py-2 font-display text-sm font-extrabold text-white disabled:opacity-50"
            >
              {cancel.isPending ? "Cancelling…" : "Yes, cancel this job"}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setMode("none")}
              className="rounded-full border border-[var(--border)] px-5 py-2 font-display text-sm font-extrabold text-[var(--dim)] disabled:opacity-50"
            >
              Keep job
            </button>
          </div>
        </div>
      )}
    </div>
  );
}


// Admin Orders: Foodpanda-style operations table (26 Dec 2026 design).
// Real orders only. Time pills use the order's own pickup/delivery
// window or scheduled pickup when present; otherwise they show honest
// elapsed waiting / on-the-way time, never an invented deadline.
type AdminOrderTab = "progress" | "pending" | "completed" | "cancelled" | "all";
function sgDateKey(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Singapore", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}
function orderCollectCents(o: AdminOrder): number {
  if (o.status === "cancelled") return 0;
  return (o.collectCents ?? (o.paymentMethod === "Card" ? 0 : o.discountedFareCents)) + o.erpTotalCents;
}
function orderTimePill(o: AdminOrder, now: number): { label: string; cls: string } {
  const red = "bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300";
  const amber = "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300";
  const green = "bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300";
  const blue = "bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300";
  const grey = "bg-neutral-200 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300";
  if (o.status === "delivered") return { label: "Done", cls: green };
  if (o.status === "cancelled") return { label: "Cancelled", cls: grey };
  const targetIso = o.status === "picked_up"
    ? o.deliveryWindowEnd
    : o.pickupWindowEnd ?? o.scheduledAt;
  const target = targetIso ? Date.parse(targetIso) : NaN;
  if (Number.isFinite(target)) {
    const mins = Math.round((target - now) / 60000);
    if (mins < 0) return { label: `Late ${Math.abs(mins)} min`, cls: red };
    if (mins <= 15) return { label: `${mins} min left`, cls: amber };
    return { label: `${mins} min left`, cls: green };
  }
  const startIso = o.status === "picked_up" ? o.pickedUpAt ?? o.createdAt
    : o.status === "searching" ? o.createdAt
    : o.acceptedAt ?? o.createdAt;
  const mins = Math.max(0, Math.floor((now - Date.parse(startIso)) / 60000));
  if (o.status === "searching") return { label: mins >= 1 ? `Waiting ${mins} min` : "Waiting", cls: mins >= 10 ? red : mins >= 5 ? amber : blue };
  if (o.status === "picked_up") return { label: `${mins} min on way`, cls: mins >= 60 ? amber : blue };
  return { label: `${mins} min`, cls: mins >= 30 ? amber : blue };
}

// Read-only customer↔driver order chat for admin investigation.
// Admin never sends as customer/driver from here.
function AdminOrderChatView({ orderId }: { orderId: number }) {
  const [open, setOpen] = useState(false);
  const chat = useQuery({ queryKey: ["messages", orderId], queryFn: () => api.listMessages({ orderId }), enabled: open, refetchInterval: open ? 4000 : false });
  const list = chat.data?.messages ?? [];
  return (
    <div className="mt-3 border-t border-[var(--border)] pt-3">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="font-display text-sm font-extrabold text-[var(--text)]">
        Order chat <span className="text-xs text-[var(--accent-dark)]">{open ? "Hide ▾" : "Show ›"}</span>
      </button>
      {open && (
        <div className="mt-2 max-h-56 space-y-2 overflow-y-auto rounded-xl bg-[var(--surface-alt)] p-3">
          {chat.isPending ? <p className="text-sm text-[var(--dim)]">Loading chat…</p>
          : list.length === 0 ? <p className="text-sm text-[var(--dim)]">No customer–driver messages on this order.</p>
          : list.map((m) => (
            <p key={m.id} className="text-sm text-[var(--text)]">
              <span className="font-bold">{m.sender === "driver" ? "Driver" : "Customer"}:</span> {m.body}
              <span className="ml-2 text-xs text-[var(--dim)]">{fmtClock(m.createdAt)}</span>
            </p>))}
        </div>
      )}
    </div>
  );
}
function AdminOrderDetail({ token, order: o, drivers }: { token: string; order: AdminOrder; drivers: AdminDriver[] }) {
  return (
    <div className="text-left">
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <p className="text-sm text-[var(--text)]"><span className="font-semibold">From:</span> {addrWithUnit(o.pickupAddress, o.pickupUnit)}</p>
          <p className="mt-1 text-sm text-[var(--text)]"><span className="font-semibold">To:</span> {addrWithUnit(o.dropoffAddress, o.dropoffUnit)}</p>
          {o.stops.length > 0 && <p className="mt-1 text-sm text-[var(--dim)]">Stops: {o.stops.map((x) => x.address).join(" · ")}</p>}
          <p className="mt-2 text-sm text-[var(--dim)]">{vehicleNameFor(o.vehicle)} · {speedName(o.speed)} · {o.distanceKm.toFixed(1)} km · Placed {fmtAdminDate(o.createdAt)}{o.scheduledAt ? ` · Pickup ${fmtAdminDate(o.scheduledAt)}` : ""}</p>
          <OrderParcelDetails order={o} />
        </div>
        <div>
          <p className="text-sm text-[var(--text)]">Customer: {o.senderName || "—"}{o.senderPhone ? ` · ${o.senderPhone}` : ""}</p>
          <ContactButtons phone={o.senderPhone} name={o.senderName || "customer"} />
          <p className="mt-2 text-sm text-[var(--text)]">Recipient: {o.recipientName || "—"}{o.recipientPhone ? ` · ${o.recipientPhone}` : ""}</p>
          <ContactButtons phone={o.recipientPhone} name={o.recipientName || "recipient"} />
          <p className="mt-2 text-sm text-[var(--dim)]">{o.driverName ? `Driver: ${o.driverName}${o.driverPlate ? ` · ${o.driverPlate}` : ""}` : "No driver yet"} · {paymentMethodLabel(o as unknown as Order)}</p>
          <p className="mt-1 text-sm text-[var(--dim)]">Fare {money(o.totalCents)}{o.discountCents > 0 ? ` − ${o.promoCode || "SG15"} ${money(o.discountCents)} = ${money(o.discountedFareCents)}` : ""}{o.erpTotalCents > 0 ? ` + ERP ${money(o.erpTotalCents)}` : ""} · Collect {money(orderCollectCents(o))}</p>
          {o.status === "cancelled" && (o.cancelledBy || o.cancelReason || o.refundNeeded) && <p className="mt-1 text-sm text-[var(--dim)]">Cancelled{o.cancelledBy ? ` by ${o.cancelledBy}` : ""}{o.cancelReason ? `: ${o.cancelReason}` : ""}{o.refundNeeded ? " · Card refund needed" : ""}</p>}
        </div>
      </div>
      <OrderErpCharges order={o} />
      <OrderItemPhotos orderId={o.id} pickupPhotoUrl={o.pickupPhotoUrl} deliveryPhotoUrl={o.deliveryPhotoUrl} />
      <AdminOrderChatView orderId={o.id} />
      {o.status !== "delivered" && o.status !== "cancelled" && (
        <AdminOrderActions token={token} order={o} drivers={drivers} assignLabel={o.driverName ? "Reassign" : "Assign"} />
      )}
    </div>
  );
}
function AdminOrdersSection({ token, orders, drivers, onRefresh, refreshing }: {
  token: string; orders: AdminOrder[]; drivers: AdminDriver[]; onRefresh: () => void; refreshing: boolean;
}) {
  const [tab, setTab] = useState<AdminOrderTab>("progress");
  const [search, setSearch] = useState("");
  const [date, setDate] = useState("all");
  const [status, setStatus] = useState("all");
  const [vehicle, setVehicle] = useState("all");
  const [driver, setDriver] = useState("all");
  const [openId, setOpenId] = useState<number | null>(null);
  const [showCount, setShowCount] = useState(50);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(t); }, []);
  const todayKey = sgDateKey(new Date(now));
  const inProgress = orders.filter((o) => ["accepted", "at_pickup", "picked_up"].includes(o.status));
  const pending = orders.filter((o) => o.status === "searching");
  const completedToday = orders.filter((o) => o.status === "delivered" && o.deliveredAt && sgDateKey(new Date(o.deliveredAt)) === todayKey);
  const collectToday = orders.filter((o) => sgDateKey(new Date(o.createdAt)) === todayKey).reduce((sum, o) => sum + orderCollectCents(o), 0);
  const tabOrders = orders.filter((o) =>
    tab === "all" ? true : tab === "progress" ? inProgress.includes(o) : tab === "pending" ? o.status === "searching"
    : tab === "completed" ? o.status === "delivered" : o.status === "cancelled");
  const q = search.trim().toLowerCase();
  const filtered = tabOrders.filter((o) => {
    if (status !== "all" && o.status !== status) return false;
    if (vehicle !== "all" && o.vehicle !== vehicle) return false;
    if (driver === "none" && o.driverName) return false;
    if (driver !== "all" && driver !== "none" && o.driverName !== driver) return false;
    const key = sgDateKey(new Date(o.createdAt));
    if (date === "today" && key !== todayKey) return false;
    if (date === "yesterday" && key !== sgDateKey(new Date(now - 86400000))) return false;
    if (date === "7days" && Date.parse(o.createdAt) < now - 7 * 86400000) return false;
    if (/^\d{4}-\d{2}-\d{2}$/.test(date) && key !== date) return false;
    if (!q) return true;
    return [orderNo(o.id), String(o.id), o.senderName, o.senderPhone, o.recipientName, o.recipientPhone, o.driverName ?? "", o.driverPlate ?? "", o.pickupAddress, o.dropoffAddress]
      .join(" ").toLowerCase().includes(q);
  });
  const visible = filtered.slice(0, showCount);
  const driverNames = Array.from(new Set([...drivers.map((d) => d.name), ...orders.map((o) => o.driverName ?? "")].filter(Boolean))).sort();
  const tabs: [AdminOrderTab, string, number][] = [
    ["progress", "In progress", inProgress.length], ["pending", "Pending", pending.length],
    ["completed", "Completed", orders.filter((o) => o.status === "delivered").length],
    ["cancelled", "Cancelled", orders.filter((o) => o.status === "cancelled").length], ["all", "All", orders.length],
  ];
  const selectCls = "min-w-0 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-sm text-[var(--text)]";
  const reset = () => setShowCount(50);
  return (
    <div>
      <div className="mt-5 flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-2xl font-extrabold text-[var(--text)]">Orders</h2>
          <p className="mt-0.5 text-sm text-[var(--dim)]">All delivery jobs in one table · {orders.length} total, newest first</p>
        </div>
        <button type="button" onClick={onRefresh} disabled={refreshing} className="rounded-full bg-[#0a1f3c] px-5 py-2.5 font-display text-sm font-extrabold text-white disabled:opacity-60 dark:bg-[var(--accent)]">
          {refreshing ? "Refreshing…" : "↻ Refresh"}
        </button>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-3 xl:grid-cols-4">
        {[
          ["In progress", String(inProgress.length), "border-l-orange-500"],
          ["Waiting driver", String(pending.length), "border-l-red-600"],
          ["Completed today", String(completedToday.length), "border-l-emerald-600"],
          ["Collect today", sgd(collectToday), "border-l-[#0a1f3c]"],
        ].map(([label, value, border]) => (
          <div key={label} className={`rounded-2xl border border-[var(--border)] border-l-4 ${border} bg-[var(--surface)] p-4`}>
            <p className="text-sm font-semibold text-[var(--dim)]">{label}</p>
            <p className="mt-1 font-display text-3xl font-extrabold text-[var(--text)]">{value}</p>
          </div>
        ))}
      </div>
      <div className="mt-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3 sm:p-4">
        <div className="flex gap-2 overflow-x-auto pb-1" role="tablist" aria-label="Order groups">
          {tabs.map(([key, label, count]) => (
            <button key={key} type="button" role="tab" aria-selected={tab === key}
              onClick={() => { setTab(key); reset(); }}
              className={`shrink-0 rounded-full px-4 py-2.5 font-display text-sm font-extrabold ${tab === key ? "bg-[#0a1f3c] text-white dark:bg-[var(--accent)]" : "bg-[var(--surface-alt)] text-[var(--text)]"}`}>
              {label} <span className="ml-1 opacity-80">{count}</span>
            </button>
          ))}
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2 lg:grid-cols-[2fr_1fr_1fr_1fr_1fr]">
          <input aria-label="Search order, customer or phone" placeholder="Search order / customer / phone" value={search}
            onChange={(e) => { setSearch(e.target.value); reset(); }} className={`${selectCls} col-span-2 lg:col-span-1`} />
          <select aria-label="Filter by date" value={["all","today","yesterday","7days"].includes(date) ? date : "custom"}
            onChange={(e) => { setDate(e.target.value === "custom" ? todayKey : e.target.value); reset(); }} className={selectCls}>
            <option value="all">Date: All</option><option value="today">Date: Today</option>
            <option value="yesterday">Date: Yesterday</option><option value="7days">Last 7 days</option><option value="custom">Pick a date…</option>
          </select>
          <select aria-label="Filter by status" value={status} onChange={(e) => { setStatus(e.target.value); reset(); }} className={selectCls}>
            <option value="all">Status: All</option>
            {Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <select aria-label="Filter by vehicle" value={vehicle} onChange={(e) => { setVehicle(e.target.value); reset(); }} className={selectCls}>
            <option value="all">Vehicle: All</option>
            {VEHICLES.map((v) => <option key={v.key} value={v.key}>{v.name}</option>)}
          </select>
          <select aria-label="Filter by driver" value={driver} onChange={(e) => { setDriver(e.target.value); reset(); }} className={selectCls}>
            <option value="all">Driver: All</option><option value="none">No driver</option>
            {driverNames.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </div>
        {/^\d{4}-\d{2}-\d{2}$/.test(date) && (
          <input type="date" aria-label="Pick order date" value={date} onChange={(e) => { setDate(e.target.value || "all"); reset(); }} className={`${selectCls} mt-2`} />
        )}
      </div>

      {filtered.length === 0 ? (
        <p className="mt-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 text-sm text-[var(--dim)]">
          No orders match. {tab === "progress" && pending.length > 0 ? `${pending.length} waiting in Pending.` : "Try All or clear the filters."}
        </p>
      ) : (
        <>
          {/* Phone cards */}
          <ul className="mt-4 space-y-3 md:hidden">
            {visible.map((o) => { const pill = orderTimePill(o, now); const open = openId === o.id; return (
              <li key={o.id} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
                <button type="button" aria-expanded={open} onClick={() => setOpenId(open ? null : o.id)} className="block w-full text-left">
                  <span className="flex items-center gap-2">
                    <span className="font-display text-base font-extrabold text-[var(--text)]">{orderNo(o.id)}</span>
                    <span className={`rounded-full px-2.5 py-1 text-xs font-extrabold ${pill.cls}`}>{pill.label}</span>
                    <span className="ml-auto font-display text-base font-extrabold text-[var(--accent-dark)]">{money(orderFareCents(o.status, o.discountedFareCents + o.erpTotalCents))}</span>
                  </span>
                  <span className="mt-1 block text-sm text-[var(--dim)]">{vehicleNameFor(o.vehicle)} · {STATUS_LABEL[o.status] ?? o.status} · {fmtAdminDate(o.createdAt)}</span>
                  <span className="mt-1 block text-sm text-[var(--text)]">{shortArea(o.pickupAddress)} → {shortArea(o.dropoffAddress)}</span>
                  <span className="mt-1 block text-sm text-[var(--dim)]">{o.senderName || "Customer"} · {o.driverName ? `Driver ${o.driverName}` : "No driver"} · Collect {money(orderCollectCents(o))}{o.discountCents > 0 ? ` · −${money(o.discountCents)} promo` : ""}</span>
                  <span className="mt-2 block text-xs font-extrabold text-[var(--accent-dark)]">{open ? "Hide details ▾" : o.driverName ? "View ›" : "Assign / View ›"}</span>
                </button>
                {open && <div className="mt-3 border-t border-[var(--border)] pt-3"><AdminOrderDetail token={token} order={o} drivers={drivers} /></div>}
              </li>); })}
          </ul>
          {/* Table */}
          <div className="mt-4 hidden overflow-x-auto rounded-2xl border border-[var(--border)] bg-[var(--surface)] md:block">
            <table className="w-full min-w-[1080px] border-collapse text-sm">
              <thead><tr className="bg-[#0a1f3c] text-left text-xs tracking-wide text-white">
                {["ORDER","VEHICLE","STATUS","PLACED","TIME LEFT","CUSTOMER","PICKUP → DROP-OFF","DRIVER","FARE / COLLECT","ACTION"].map((h) => (
                  <th key={h} className="px-3 py-3 font-display font-extrabold">{h}</th>))}
              </tr></thead>
              <tbody>
                {visible.map((o, i) => { const pill = orderTimePill(o, now); const open = openId === o.id; return (
                  <Fragment key={o.id}>
                    <tr className={`border-t border-[var(--border)] align-top ${i % 2 ? "bg-[var(--surface-alt)]" : ""}`}>
                      <td className="px-3 py-3"><p className="font-display font-extrabold text-[var(--text)]">{orderNo(o.id)}</p><p className="text-xs text-[var(--dim)]">{o.paymentMethod}</p></td>
                      <td className="px-3 py-3 font-semibold text-[var(--text)]">{vehicleNameFor(o.vehicle)}</td>
                      <td className="px-3 py-3"><span className={`inline-block rounded-full px-2.5 py-1 text-xs font-extrabold ${o.status === "searching" ? "bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300" : o.status === "delivered" ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300" : o.status === "cancelled" ? "bg-neutral-200 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300" : "bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300"}`}>{STATUS_LABEL[o.status] ?? o.status}</span></td>
                      <td className="px-3 py-3 text-[var(--text)]">{fmtAdminDate(o.createdAt)}</td>
                      <td className="px-3 py-3"><span className={`inline-block whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-extrabold ${pill.cls}`}>{pill.label}</span></td>
                      <td className="px-3 py-3"><p className="font-semibold text-[var(--text)]">{o.senderName || "—"}</p><p className="text-xs text-[var(--dim)]">{o.senderPhone}</p></td>
                      <td className="px-3 py-3"><p className="font-semibold text-[var(--text)]">● {shortArea(o.pickupAddress)}</p><p className="text-xs text-[var(--dim)]">● {shortArea(o.dropoffAddress)}</p></td>
                      <td className="px-3 py-3">{o.driverName ? <span className="text-[var(--text)]">{o.driverName}{o.driverPlate ? <span className="block text-xs text-[var(--dim)]">{o.driverPlate}</span> : null}</span> : <span className="font-extrabold text-red-600 dark:text-red-400">— No driver</span>}</td>
                      <td className="px-3 py-3"><p className="font-display font-extrabold text-[var(--text)]">{money(orderFareCents(o.status, o.discountedFareCents + o.erpTotalCents))}</p>
                        <p className="text-xs text-[var(--dim)]">Collect {money(orderCollectCents(o))}</p>
                        {o.discountCents > 0 && <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">{o.promoCode || "SG15"} −{money(o.discountCents)}</p>}
                        {o.erpTotalCents > 0 && <p className="text-xs text-[var(--dim)]">incl. ERP {money(o.erpTotalCents)}</p>}</td>
                      <td className="px-3 py-3"><button type="button" aria-expanded={open} onClick={() => setOpenId(open ? null : o.id)}
                        className={`rounded-lg px-3.5 py-2 font-display text-sm font-extrabold ${!o.driverName && o.status === "searching" ? "bg-[var(--accent)] text-white" : "border border-[var(--border)] text-[var(--text)]"}`}>
                        {open ? "Hide" : !o.driverName && o.status === "searching" ? "Assign" : "View"}</button></td>
                    </tr>
                    {open && <tr className="border-t border-[var(--border)] bg-[var(--surface)]"><td colSpan={10} className="px-4 py-4"><AdminOrderDetail token={token} order={o} drivers={drivers} /></td></tr>}
                  </Fragment>
                ); })}
              </tbody>
            </table>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-3 text-sm text-[var(--dim)]">
            <p>Red = late / no driver · Tap View to open details, call, assign/reassign or cancel</p>
            <p className="ml-auto">{visible.length} of {filtered.length}</p>
            {visible.length < filtered.length && (
              <button type="button" onClick={() => setShowCount((c) => c + 50)} className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 font-display font-extrabold text-[var(--text)]">Show more</button>
            )}
          </div>
        </>
      )}
    </div>
  );
}


// AI Office (2027-01-02, Jayson: "Can make ai office so I can see in
// the office"): the AI Admin Helper as a visual office on the Admin
// Dashboard. Four AI staff desks — Support, Orders, Drivers, Payments
// — each with a live status and speech bubble from the real overview
// + inbox data (buildAiOffice in aiOffice.ts; rule-based, no LLM, no
// invented numbers, no auto actions). Tapping a desk jumps to that
// Admin tab; approve / payout / refund / reply stay Jayson's tap.
const AI_DESK_LOOK: Record<string, { shirt: string; skin: string; hair: string }> = {
  support: { shirt: "#2fbd8f", skin: "#f2c49b", hair: "#2b2118" },
  orders: { shirt: "#e6b93d", skin: "#c68863", hair: "#14100c" },
  drivers: { shirt: "#5b8def", skin: "#8a5a3b", hair: "#0d0d0d" },
  payments: { shirt: "#e0653a", skin: "#f7d7b5", hair: "#4a3220" },
  security: { shirt: "#334155", skin: "#c68863", hair: "#0d0d0d" },
};

function AiDeskCharacter({ deskKey, status }: { deskKey: string; status: AiDeskStatus }) {
  const look = AI_DESK_LOOK[deskKey] ?? AI_DESK_LOOK.support;
  return (
    <svg viewBox="0 0 120 92" className="mx-auto h-20 w-full max-w-[120px]" role="img"
      aria-label={`${deskKey} AI staff at desk`}>
      {/* chair back */}
      <rect x="38" y="30" width="44" height="34" rx="8" fill="var(--surface-alt)" stroke="var(--border)" />
      {/* body / shirt */}
      <path d="M42 78c0-14 8-22 18-22s18 8 18 22z" fill={look.shirt} />
      {/* head */}
      <circle cx="60" cy="38" r="15" fill={look.skin} />
      {/* hair */}
      <path d="M45 36c0-9 7-15 15-15s15 6 15 15c-4-6-9-8-15-8s-11 2-15 8z" fill={look.hair} />
      {/* headset */}
      <path d="M45 38a15 15 0 0 1 30 0" fill="none" stroke="var(--dim)" strokeWidth="2.5" />
      <rect x="42" y="36" width="6" height="10" rx="3" fill="var(--dim)" />
      <path d="M45 46c2 5 7 8 12 8" fill="none" stroke="var(--dim)" strokeWidth="2" strokeLinecap="round" />
      <circle cx="58" cy="54" r="2.2" fill="var(--dim)" />
      {/* blinking eyes + smile */}
      <circle className="ai-office-eye" cx="54" cy="39" r="1.8" fill="#1a1a1a" />
      <circle className="ai-office-eye" cx="66" cy="39" r="1.8" fill="#1a1a1a" />
      <path d="M55 45c3 2.5 7 2.5 10 0" fill="none" stroke="#1a1a1a" strokeWidth="1.8" strokeLinecap="round" />
      {/* desk */}
      <rect x="14" y="76" width="92" height="6" rx="2" fill="var(--dim)" opacity="0.55" />
      <rect x="20" y="82" width="5" height="9" fill="var(--dim)" opacity="0.55" />
      <rect x="95" y="82" width="5" height="9" fill="var(--dim)" opacity="0.55" />
      {/* monitor with typing dots */}
      <rect x="76" y="52" width="30" height="21" rx="3" fill="var(--surface)" stroke="var(--border)" strokeWidth="1.5" />
      <rect x="88" y="73" width="6" height="4" fill="var(--dim)" opacity="0.6" />
      <circle className="ai-office-typing" cx="84" cy="62" r="2.4" fill={status === "needs-you" ? "#dc2626" : "var(--accent)"} />
      <circle className="ai-office-typing ai-office-typing-2" cx="91" cy="62" r="2.4" fill={status === "needs-you" ? "#dc2626" : "var(--accent)"} />
      <circle className="ai-office-typing ai-office-typing-3" cx="98" cy="62" r="2.4" fill={status === "needs-you" ? "#dc2626" : "var(--accent)"} />
      {deskKey === "security" && (
        <g aria-hidden="true">
          <path d="M28 52l10-4 10 4v9c0 7-4.5 11-10 13-5.5-2-10-6-10-13z" fill="#2563eb" stroke="#fff" strokeWidth="1.6" />
          <path d="M33.5 61l3 3 5.5-6" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        </g>
      )}
      {/* papers / phone on desk */}
      <rect x="18" y="68" width="16" height="8" rx="1.5" fill="var(--surface)" stroke="var(--border)" />
      <path d="M21 71h10M21 74h7" stroke="var(--dim)" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

function AiOfficePanel({ orders, drivers, conversations, stats, pendingProfileRequests, aiRepliesEnabled, token, onGoTab }: {
  orders: AdminOrder[];
  drivers: AdminDriver[];
  conversations: { participantName: string; needsAdmin: boolean }[];
  stats: AdminOverview["stats"];
  pendingProfileRequests: number;
  aiRepliesEnabled: boolean;
  token: string;
  onGoTab: (tab: AdminTab) => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  const [showSecurity, setShowSecurity] = useState(false);
  // AI Security Guard events from the Staff server (admin-only,
  // masked). Other services guard themselves; their in-memory
  // events are not shared, so this desk reports Staff only.
  const securityQuery = useQuery({
    queryKey: ["admin-security-events"],
    queryFn: () => api.getAdminSecurityEvents({ token }),
    refetchInterval: 30_000,
  });
  const security = securityQuery.data?.security ?? null;
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(t); }, []);
  const office = buildAiOffice({
    orders, drivers, conversations, stats,
    pendingProfileRequests, aiRepliesEnabled, security, now,
  });
  const openTarget = (target: string) => {
    if (target === "security") setShowSecurity((v) => !v);
    else onGoTab(target as AdminTab);
  };
  const statusMeta: Record<AiDeskStatus, { label: string; dot: string; pill: string }> = {
    "needs-you": { label: "Needs you", dot: "bg-red-600 ai-office-needs-you", pill: "bg-red-600 text-white" },
    working: { label: "Working", dot: "bg-[var(--green)]", pill: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300" },
    "all-clear": { label: "All clear", dot: "bg-neutral-400", pill: "bg-[var(--surface-alt)] text-[var(--dim)]" },
  };
  return (
    <section aria-label="AI Office" className="mt-5 overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)]">
      {/* Office wall: sign, windows, clock — pure CSS/SVG, theme tokens */}
      <div className="border-b border-[var(--border)] bg-[var(--surface-alt)] px-4 pt-4 pb-3">
        <div className="flex flex-wrap items-center gap-3">
          <h3 className="font-display text-xl font-extrabold text-[var(--text)]">AI Office</h3>
          <span className="rounded-full bg-[var(--accent)] px-2.5 py-0.5 text-xs font-extrabold text-[#071426]">
            AI Admin Helper
          </span>
          <span className="ml-auto hidden items-end gap-1.5 sm:flex" aria-hidden="true">
            {[0, 1, 2].map((i) => (
              <span key={i} className="block h-9 w-12 rounded-t-lg border-2 border-[var(--border)] bg-[var(--surface)]">
                <span className="mx-auto mt-1 block h-4 w-4 rounded-full bg-[var(--accent)] opacity-70" />
              </span>
            ))}
          </span>
        </div>
        <p className="mt-1 text-sm text-[var(--dim)]">
          Today: {office.today.ordersToday} orders · {office.today.completedToday} completed ·{" "}
          {office.today.searching} waiting driver · {office.today.accepted + office.today.pickedUp} moving ·{" "}
          revenue {sgd(office.today.revenueTodayCents)} · {office.today.driversOnline} drivers online.
          AI watches and flags — approve, payout, refund and replies stay your tap.
        </p>
      </div>

      {/* Desks */}
      <div className="grid grid-cols-2 gap-3 p-4 xl:grid-cols-5">
        {office.desks.map((desk) => {
          const meta = statusMeta[desk.status];
          return (
            <button
              key={desk.key}
              type="button"
              onClick={() => openTarget(desk.target)}
              aria-label={`${desk.title}: ${desk.bubble} Open ${desk.target}.`}
              className="relative rounded-2xl border border-[var(--border)] bg-[var(--surface-alt)] p-3 text-left"
            >
              {/* speech bubble */}
              <span className="relative block min-h-[3.4rem] rounded-xl bg-[var(--surface)] px-2.5 py-2 text-xs font-semibold text-[var(--text)] shadow-sm">
                {desk.bubble}
                <span aria-hidden="true" className="absolute -bottom-1.5 left-8 h-3 w-3 rotate-45 bg-[var(--surface)]" />
              </span>
              <AiDeskCharacter deskKey={desk.key} status={desk.status} />
              <span className="mt-1 flex items-center gap-1.5">
                <span aria-hidden="true" className={`h-2.5 w-2.5 shrink-0 rounded-full ${meta.dot}`} />
                <span className="min-w-0 flex-1 truncate font-display text-sm font-extrabold text-[var(--text)]">
                  {desk.title}
                </span>
                {desk.count > 0 && (
                  <span className="shrink-0 rounded-full bg-red-600 px-2 py-0.5 text-xs font-extrabold text-white">
                    {desk.count}
                  </span>
                )}
              </span>
              <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <span className={`rounded-full px-2 py-0.5 text-xs font-extrabold ${meta.pill}`}>{meta.label}</span>
                <span className="text-xs text-[var(--dim)]">{desk.detail}</span>
              </span>
            </button>
          );
        })}
      </div>

      {/* AI Security event list (tap the AI Security desk) */}
      {showSecurity && (
        <div className="border-t border-[var(--border)] px-4 py-3" aria-label="AI Security events">
          <p className="font-display text-sm font-extrabold text-[var(--text)]">🛡 AI Security — Staff server guard</p>
          <p className="mt-0.5 text-xs text-[var(--dim)]">
            {security?.note ?? "Loading security events…"}{" "}
            Customer, driver and ride servers run the same guard; their counts are not shown here.
          </p>
          {security && security.blocked.length > 0 && (
            <ul className="mt-2 space-y-1.5">
              {security.blocked.map((b: any, i: number) => (
                <li key={i} className="rounded-xl bg-red-50 px-3 py-2 text-xs font-semibold text-[var(--text)] dark:bg-red-950/40">
                  Blocked {b.ip} until {new Date(b.until).toLocaleTimeString("en-SG", { timeZone: "Asia/Singapore", hour: "numeric", minute: "2-digit" })} — {b.reason}
                </li>
              ))}
            </ul>
          )}
          {security && security.events.length === 0 ? (
            <p className="mt-2 text-sm text-[var(--dim)]">No failed logins or strange requests recorded since the server started. All clear.</p>
          ) : security ? (
            <ul className="mt-2 space-y-1.5">
              {security.events.slice(0, 15).map((e: any, i: number) => (
                <li key={i} className="flex flex-wrap gap-x-2 rounded-xl bg-[var(--surface-alt)] px-3 py-2 text-xs text-[var(--dim)]">
                  <span className="font-bold text-[var(--text)]">
                    {new Date(e.at).toLocaleString("en-SG", { timeZone: "Asia/Singapore", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}
                  </span>
                  <span>{e.type === "blocked" ? "⛔ Blocked" : e.type === "suspicious" ? "⚠️ Strange request" : "🔑 Failed login"}</span>
                  <span>{e.ip}</span>
                  {e.account && <span>{e.account}</span>}
                  {e.action && <span>{e.action}</span>}
                  {e.detail && <span>· {e.detail}</span>}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      )}

      {/* Urgent list, most urgent first */}
      <div className="border-t border-[var(--border)] px-4 py-3">
        {office.allClear ? (
          <p className="text-sm font-semibold text-[var(--text)]">
            All clear, boss. Nothing needs you right now — AI staff are watching.
          </p>
        ) : (
          <>
            <p className="font-display text-sm font-extrabold text-[var(--text)]">
              Needs you first ({office.urgent.length})
            </p>
            <ul className="mt-2 space-y-2">
              {office.urgent.map((item) => (
                <li key={item.key}>
                  <button
                    type="button"
                    onClick={() => openTarget(item.target)}
                    className="flex w-full items-center gap-3 rounded-xl bg-[var(--surface-alt)] px-3 py-2.5 text-left"
                  >
                    <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-red-600" />
                    <span className="min-w-0 flex-1">
                      <span className="block font-display text-sm font-extrabold text-[var(--text)]">{item.title}</span>
                      {item.detail && <span className="block truncate text-xs text-[var(--dim)]">{item.detail}</span>}
                    </span>
                    <span aria-hidden="true" className="shrink-0 font-display text-lg font-extrabold text-[var(--accent-dark)]">›</span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </section>
  );
}

// Admin Dashboard cockpit (26 Dec 2026): Foodpanda-style live
// operations overview adapted to SG Delivery. Every figure comes
// from the real admin overview orders/drivers already loaded —
// no sample or invented numbers. The overview order list is the
// server's latest orders; all-time totals stay in the stat cards.
function AdminCockpit({ orders, drivers, onOpenOrders, onOpenDrivers, onRefresh, refreshing }: {
  orders: AdminOrder[]; drivers: AdminDriver[];
  onOpenOrders: () => void; onOpenDrivers: () => void;
  onRefresh: () => void; refreshing: boolean;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(t); }, []);
  const todayKey = sgDateKey(new Date(now));
  const waiting = orders.filter((o) => o.status === "searching");
  const accepted = orders.filter((o) => o.status === "accepted" || o.status === "at_pickup");
  const pickedUp = orders.filter((o) => o.status === "picked_up");
  const active = [...waiting, ...accepted, ...pickedUp];
  const completedToday = orders.filter((o) => o.status === "delivered" && o.deliveredAt && sgDateKey(new Date(o.deliveredAt)) === todayKey);
  const cancelledToday = orders.filter((o) => o.status === "cancelled" && sgDateKey(new Date(o.createdAt)) === todayKey);
  const collectToday = orders.filter((o) => sgDateKey(new Date(o.createdAt)) === todayKey)
    .reduce((sum, o) => sum + orderCollectCents(o), 0);
  const needsAttention = active
    .map((o) => ({ order: o, pill: orderTimePill(o, now) }))
    .filter(({ order, pill }) => {
      if (pill.label.startsWith("Late")) return true;
      const waitingMins = /^Waiting (\d+) min$/.exec(pill.label);
      return waitingMins ? Number(waitingMins[1]) >= 10 : false;
    })
    .sort((a, b) => Date.parse(a.order.createdAt) - Date.parse(b.order.createdAt));
  const refundOrders = orders.filter((o) => o.refundNeeded);
  const onDuty = drivers.filter((d) => d.onDuty && !d.suspended);
  const workingKeys = new Set([...accepted, ...pickedUp].map((o) => `${o.driverName ?? ""}|${o.driverPlate ?? ""}`));
  const workingNames = new Set([...accepted, ...pickedUp].map((o) => o.driverName ?? "").filter(Boolean));
  const isWorking = (d: AdminDriver) => workingKeys.has(`${d.name}|${d.plate}`) || workingNames.has(d.name);
  const working = onDuty.filter(isWorking);
  const idle = onDuty.filter((d) => !isWorking(d));
  const sgHourOf = (iso: string) => Number(new Intl.DateTimeFormat("en-SG", {
    timeZone: "Asia/Singapore", hour: "numeric", hourCycle: "h23",
  }).format(new Date(iso))) % 24;
  const hours = Array.from({ length: 24 }, (_, h) => ({
    hour: h,
    count: orders.filter((o) => sgDateKey(new Date(o.createdAt)) === todayKey && sgHourOf(o.createdAt) === h).length,
  }));
  const maxHour = Math.max(1, ...hours.map((h) => h.count));
  const todayOrders = hours.reduce((s, h) => s + h.count, 0);
  const liveTime = new Intl.DateTimeFormat("en-SG", {
    timeZone: "Asia/Singapore", hour: "numeric", minute: "2-digit",
  }).format(new Date(now));
  const tiles: [string, string, string, string][] = [
    ["Waiting driver", String(waiting.length), "border-l-red-600", waiting.length ? "Needs a driver" : "All assigned"],
    ["Accepted / on way", String(accepted.length), "border-l-blue-600", "Going to pickup"],
    ["Picked up", String(pickedUp.length), "border-l-orange-500", "Delivering now"],
    ["Completed today", String(completedToday.length), "border-l-emerald-600", "Delivered today"],
    ["Cancelled today", String(cancelledToday.length), "border-l-neutral-400", "Placed today"],
    ["Collect today", sgd(collectToday), "border-l-[#0a1f3c]", "Cash + ERP to collect"],
  ];
  return (
    <section aria-label="Live operations" className="mt-5">
      <div className="flex flex-wrap items-center gap-3">
        <p className="inline-flex items-center gap-2 font-display text-sm font-extrabold text-[var(--text)]">
          <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full bg-emerald-500" />
          Live · {liveTime} · {active.length} open · {needsAttention.length + refundOrders.length} need attention
        </p>
        <button type="button" onClick={onRefresh} disabled={refreshing}
          className="ml-auto rounded-full bg-[#0a1f3c] px-5 py-2.5 font-display text-sm font-extrabold text-white disabled:opacity-60 dark:bg-[var(--accent)]">
          {refreshing ? "Refreshing…" : "↻ Refresh"}
        </button>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {tiles.map(([label, value, border, sub]) => (
          <button key={label} type="button" onClick={onOpenOrders}
            className={`rounded-2xl border border-[var(--border)] border-l-4 ${border} bg-[var(--surface)] p-4 text-left`}>
            <p className="text-sm font-semibold text-[var(--dim)]">{label}</p>
            <p className="mt-1 font-display text-3xl font-extrabold text-[var(--text)]">{value}</p>
            <p className="mt-0.5 text-xs text-[var(--dim)]">{sub}</p>
          </button>
        ))}
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-5">
        <section aria-label="Orders needing attention" className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 xl:col-span-3">
          <div className="flex items-center gap-2">
            <h3 className="font-display text-lg font-extrabold text-[var(--text)]">Needs attention</h3>
            <span className="rounded-full bg-red-100 px-2.5 py-1 text-xs font-extrabold text-red-700 dark:bg-red-950 dark:text-red-300">
              {needsAttention.length + refundOrders.length}
            </span>
            <button type="button" onClick={onOpenOrders} className="ml-auto font-display text-sm font-extrabold text-[var(--accent-dark)]">Open Orders ›</button>
          </div>
          {needsAttention.length === 0 && refundOrders.length === 0 ? (
            <p className="mt-2 text-sm text-[var(--dim)]">No late or waiting-too-long orders right now.</p>
          ) : (
            <ul className="mt-3 space-y-2">
              {needsAttention.slice(0, 8).map(({ order: o, pill }) => (
                <li key={o.id}>
                  <button type="button" onClick={onOpenOrders} className="flex w-full items-center gap-3 rounded-xl bg-red-50 px-3 py-2.5 text-left dark:bg-red-950/40">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-display text-sm font-extrabold text-[var(--text)]">
                        {orderNo(o.id)} · {STATUS_LABEL[o.status] ?? o.status}
                      </span>
                      <span className="block truncate text-xs text-[var(--dim)]">
                        {shortArea(o.pickupAddress)} → {shortArea(o.dropoffAddress)} · {o.driverName ? `Driver ${o.driverName}` : "No driver"}
                      </span>
                    </span>
                    <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-extrabold ${pill.cls}`}>{pill.label}</span>
                  </button>
                </li>
              ))}
              {refundOrders.slice(0, 4).map((o) => (
                <li key={`refund-${o.id}`} className="flex items-center gap-3 rounded-xl bg-amber-50 px-3 py-2.5 dark:bg-amber-950/40">
                  <span className="min-w-0 flex-1 truncate font-display text-sm font-extrabold text-[var(--text)]">{orderNo(o.id)} · Card refund needed</span>
                  <span className="shrink-0 rounded-full bg-amber-100 px-2.5 py-1 text-xs font-extrabold text-amber-800 dark:bg-amber-950 dark:text-amber-300">Refund</span>
                </li>
              ))}
            </ul>
          )}

          <h3 className="mt-5 font-display text-lg font-extrabold text-[var(--text)]">Today orders by hour</h3>
          <p className="mt-1 text-sm text-[var(--dim)]">{todayOrders} order{todayOrders === 1 ? "" : "s"} placed today, Singapore time.</p>
          <div className="mt-3 flex h-28 items-end gap-1" role="img" aria-label={`Orders by hour today: ${hours.filter((h) => h.count > 0).map((h) => `${h.hour}:00 ${h.count}`).join(", ") || "none yet"}`}>
            {hours.map((h) => (
              <div key={h.hour} className="flex min-w-0 flex-1 flex-col items-center gap-1">
                <span className="text-[10px] font-bold text-[var(--dim)]">{h.count || ""}</span>
                <div className="w-full rounded-t bg-[var(--accent)]" style={{ height: `${Math.max(4, (h.count / maxHour) * 72)}px`, opacity: h.count ? 1 : 0.18 }} />
                <span className="text-[10px] text-[var(--dim)]">{h.hour % 3 === 0 ? h.hour : ""}</span>
              </div>
            ))}
          </div>
        </section>

        <section aria-label="Drivers right now" className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 xl:col-span-2">
          <div className="flex items-center gap-2">
            <h3 className="font-display text-lg font-extrabold text-[var(--text)]">Drivers right now</h3>
            <button type="button" onClick={onOpenDrivers} className="ml-auto font-display text-sm font-extrabold text-[var(--accent-dark)]">Open Drivers ›</button>
          </div>
          <p className="mt-1 text-sm text-[var(--dim)]">
            {onDuty.length} on duty · {working.length} working · {idle.length} idle
          </p>
          <div className="mt-3 flex h-3 overflow-hidden rounded-full bg-[var(--surface-alt)]" role="img"
            aria-label={`${working.length} drivers working, ${idle.length} idle`}>
            <div className="bg-emerald-500" style={{ width: onDuty.length ? `${(working.length / onDuty.length) * 100}%` : "0%" }} />
            <div className="bg-amber-400" style={{ width: onDuty.length ? `${(idle.length / onDuty.length) * 100}%` : "0%" }} />
          </div>
          {onDuty.length === 0 ? (
            <p className="mt-3 text-sm text-[var(--dim)]">No drivers on duty right now.</p>
          ) : (
            <ul className="mt-3 space-y-2">
              {[...working, ...idle].slice(0, 10).map((d) => {
                const jobs = [...accepted, ...pickedUp].filter((o) => o.driverName === d.name);
                const busy = isWorking(d);
                return (
                  <li key={d.id} className="flex items-center gap-3 rounded-xl bg-[var(--surface-alt)] px-3 py-2.5">
                    <span aria-hidden="true" className={`h-2.5 w-2.5 shrink-0 rounded-full ${busy ? "bg-emerald-500" : "bg-amber-400"}`} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-display text-sm font-extrabold text-[var(--text)]">{d.name}</span>
                      <span className="block truncate text-xs text-[var(--dim)]">
                        {vehicleNameFor(d.vehicle)}{d.plate ? ` · ${d.plate}` : ""}{busy ? ` · ${jobs.map((o) => orderNo(o.id)).join(", ")}` : ""}
                      </span>
                    </span>
                    <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-extrabold ${busy ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300" : "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300"}`}>
                      {busy ? "Working" : "Idle"}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
          {onDuty.length > 10 && <p className="mt-2 text-xs text-[var(--dim)]">+ {onDuty.length - 10} more on duty — see Drivers tab.</p>}
        </section>
      </div>
    </section>
  );
}

function AdminProfileRequestCard({
  token,
  request,
}: {
  token: string;
  request: AdminProfileRequest;
}) {
  const queryClient = useQueryClient();
  const [error, setError] = useState("");
  // The server's warning when Mark done is tapped but the driver's
  // record hasn't actually been edited since the request was made:
  // the request stays Pending and the admin must confirm before it can
  // be closed unapplied.
  const [warning, setWarning] = useState("");
  const decide = useMutation({
    mutationFn: async (args: { force: boolean; decision: "done" | "rejected" }) =>
      await api.decideProfileRequest({
        token,
        requestId: request.id,
        force: args.force,
        decision: args.decision,
      }),
    onSuccess: (res) => {
      if (res.ok) {
        setError("");
        setWarning("");
        void queryClient.invalidateQueries({ queryKey: ["admin-overview"] });
      } else {
        setWarning(res.warning);
      }
    },
    onError: (e) => setError(e instanceof Error ? e.message : "Could not decide this request."),
  });
  const pending = request.status === "pending";
  const rejected = request.status === "rejected";
  return (
    <li className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 truncate font-display text-base font-extrabold text-[var(--text)]">
          {request.driverName || "Driver"}
        </p>
        <span
          className={`inline-flex shrink-0 items-center rounded-full px-2.5 py-1 text-xs font-bold ${
            pending
              ? "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200"
              : rejected
                ? "bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300"
                : "bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300"
          }`}
        >
          {pending ? "Pending" : rejected ? "Rejected" : "Done"}
        </span>
      </div>
      <p className="mt-0.5 text-sm text-[var(--dim)]">
        {request.driverPhone}
        {" · "}
        Requested {fmtAdminDate(request.createdAt)}
        {!pending && request.decidedAt
          ? ` · ${rejected ? "Rejected" : "Done"} ${fmtAdminDate(request.decidedAt)}`
          : ""}
      </p>
      <p className="mt-2 text-sm whitespace-pre-wrap text-[var(--text)]">{request.message}</p>
      {error && (
        <p role="alert" className="mt-2 rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300">{error}</p>
      )}
      {pending && warning && (
        <div className="mt-3 rounded-[var(--radius)] bg-amber-50 px-3 py-2.5 dark:bg-amber-950">
          <p className="text-sm font-semibold text-amber-800 dark:text-amber-200">{warning}</p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => decide.mutate({ force: true, decision: "done" })}
              disabled={decide.isPending}
              className="rounded-full bg-amber-600 px-4 py-2 font-display text-sm font-extrabold text-white disabled:opacity-50"
            >
              {decide.isPending ? "Marking…" : "Mark done anyway"}
            </button>
            <button
              type="button"
              onClick={() => setWarning("")}
              disabled={decide.isPending}
              className="rounded-full border border-amber-300 px-4 py-2 font-display text-sm font-extrabold text-amber-800 disabled:opacity-50 dark:border-amber-800 dark:text-amber-200"
            >
              Not yet — I&rsquo;ll apply it first
            </button>
          </div>
        </div>
      )}
      {pending && !warning && (
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => decide.mutate({ force: false, decision: "done" })}
            disabled={decide.isPending}
            className="rounded-full bg-[var(--accent)] px-5 py-2 font-display text-sm font-extrabold text-white disabled:opacity-50"
          >
            {decide.isPending ? "Marking…" : "Approve · Mark done"}
          </button>
          <button
            type="button"
            onClick={() => decide.mutate({ force: true, decision: "rejected" })}
            disabled={decide.isPending}
            aria-label={`Reject the request from ${request.driverName || "this driver"}`}
            className="rounded-full border border-red-300 px-5 py-2 font-display text-sm font-extrabold text-red-700 disabled:opacity-50 dark:border-red-800 dark:text-red-300"
          >
            {decide.isPending ? "Rejecting…" : "Reject"}
          </button>
        </div>
      )}
    </li>
  );
}

// One driver's profile history on the Admin Drivers tab: every change
// ever applied to their record, newest first, with the previous value
// kept beside the new one — the old record is never overwritten away,
// so the admin can always see what a driver's details used to be.
function AdminDriverProfileHistory({
  entries,
}: {
  entries: AdminOverview["profileHistory"];
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-3 border-t border-[var(--border)] pt-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-semibold text-[var(--text)]">Profile history</p>
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          className="rounded-full border border-[var(--border)] px-4 py-1.5 font-display text-sm font-extrabold text-[var(--text)]"
        >
          {open ? "Hide" : entries.length > 0 ? `Show ${entries.length}` : "Show"}
        </button>
      </div>
      <p className="mt-0.5 text-xs text-[var(--dim)]">
        Every change to this driver&rsquo;s record, with the old values kept — the
        previous record is never deleted.
      </p>
      {open &&
        (entries.length === 0 ? (
          <p className="mt-2 text-sm text-[var(--dim)]">
            No changes recorded yet — the first change the admin applies to this
            driver&rsquo;s profile will appear here with the old values.
          </p>
        ) : (
          <ul className="mt-2.5 space-y-2.5">
            {entries.map((h) => (
              <li
                key={h.id}
                className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-alt)] px-3 py-2.5"
              >
                <p className="text-xs font-semibold text-[var(--dim)]">
                  {fmtAdminDate(h.createdAt)} ·{" "}
                  {h.source === "driver_bank"
                    ? "Bank details changed by the driver"
                    : "Changed by admin"}
                </p>
                <ul className="mt-1.5 space-y-1">
                  {h.changes.map((c, i) => (
                    <li key={`${h.id}-${i}`} className="text-sm text-[var(--text)]">
                      <span className="font-semibold">{c.label}:</span>{" "}
                      <span className="line-through opacity-70">{c.before || "—"}</span>
                      {" → "}
                      <span className="font-semibold">{c.after || "—"}</span>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        ))}
    </div>
  );
}

// The Admin Drivers tab's profile editor for one driver. Drivers can't
// edit their own profile after sign-up, so the admin applies changes
// here — usually from a profile-change request. The record form is the
// same one as sign-up, with the bank fieldset hidden: the admin never
// edits a driver's bank details, and the save action never touches them.
function AdminDriverProfileEditor({
  token,
  driver,
  onChanged,
}: {
  token: string;
  driver: AdminDriver;
  onChanged?: () => void;
}) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<DriverRecordDraft | null>(null);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const save = useMutation({
    mutationFn: async (rec: DriverRecordDraft) =>
      await api.adminUpdateDriverProfile({
        token,
        driverId: driver.id,
        name: rec.name,
        surname: rec.surname,
        gender: rec.gender,
        dateOfBirth: rec.dateOfBirth,
        email: rec.email,
        phone: rec.phone,
        homeAddress: rec.homeAddress,
        postalCode: rec.postalCode,
        nric: rec.nric,
        referralCode: rec.referralCode,
        referredBy: rec.referredBy,
        vehicle: rec.vehicle,
        plate: rec.plate,
        licenceClasses: rec.licenceClasses,
        jobType: rec.jobType,
        bankName: rec.bankName,
        bankAccount: rec.bankAccount,
      }),
    onSuccess: () => {
      setError("");
      setSaved(true);
      void queryClient.invalidateQueries({ queryKey: ["admin-overview"] });
      onChanged?.();
    },
    onError: (e) => {
      setSaved(false);
      setError(e instanceof Error ? e.message : "Could not save the driver's profile.");
    },
  });
  function toggleOpen() {
    if (!open) {
      // Start each edit from the driver's current saved record.
      setDraft({
        name: driver.name,
        surname: driver.surname,
        gender: driver.gender,
        dateOfBirth: driver.dateOfBirth,
        email: driver.email,
        phone: driver.phone,
        homeAddress: driver.homeAddress,
        postalCode: driver.postalCode,
        nric: driver.nric,
        referralCode: driver.referralCode,
        referredBy: driver.referredBy,
        vehicle: driver.vehicle,
        plate: driver.plate,
        licenceClasses: driver.licenceClasses,
        jobType: driver.jobType,
        bankName: driver.bankName,
        bankAccount: "",
      });
      setError("");
      setSaved(false);
    }
    setOpen(!open);
  }
  function submit() {
    if (!draft) return;
    if (!draft.name.trim()) {
      setError("Enter the driver's full name.");
      return;
    }
    if (!draft.phone.trim()) {
      setError("Enter the driver's phone number.");
      return;
    }
    const phoneDigits = draft.phone.replace(/[^\d]/g, "").replace(/^65(?=\d{8}$)/, "");
    if (!/^[689]\d{7}$/.test(phoneDigits)) {
      setError("Phone number is not a valid Singapore number (8 digits starting 6, 8 or 9).");
      return;
    }
    if (draft.email.trim() && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(draft.email.trim())) {
      setError("Email address looks wrong.");
      return;
    }
    if (draft.postalCode.trim() && !/^\d{6}$/.test(draft.postalCode.trim())) {
      setError("Postal code must be 6 digits (or leave it blank).");
      return;
    }
    setError("");
    save.mutate(draft);
  }
  return (
    <div className="mt-3 border-t border-[var(--border)] pt-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-semibold text-[var(--text)]">Edit driver</p>
        <button
          type="button"
          onClick={toggleOpen}
          aria-expanded={open}
          className="shrink-0 rounded-full border border-[var(--border)] px-4 py-1.5 font-display text-sm font-extrabold text-[var(--text)]"
        >
          {open ? "Close" : "Edit driver"}
        </button>
      </div>
      <p className="mt-0.5 text-xs text-[var(--dim)]">
        Key in the driver&rsquo;s address, vehicle and everything else here.
        Vehicle and plate can stay blank until the driver has them.
      </p>
      {open && draft && (
        <div className="mt-3">
          <DriverRecordFormFields
            idPrefix={`admin-driver-${driver.id}`}
            value={draft}
            optionalVehiclePlate
            bankAccountReplaceOnly
            onChange={(next) => {
              setDraft(next);
              setSaved(false);
            }}
          />
          <p className="mt-3 text-xs text-[var(--dim)]">
            Bank on file: {driver.bankName || "no bank set"}
            {driver.bankAccountMasked ? ` · ${driver.bankAccountMasked}` : ""} — the full
            account number and NRIC are never shown; type a new one above only to replace it,
            blank keeps the current one.
          </p>
          {error && (
            <p role="alert" className="mt-2 rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300">{error}</p>
          )}
          {saved && (
            <p className="mt-2 text-sm font-medium text-emerald-700 dark:text-emerald-300">Driver saved.</p>
          )}
          <button
            type="button"
            onClick={submit}
            disabled={save.isPending}
            className="mt-3 rounded-full bg-[var(--accent)] px-5 py-2 font-display text-sm font-extrabold text-white disabled:opacity-50"
          >
            {save.isPending ? "Saving…" : "Save driver"}
          </button>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Supabase connection — the setup notice shown until the admin saves the
// project's Publishable key, and the same form on the Admin page's
// Settings tab for replacing it. The key is pasted once, stored on the
// server, and never shown again (only its last 4 characters, so the
// admin can recognise which key is saved). Only the Publishable key is
// used — never the Secret key, which bypasses Row Level Security and
// must not be stored in this app.
// ---------------------------------------------------------------------------

function SupabaseKeyForm({ token }: { token: string }) {
  const queryClient = useQueryClient();
  const settings = useQuery({
    queryKey: ["supabase-settings"],
    queryFn: () => api.getSupabaseSettings({}),
    staleTime: 30_000,
  });
  const [key, setKey] = useState("");
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const save = useMutation({
    mutationFn: async () => await api.saveSupabaseKey({ key: key.trim(), token }),
    onSuccess: () => {
      setSaved(true);
      setError("");
      setKey("");
      void queryClient.invalidateQueries({ queryKey: ["supabase-settings"] });
    },
    onError: (e) => {
      setSaved(false);
      setError(e instanceof Error ? e.message : "That key could not be saved.");
    },
  });
  const data = settings.data;
  return (
    <div>
      {data?.configured ? (
        <p className="flex items-start gap-2 text-sm text-[var(--text)]">
          <span
            aria-hidden="true"
            className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${data.connected ? "bg-[var(--green)]" : "bg-amber-500"}`}
          />
          <span>
            {data.connected ? (
              <>
                Connected to Supabase — <span className="break-all">{data.projectUrl}</span>
                {data.keyHint ? (
                  <>
                    {" "}· saved key ends <span className="font-semibold">••••{data.keyHint}</span>
                  </>
                ) : null}
              </>
            ) : (
              <>
                A Publishable key is saved (ends{" "}
                <span className="font-semibold">••••{data.keyHint}</span>), but Supabase
                isn&rsquo;t answering with it right now. Paste the current Publishable key
                below to reconnect.
              </>
            )}
          </span>
        </p>
      ) : (
        <p className="text-sm text-[var(--text)]">
          No key saved yet — the app is not connected to Supabase.
        </p>
      )}
      <form
        className="mt-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (key.trim()) save.mutate();
        }}
      >
        <label
          htmlFor="supabase-publishable-key"
          className="text-sm font-bold text-[var(--text)]"
        >
          Supabase Publishable key
        </label>
        <input
          id="supabase-publishable-key"
          {...FIELDS.saveSupabaseKey.key}
          value={key}
          onChange={(e) => setKey(e.target.value)}
          placeholder="sb_publishable_…"
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          className="mt-1.5 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-sm text-[var(--text)]"
        />
        <p className="mt-1.5 text-xs text-[var(--dim)]">
          Find it in Supabase under Project Settings → API Keys — the{" "}
          <span className="font-semibold">Publishable</span> key, which starts with{" "}
          <span className="font-mono">sb_publishable_</span>. Never paste the Secret key
          here: it bypasses Row Level Security, so anyone who got it could read or delete
          every order and account. The Publishable key is the safe public key, and it is
          checked against Supabase before it is saved.
        </p>
        {error && (
          <p role="alert" className="mt-3 rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300">
            {error}
          </p>
        )}
        {saved && !error && (
          <p className="mt-3 rounded-[var(--radius)] bg-green-50 px-3 py-2.5 text-sm font-medium text-green-800 dark:bg-green-950 dark:text-green-300">
            Saved — the app is now connected to Supabase.
          </p>
        )}
        <button
          type="submit"
          disabled={save.isPending || !key.trim()}
          className="mt-4 w-full rounded-full bg-[var(--accent)] py-3 font-display text-base font-extrabold text-white disabled:opacity-60"
        >
          {save.isPending
            ? "Checking the key…"
            : data?.configured
              ? "Save new key"
              : "Save key and connect"}
        </button>
      </form>
    </div>
  );
}

// The whole app, before connection: a plain notice that Supabase is not
// connected yet, with the one form that connects it. Shown instead of
// every other screen — with no key saved, no page can load or save
// anything, and the app says so rather than faking it.
function SupabaseSetupScreen() {
  return (
    <div className="mx-auto max-w-xl">
      <h1 className="font-display text-2xl font-extrabold text-[var(--text)]">
        Supabase is not connected yet
      </h1>
      <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
        This app keeps all of its data — orders, customer, driver and subagent accounts, chat
        messages and delivery photos — in the SG Delivery Supabase project. To switch it on, the
        admin pastes the project&rsquo;s Publishable key below, once. It is used for every
        Supabase call from then on and is never shown again. Never paste the Secret key —
        it bypasses Row Level Security and must not be stored in this app.
      </p>
      <div className="mt-5 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
        <SupabaseKeyForm token="" />
      </div>
      <p className="mt-4 text-sm leading-relaxed text-[var(--dim)]">
        Until the key is saved, the subagent and admin pages stay closed — there is
        nowhere for them to load or save data yet. Nothing is stored anywhere else in the
        meantime.
      </p>
    </div>
  );
}

// The Admin page's Settings tab section for the admin login itself:
// change the admin username and/or password. The current password is
// required; leaving the new password blank keeps the current one. On
// success the page is told the (possibly new) username so the "Signed
// in as" line and the saved session stay in step.
function AdminAccountSettings({
  token,
  username,
  onUsernameChange,
}: {
  token: string;
  username: string;
  onUsernameChange: (username: string) => void;
}) {
  const [newUsername, setNewUsername] = useState(username);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [error, setError] = useState("");
  const [savedNote, setSavedNote] = useState("");
  const save = useMutation({
    mutationFn: async () =>
      await api.updateAdminCredentials({
        token,
        currentPassword,
        newUsername: newUsername.trim(),
        newPassword,
      }),
    onSuccess: (res) => {
      setError("");
      setSavedNote(
        newPassword
          ? res.username !== username
            ? "Saved — use the new username and password next time you log in."
            : "Saved — use the new password next time you log in."
          : "Saved — use the new username next time you log in.",
      );
      setCurrentPassword("");
      setNewPassword("");
      onUsernameChange(res.username);
    },
    onError: (e) => {
      setSavedNote("");
      setError(e instanceof Error ? e.message : "Could not save those changes.");
    },
  });
  function submit() {
    if (!newUsername.trim()) {
      setError("Enter an admin username or email address.");
      return;
    }
    if (!currentPassword) {
      setError("Enter your current password to save the change.");
      return;
    }
    if (newPassword && newPassword.length < 6) {
      setError("Use a new password of at least 6 characters.");
      return;
    }
    if (newUsername.trim() === username && !newPassword) {
      setError("Nothing changed — enter a new username or email, or a new password.");
      return;
    }
    setError("");
    setSavedNote("");
    save.mutate();
  }
  return (
    <div className="mt-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
      <h3 className="font-display text-lg font-extrabold text-[var(--text)]">Admin account</h3>
      <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
        Change the username or password you log in with — the username can be an email
        address, and you log in with it either way. Enter your current password to confirm
        — leave the new password blank to keep the one you have.
      </p>
      <div className="mt-4 space-y-3">
        <RecordField id="admin-account-username" label="Admin username or email">
          <input {...FIELDS.updateAdminCredentials.newUsername} id="admin-account-username" className={recordInputCls} autoComplete="username" placeholder="Admin username or email" value={newUsername} onChange={(e) => setNewUsername(e.target.value)} />
        </RecordField>
        <RecordField id="admin-account-current-password" label="Current password">
          <input {...FIELDS.updateAdminCredentials.currentPassword} id="admin-account-current-password" type="password" className={recordInputCls} autoComplete="current-password" placeholder="Your current password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} />
        </RecordField>
        <RecordField id="admin-account-new-password" label="New password (optional)">
          <input {...FIELDS.updateAdminCredentials.newPassword} id="admin-account-new-password" type="password" className={recordInputCls} autoComplete="new-password" placeholder="Leave blank to keep your password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
        </RecordField>
      </div>
      {error && (
        <p role="alert" className="mt-3 rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300">
          {error}
        </p>
      )}
      {savedNote && !error && (
        <p className="mt-3 rounded-[var(--radius)] bg-green-50 px-3 py-2.5 text-sm font-medium text-green-800 dark:bg-green-950 dark:text-green-300">
          {savedNote}
        </p>
      )}
      <button
        type="button"
        onClick={submit}
        disabled={save.isPending}
        className="mt-4 w-full rounded-full bg-[var(--accent)] py-3 font-display text-base font-extrabold text-white disabled:opacity-60"
      >
        {save.isPending ? "Saving…" : "Save admin account changes"}
      </button>
    </div>
  );
}

// The Admin page's Settings tab section listing every admin account,
// with the Add admin form. An added admin's sign-in id is their email
// address, stored as the account's username — the same login the
// master admin uses. The form renders only for the master admin (the
// original, first admin account): listAdminAccounts reports
// viewerIsMaster, and addAdminAccount refuses any other caller
// server-side, so an added admin never sees the form and could not
// add an admin even by calling the action directly.
function AdminAccountsSettings({
  token,
  username,
}: {
  token: string;
  username: string;
}) {
  const queryClient = useQueryClient();
  const accounts = useQuery({
    queryKey: ["admin-accounts"],
    queryFn: () => api.listAdminAccounts({ token }),
    staleTime: 30_000,
  });
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [addedNote, setAddedNote] = useState("");
  const add = useMutation({
    mutationFn: async () =>
      await api.addAdminAccount({ token, email: email.trim(), password }),
    onSuccess: (res) => {
      setError("");
      setAddedNote(
        `Added — ${res.username} can now sign in on the Admin tab with that email and password.`,
      );
      setEmail("");
      setPassword("");
      setShowPassword(false);
      void queryClient.invalidateQueries({ queryKey: ["admin-accounts"] });
    },
    onError: (e) => {
      setAddedNote("");
      setError(e instanceof Error ? e.message : "Could not add that admin.");
    },
  });
  function submit() {
    const trimmed = email.trim();
    if (!trimmed) {
      setError("Enter the new admin's email address.");
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setError("Enter a valid email address for the new admin.");
      return;
    }
    if (password.length < 6) {
      setError("Use a password of at least 6 characters.");
      return;
    }
    setError("");
    setAddedNote("");
    add.mutate();
  }
  const data = accounts.data;
  return (
    <div className="mt-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
      <h3 className="font-display text-lg font-extrabold text-[var(--text)]">Admin accounts</h3>
      <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
        Everyone who can sign in on the Admin tab. Added admins have the same full
        admin rights — only the main admin can add new ones.
      </p>
      {accounts.isPending ? (
        <p className="mt-4 text-sm text-[var(--dim)]">Loading admin accounts…</p>
      ) : accounts.isError ? (
        <p role="alert" className="mt-4 rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300">
          {accounts.error instanceof Error ? accounts.error.message : "Could not load the admin accounts."}
        </p>
      ) : (
        <ul className="mt-4 space-y-2">
          {data?.accounts.map((a) => (
            <li
              key={a.id}
              className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-alt)] px-3 py-2.5"
            >
              <span className="font-semibold text-[var(--text)]">{a.username}</span>
              {a.isMaster && (
                <span className="rounded-full bg-[var(--accent)] px-2 py-0.5 text-xs font-bold text-white">
                  Main admin
                </span>
              )}
              {a.username.toLowerCase() === username.toLowerCase() && (
                <span className="text-xs font-semibold text-[var(--dim)]">(you)</span>
              )}
              <span className="ml-auto text-xs text-[var(--dim)]">Added {fmtAdminDate(a.createdAt)}</span>
            </li>
          ))}
        </ul>
      )}
      {data && !data.viewerIsMaster && (
        <p className="mt-4 text-sm text-[var(--dim)]">
          Only the main admin account can add new admins.
        </p>
      )}
      {data?.viewerIsMaster && (
        <div className="mt-5 border-t border-[var(--border)] pt-4">
          <h4 className="font-display text-base font-extrabold text-[var(--text)]">Add admin</h4>
          <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
            The new admin signs in on the Admin tab with this email address and
            password.
          </p>
          <div className="mt-4 space-y-3">
            <RecordField id="add-admin-email" label="Email address">
              <input {...FIELDS.addAdminAccount.email} id="add-admin-email" type="email" className={recordInputCls} autoComplete="email" placeholder="new-admin@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
            </RecordField>
            <RecordField id="add-admin-password" label="Password">
              <div className="flex gap-2">
                <input {...FIELDS.addAdminAccount.password} id="add-admin-password" type={showPassword ? "text" : "password"} className={`${recordInputCls} min-w-0 flex-1`} autoComplete="new-password" placeholder="At least 6 characters" value={password} onChange={(e) => setPassword(e.target.value)} />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  className="flex-none rounded-[var(--radius)] border border-[var(--border)] px-3 text-sm font-semibold text-[var(--accent-dark)]"
                >
                  {showPassword ? "Hide" : "Show"}
                </button>
              </div>
            </RecordField>
          </div>
          {error && (
            <p role="alert" className="mt-3 rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300">
              {error}
            </p>
          )}
          {addedNote && !error && (
            <p className="mt-3 rounded-[var(--radius)] bg-green-50 px-3 py-2.5 text-sm font-medium text-green-800 dark:bg-green-950 dark:text-green-300">
              {addedNote}
            </p>
          )}
          <button
            type="button"
            onClick={submit}
            disabled={add.isPending}
            className="mt-4 w-full rounded-full bg-[var(--accent)] py-3 font-display text-base font-extrabold text-white disabled:opacity-60"
          >
            {add.isPending ? "Adding…" : "Add admin"}
          </button>
        </div>
      )}
    </div>
  );
}

// The Admin page's Settings tab section for the HitPay connection: the
// admin pastes the HitPay API key and salt here — inside the app, never
// in chat. They are stored on the server, tested against HitPay when
// saved, and never shown in full again (masked hints only). Saving a
// working key switches card payments to HitPay's hosted checkout;
// removing it returns card payments to in-app recording only.
function AdminHitPaySettings({ token }: { token: string }) {
  const queryClient = useQueryClient();
  const settings = useQuery({
    queryKey: ["hitpay-settings"],
    queryFn: () => api.getHitPaySettings({ token }),
    staleTime: 30_000,
  });
  const [apiKey, setApiKey] = useState("");
  const [salt, setSalt] = useState("");
  const [error, setError] = useState("");
  const [savedNote, setSavedNote] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);
  const save = useMutation({
    mutationFn: async () =>
      await api.saveHitPaySettings({ token, apiKey: apiKey.trim(), salt: salt.trim() }),
    onSuccess: () => {
      setError("");
      setSavedNote("Saved — HitPay accepted the API key. HitPay is connected.");
      setApiKey("");
      setSalt("");
      setConfirmRemove(false);
      void queryClient.invalidateQueries({ queryKey: ["hitpay-settings"] });
      void queryClient.invalidateQueries({ queryKey: ["payment-gateway"] });
    },
    onError: (e) => {
      setSavedNote("");
      setError(e instanceof Error ? e.message : "Those HitPay details could not be saved.");
    },
  });
  const remove = useMutation({
    mutationFn: async () => await api.removeHitPaySettings({ token }),
    onSuccess: () => {
      setError("");
      setSavedNote("Removed — HitPay is not connected. Card payments are recorded in this app only and no real money moves.");
      setConfirmRemove(false);
      void queryClient.invalidateQueries({ queryKey: ["hitpay-settings"] });
      void queryClient.invalidateQueries({ queryKey: ["payment-gateway"] });
    },
    onError: (e) => {
      setSavedNote("");
      setError(e instanceof Error ? e.message : "The HitPay connection could not be removed.");
    },
  });
  const data = settings.data;
  function submit() {
    if (!apiKey.trim()) {
      setError("Paste the HitPay API key.");
      return;
    }
    if (!salt.trim()) {
      setError("Paste the HitPay salt.");
      return;
    }
    setError("");
    setSavedNote("");
    save.mutate();
  }
  return (
    <div className="mt-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
      <h3 className="font-display text-lg font-extrabold text-[var(--text)]">HitPay connection</h3>
      <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
        Connect your HitPay account so card payments are charged for real through HitPay
        and approving a driver&rsquo;s payout sends the money to their bank account through
        HitPay. Paste the API key and salt here — they are stored on the server, tested
        against HitPay when saved, and never shown in full again.
      </p>
      <div className="mt-3">
        {settings.isPending ? (
          <p className="text-sm text-[var(--dim)]">Checking the HitPay connection…</p>
        ) : data?.saved ? (
          <p className="flex items-start gap-2 text-sm text-[var(--text)]">
            <span
              aria-hidden="true"
              className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${data.connected ? "bg-[var(--green)]" : "bg-amber-500"}`}
            />
            <span>
              {data.connected ? (
                <>
                  <span className="font-semibold">HitPay connected</span> — API key{" "}
                  <span className="font-semibold">{data.apiKeyMasked}</span> · Salt{" "}
                  <span className="font-semibold">{data.saltMasked}</span>
                </>
              ) : (
                <>
                  A HitPay API key is saved (<span className="font-semibold">{data.apiKeyMasked}</span>),
                  but HitPay isn&rsquo;t accepting it right now. Paste the current API key and
                  salt below to reconnect.
                </>
              )}
            </span>
          </p>
        ) : (
          <p className="flex items-start gap-2 text-sm text-[var(--text)]">
            <span aria-hidden="true" className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full bg-amber-500" />
            <span>
              <span className="font-semibold">HitPay not connected yet</span> — no API key
              saved. Until a key is saved, card payments and payouts are recorded in this app
              only and no real money moves.
            </span>
          </p>
        )}
      </div>
      <div className="mt-4 space-y-3">
        <RecordField id="hitpay-api-key" label="HitPay API key">
          <input
            {...FIELDS.saveHitPaySettings.apiKey}
            id="hitpay-api-key"
            type="password"
            className={recordInputCls}
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder="Paste the API key"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
          />
        </RecordField>
        <RecordField id="hitpay-salt" label="HitPay salt">
          <input
            {...FIELDS.saveHitPaySettings.salt}
            id="hitpay-salt"
            type="password"
            className={recordInputCls}
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder="Paste the salt"
            value={salt}
            onChange={(e) => setSalt(e.target.value)}
          />
        </RecordField>
      </div>
      <p className="mt-2 text-xs leading-relaxed text-[var(--dim)]">
        Find both in your HitPay dashboard under Settings → Payment Gateway → API Keys. The
        key is checked with HitPay before it is saved — a key HitPay refuses is not stored.
      </p>
      {error && (
        <p role="alert" className="mt-3 rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300">
          {error}
        </p>
      )}
      {savedNote && !error && (
        <p role="status" className="mt-3 rounded-[var(--radius)] bg-green-50 px-3 py-2.5 text-sm font-medium text-green-800 dark:bg-green-950 dark:text-green-300">
          {savedNote}
        </p>
      )}
      <button
        type="button"
        onClick={submit}
        disabled={save.isPending}
        className="mt-4 w-full rounded-full bg-[var(--accent)] py-3 font-display text-base font-extrabold text-white disabled:opacity-60"
      >
        {save.isPending ? "Testing the connection…" : data?.saved ? "Save new key and salt" : "Save and test connection"}
      </button>
      {data?.saved &&
        (!confirmRemove ? (
          <button
            type="button"
            onClick={() => {
              setConfirmRemove(true);
              setError("");
              setSavedNote("");
            }}
            className="mt-3 w-full rounded-full border border-red-300 py-2.5 font-display text-sm font-extrabold text-red-600 dark:border-red-800 dark:text-red-400"
          >
            Remove HitPay connection
          </button>
        ) : (
          <div className="mt-3 rounded-[var(--radius)] bg-red-50 px-3 py-3 dark:bg-red-950">
            <p className="text-sm font-medium text-red-700 dark:text-red-300">
              Remove the saved HitPay key and salt? Card payments go back to being recorded in
              this app only, and no real money will move.
            </p>
            <div className="mt-2.5 flex gap-2">
              <button
                type="button"
                disabled={remove.isPending}
                onClick={() => remove.mutate()}
                className="flex-1 rounded-full bg-red-600 py-2.5 font-display text-sm font-extrabold text-white disabled:opacity-60"
              >
                {remove.isPending ? "Removing…" : "Yes, remove"}
              </button>
              <button
                type="button"
                disabled={remove.isPending}
                onClick={() => setConfirmRemove(false)}
                className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-5 py-2.5 font-display text-sm font-extrabold text-[var(--dim)] disabled:opacity-60"
              >
                Keep
              </button>
            </div>
          </div>
        ))}
    </div>
  );
}

// The Admin page's Settings tab: the admin account (username / password),
// the admin accounts list with the master-only Add admin form, the
// HitPay connection (status + key/salt replacement), the Supabase
// connection (status + key replacement) and a note about the
// proof-photos bucket.
function AdminSupabaseSettings({
  token,
  username,
  onUsernameChange,
}: {
  token: string;
  username: string;
  onUsernameChange: (username: string) => void;
}) {
  return (
    <div>
      <h2 className="mt-5 font-display text-2xl font-extrabold text-[var(--text)]">Settings</h2>
      <AdminAccountSettings token={token} username={username} onUsernameChange={onUsernameChange} />
      <AdminAccountsSettings token={token} username={username} />
      <AdminHitPaySettings token={token} />
      <p className="mt-6 text-sm leading-relaxed text-[var(--dim)]">
        All of the app&rsquo;s data — orders, accounts, chat, withdrawals and photos — lives in
        the SG Delivery Supabase project. The app reaches it with the Publishable key saved
        here.
      </p>
      <div className="mt-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
        <SupabaseKeyForm token={token} />
      </div>
      <h3 className="mt-6 font-display text-lg font-extrabold text-[var(--text)]">Proof photos</h3>
      <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
        Drivers&rsquo; pickup photos and proof-of-delivery photos are stored in the{" "}
        <span className="font-mono">proof-photos</span> bucket in Supabase Storage, and each
        order keeps only the photo&rsquo;s path. If a photo upload is ever refused with a
        row-level security message, the bucket needs its storage policy added once in the
        Supabase SQL Editor — the policy SQL is kept with the project files
        (supabase-storage-proof-photos-policy.sql).
      </p>
    </div>
  );
}

// The standalone Admin login for this app: it holds the username +
// password itself (there is no staff tab switcher here — this app has
// no subagent side) and renders the AdminAuth form. Like the shared
// staff sign-in, the whole screen is one locked piece: anything the
// caller puts above the form (the "Back to staff sign-in" button),
// the brand heading and the form itself all live in a single area
// with no separately pinned part, so nothing can slide against
// anything else; the login form fits the screen, so nothing moves.
function AdminLogin({
  onSignedIn,
  children,
}: {
  onSignedIn: (session: { username: string; token: string }) => void;
  children?: ReactNode;
}) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* No scroller here either: the standalone Admin login is part
          of the same fixed one-page sign-in screen, and its views
          (login / forgot password) fit the screen. The back button
          and brand heading sit in their own fixed block at the top
          and the form takes the rest of the height, so the AdminAuth
          card (h-full inside it) stretches to the bottom of the
          screen exactly, heading included in the measure. */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="flex-none">
          {children}
          <div className="pb-3">
            <BrandHeading />
          </div>
        </div>
        <div className="min-h-0 flex-1">
          <AdminAuth
            onSignedIn={onSignedIn}
            username={username}
            password={password}
            onCredentialsChange={(u, p) => {
              setUsername(u);
              setPassword(p);
            }}
          />
        </div>
      </div>
    </div>
  );
}

function AdminAuth({
  onSignedIn,
  username,
  password,
  onCredentialsChange,
  onSwitchToSubagent,
  onSwitchToCustomer,
  onViewChange,
}: {
  onSignedIn: (session: { username: string; token: string }) => void;
  // The username + password are held by the caller so they can carry
  // over if the caller offers a switch to another login.
  username: string;
  password: string;
  onCredentialsChange: (username: string, password: string) => void;
  // Optional: when the caller has another login side to offer (the
  // staff page's Subagent tab, or the shared sign-in page's Customer
  // tab), a refused login offers the jump to that side.
  onSwitchToSubagent?: () => void;
  onSwitchToCustomer?: () => void;
  // Reports whether the current view is a tall one needing its own
  // scroller, like SubagentAuth's — both Admin views (login and
  // forgot password) fit the screen, so this always reports false.
  onViewChange?: (tall: boolean) => void;
}) {
  const status = useQuery({
    queryKey: ["admin-status"],
    queryFn: () => api.adminStatus({}),
  });
  const configured = status.data?.configured ?? false;
  const setUsername = (value: string) => onCredentialsChange(value, password);
  const setPassword = (value: string) => onCredentialsChange(username, value);
  const [error, setError] = useState("");
  // True only when the server itself refused the login — the "wrong
  // side?" jump to the Subagent login is offered then, not for a plain
  // empty-field correction.
  const [loginRefused, setLoginRefused] = useState(false);
  const login = useMutation({
    mutationFn: async () => await api.loginAdmin({ loginId: username, password }),
    onSuccess: (res) => onSignedIn({ username: res.username, token: res.token }),
    onError: (e) => {
      setLoginRefused(true);
      setError(e instanceof Error ? e.message : "Could not log in. Please try again.");
    },
  });
  const setup = useMutation({
    mutationFn: async () => await api.setupAdmin({ username, password }),
    onSuccess: (res) => onSignedIn({ username: res.username, token: res.token }),
    onError: (e) => {
      setLoginRefused(true);
      setError(e instanceof Error ? e.message : "Could not set up the admin account. Please try again.");
    },
  });
  function submit() {
    setLoginRefused(false);
    if (!username.trim()) {
      setError(configured ? "Enter the admin username or email address." : "Enter an admin username.");
      return;
    }
    if (!password) {
      setError("Enter the admin password.");
      return;
    }
    if (!configured && password.length < 6) {
      setError("Use a password of at least 6 characters.");
      return;
    }
    setError("");
    if (configured) login.mutate();
    else setup.mutate();
  }
  // Password reset — email a single-use reset link, like the other
  // logins' resets. Shown from the "Forgot password?" link under Log in.
  const [view, setView] = useState<"login" | "forgot">("login");
  useEffect(() => {
    onViewChange?.(false);
  }, [view, onViewChange]);
  const [notice, setNotice] = useState("");
  const [resetError, setResetError] = useState("");
  const reset = useMutation({
    mutationFn: async () =>
      await api.requestPasswordReset({ role: "admin", loginId: username }),
    onSuccess: () => {
      setResetError("");
      setNotice("If an account matches, we have emailed a password reset link. Please check your email (including spam). The link expires in 30 minutes.");
      setView("login");
    },
    onError: (e) =>
      setResetError(e instanceof Error ? e.message : "Could not reset the admin password. Please try again."),
  });
  function submitReset() {
    if (!username.trim()) {
      setResetError("Enter the admin username or email address.");
      return;
    }
    setResetError("");
    reset.mutate();
  }
  const pending = login.isPending || setup.isPending;
  const errorCls =
    "rounded-[var(--radius)] bg-red-50 px-4 py-3 text-base font-medium text-red-700 dark:bg-red-950 dark:text-red-300";

  return (
    // Like the Subagent login, the card stretches to the bottom of
    // the fixed sign-in screen: the root fills the form area's
    // height and the card grows with flex-1. (Where the form sits in
    // a page with no fixed height, h-full simply falls back to the
    // card's natural height.)
    <div className="mx-auto flex h-full max-w-xl flex-col pt-1 pb-1.5">
      <section aria-label="Admin login" className="flex-1 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
        <h1 className="font-display text-xl font-extrabold text-[var(--text)]">Admin login</h1>
        {status.isPending ? (
          <p className="mt-2 text-base text-[var(--dim)]">Loading…</p>
        ) : configured && view === "forgot" ? (
          <>
            <button
              type="button"
              onClick={() => setView("login")}
              className="py-1 text-sm font-semibold text-[var(--accent-dark)]"
            >
              ← Back to login
            </button>
            <h2 className="mt-1.5 font-display text-xl font-extrabold text-[var(--text)]">Reset admin password</h2>
            <p className="mt-1 text-sm text-[var(--dim)]">
              Enter the admin username or email address. We will email a reset link to that email
              address. The username itself can be changed from inside the Admin page, under Settings.
            </p>
            <div className="mt-3 space-y-2.5">
              <RecordField big id="admin-reset-username" label="Admin username or email">
                <input id="admin-reset-username" className={loginInputCls} autoComplete="username" placeholder="Admin username or email" value={username} onChange={(e) => setUsername(e.target.value)} />
              </RecordField>
            </div>
            {resetError && (
              <p role="alert" className={`mt-4 ${errorCls}`}>{resetError}</p>
            )}
            <button
              type="button"
              onClick={submitReset}
              disabled={reset.isPending}
              className={`mt-3 ${loginButtonCls}`}
            >
              {reset.isPending ? "Sending…" : "Email me a reset link"}
            </button>
          </>
        ) : configured ? (
          <>
            <p className="mt-1 text-sm text-[var(--dim)]">
              Log in with the admin username or email address and password to open the
              SGDELIVERY backend.
            </p>
            {onSwitchToCustomer ? (
              <p className="mt-1 text-sm font-medium text-[var(--text)]">
                Customer? Use the <span className="font-display font-extrabold">Customer</span> tab
                at the top.
              </p>
            ) : (
              <p className="mt-1 text-sm font-medium text-[var(--text)]">
                Subagent? Use the <span className="font-display font-extrabold">Subagent</span> tab
                at the top.
              </p>
            )}
            {notice && (
              <p className="mt-3 rounded-[var(--radius)] bg-emerald-50 px-4 py-3 text-base font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
                {notice}
              </p>
            )}
            <div className="mt-2.5 space-y-2">
              <RecordField big id="admin-username" label="Admin username or email">
                <input {...FIELDS.loginAdmin.loginId} id="admin-username" className={loginInputCls} autoComplete="username" placeholder="Admin username or email" value={username} onChange={(e) => setUsername(e.target.value)} />
              </RecordField>
              <RecordField big id="admin-password" label="Admin password">
                <input {...FIELDS.loginAdmin.password} id="admin-password" type="password" className={loginInputCls} autoComplete="current-password" placeholder="Admin password" value={password} onChange={(e) => setPassword(e.target.value)} />
              </RecordField>
            </div>
            {error && (
              <p role="alert" className={`mt-3 ${errorCls}`}>{error}</p>
            )}
            {error && loginRefused && onSwitchToSubagent && (
              <div className="mt-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-alt)] px-4 py-3">
                <p className="text-sm text-[var(--text)]">
                  Subagent account? Subagents log in on the Subagent side — the username
                  or email and password you typed carry over.
                </p>
                <button
                  type="button"
                  onClick={onSwitchToSubagent}
                  className="mt-2 w-full rounded-2xl border border-[var(--accent)] py-2.5 font-display text-base font-extrabold text-[var(--accent-dark)]"
                >
                  Go to Subagent login →
                </button>
              </div>
            )}
            {error && loginRefused && onSwitchToCustomer && (
              <div className="mt-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-alt)] px-4 py-3">
                <p className="text-sm text-[var(--text)]">
                  Customer account? Customers log in on the Customer side — the username
                  or email and password you typed carry over.
                </p>
                <button
                  type="button"
                  onClick={onSwitchToCustomer}
                  className="mt-2 w-full rounded-2xl border border-[var(--accent)] py-2.5 font-display text-base font-extrabold text-[var(--accent-dark)]"
                >
                  Go to Customer login →
                </button>
              </div>
            )}
            <button
              type="button"
              onClick={submit}
              disabled={pending}
              className={`mt-2.5 ${loginButtonCls}`}
            >
              {login.isPending ? "Logging in…" : "Log in"}
            </button>
            <button
              type="button"
              onClick={() => {
                setResetError("");
                setError("");
                setNotice("");
                setView("forgot");
              }}
              className="mt-0.5 w-full py-1.5 text-sm font-bold text-[var(--accent-dark)]"
            >
              Forgot password?
            </button>
          </>
        ) : (
          <>
            <p className="mt-1.5 text-sm text-[var(--dim)]">
              First time here — set up the one admin account for SGDELIVERY backend staff. Choose
              the username and password now; you&rsquo;ll log in with them from then on. The
              username can be an email address — you&rsquo;ll then log in with that email.
            </p>
            <div className="mt-4 space-y-3">
              <RecordField big id="admin-setup-username" label="Choose an admin username">
                <input {...FIELDS.setupAdmin.username} id="admin-setup-username" className={loginInputCls} autoComplete="username" placeholder="e.g. admin, or your email address" value={username} onChange={(e) => setUsername(e.target.value)} />
              </RecordField>
              <RecordField big id="admin-setup-password" label="Choose an admin password">
                <input {...FIELDS.setupAdmin.password} id="admin-setup-password" type="password" className={loginInputCls} autoComplete="new-password" placeholder="At least 6 characters" value={password} onChange={(e) => setPassword(e.target.value)} />
              </RecordField>
            </div>
            {error && (
              <p role="alert" className={`mt-4 ${errorCls}`}>{error}</p>
            )}
            <button
              type="button"
              onClick={submit}
              disabled={pending}
              className={`mt-4 ${loginButtonCls}`}
            >
              {setup.isPending ? "Setting up…" : "Create admin account"}
            </button>
          </>
        )}
      </section>
    </div>
  );
}

// The Admin page's per-subagent permissions editor: tick boxes for the
// seven sections of the Subagent page. Ticking a box and saving lets
// that subagent see the section; leaving it unticked hides the section
// from them completely — the server enforces the same list, so an
// unticked section's data is never sent to them either. Edits are a
// local draft until Save, so the Admin page's 15-second refresh never
// wipes boxes the admin is in the middle of ticking.
function SubagentPermissionsEditor({
  token,
  subagentId,
  savedPermissions,
}: {
  token: string;
  subagentId: number;
  savedPermissions: string[];
}) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<string[] | null>(null);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const current = draft ?? savedPermissions;
  const changed = SUBAGENT_TABS.some(
    (t) => current.includes(t.key) !== savedPermissions.includes(t.key),
  );
  const save = useMutation({
    mutationFn: async () =>
      await api.setSubagentPermissions({ token, subagentId, permissions: current }),
    onSuccess: () => {
      setDraft(null);
      setError("");
      setSaved(true);
      void queryClient.invalidateQueries({ queryKey: ["admin-overview"] });
    },
    onError: (e) => {
      setSaved(false);
      setError(e instanceof Error ? e.message : "Could not save the permissions.");
    },
  });
  function toggle(key: string, on: boolean) {
    setSaved(false);
    setError("");
    setDraft(
      on
        ? [...current.filter((k) => k !== key), key]
        : current.filter((k) => k !== key),
    );
  }
  return (
    <div className="mt-3 border-t border-[var(--border)] pt-3">
      <p className="text-sm font-semibold text-[var(--text)]">What they can see</p>
      <p className="mt-0.5 text-xs text-[var(--dim)]">
        Tick a section to let this subagent see it on their page. Unticked sections
        don&rsquo;t show for them at all.
      </p>
      <div className="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-2">
        {SUBAGENT_TABS.map((t) => (
          <label key={t.key} className="flex cursor-pointer items-center gap-2 text-sm text-[var(--text)]">
            <input
              type="checkbox"
              checked={current.includes(t.key)}
              onChange={(e) => toggle(t.key, e.target.checked)}
              className="h-4 w-4 shrink-0 accent-[var(--accent)]"
            />
            {t.label}
          </label>
        ))}
      </div>
      {error && (
        <p role="alert" className="mt-2 rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300">{error}</p>
      )}
      {saved && !changed && (
        <p className="mt-2 text-sm font-medium text-emerald-700 dark:text-emerald-300">Permissions saved.</p>
      )}
      <button
        type="button"
        onClick={() => save.mutate()}
        disabled={!changed || save.isPending}
        className="mt-3 rounded-full bg-[var(--accent)] px-5 py-2 font-display text-sm font-extrabold text-white disabled:opacity-50"
      >
        {save.isPending ? "Saving…" : "Save permissions"}
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Admin inbox — every customer and driver "Message Admin" conversation,
// including the SG Delivery assistant's automatic replies. The admin can
// switch the automatic replies on or off, read any conversation, and
// reply themselves. The assistant replies to all chats (Jayson
// 2027-01-03 "reply all") — replying as admin does not pause it.
// The open conversation and the inbox list auto-refresh every 5s.
// Conversations the assistant flagged (an action was asked for, or it
// could not answer) are marked "Needs admin".
// ---------------------------------------------------------------------------

function AdminConversationView({
  token,
  conversationId,
  onBusyChange,
  onLeaveChat,
}: {
  token: string;
  conversationId: string;
  onBusyChange: (busy: boolean) => void;
  onLeaveChat: () => void;
}) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState("");
  const [replyError, setReplyError] = useState("");
  const detail = useQuery({
    queryKey: ["admin-conversation", conversationId],
    queryFn: () => api.getAdminConversation({ token, conversationId }),
    refetchInterval: 5000,
  });
  const reply = useMutation({
    mutationFn: async (body: string) =>
      await api.adminReplyAdminChat({ token, conversationId, body }),
    onSuccess: () => {
      setDraft("");
      setReplyError("");
      void queryClient.invalidateQueries({ queryKey: ["admin-conversation", conversationId] });
      void queryClient.invalidateQueries({ queryKey: ["admin-inbox"] });
    },
    onError: (e) => setReplyError(e instanceof Error ? e.message : "Could not send the reply."),
  });
  const leave = useMutation({
    mutationFn: async () => await api.adminLeaveAdminChat({ token, conversationId }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["admin-conversation", conversationId] });
      void queryClient.invalidateQueries({ queryKey: ["admin-inbox"] });
    },
    onError: (e) => setReplyError(e instanceof Error ? e.message : "Could not leave the conversation."),
  });
  const c = detail.data?.conversation;
  // Busy while a reply is typed but unsent or sending. While busy, the
  // Admin page stays locked on this conversation.
  const busy = draft.trim() !== "" || reply.isPending;
  useChatBusyReport(busy, onBusyChange);
  // Opening a conversation scrolls it into view; from there the panel
  // sticks to the top of the screen and fills it, so its header and
  // reply box stay pinned and only the messages scroll.
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    panelRef.current?.scrollIntoView({ block: "start" });
  }, []);
  return (
    <div
      ref={panelRef}
      className="sticky top-2 mt-4 flex h-[calc(100dvh-1rem)] flex-col rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4"
    >
      {detail.isPending && <p className="text-sm text-[var(--dim)]">Loading conversation…</p>}
      {detail.isError && (
        <p role="alert" className="text-sm font-medium text-red-600 dark:text-red-400">
          {detail.error instanceof Error ? detail.error.message : "The conversation could not be loaded."}
        </p>
      )}
      {c && (
        <>
          <div className="shrink-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-display text-lg font-extrabold text-[var(--text)]">{c.participantName}</h3>
              <span className="rounded-full bg-[var(--surface-alt)] px-2.5 py-1 text-xs font-bold text-[var(--accent-dark)]">
                {c.participantRole === "driver" ? "Driver" : "Customer"}
              </span>
              {c.needsAdmin && (
                <span className="rounded-full bg-red-600 px-2.5 py-1 text-xs font-bold text-white">Needs admin</span>
              )}
              {c.adminPresent && (
                <span className="rounded-full bg-[var(--green)] px-2.5 py-1 text-xs font-bold text-white">
                  You&rsquo;re in this chat · AI still replies
                </span>
              )}
            </div>
            <p className="mt-1 text-sm text-[var(--dim)]">{c.participantDetail}</p>
          </div>
          <div className="mt-3 flex min-h-0 flex-1 flex-col">
            <SupportMessageList
              fill
              messages={detail.data?.messages ?? []}
              loading={false}
              ownSender="admin"
              participantLabel={c.participantRole === "driver" ? "Driver" : "Customer"}
              emptyText="No messages in this conversation yet."
              ariaLabel={`Conversation with ${c.participantName}`}
            />
          </div>
          <div className="shrink-0">
            <div className="mb-2 flex flex-wrap items-center gap-1.5">
              <span className="text-xs font-bold text-[var(--dim)]">Suggested reply (tap, edit, you send):</span>
              {suggestedDrafts({
                role: c.participantRole,
                lastMessage: [...(detail.data?.messages ?? [])].reverse().find((m) => m.sender !== "admin" && m.sender !== "ai")?.body ?? "",
              }).map((d) => (
                <button
                  key={d.label}
                  type="button"
                  onClick={() => setDraft(d.text)}
                  className="rounded-full border border-[var(--border)] bg-[var(--surface-alt)] px-3 py-1.5 text-xs font-extrabold text-[var(--text)]"
                >
                  {d.label}
                </button>
              ))}
            </div>
            <SupportChatForm
              draft={draft}
              onDraftChange={setDraft}
              onSend={(body) => reply.mutate(body)}
              sending={reply.isPending}
              error={replyError}
              fieldProps={FIELDS.adminReplyAdminChat.body}
              inputLabel={`Reply to ${c.participantName}`}
              placeholder="Reply as admin…"
            />
            <p className="mt-2 text-sm text-[var(--dim)]">
              {c.adminPresent
                ? "You've stepped into this conversation. The AI assistant still replies to new messages here too — you can reply as admin anytime."
                : "The AI assistant replies to all chats here. Replying as admin does not pause it — you can reply too anytime."}
            </p>
            {c.adminPresent && (
              <button
                type="button"
                onClick={() => leave.mutate()}
                disabled={leave.isPending}
                className="mt-2 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 font-display text-sm font-extrabold text-[var(--text)] disabled:opacity-60"
              >
                {leave.isPending ? "Leaving…" : "Leave conversation"}
              </button>
            )}
            {busy && (
              <ChatLockBar
                note="You're in the middle of replying, so this page is locked — the tabs stay put until your reply is sent."
                onLeave={onLeaveChat}
              />
            )}
          </div>
        </>
      )}
    </div>
  );
}

function AdminInboxSection({
  token,
  onBusyChange,
  onShowProfileRequests,
}: {
  token: string;
  onBusyChange: (busy: boolean) => void;
  onShowProfileRequests: () => void;
}) {
  const queryClient = useQueryClient();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [toggleError, setToggleError] = useState("");
  // The open conversation's busy state (a reply typed or sending). It
  // locks this list — another conversation can't be opened, and the
  // open one can't be closed — and is reported up to the Admin page so
  // its tabs and Log Out lock too, until the reply is sent or the
  // conversation is left through its "Leave chat" button.
  const [conversationBusy, setConversationBusy] = useState(false);
  const handleConversationBusyChange = (busy: boolean) => {
    setConversationBusy(busy);
    onBusyChange(busy);
  };
  const inbox = useQuery({
    queryKey: ["admin-inbox"],
    queryFn: () => api.getAdminInbox({ token }),
    // Auto-refresh the list every 5s, same cadence as the open
    // conversation (react-query pauses this while the tab is hidden).
    refetchInterval: 5000,
  });
  const setAi = useMutation({
    mutationFn: async (enabled: boolean) => await api.setAiAdminReplies({ token, enabled }),
    onSuccess: () => {
      setToggleError("");
      void queryClient.invalidateQueries({ queryKey: ["admin-inbox"] });
    },
    onError: (e) => setToggleError(e instanceof Error ? e.message : "Could not change that setting."),
  });
  const data = inbox.data;
  const conversations = data?.conversations ?? [];
  const needsCount = conversations.filter((c) => c.needsAdmin).length;
  const selected = conversations.find((c) => c.id === selectedId) ?? null;
  return (
    <div className="mt-4">
      <h2 className="font-display text-2xl font-extrabold text-[var(--text)]">Inbox</h2>
      <p className="mt-1 text-sm text-[var(--dim)]">
        Every customer and driver conversation with the admin, including the SG Delivery
        assistant&rsquo;s replies.
      </p>

      <div className="mt-4 flex items-center gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
        <div className="min-w-0 flex-1">
          <p className="font-display text-base font-extrabold text-[var(--text)]">Automatic AI replies</p>
          <p className="mt-0.5 text-sm text-[var(--dim)]">
            {data?.aiRepliesEnabled
              ? "On — the SG Delivery assistant answers new messages straight away, from the sender's real orders, account and payouts."
              : "Off — new messages wait here for you to reply. Nothing is answered automatically."}
          </p>
          {toggleError && (
            <p role="alert" className="mt-1.5 text-sm font-medium text-red-600 dark:text-red-400">
              {toggleError}
            </p>
          )}
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={data?.aiRepliesEnabled ?? true}
          aria-label="Automatic AI replies"
          disabled={!data || setAi.isPending}
          onClick={() => data && setAi.mutate(!data.aiRepliesEnabled)}
          className={`relative h-8 w-14 shrink-0 rounded-full transition-colors disabled:opacity-60 ${
            data?.aiRepliesEnabled ? "bg-[var(--green)]" : "bg-neutral-400"
          }`}
        >
          <span
            aria-hidden="true"
            className={`absolute top-1 h-6 w-6 rounded-full bg-white shadow transition-all ${
              data?.aiRepliesEnabled ? "left-7" : "left-1"
            }`}
          />
        </button>
      </div>

      {inbox.isPending && <p className="mt-4 text-sm text-[var(--dim)]">Loading conversations…</p>}
      {inbox.isError && (
        <p role="alert" className="mt-4 rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300">
          {inbox.error instanceof Error ? inbox.error.message : "The inbox could not be loaded."}
        </p>
      )}
      {data && conversations.length === 0 && (
        <p className="mt-4 text-sm text-[var(--dim)]">
          No conversations yet — when a customer or driver writes from “Message Admin”, their
          conversation appears here.
        </p>
      )}
      {needsCount > 0 && (
        <p className="mt-4 rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-semibold text-red-700 dark:bg-red-950 dark:text-red-300">
          {needsCount} conversation{needsCount === 1 ? "" : "s"} need{needsCount === 1 ? "s" : ""} you — the
          assistant flagged {needsCount === 1 ? "it" : "them"} because an action was asked for or it
          couldn&rsquo;t answer.
        </p>
      )}
      {(data?.pendingProfileRequests ?? 0) > 0 && (
        <div className="mt-4 flex flex-wrap items-center gap-3 rounded-[var(--radius)] bg-amber-50 px-3 py-2.5 dark:bg-amber-950">
          <p className="min-w-0 flex-1 text-sm font-semibold text-amber-800 dark:text-amber-200">
            {data?.pendingProfileRequests} profile-change request
            {data?.pendingProfileRequests === 1 ? "" : "s"} waiting — a driver asked for a
            new phone number, address or plate. Only you can apply profile changes.
          </p>
          <button
            type="button"
            disabled={conversationBusy}
            onClick={onShowProfileRequests}
            className="shrink-0 rounded-full bg-amber-600 px-4 py-2 font-display text-sm font-extrabold text-white disabled:opacity-50"
          >
            Go to Drivers tab
          </button>
        </div>
      )}
      {conversations.length > 0 && (
        <ul className="mt-4 space-y-3">
          {conversations.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                disabled={conversationBusy}
                onClick={() => {
                  if (!conversationBusy) setSelectedId(c.id === selectedId ? null : c.id);
                }}
                aria-expanded={c.id === selectedId}
                className={`w-full rounded-2xl border bg-[var(--surface)] p-4 text-left disabled:opacity-60 ${
                  c.id === selectedId ? "border-[var(--accent)]" : "border-[var(--border)]"
                }`}
              >
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-display text-base font-extrabold text-[var(--text)]">{c.participantName}</span>
                  <span className="rounded-full bg-[var(--surface-alt)] px-2.5 py-1 text-xs font-bold text-[var(--accent-dark)]">
                    {c.participantRole === "driver" ? "Driver" : "Customer"}
                  </span>
                  {c.needsAdmin && (
                    <span className="rounded-full bg-red-600 px-2.5 py-1 text-xs font-bold text-white">Needs admin</span>
                  )}
                  {c.adminPresent && (
                    <span className="rounded-full bg-[var(--green)] px-2.5 py-1 text-xs font-bold text-white">
                      You&rsquo;re in this chat
                    </span>
                  )}
                  <span className="ml-auto text-xs text-[var(--dim)]">{fmtAdminDate(c.updatedAt)}</span>
                </span>
                <span className="mt-1 block truncate text-sm text-[var(--dim)]">
                  {c.lastSender === "ai"
                    ? "Assistant: "
                    : c.lastSender === "admin"
                      ? "You: "
                      : ""}
                  {c.lastMessage}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {selected && (
        // Rendered directly under the inbox section (no wrapper) so
        // the conversation panel's sticky pinning has the section's
        // full height to travel in; the panel carries its own mt-4.
        <AdminConversationView
          token={token}
          conversationId={selected.id}
          onBusyChange={handleConversationBusyChange}
          onLeaveChat={() => setSelectedId(null)}
        />
      )}
    </div>
  );
}

// The Dashboard's "Orders & revenue" chart: one gold bar per day for
// the orders created that day, and a line for the day's fares
// (cancelled orders excluded), over the last 7 Singapore days the
// overview's aggregate returns. Days with no orders show a 0 bar —
// nothing is estimated.
function AdminWeekChart({ days }: { days: AdminOverview["last7Days"] }) {
  const maxOrders = Math.max(1, ...days.map((d) => d.orders));
  const maxRevenue = Math.max(1, ...days.map((d) => d.revenueCents));
  const W = 700;
  const H = 176;
  const linePoints = days
    .map((d, i) => {
      const x = ((i + 0.5) / 7) * W;
      const y = H - 10 - (d.revenueCents / maxRevenue) * (H - 44);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  const summary = days
    .map((d) => `${d.dayLabel} ${d.dateLabel}: ${d.orders} order${d.orders === 1 ? "" : "s"}, ${sgd(d.revenueCents)}`)
    .join("; ");
  return (
    <figure>
      <div className="relative h-44" role="img" aria-label={`Orders and revenue for the last 7 days. ${summary}`}>
        <div className="absolute inset-0 flex gap-2 sm:gap-3" aria-hidden="true">
          {days.map((d) => {
            const pct = (d.orders / maxOrders) * 100;
            const barPct = Math.max(pct, d.orders > 0 ? 5 : 1.5);
            return (
              <div key={`${d.dayLabel}-${d.dateLabel}`} className="relative flex-1">
                <div
                  className="absolute inset-x-0 bottom-0 mx-auto w-full max-w-12 rounded-t-lg bg-[var(--accent)]"
                  style={{ height: `${barPct}%` }}
                />
                {d.orders > 0 && (
                  <span
                    className="absolute inset-x-0 text-center font-display text-sm font-extrabold text-[var(--text)]"
                    style={{ bottom: `calc(${barPct}% + 6px)` }}
                  >
                    {d.orders}
                  </span>
                )}
              </div>
            );
          })}
        </div>
        <svg
          className="pointer-events-none absolute inset-0 h-full w-full"
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <polyline
            points={linePoints}
            fill="none"
            style={{ stroke: "var(--chart-line)" }}
            strokeWidth="3"
            strokeLinejoin="round"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
          {days.map((d, i) => {
            const x = ((i + 0.5) / 7) * W;
            const y = H - 10 - (d.revenueCents / maxRevenue) * (H - 44);
            return <circle key={`${d.dayLabel}-${d.dateLabel}`} cx={x} cy={y} r="4" style={{ fill: "var(--bg)", stroke: "var(--chart-line)" }} strokeWidth="2.5" />;
          })}
        </svg>
      </div>
      <div className="mt-2 flex gap-2 sm:gap-3" aria-hidden="true">
        {days.map((d) => (
          <div key={`${d.dayLabel}-${d.dateLabel}`} className="min-w-0 flex-1 text-center">
            <p className="font-display text-xs font-extrabold text-[var(--text)]">{d.dayLabel}</p>
            <p className="truncate text-[11px] text-[var(--dim)]">{d.dateLabel}</p>
            <p className="truncate text-[11px] font-bold text-[var(--chart-line)]">{sgd(d.revenueCents)}</p>
          </div>
        ))}
      </div>
      <figcaption className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--dim)]">
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="inline-block h-2.5 w-2.5 rounded-sm bg-[var(--accent)]" />
          Orders per day
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="inline-block h-0.5 w-4 bg-[var(--chart-line)]" />
          Revenue per day (cancelled excluded)
        </span>
      </figcaption>
    </figure>
  );
}

// The fare model behind Vehicles & Pricing, mirroring the server's
// own tables in server/src/actions.ts (VEHICLES / ADDONS / SPEED_TIERS
// / STOP_FEE_CENTS) — the prices every booking is quoted from. The
// page is read-only: pricing lives in the app's code, there is no
// pricing table to edit.
const ADMIN_VEHICLE_PRICING: { name: string; baseCents: number; perKmCents: number }[] = [
  { name: "E-bike", baseCents: 800, perKmCents: 40 },
  { name: "Courier", baseCents: 800, perKmCents: 55 },
  { name: "Car", baseCents: 1300, perKmCents: 85 },
  { name: "MPV", baseCents: 1800, perKmCents: 100 },
  { name: "Van 1.7m", baseCents: 2800, perKmCents: 120 },
  { name: "Van 2.4m", baseCents: 3800, perKmCents: 150 },
  { name: "Lorry 10ft", baseCents: 4500, perKmCents: 170 },
  { name: "Lorry 14ft", baseCents: 6500, perKmCents: 210 },
  { name: "Lorry 24ft", baseCents: 9500, perKmCents: 260 },
  { name: "Bike Towing", baseCents: 5000, perKmCents: 120 },
  { name: "Car Towing", baseCents: 8000, perKmCents: 180 },
];

function AdminVehiclesPricing() {
  return (
    <div>
      <h2 className="font-display text-2xl font-extrabold text-[var(--text)]">Vehicles &amp; Pricing</h2>
      <p className="mt-1 text-sm text-[var(--dim)]">
        The vehicle types customers can book, and the fares every booking is quoted from: a
        base fare plus a per-kilometre rate on the route distance.
      </p>
      <div className="mt-4 overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)]">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-[var(--border)] bg-[var(--surface-alt)] text-[var(--dim)]">
              <th scope="col" className="px-4 py-3 font-display font-extrabold">Vehicle</th>
              <th scope="col" className="px-4 py-3 font-display font-extrabold">Base fare</th>
              <th scope="col" className="px-4 py-3 font-display font-extrabold">Per km</th>
            </tr>
          </thead>
          <tbody>
            {ADMIN_VEHICLE_PRICING.map((v) => (
              <tr key={v.name} className="border-b border-[var(--border)] last:border-b-0">
                <th scope="row" className="px-4 py-3 font-display font-extrabold text-[var(--text)]">{v.name}</th>
                <td className="px-4 py-3 text-[var(--text)]">{money(v.baseCents)}</td>
                <td className="px-4 py-3 text-[var(--text)]">{money(v.perKmCents)}/km</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h3 className="mt-6 font-display text-lg font-extrabold text-[var(--text)]">Delivery speed</h3>
      <p className="mt-1 text-sm text-[var(--dim)]">
        The customer picks a speed at booking; it adjusts the quoted fare.
      </p>
      <ul className="mt-3 space-y-3">
        {[
          { name: "Priority", note: "Match faster for quick deliveries", multiplier: "1.40×" },
          { name: "Regular", note: "Standard matching and delivery", multiplier: "1.00×" },
          { name: "Pooling", note: "Pick up within 2h, deliver within 4h", multiplier: "0.775×" },
        ].map((t) => (
          <li key={t.name} className="flex items-baseline justify-between gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <div className="min-w-0">
              <p className="font-display text-base font-extrabold text-[var(--text)]">{t.name}</p>
              <p className="mt-0.5 text-sm text-[var(--dim)]">{t.note}</p>
            </div>
            <p className="shrink-0 font-display text-base font-extrabold text-[var(--accent-dark)]">{t.multiplier}</p>
          </li>
        ))}
      </ul>

      <h3 className="mt-6 font-display text-lg font-extrabold text-[var(--text)]">Stops &amp; add-ons</h3>
      <ul className="mt-3 space-y-3">
        <li className="flex items-baseline justify-between gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="min-w-0">
            <p className="font-display text-base font-extrabold text-[var(--text)]">Extra stop</p>
            <p className="mt-0.5 text-sm text-[var(--dim)]">Each stop after the first drop-off</p>
          </div>
          <p className="shrink-0 font-display text-base font-extrabold text-[var(--accent-dark)]">{money(600)}</p>
        </li>
        {ADDONS.map((a) => (
          <li key={a.key} className="flex items-baseline justify-between gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <div className="min-w-0">
              <p className="font-display text-base font-extrabold text-[var(--text)]">{a.name}</p>
              <p className="mt-0.5 text-sm text-[var(--dim)]">{a.desc}</p>
            </div>
            <p className="shrink-0 font-display text-base font-extrabold text-[var(--accent-dark)]">{money(a.price)}</p>
          </li>
        ))}
      </ul>

      <p className="mt-6 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-sm text-[var(--dim)]">
        Pricing is set in the app — ask Muse to change a fare.
      </p>
    </div>
  );
}

// Missions & Promos: the weekly driver promotion. Two periods every week
// (Asia/Singapore) — weekday Mon–Fri and weekend Sat–Sun — each with its
// own completed-order tiers, highest tier only, gated on completed orders,
// an acceptance rate of 90% or above, and 0 no-shows in the period. Earned
// bonuses are credited to the driver's wallet after the period ends (the driver app credits
// them; opening this page is the backstop). Data comes from the
// getAdminPromotions action: the current period and the last finished one.
type PromoTier = { orders: number; bonusCents: number };
type PromoRow = {
  driverName: string;
  driverPhone: string;
  completed: number;
  offers: number;
  acceptedOffers: number;
  acceptanceRate: number;
  noShows: number;
  bonusCents: number;
  credited: boolean;
};
type PromoPeriod = {
  periodType: "weekday" | "weekend";
  periodStart: string;
  label: string;
  state: string;
  tiers: PromoTier[];
  rows: PromoRow[];
};

function PromoPeriodTable({
  title,
  period,
  minAcceptanceRate = 0.9,
}: {
  title: string;
  period: PromoPeriod;
  minAcceptanceRate?: number;
}) {
  return (
    <div className="mt-6">
      <h3 className="font-display text-lg font-extrabold text-[var(--text)]">{title}</h3>
      <p className="mt-0.5 text-sm text-[var(--dim)]">{period.label}</p>
      {period.rows.length === 0 ? (
        <p className="mt-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-sm text-[var(--dim)]">
          No driver activity in this period yet.
        </p>
      ) : (
        <div className="mt-3 overflow-x-auto rounded-2xl border border-[var(--border)] bg-[var(--surface)]">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead>
              <tr className="border-b border-[var(--border)] bg-[var(--surface-alt)] text-[var(--dim)]">
                <th scope="col" className="px-4 py-3 font-display font-extrabold">Driver</th>
                <th scope="col" className="px-4 py-3 font-display font-extrabold">Completed</th>
                <th scope="col" className="px-4 py-3 font-display font-extrabold">Acceptance</th>
                <th scope="col" className="px-4 py-3 font-display font-extrabold">No-shows</th>
                <th scope="col" className="px-4 py-3 font-display font-extrabold">Bonus</th>
                <th scope="col" className="px-4 py-3 font-display font-extrabold">Status</th>
              </tr>
            </thead>
            <tbody>
              {period.rows.map((row) => (
                <tr key={row.driverPhone} className="border-b border-[var(--border)] last:border-b-0">
                  <th scope="row" className="px-4 py-3 font-display font-extrabold text-[var(--text)]">
                    {row.driverName || row.driverPhone}
                    {row.driverName && (
                      <span className="block text-xs font-medium text-[var(--dim)]">{row.driverPhone}</span>
                    )}
                  </th>
                  <td className="px-4 py-3 text-[var(--text)]">{row.completed}</td>
                  <td
                    className={`px-4 py-3 ${
                      row.acceptanceRate >= minAcceptanceRate
                        ? "text-[var(--text)]"
                        : "font-display font-extrabold text-red-600 dark:text-red-400"
                    }`}
                  >
                    {Math.round(row.acceptanceRate * 100)}%
                    <span className="block text-xs text-[var(--dim)]">
                      {row.offers > 0 ? `${row.acceptedOffers} of ${row.offers} offers` : "no offers"}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-[var(--text)]">{row.noShows}</td>
                  <td className="px-4 py-3 font-display font-extrabold text-[var(--text)]">
                    {row.bonusCents > 0 ? sgd(row.bonusCents) : "—"}
                  </td>
                  <td className="px-4 py-3 text-[var(--text)]">
                    {row.credited ? "Credited" : row.bonusCents > 0 ? "Pending" : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function AdminMissionsPromos({ token }: { token: string }) {
  const promos = useQuery({
    queryKey: ["admin-promotions"],
    queryFn: () => api.getAdminPromotions({ token }),
    refetchInterval: 30_000,
  });
  const data = promos.data;
  // Scheme summary falls back to the scheme as launched while loading (or
  // if the fetch fails), so the page always states the tiers and conditions.
  const tiers: { weekday: PromoTier[]; weekend: PromoTier[] } = data?.tiers ?? {
    weekday: [
      { orders: 10, bonusCents: 500 },
      { orders: 17, bonusCents: 1200 },
      { orders: 23, bonusCents: 2500 },
    ],
    weekend: [
      { orders: 13, bonusCents: 1300 },
      { orders: 21, bonusCents: 2600 },
      { orders: 32, bonusCents: 4900 },
    ],
  };
  const schemeCards: { name: string; when: string; tiers: PromoTier[] }[] = [
    { name: "Weekday promotion", when: "Monday to Friday", tiers: tiers.weekday },
    { name: "Weekend promotion", when: "Saturday to Sunday", tiers: tiers.weekend },
  ];
  return (
    <div>
      <h2 className="font-display text-2xl font-extrabold text-[var(--text)]">Missions &amp; Promos</h2>
      <p className="mt-1 text-sm text-[var(--dim)]">
        The weekly driver promotion. Complete enough orders in a period to earn a bonus,
        credited to the driver&rsquo;s wallet after the period ends. Highest tier only.
      </p>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        {schemeCards.map((card) => (
          <div key={card.name} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <p className="font-display text-base font-extrabold text-[var(--text)]">{card.name}</p>
            <p className="mt-0.5 text-sm text-[var(--dim)]">{card.when}</p>
            <ul className="mt-3 space-y-1.5">
              {card.tiers.map((tier) => (
                <li key={tier.orders} className="flex items-baseline justify-between gap-3 text-sm">
                  <span className="text-[var(--dim)]">{tier.orders} completed orders</span>
                  <span className="font-display font-extrabold text-[var(--accent-dark)]">{sgd(tier.bonusCents)}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <p className="mt-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-sm text-[var(--dim)]">
        Conditions, both periods: acceptance rate 90% or above and 0 no-shows in the
        period. A no-show means no bonus is paid for that period.
      </p>
      {promos.isPending && <p className="mt-4 text-sm text-[var(--dim)]">Loading promotions…</p>}
      {promos.isError && (
        <div className="mt-4">
          <p role="alert" className="rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300">
            {promos.error instanceof Error ? promos.error.message : "The promotions could not be loaded."}
          </p>
          <button
            type="button"
            onClick={() => void promos.refetch()}
            className="mt-3 rounded-full bg-[var(--accent)] px-5 py-2.5 font-display text-sm font-extrabold text-white"
          >
            Try again
          </button>
        </div>
      )}
      {!promos.isPending && !promos.isError && data && (
        <>
          <PromoPeriodTable
            title="Current period"
            period={data.current}
            minAcceptanceRate={data.minAcceptanceRate ?? 0.9}
          />
          <PromoPeriodTable
            title="Last finished period"
            period={data.last}
            minAcceptanceRate={data.minAcceptanceRate ?? 0.9}
          />
        </>
      )}
    </div>
  );
}

// The admin console's background choice: "dark" is the black navy
// console, "light" is the white one (the .admin-shell--light tokens in
// theme.css). The admin switches it from the sidebar's Background
// control; App owns the state and keeps it on the device.
type AdminBackground = "dark" | "light";

// Bulk driver import (Excel .xlsx / CSV) on the Admin Drivers tab:
// pick file -> preview (valid / duplicate-skip / invalid with reason)
// -> Import button sends only valid rows. Imported drivers are
// Pending until approved after documents; they set their own
// password via Forgot Password email. NRIC/address/DOB columns
// refuse the file (see driverImport.ts).
function BulkDriverImport({ token, existingPhones, onImported }: {
  token: string;
  existingPhones: string[];
  onImported: () => void;
}) {
  const [preview, setPreview] = useState<PreviewRow[] | null>(null);
  const [fileName, setFileName] = useState("");
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  const [busy, setBusy] = useState(false);

  const downloadTemplate = () => {
    const url = URL.createObjectURL(new Blob([TEMPLATE_CSV], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "sg-delivery-driver-import-template.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  const onFile = async (file: File | undefined) => {
    setError(""); setResult(""); setPreview(null);
    if (!file) return;
    setFileName(file.name);
    try {
      const rows = await parseImportFile(file);
      if (rows.length > 500) throw new Error("Too many rows — import at most 500 drivers per file.");
      setPreview(previewRows(rows, existingPhones));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not read that file.");
    }
  };

  const valid = (preview ?? []).filter((r) => r.status === "valid");
  const dupes = (preview ?? []).filter((r) => r.status === "duplicate").length;
  const invalid = (preview ?? []).filter((r) => r.status === "invalid").length;

  const doImport = async () => {
    setBusy(true); setError("");
    try {
      const res = await api.adminImportDrivers({
        token,
        rows: valid.map((r) => ({
          full_name: r.full_name, phone: r.phone, email: r.email,
          plate_number: r.plate_number, mode_of_transport: r.mode_of_transport,
        })),
      });
      const firstFailure = res.results.find((r) => r.status === "failed" && r.reason);
      setResult(
        `Imported ${res.imported} driver(s) as Pending. Skipped ${res.skippedDuplicate + dupes} duplicate(s), ${res.failed + invalid} failed/invalid.` +
        (firstFailure ? ` First failure: ${firstFailure.name || firstFailure.phone} — ${firstFailure.reason}` : "") +
        (res.noEmail ? ` ${res.noEmail} imported without email — admin must help them set a password.` : " Drivers set their password via Forgot Password email, then upload documents for approval."),
      );
      setPreview(null); setFileName("");
      onImported();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Import failed. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Bulk import drivers" className="mt-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
      <h3 className="font-display text-lg font-extrabold text-[var(--text)]">Upload drivers from Excel</h3>
      <p className="mt-1 text-sm text-[var(--dim)]">
        Upload an Excel (.xlsx) or CSV file. Only full_name and phone are required — email,
        plate_number and mode_of_transport are optional. No NRIC, home address or date of birth
        columns. Imported drivers stay
        Pending until you approve them after documents.
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <label className="cursor-pointer rounded-full bg-[var(--accent)] px-4 py-2 font-display text-sm font-extrabold text-white">
          Choose Excel / CSV file
          <input
            type="file"
            accept=".xlsx,.csv,.txt"
            className="hidden"
            onChange={(e) => void onFile(e.target.files?.[0])}
          />
        </label>
        <button type="button" onClick={downloadTemplate} className="rounded-full bg-neutral-800 px-4 py-2 font-display text-sm font-extrabold text-white dark:bg-neutral-700">
          Download template (CSV)
        </button>
      </div>
      {fileName && <p className="mt-2 text-sm font-semibold text-[var(--text)]">{fileName}</p>}
      {error && <p className="mt-2 text-sm font-semibold text-red-600">{error}</p>}
      {result && <p className="mt-2 text-sm font-semibold text-[var(--text)]">{result}</p>}
      {preview && (
        <div className="mt-3">
          <p className="text-sm font-semibold text-[var(--text)]">
            {valid.length} ready to import · {dupes} duplicate (skip) · {invalid} invalid
          </p>
          <div className="mt-2 max-h-80 overflow-auto rounded-xl border border-[var(--border)]">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="bg-[var(--surface-alt)]">
                  <th className="px-3 py-2">Name</th><th className="px-3 py-2">Phone</th>
                  <th className="px-3 py-2">Email</th><th className="px-3 py-2">Plate</th>
                  <th className="px-3 py-2">Vehicle</th><th className="px-3 py-2">Status</th>
                </tr>
              </thead>
              <tbody>
                {preview.map((r, i) => (
                  <tr key={i} className="border-t border-[var(--border)]">
                    <td className="px-3 py-2">{r.full_name}</td>
                    <td className="px-3 py-2">{r.phone}</td>
                    <td className="px-3 py-2">{r.email || "—"}</td>
                    <td className="px-3 py-2">{r.plate_number}</td>
                    <td className="px-3 py-2">{r.mode_of_transport}</td>
                    <td className="px-3 py-2">
                      {r.status === "valid" ? "✅ Ready" : r.status === "duplicate" ? "⏭️ Skip duplicate" : "❌ Invalid"}
                      {r.reason ? <span className="block text-xs text-[var(--dim)]">{r.reason}</span> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <button
            type="button"
            disabled={busy || valid.length === 0}
            onClick={() => void doImport()}
            className="mt-3 rounded-full bg-[var(--accent)] px-5 py-2.5 font-display text-sm font-extrabold text-white disabled:opacity-50"
          >
            {busy ? "Importing…" : `Import ${valid.length} driver(s)`}
          </button>
        </div>
      )}
    </section>
  );
}

function AdminPage({
  username,
  token,
  onSignOut,
  onUsernameChange,
  background,
  onBackgroundChange,
}: {
  username: string;
  token: string;
  onSignOut: () => void;
  onUsernameChange: (username: string) => void;
  background: AdminBackground;
  onBackgroundChange: (next: AdminBackground) => void;
}) {
  const [tab, setTab] = useState<AdminTab>("dashboard");
  // The sidebar is a slide-over drawer on small screens (opened from
  // the hamburger in the top bar) and a fixed column from lg up.
  const [navOpen, setNavOpen] = useState(false);
  // The Dashboard live driver map's full-screen overlay: opened by the
  // "Open live map" button above the map section and by the section's
  // own "Expand map" button; the map section renders the overlay.
  const [mapExpanded, setMapExpanded] = useState(false);
  // Accounts search + filter pills on the Drivers and Customers tabs:
  // the search matches name / phone / plate (drivers) or name / phone
  // (customers); the Drivers-tab pills narrow the driver lists to
  // active drivers ("Drivers") or suspended ones ("Suspended").
  const [driverSearch, setDriverSearch] = useState("");
  const [driverFilter, setDriverFilter] = useState("all");
  const [customerSearch, setCustomerSearch] = useState("");
  const [customerFilter, setCustomerFilter] = useState("all");
  // Inbox chat lock: while the admin is mid-reply in an open inbox
  // conversation (unsent text or a reply sending), the section tabs and
  // Log Out do nothing, so they can't leave the conversation by
  // accident. The conversation's own "Leave chat" button is the
  // deliberate way out.
  const [inboxChatBusy, setInboxChatBusy] = useState(false);
  const adminChatLocked = tab === "inbox" && inboxChatBusy;
  const handleSignOut = () => {
    if (!adminChatLocked) onSignOut();
  };
  const overview = useQuery({
    queryKey: ["admin-overview"],
    queryFn: () => api.getAdminOverview({ token }),
    refetchInterval: 15_000,
  });
  // The Feedback tab's lists, fetched on their own action (not the
  // overview): the admin sees all feedback, and the action returns
  // empty lists until the delivery_feedback table exists.
  const feedback = useQuery({
    queryKey: ["admin-feedback"],
    queryFn: () => api.getAdminFeedback({ token }),
    enabled: tab === "feedback",
    refetchInterval: tab === "feedback" ? 30_000 : false,
  });
  // The Inbox list, on the same query key the Inbox section itself
  // uses (so the two share one fetch): the Dashboard's "Needs
  // attention" panel and the sidebar's Inbox badge count the
  // conversations flagged as needing the admin from it.
  const inbox = useQuery({
    queryKey: ["admin-inbox"],
    queryFn: () => api.getAdminInbox({ token }),
    enabled: tab === "dashboard",
    refetchInterval: tab === "dashboard" ? 30_000 : false,
  });
  const needsAdminConversations = (inbox.data?.conversations ?? []).filter(
    (c) => c.needsAdmin,
  );
  // Wallet withdrawal decisions: Paid keeps the amount deducted from the
  // driver's wallet balance; Rejected returns it to their balance.
  const queryClient = useQueryClient();
  const [withdrawalError, setWithdrawalError] = useState("");
  const decideWithdrawal = useMutation({
    mutationFn: async (args: { id: number; decision: "paid" | "rejected" }) =>
      await api.decideWithdrawal({ token, id: args.id, decision: args.decision }),
    onSuccess: () => {
      setWithdrawalError("");
      void queryClient.invalidateQueries({ queryKey: ["admin-overview"] });
    },
    onError: (e) =>
      setWithdrawalError(e instanceof Error ? e.message : "Could not save that decision."),
  });
  // HitPay connection state, for the Payments tab's payout notes: until
  // a key is saved, the screens say plainly that HitPay isn't connected
  // and no real money moves.
  const hitpaySettings = useQuery({
    queryKey: ["hitpay-settings"],
    queryFn: () => api.getHitPaySettings({ token }),
    staleTime: 30_000,
  });
  const hitpaySaved = hitpaySettings.data?.saved ?? false;
  const data = overview.data;
  const stats = data?.stats;
  const liveOrders = (data?.orders ?? []).slice(0, 8);
  // Pending profile-change requests get a count badge on the Drivers
  // tab, so a driver's ask (from their Profile page or the chat) can't
  // sit unnoticed.
  const pendingProfileCount = (data?.profileRequests ?? []).filter(
    (r) => r.status === "pending",
  ).length;
  // The Drivers / Customers tab lists after the search box and filter
  // pills are applied.
  const driverQuery = driverSearch.trim().toLowerCase();
  const driverCounts = {
    total: (data?.drivers ?? []).length,
    pending: (data?.drivers ?? []).filter((d) => driverStatus(d) === "pending").length,
    approved: (data?.drivers ?? []).filter((d) => driverStatus(d) === "approved").length,
    rejected: (data?.drivers ?? []).filter((d) => driverStatus(d) === "rejected").length,
    suspended: (data?.drivers ?? []).filter((d) => driverStatus(d) === "suspended").length,
  };
  const visibleDrivers = (data?.drivers ?? []).filter((d) => {
    if (driverFilter !== "all" && driverStatus(d) !== driverFilter) return false;
    if (!driverQuery) return true;
    return (
      d.name.toLowerCase().includes(driverQuery) ||
      d.phone.toLowerCase().includes(driverQuery) ||
      d.plate.toLowerCase().includes(driverQuery)
    );
  });
  const customerQuery = customerSearch.trim().toLowerCase();
  const visibleCustomers = (data?.customers ?? []).filter(
    (c) =>
      !customerQuery ||
      c.name.toLowerCase().includes(customerQuery) ||
      c.phone.toLowerCase().includes(customerQuery),
  );
  const pendingRequests = (data?.profileRequests ?? []).filter(
    (r) => r.status === "pending",
  );
  // Dashboard figures: the unfiltered attention lists (the Drivers
  // tab's own lists above are narrowed by its search box; the
  // Dashboard always reports the whole queue), the completion rate
  // from the overview's all-time delivered / cancelled totals, and the
  // time-of-day greeting in Singapore time.
  const waitingApproval = (data?.drivers ?? []).filter((d) => driverStatus(d) === "pending");
  const suspendedDrivers = (data?.drivers ?? []).filter((d) => d.suspended);
  const finishedOrders = stats ? stats.deliveredOrders + stats.cancelledOrders : 0;
  const completionLabel =
    stats && finishedOrders > 0
      ? `${Math.round((stats.deliveredOrders / finishedOrders) * 100)}%`
      : "—";
  const sgHourRaw = Number(
    new Intl.DateTimeFormat("en-SG", {
      timeZone: "Asia/Singapore",
      hour: "numeric",
      hourCycle: "h23",
    }).format(new Date()),
  );
  const sgHour = Number.isFinite(sgHourRaw) ? sgHourRaw % 24 : 12;
  const greeting = sgHour < 12 ? "Good morning" : sgHour < 18 ? "Good afternoon" : "Good evening";
  // Sidebar navigation: switching sections also closes the mobile
  // drawer. While the inbox chat lock is on, navigation does nothing,
  // exactly as the old tab pills behaved.
  const goTab = (next: AdminTab) => {
    if (adminChatLocked && next !== tab) return;
    setTab(next);
    setNavOpen(false);
  };
  const navBadge = (key: AdminTab): { count: number; label: string } | null => {
    if (key === "drivers" && pendingProfileCount > 0) {
      return {
        count: pendingProfileCount,
        label: `${pendingProfileCount} profile-change requests pending`,
      };
    }
    if (key === "inbox" && needsAdminConversations.length > 0) {
      return {
        count: needsAdminConversations.length,
        label: `${needsAdminConversations.length} conversations need the admin`,
      };
    }
    return null;
  };
  // The Dashboard's "Needs attention" items, from real signals only —
  // each one links to the section that handles it. The panel says so
  // plainly when nothing is waiting on the admin.
  const attentionItems: { key: string; title: string; detail: string; target: AdminTab }[] = [];
  if (waitingApproval.length > 0) {
    attentionItems.push({
      key: "approval",
      title: `${waitingApproval.length} driver${waitingApproval.length === 1 ? "" : "s"} waiting for approval`,
      detail: waitingApproval.map((d) => d.name).join(", "),
      target: "drivers",
    });
  }
  if (suspendedDrivers.length > 0) {
    attentionItems.push({
      key: "suspended",
      title: `${suspendedDrivers.length} driver${suspendedDrivers.length === 1 ? "" : "s"} suspended`,
      detail: suspendedDrivers.map((d) => d.name).join(", "),
      target: "drivers",
    });
  }
  if (stats && stats.payoutRequestCount > 0) {
    attentionItems.push({
      key: "payouts",
      title: `${stats.payoutRequestCount} payout request${stats.payoutRequestCount === 1 ? "" : "s"} pending`,
      detail: `${sgd(stats.payoutsPendingCents)} waiting to be paid out`,
      target: "payments",
    });
  }
  if (pendingRequests.length > 0) {
    attentionItems.push({
      key: "bank",
      title: `${pendingRequests.length} bank-change request${pendingRequests.length === 1 ? "" : "s"}`,
      detail: pendingRequests.map((r) => r.driverName).join(", "),
      target: "drivers",
    });
  }
  if (needsAdminConversations.length > 0) {
    attentionItems.push({
      key: "inbox",
      title: `${needsAdminConversations.length} conversation${needsAdminConversations.length === 1 ? "" : "s"} need${needsAdminConversations.length === 1 ? "s" : ""} the admin`,
      detail: needsAdminConversations
        .map((c) => c.participantName || c.participantDetail)
        .filter(Boolean)
        .join(", "),
      target: "inbox",
    });
  }

  return (
    <div className={`admin-shell flex min-h-screen${background === "light" ? " admin-shell--light" : ""}`}>
      {/* The sidebar: a fixed column from lg up; on smaller screens a
          slide-over drawer over a dimmed backdrop, opened from the
          hamburger in the content's top bar. The signed-in admin and
          Log Out sit at its foot, as in the reference layout. */}
      {navOpen && (
        <button
          type="button"
          aria-label="Close admin menu"
          onClick={() => setNavOpen(false)}
          className="fixed inset-0 z-40 bg-black/60 lg:hidden"
        />
      )}
      <aside
        aria-label="Admin console"
        className={`fixed inset-y-0 left-0 z-50 flex w-64 shrink-0 flex-col border-r border-[var(--side-border)] bg-[var(--side-bg)] transition-transform duration-200 lg:sticky lg:top-0 lg:z-auto lg:h-screen lg:self-start lg:translate-x-0 ${
          navOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <div className="flex items-center gap-2 px-5 pt-5 pb-4">
          <svg viewBox="0 0 24 24" className="h-7 w-7 shrink-0 text-[var(--accent)]" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M5 18H3c-.6 0-1-.4-1-1V7c0-.6.4-1 1-1h10c.6 0 1 .4 1 1v11" />
            <path d="M14 9h4l4 4v4c0 .6-.4 1-1 1h-2" />
            <circle cx="7" cy="18" r="2" />
            <path d="M9 18h6" />
            <circle cx="17" cy="18" r="2" />
          </svg>
          <span className="font-display text-lg font-extrabold tracking-tight text-[var(--side-text)]">SGDELIVERY</span>
          <span className="rounded-full bg-[var(--accent)] px-2.5 py-0.5 text-xs font-bold text-[#071426]">Admin</span>
          <button
            type="button"
            aria-label="Close admin menu"
            onClick={() => setNavOpen(false)}
            className="ml-auto px-1 text-2xl leading-none text-[var(--side-dim)] lg:hidden"
          >
            ×
          </button>
        </div>
        <nav aria-label="Admin sections" className="flex-1 space-y-1 overflow-y-auto px-3 pb-4">
          {ADMIN_NAV.map((item) => {
            const badge = navBadge(item.key);
            const active = tab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                aria-current={active ? "page" : undefined}
                disabled={adminChatLocked && !active}
                onClick={() => goTab(item.key)}
                className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 font-display text-sm font-bold disabled:opacity-60 ${
                  active
                    ? "bg-[var(--side-panel)] text-[var(--side-text)] shadow-[inset_3px_0_0_var(--accent)]"
                    : "text-[var(--side-dim)] hover:bg-[var(--side-panel)] hover:text-[var(--side-text)]"
                }`}
              >
                {item.icon}
                <span className="min-w-0 flex-1 truncate text-left">{item.label}</span>
                {badge && (
                  <span
                    className="inline-flex shrink-0 items-center justify-center rounded-full bg-red-600 px-2 py-0.5 text-xs font-extrabold text-white"
                    aria-label={badge.label}
                  >
                    {badge.count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
        <div className="border-t border-[var(--side-border)] px-5 py-4">
          <p className="truncate text-sm font-semibold text-[var(--side-text)]">{username}</p>
          <p className="text-xs text-[var(--side-dim)]">Signed in as admin</p>
          {/* Background choice: black (the navy console) or white.
              Applies to the whole admin console at once and is kept
              on this device. */}
          <p className="mt-4 text-xs font-semibold text-[var(--side-dim)]">Background</p>
          <div className="mt-1.5 flex gap-1.5" role="group" aria-label="Admin background">
            {(
              [
                ["dark", "Black", "#0a1a2e"],
                ["light", "White", "#ffffff"],
              ] as [AdminBackground, string, string][]
            ).map(([value, label, swatch]) => (
              <button
                key={value}
                type="button"
                aria-pressed={background === value}
                onClick={() => onBackgroundChange(value)}
                className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-full px-3 py-1.5 font-display text-sm font-extrabold ${
                  background === value
                    ? "bg-[var(--accent)] text-[#071426]"
                    : "bg-[var(--side-panel)] text-[var(--side-dim)]"
                }`}
              >
                <span
                  aria-hidden="true"
                  className="h-3.5 w-3.5 shrink-0 rounded-full border border-[var(--side-border)]"
                  style={{ backgroundColor: swatch }}
                />
                {label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={handleSignOut}
            disabled={adminChatLocked}
            className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-[var(--side-panel)] px-4 py-2 font-display text-sm font-extrabold text-[var(--side-text)] disabled:opacity-60"
          >
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
              <path d="M16 17l5-5-5-5" />
              <path d="M21 12H9" />
            </svg>
            Log Out
          </button>
        </div>
      </aside>

      <div className="min-w-0 flex-1">
        {/* Small-screen top bar: the hamburger that opens the sidebar
            drawer, with the brand beside it. From lg up the sidebar is
            always visible and this bar is gone. */}
        <div className="sticky top-0 z-30 flex items-center gap-2 border-b border-[var(--side-border)] bg-[var(--side-bar)] px-4 py-3 lg:hidden">
          <button
            type="button"
            aria-label="Open admin menu"
            aria-expanded={navOpen}
            onClick={() => setNavOpen(true)}
            className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--side-panel)] text-[var(--side-text)]"
          >
            <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
              <path d="M4 7h16" />
              <path d="M4 12h16" />
              <path d="M4 17h16" />
            </svg>
          </button>
          <span className="font-display text-base font-extrabold tracking-tight text-[var(--side-text)]">SGDELIVERY</span>
          <span className="rounded-full bg-[var(--accent)] px-2.5 py-0.5 text-xs font-bold text-[#071426]">Admin</span>
          <span className="ml-auto min-w-0 truncate text-xs text-[var(--side-dim)]">{username}</span>
        </div>

        <div className="mx-auto w-full max-w-6xl px-4 pt-5 pb-24 sm:px-6 lg:px-8 lg:pt-7">

      {overview.isPending && (
        <p className="pt-6 text-sm text-[var(--dim)]">Loading admin data…</p>
      )}
      {overview.isError && (
        <div className="pt-6">
          <p role="alert" className="rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300">
            {overview.error instanceof Error ? overview.error.message : "The admin data could not be loaded."}
          </p>
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              onClick={() => overview.refetch()}
              className="rounded-full bg-[var(--accent)] px-5 py-2.5 font-display text-sm font-extrabold text-white"
            >
              Try again
            </button>
            <button
              type="button"
              onClick={handleSignOut}
              className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-5 py-2.5 font-display text-sm font-extrabold text-[var(--text)]"
            >
              Back to admin login
            </button>
          </div>
        </div>
      )}

      {data && stats && tab === "dashboard" && (
        <div>
          {/* Greeting, in the reference layout's shape: the time of
              day in Singapore, then the day's headline numbers as one
              line — every figure from the live overview. */}
          <h2 className="font-display text-3xl font-extrabold text-[var(--text)]">
            {greeting}, Admin. <span className="text-[var(--accent)]">The city is moving.</span>
          </h2>
          <p className="mt-1.5 text-sm text-[var(--dim)]">
            {stats.ordersToday} order{stats.ordersToday === 1 ? "" : "s"} today • {stats.activeDrivers}{" "}
            driver{stats.activeDrivers === 1 ? "" : "s"} online • {completionLabel} completion
          </p>

          <AiOfficePanel
            orders={data.orders}
            drivers={data.drivers}
            conversations={inbox.data?.conversations ?? []}
            stats={stats}
            pendingProfileRequests={pendingProfileCount}
            aiRepliesEnabled={inbox.data?.aiRepliesEnabled ?? true}
            token={token}
            onGoTab={goTab}
          />

          <AdminCockpit orders={data.orders} drivers={data.drivers}
            onOpenOrders={() => goTab("orders")} onOpenDrivers={() => goTab("drivers")}
            onRefresh={() => overview.refetch()} refreshing={overview.isFetching} />

          <div className="mt-5 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">
            <AdminStatCard label="Orders today" value={String(stats.ordersToday)} sub="All statuses" />
            <AdminStatCard label="Drivers online" value={String(stats.activeDrivers)} sub={`of ${stats.totalDrivers} drivers`} />
            <AdminStatCard label="Revenue today" value={sgd(stats.revenueTodayCents)} sub="Fares booked today, cancelled excluded" />
            <AdminStatCard label="Pending orders" value={String(stats.pendingOrders)} sub="Waiting for a driver" />
            <AdminStatCard
              label="Completion rate"
              value={completionLabel}
              sub={`${stats.deliveredOrders} delivered · ${stats.cancelledOrders} cancelled`}
            />
            <AdminStatCard label="Platform revenue" value={sgd(stats.adminNetCents)} sub="10% + S$0.50 / completed order" />
            <AdminStatCard
              label="Driver payouts due"
              value={sgd(stats.payoutsPendingCents)}
              sub={`${stats.payoutRequestCount} request${stats.payoutRequestCount === 1 ? "" : "s"}`}
            />
          </div>

          <div className="mt-6 grid gap-4 xl:grid-cols-5">
            <section aria-label="Orders and revenue, last 7 days" className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 xl:col-span-3">
              <h3 className="font-display text-lg font-extrabold text-[var(--text)]">Orders &amp; revenue</h3>
              <p className="mt-1 text-sm text-[var(--dim)]">The last 7 days, from the real orders.</p>
              <div className="mt-4">
                <AdminWeekChart days={data.last7Days} />
              </div>
            </section>

            <section aria-label="Needs attention" className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 xl:col-span-2">
              <h3 className="font-display text-lg font-extrabold text-[var(--text)]">Needs attention</h3>
              {attentionItems.length === 0 ? (
                <p className="mt-2 text-sm text-[var(--dim)]">Nothing needs attention right now.</p>
              ) : (
                <ul className="mt-3 space-y-2">
                  {attentionItems.map((item) => (
                    <li key={item.key}>
                      <button
                        type="button"
                        onClick={() => goTab(item.target)}
                        aria-label={`${item.title} — open the ${ADMIN_NAV.find((n) => n.key === item.target)?.label ?? "section"}`}
                        className="flex w-full items-center gap-3 rounded-xl bg-[var(--surface-alt)] px-3 py-2.5 text-left"
                      >
                        <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-[var(--accent)]" />
                        <span className="min-w-0 flex-1">
                          <span className="block font-display text-sm font-extrabold text-[var(--text)]">{item.title}</span>
                          {item.detail && <span className="block truncate text-xs text-[var(--dim)]">{item.detail}</span>}
                        </span>
                        <span aria-hidden="true" className="shrink-0 font-display text-lg font-extrabold text-[var(--accent-dark)]">›</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          {/* Directly above the map section: opens the same
              full-screen map overlay as the section's Expand map
              button, so the admin does not have to scroll to find
              the map first. */}
          <div className="mt-6">
            <button
              type="button"
              onClick={() => setMapExpanded(true)}
              aria-haspopup="dialog"
              aria-expanded={mapExpanded}
              className="inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-[var(--accent)] px-5 py-3.5 font-display text-base font-extrabold text-white sm:w-auto"
            >
              <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" />
                <circle cx="12" cy="10" r="3" />
              </svg>
              Open live map
            </button>
            <p className="mt-1.5 text-sm text-[var(--dim)]">
              See every driver on duty on the full-screen map.
            </p>
          </div>

          <AdminDriverMapSection token={token} expanded={mapExpanded} onExpandedChange={setMapExpanded} />

          <h3 className="mt-6 font-display text-lg font-extrabold text-[var(--text)]">
            Bank Changes
            {pendingRequests.length > 0 ? ` · ${pendingRequests.length} pending` : ""}
          </h3>
          <p className="mt-1 text-sm text-[var(--dim)]">
            Drivers&rsquo; pending change requests — bank details and other locked profile
            details they ask the admin to change. Apply the change on the driver&rsquo;s
            card (Drivers tab), then approve here; approving first warns you if the record
            hasn&rsquo;t actually been changed yet. Reject closes a request without
            applying anything.
          </p>
          {pendingRequests.length === 0 ? (
            <p className="mt-2 text-sm text-[var(--dim)]">No bank change requests.</p>
          ) : (
            <ul className="mt-3 space-y-3">
              {pendingRequests.map((r) => (
                <AdminProfileRequestCard key={r.id} token={token} request={r} />
              ))}
            </ul>
          )}

          <h3 className="mt-6 font-display text-lg font-extrabold text-[var(--text)]">Live Orders</h3>
          {liveOrders.length === 0 ? (
            <p className="mt-2 text-sm text-[var(--dim)]">No orders yet — live orders appear here as customers book.</p>
          ) : (
            <ul className="mt-3 space-y-3">
              {liveOrders.map((o) => (
                <li key={o.id} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
                  <div className="flex items-center gap-2">
                    <AdminStatusPill status={o.status} />
                    <span className={`ml-auto rounded-full px-2.5 py-1 text-xs font-bold ${
                      o.status === "delivered"
                        ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300"
                        : o.status === "cancelled"
                          ? "bg-neutral-100 text-neutral-500 dark:bg-neutral-800 dark:text-neutral-300"
                          : "bg-[var(--surface-alt)] text-[var(--accent-dark)]"
                    }`}>
                      {STATUS_LABEL[o.status] ?? o.status}
                    </span>
                  </div>
                  <div className="mt-2.5 flex items-baseline justify-between gap-2">
                    <p className="font-display text-base font-extrabold text-[var(--text)]">{orderNo(o.id)}</p>
                    <div className="text-right">
                      <p className="font-display text-base font-extrabold text-[var(--accent-dark)]">{money(orderFareCents(o.status, (o.discountedFareCents ?? o.totalCents) + o.erpTotalCents))}</p>
                      {o.erpTotalCents > 0 && o.status !== "cancelled" && (
                        <p className="text-xs text-[var(--dim)]">incl. ERP {money(o.erpTotalCents)}</p>
                      )}
                    </div>
                  </div>
                  <p className="mt-1 text-sm text-[var(--dim)]">
                    {shortArea(o.pickupAddress)} → {shortArea(o.dropoffAddress)}
                  </p>
                  <p className="mt-0.5 text-xs text-[var(--dim)]">
                    {vehicleNameFor(o.vehicle)} · {o.driverName ? `Driver: ${o.driverName}` : "Waiting for a driver"} · {fmtAdminDate(o.createdAt)}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {data && tab === "orders" && (
        <AdminOrdersSection token={token} orders={data.orders} drivers={data.drivers} onRefresh={() => overview.refetch()} refreshing={overview.isFetching} />
      )}

      {data && tab === "drivers" && (
        <div>
          <h2 className="mt-5 font-display text-2xl font-extrabold text-[var(--text)]">Drivers</h2>
          <p className="mt-1 text-sm font-semibold text-[var(--text)]">
            Total {driverCounts.total} driver(s) · Pending {driverCounts.pending} · Approved {driverCounts.approved} · Rejected {driverCounts.rejected} · Suspended {driverCounts.suspended}
          </p>
          <p className="mt-0.5 text-sm text-[var(--dim)]">
            {stats?.activeDrivers ?? 0} on duty now. New drivers stay Pending and can&rsquo;t take jobs until approved.
          </p>
          <AccountsFilterBar
            searchLabel="Search drivers by name, phone or plate"
            searchPlaceholder="🔍 Search name, phone, plate"
            searchValue={driverSearch}
            onSearchChange={setDriverSearch}
            pills={[]}
            activePill={driverFilter}
            onPillChange={setDriverFilter}
          />
          <BulkDriverImport
            token={token}
            existingPhones={data.drivers.map((d) => d.phone)}
            onImported={() => void queryClient.invalidateQueries({ queryKey: ["admin-overview"] })}
          />
          <div className="mt-4 flex flex-wrap gap-2" role="group" aria-label="Filter drivers by status">
            {([
              ["all", `Total ${driverCounts.total}`],
              ["pending", `Pending ${driverCounts.pending}`],
              ["approved", `Approved ${driverCounts.approved}`],
              ["rejected", `Rejected ${driverCounts.rejected}`],
              ["suspended", `Suspended ${driverCounts.suspended}`],
            ] as [string, string][]).map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={driverFilter === key}
                onClick={() => setDriverFilter(key)}
                className={`rounded-full px-4 py-2 font-display text-sm font-extrabold ${driverFilter === key ? "bg-[var(--accent)] text-white" : "bg-neutral-800 text-white dark:bg-neutral-700"}`}
              >
                {label}
              </button>
            ))}
            <button type="button" onClick={() => goTab("payments")} className="rounded-full bg-neutral-800 px-4 py-2 font-display text-sm font-extrabold text-white dark:bg-neutral-700">
              🔴 Driver Wallets
            </button>
            <button type="button" onClick={() => goTab("settings")} className="rounded-full bg-neutral-800 px-4 py-2 font-display text-sm font-extrabold text-white dark:bg-neutral-700">
              Driver Settings
            </button>
          </div>
          {data.drivers.length === 0 ? (
            <p className="mt-3 text-sm text-[var(--dim)]">No drivers have signed up yet. Drivers register from the Driver side&rsquo;s sign-up page.</p>
          ) : visibleDrivers.length === 0 ? (
            <p className="mt-3 text-sm text-[var(--dim)]">No drivers match this filter or search.</p>
          ) : (
            <ul className="mt-4 space-y-3">
              {visibleDrivers.map((d) => (
                <AdminDriverCard
                  key={d.id}
                  token={token}
                  driver={d}
                  subagents={data.subagents}
                  profileHistory={data.profileHistory.filter((h) => h.driverId === d.id)}
                  suspensionHistory={data.suspensionHistory.filter((h) => h.driverId === d.id)}
                  onChanged={() => void queryClient.invalidateQueries({ queryKey: ["admin-overview"] })}
                />
              ))}
            </ul>
          )}
          <h3 className="mt-6 font-display text-lg font-extrabold text-[var(--text)]">
            Profile change requests
            {pendingRequests.length > 0 ? ` · ${pendingRequests.length} pending` : ""}
          </h3>
          <p className="mt-1 text-sm text-[var(--dim)]">
            Drivers can&rsquo;t edit their own profile after sign-up — they send these requests instead.
            Apply a change with View details on the driver&rsquo;s card above, then mark the request done.
          </p>
          {data.profileRequests.length === 0 ? (
            <p className="mt-2 text-sm text-[var(--dim)]">No profile change requests yet.</p>
          ) : (
            <ul className="mt-3 space-y-3">
              {data.profileRequests.map((r) => (
                <AdminProfileRequestCard key={r.id} token={token} request={r} />
              ))}
            </ul>
          )}
        </div>
      )}

      {data && tab === "subagents" && (
        <div>
          <h2 className="mt-5 font-display text-2xl font-extrabold text-[var(--text)]">Subagents</h2>
          <p className="mt-1 text-sm text-[var(--dim)]">
            {data.subagents.length} subagent{data.subagents.length === 1 ? "" : "s"}. Each subagent
            earns 5% of the fare on their drivers&rsquo; completed orders, out of the
            platform&rsquo;s 15% share. Tick what each subagent can see on their page below.
          </p>
          {data.subagents.length === 0 ? (
            <p className="mt-3 text-sm text-[var(--dim)]">
              No subagents yet — a subagent appears here once they sign up from the start
              screen&rsquo;s &ldquo;I&rsquo;m a subagent&rdquo; choice.
            </p>
          ) : (
            <ul className="mt-4 space-y-3">
              {data.subagents.map((s) => (
                <li key={s.id} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
                  <div className="flex items-baseline justify-between gap-2">
                    <p className="min-w-0 font-display text-base font-extrabold text-[var(--text)]">{s.name}</p>
                    <p className="shrink-0 font-display text-base font-extrabold text-[var(--accent-dark)]">{sgd(s.earningsCents)}</p>
                  </div>
                  <p className="mt-0.5 text-sm text-[var(--dim)]">
                    Username {s.username || "—"} · Code {s.code}
                  </p>
                  <p className="mt-0.5 text-sm text-[var(--dim)]">
                    {s.phone}{s.email ? ` · ${s.email}` : ""}
                  </p>
                  <p className="mt-1 text-xs text-[var(--dim)]">
                    {s.driverCount} driver{s.driverCount === 1 ? "" : "s"} under them · {s.completedOrders} completed order{s.completedOrders === 1 ? "" : "s"} · 5% earned {sgd(s.earningsCents)}
                  </p>
                  <SubagentPermissionsEditor token={token} subagentId={s.id} savedPermissions={s.permissions} />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {data && tab === "customers" && (
        <div>
          <h2 className="mt-5 font-display text-2xl font-extrabold text-[var(--text)]">Customers</h2>
          <p className="mt-1 text-sm text-[var(--dim)]">
            {data.customers.length} customer{data.customers.length === 1 ? "" : "s"} from real orders.
            Tap a customer to see all their orders, newest first — tap an order to see its item photos.
          </p>
          <AccountsFilterBar
            searchLabel="Search customers by name or phone"
            searchPlaceholder="Search name or phone"
            searchValue={customerSearch}
            onSearchChange={setCustomerSearch}
            pills={[
              { key: "all", label: "All" },
              { key: "customers", label: "Customers" },
            ]}
            activePill={customerFilter}
            onPillChange={setCustomerFilter}
          />
          {data.customers.length === 0 ? (
            <p className="mt-3 text-sm text-[var(--dim)]">No customers yet — customers appear here once they place an order.</p>
          ) : visibleCustomers.length === 0 ? (
            <p className="mt-3 text-sm text-[var(--dim)]">No customers match your search.</p>
          ) : (
            <ul className="mt-4 space-y-3">
              {visibleCustomers.map((c, i) => (
                <CustomerCard key={`${c.phone}-${c.name}-${i}`} customer={c} />
              ))}
            </ul>
          )}
        </div>
      )}

      {data && stats && tab === "payments" && (
        <div>
          <h2 className="mt-5 font-display text-2xl font-extrabold text-[var(--text)]">Earnings &amp; Payouts</h2>
          <p className="mt-1 text-sm text-[var(--dim)]">
            Earnings and driver payouts from completed orders. Per order the platform takes 15% of
            the fare + S$0.50; when the driver belongs to a subagent, 5% of the fare goes to the
            subagent out of that share, so the platform keeps 10% of the fare + the full S$0.50.
          </p>
          <div className="mt-4 grid grid-cols-2 gap-3">
            <AdminStatCard label="Platform take" value={sgd(stats.totalEarningsCents)} sub="15% + S$0.50 / completed order" />
            <AdminStatCard label="Subagent shares" value={sgd(stats.subagentSharesCents)} sub="5% of fare to subagents" />
            <AdminStatCard label="Admin keeps" value={sgd(stats.adminNetCents)} sub="10% + S$0.50 / completed order" />
            <AdminStatCard
              label="Payouts pending"
              value={sgd(stats.payoutsPendingCents)}
              sub={`${stats.payoutRequestCount} request${stats.payoutRequestCount === 1 ? "" : "s"}`}
            />
          </div>

          <h3 className="mt-6 font-display text-lg font-extrabold text-[var(--text)]">Withdrawal requests</h3>
          <p className="mt-1 text-sm text-[var(--dim)]">
            Drivers cashing out their wallet balance to their bank. Marking a request Paid keeps
            the amount deducted from the driver&rsquo;s wallet balance; rejecting it returns the
            amount to their balance. Prototype gateway — recorded in this app only, no real money
            moves.
          </p>
          {withdrawalError && (
            <p role="alert" className="mt-3 rounded-[var(--radius)] bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700 dark:bg-red-950 dark:text-red-300">
              {withdrawalError}
            </p>
          )}
          {data.withdrawals.length === 0 ? (
            <p className="mt-2 text-sm text-[var(--dim)]">No withdrawal requests yet — a driver&rsquo;s request appears here when they cash out from their Wallet.</p>
          ) : (
            <ul className="mt-3 space-y-3">
              {data.withdrawals.map((w) => (
                <li key={w.id} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
                  <div className="flex items-center gap-2">
                    <p className="min-w-0 flex-1 truncate font-display text-base font-extrabold text-[var(--text)]">{w.driverName}</p>
                    <WithdrawalStatusChip status={w.status} />
                  </div>
                  <p className="mt-0.5 text-sm text-[var(--dim)]">
                    {w.driverPlate ? `${w.driverPlate} · ` : ""}Requested {fmtAdminDate(w.createdAt)}
                  </p>
                  <p className="text-sm text-[var(--dim)]">
                    {w.bankName} · {w.bankAccountMasked}
                  </p>
                  <p className="mt-2 font-display text-2xl font-extrabold text-[var(--text)]">{sgd(w.amountCents)}</p>
                  {w.status === "pending" ? (
                    <div className="mt-3 flex gap-2">
                      <button
                        type="button"
                        disabled={decideWithdrawal.isPending}
                        onClick={() => decideWithdrawal.mutate({ id: w.id, decision: "paid" })}
                        className="flex-1 rounded-full bg-[var(--green)] py-2.5 font-display text-sm font-extrabold text-white disabled:opacity-60"
                      >
                        Approve · Mark paid
                      </button>
                      <button
                        type="button"
                        disabled={decideWithdrawal.isPending}
                        onClick={() => decideWithdrawal.mutate({ id: w.id, decision: "rejected" })}
                        className="flex-1 rounded-full border border-[var(--border)] bg-[var(--surface)] py-2.5 font-display text-sm font-extrabold text-[var(--text)] disabled:opacity-60"
                      >
                        Reject
                      </button>
                    </div>
                  ) : (
                    w.decidedAt && (
                      <p className="mt-1 text-xs text-[var(--dim)]">
                        {w.status === "paid" ? "Paid" : "Rejected"} {fmtAdminDate(w.decidedAt)}
                      </p>
                    )
                  )}
                </li>
              ))}
            </ul>
          )}

          <h3 className="mt-6 font-display text-lg font-extrabold text-[var(--text)]">Payout requests</h3>
          <p className="mt-1 text-sm text-[var(--dim)]">
            Each driver&rsquo;s payout from their completed jobs, less anything already paid
            out. Approving a payout records it as Paid — the driver sees it as paid out in
            their Wallet.
            {!hitpaySaved &&
              " HitPay isn't connected yet (Settings → HitPay connection), so no real money moves — payouts are recorded in this app only."}
            {hitpaySaved &&
              " HitPay is connected: when the driver has bank details on file, approving also sends the money to their bank account through HitPay (from your HitPay balance), and the transfer reference shows on the card. If HitPay refuses a transfer, the payout is not recorded as paid and stays pending."}
          </p>
          {data.payouts.length === 0 ? (
            <p className="mt-2 text-sm text-[var(--dim)]">No payouts pending — a driver&rsquo;s payout appears here once they complete a delivery.</p>
          ) : (
            <ul className="mt-3 space-y-3">
              {data.payouts.map((p) => (
                <li key={p.driverId != null ? `driver-${p.driverId}` : `${p.driverName}-${p.driverPlate}`} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
                  <div className="flex items-center gap-2">
                    <p className="min-w-0 flex-1 truncate font-display text-base font-extrabold text-[var(--text)]">{p.driverName}</p>
                    <WithdrawalStatusChip status={p.status} />
                  </div>
                  <p className="mt-0.5 text-sm text-[var(--dim)]">
                    {p.jobs} completed job{p.jobs === 1 ? "" : "s"}
                    {p.driverVehicle ? ` · ${vehicleNameFor(p.driverVehicle)}` : ""}
                    {p.driverPlate ? ` · ${p.driverPlate}` : ""}
                  </p>
                  {p.bankName && p.bankAccountMasked ? (
                    <p className="text-sm text-[var(--dim)]">
                      {p.bankName} · {p.bankAccountMasked}
                    </p>
                  ) : p.status === "pending" ? (
                    <p role="alert" className="mt-1.5 rounded-[var(--radius)] bg-amber-50 px-3 py-2.5 text-sm font-medium text-amber-800 dark:bg-amber-950 dark:text-amber-200">
                      No bank details on file — there is no bank account to send this payout
                      to. The driver needs to save their bank details first (Driver side →
                      Wallet → Bank details) before a payout can reach their bank account.
                    </p>
                  ) : (
                    <p className="text-sm text-[var(--dim)]">Bank details not on file</p>
                  )}
                  <p className="mt-2 font-display text-2xl font-extrabold text-[var(--text)]">
                    {sgd(p.status === "paid" ? p.earnedCents : p.amountCents)}
                  </p>
                  {p.status === "paid" ? (
                    <p className="mt-1 text-sm font-medium text-[var(--green)]">
                      Paid{p.paidAt ? ` ${fmtAdminDate(p.paidAt)}` : ""}
                    </p>
                  ) : (
                    p.paidCents > 0 && (
                      <p className="mt-1 text-sm text-[var(--dim)]">
                        {sgd(p.paidCents)} already paid out · {sgd(p.amountCents)} still to pay
                      </p>
                    )
                  )}
                  {p.hitpayTransferRef && (
                    <p className="mt-1 text-sm text-[var(--dim)]">
                      Latest payout sent via HitPay · Ref {p.hitpayTransferRef} ·{" "}
                      {p.hitpayTransferStatus ?? "sent"}
                    </p>
                  )}
                  {p.status === "pending" &&
                    (p.driverId != null ? (
                      <AdminPayoutActions token={token} payout={p} hitpaySaved={hitpaySaved} />
                    ) : (
                      <p className="mt-3 border-t border-[var(--border)] pt-3 text-sm text-[var(--dim)]">
                        These jobs aren&rsquo;t linked to a driver account yet, so there&rsquo;s
                        no bank account to pay this payout to.
                      </p>
                    ))}
                </li>
              ))}
            </ul>
          )}

          <h3 className="mt-6 font-display text-lg font-extrabold text-[var(--text)]">Subagent shares</h3>
          {data.subagents.length === 0 ? (
            <p className="mt-2 text-sm text-[var(--dim)]">
              No subagents yet — a subagent&rsquo;s 5% share appears here once their drivers complete orders.
            </p>
          ) : (
            <ul className="mt-3 space-y-3">
              {data.subagents.map((s) => (
                <li key={s.id} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
                  <div className="flex items-center gap-2">
                    <p className="min-w-0 flex-1 truncate font-display text-base font-extrabold text-[var(--text)]">{s.name}</p>
                    <span className="shrink-0 rounded-full bg-[var(--surface-alt)] px-2.5 py-1 text-xs font-bold text-[var(--accent-dark)]">{s.code}</span>
                  </div>
                  <p className="mt-0.5 text-sm text-[var(--dim)]">
                    {s.driverCount} driver{s.driverCount === 1 ? "" : "s"} · {s.completedOrders} completed order{s.completedOrders === 1 ? "" : "s"}
                  </p>
                  <p className="mt-2 font-display text-2xl font-extrabold text-[var(--text)]">{sgd(s.earningsCents)}</p>
                  <p className="text-xs text-[var(--dim)]">5% of their drivers&rsquo; fares</p>
                </li>
              ))}
            </ul>
          )}

          <h3 className="mt-6 font-display text-lg font-extrabold text-[var(--text)]">Earnings by order</h3>
          {data.earnings.length === 0 ? (
            <p className="mt-2 text-sm text-[var(--dim)]">No completed orders yet — earnings appear here once a delivery is completed.</p>
          ) : (
            <ul className="mt-3 space-y-3">
              {data.earnings.map((e) => (
                <li key={e.orderId} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
                  <div className="flex items-baseline justify-between gap-2">
                    <p className="font-display text-base font-extrabold text-[var(--text)]">{orderNo(e.orderId)}</p>
                    <p className="text-xs text-[var(--dim)]">{e.deliveredAt ? fmtAdminDate(e.deliveredAt) : ""}</p>
                  </div>
                  <p className="mt-0.5 text-sm text-[var(--dim)]">Driver: {e.driverName || "—"}</p>
                  <p className="mt-1.5 text-sm text-[var(--text)]">
                    Fare {money(e.totalCents)}{e.discountCents > 0 ? ` · ${e.promoCode || "SG15"} -${money(e.discountCents)} (admin pays)` : ""} · Platform fee {money(e.feeCents)} · Driver payout{" "}
                    <span className="font-semibold">{money(e.payoutCents)}</span>
                  </p>
                  <p className="mt-0.5 text-sm text-[var(--text)]">
                    {e.subagentShareCents > 0 ? (
                      <>
                        Subagent {e.subagentName} (5%):{" "}
                        <span className="font-semibold">{money(e.subagentShareCents)}</span> · Admin
                        keeps <span className="font-semibold">{money(e.adminShareCents)}</span>
                      </>
                    ) : (
                      <>
                        No subagent · Admin keeps{" "}
                        <span className="font-semibold">{money(e.adminShareCents)}</span>
                      </>
                    )}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {tab === "inbox" && (
        <AdminInboxSection
          token={token}
          onBusyChange={setInboxChatBusy}
          onShowProfileRequests={() => {
            if (!adminChatLocked) setTab("drivers");
          }}
        />
      )}

      {tab === "feedback" && (
        <FeedbackSection
          note="Everything customers and drivers sent from the feedback buttons in their apps — newest first. Read-only: to reply, use the Message Admin chat in the Inbox."
          isPending={feedback.isPending}
          isError={feedback.isError}
          errorMessage={
            feedback.error instanceof Error ? feedback.error.message : "The feedback could not be loaded."
          }
          onRetry={() => void feedback.refetch()}
          customerFeedback={feedback.data?.customerFeedback ?? []}
          driverFeedback={feedback.data?.driverFeedback ?? []}
        />
      )}

      {tab === "vehicles" && <AdminVehiclesPricing />}

      {tab === "missions" && <AdminMissionsPromos token={token} />}

      {tab === "settings" && (
        <AdminSupabaseSettings token={token} username={username} onUsernameChange={onUsernameChange} />
      )}

        </div>
      </div>
    </div>
  );
}
