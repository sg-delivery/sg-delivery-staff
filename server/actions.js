// SG Delivery Staff — server actions, ported from the Staff space
// (~/workspace/ts-spaces/sg-delivery-staff/server/src/actions.ts).
// Transpiled from TypeScript with esbuild; the space SDK's defineAction
// and zod are provided by ./shim, the drizzle local store by ./localstore,
// and the AI inference call by ./inference. No business logic changed:
// fares, splits, HitPay handling, login rules and session tokens are
// exactly as in the live Staff app.
"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);
var actions_exports = {};
__export(actions_exports, {
  ADDONS: () => ADDONS,
  Actions: () => Actions,
  SPEED_TIERS: () => SPEED_TIERS,
  STOP_FEE_CENTS: () => STOP_FEE_CENTS,
  VEHICLES: () => VEHICLES,
  autoCancelAdapter: () => autoCancelAdapter
});
module.exports = __toCommonJS(actions_exports);
var import_space_sdk = require("./shim");
var import_supabase = require("./supabase");
var import_inference = require("./inference");
var localstore = require("./localstore");
var autoCancel = require("./auto-cancel");
var cpf = require("./cpf");
var driverImport = require("./driver-import");
var driverEdit = require("./driver-edit");
var holding = require("./holding-reply");
var fareContext = require("./fare-context");
const VEHICLES = {
  ebike: { baseCents: 800, perKmCents: 40 },
  motorcycle: { baseCents: 800, perKmCents: 55 },
  car: { baseCents: 1300, perKmCents: 85 },
  mpv: { baseCents: 1800, perKmCents: 100 },
  van17: { baseCents: 2800, perKmCents: 120 },
  van24: { baseCents: 3800, perKmCents: 150 },
  lorry10: { baseCents: 4500, perKmCents: 170 },
  lorry14: { baseCents: 6500, perKmCents: 210 },
  lorry24: { baseCents: 9500, perKmCents: 260 },
  // Towing is a recovery service: a call-out fee plus a per-km tow rate.
  bike_towing: { baseCents: 5e3, perKmCents: 120 },
  car_towing: { baseCents: 8e3, perKmCents: 180 }
};
const ADDONS = {
  helper: 2500,
  door_to_door: 1200,
  trolley: 800,
  wrapping: 1e3
};
const SPEED_TIERS = {
  regular: { multiplier: 1 },
  priority: { multiplier: 1.4 },
  pooling: { multiplier: 0.775 }
};
const STOP_FEE_CENTS = 600;
const CENTRAL_SG = { lat: 1.3521, lng: 103.8198 };
const pointSchema = import_space_sdk.z.object({
  address: import_space_sdk.z.string().trim().min(1).max(300),
  lat: import_space_sdk.z.number().min(-90).max(90).nullable(),
  lng: import_space_sdk.z.number().min(-180).max(180).nullable(),
  // Level & unit number at this address (e.g. "#05-12"); optional.
  unit: import_space_sdk.z.string().trim().max(60).default("")
});
function haversineKm(a, b) {
  const R = 6371;
  const dLat = (b.lat - a.lat) * Math.PI / 180;
  const dLng = (b.lng - a.lng) * Math.PI / 180;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}
function quote(points, vehicle, addons, speed = "regular", promoCode = "") {
  let estimated = false;
  const resolved = points.map((p) => {
    if (p.lat == null || p.lng == null) {
      estimated = true;
      return { ...CENTRAL_SG };
    }
    return { lat: p.lat, lng: p.lng };
  });
  let distanceKm = 0;
  for (let i = 0; i + 1 < resolved.length; i++) {
    const a = resolved[i];
    const b = resolved[i + 1];
    if (a && b) distanceKm += haversineKm(a, b);
  }
  distanceKm = Math.round(distanceKm * 1.3 * 10) / 10;
  const v = VEHICLES[vehicle] ?? VEHICLES.car;
  const baseFeeCents = v.baseCents;
  const distanceFeeCents = Math.round(distanceKm * v.perKmCents);
  const stopsFeeCents = Math.max(0, points.length - 2) * STOP_FEE_CENTS;
  const addonsFeeCents = addons.reduce((sum, k) => sum + (ADDONS[k] ?? 0), 0);
  const subtotalCents = baseFeeCents + distanceFeeCents + stopsFeeCents + addonsFeeCents;
  const multiplier = (SPEED_TIERS[speed] ?? SPEED_TIERS.regular).multiplier;
  const speedFeeCents = Math.round(subtotalCents * (multiplier - 1) / 10) * 10;
  const fareCents = subtotalCents + speedFeeCents;
  const promo = promoInfo(promoCode);
  const discountCents = promo.valid ? Math.round(fareCents * 0.15) : 0;
  const discountedFareCents = fareCents - discountCents;
  const cardFeeCents = Math.round(discountedFareCents * 0.028) + 50;
  return {
    distanceKm,
    estimated,
    baseFeeCents,
    distanceFeeCents,
    stopsFeeCents,
    addonsFeeCents,
    speedFeeCents,
    fareCents,
    discountCents,
    discountedFareCents,
    promoCode: promo.valid ? promo.code : "",
    promoMessage: promo.message,
    cardFeeCents,
    totalCents: discountedFareCents,
    totalCardCents: discountedFareCents + cardFeeCents
  };
}
const enc = encodeURIComponent;
async function orderNumberMap(sb) {
  const rows = await sb.select(
    "delivery_orders",
    "select=id,created_at&order=created_at.asc,id.asc&limit=10000"
  );
  const map = /* @__PURE__ */ new Map();
  rows.forEach((r, i) => map.set(r.id, i + 1));
  return map;
}
async function resolveOrderUuid(sb, numericId) {
  const numbers = await orderNumberMap(sb);
  for (const [uuid, n] of numbers) {
    if (n === numericId) return { uuid, numbers };
  }
  throw new Error("Order not found.");
}

function autoCancelAdapter(sb) {
  return {
    listSearching: () => sb.select(
      "delivery_orders",
      "select=id,status,created_at,scheduled_at,pickup_at,pickup_window_start,pickup_window_end,driver_phone,driver_name,accepted_at,payment_method,payment_status&status=eq.searching&order=created_at.asc&limit=1000"
    ),
    cancelIfSearching: (row, patch) => sb.update(
      "delivery_orders",
      `id=eq.${enc(row.id)}&status=eq.searching`,
      patch
    )
  };
}
async function sweepAutoCancel(sb) {
  await autoCancel.sweepExpiredOrdersSafely(autoCancelAdapter(sb));
}
async function fetchOrderByUuid(sb, uuid) {
  const rows = await sb.select("delivery_orders", `id=eq.${enc(uuid)}&limit=1`);
  const row = rows[0];
  if (!row) throw new Error("Order not found.");
  return row;
}
async function fetchLocationMap(sb) {
  const rows = await sb.select(
    "delivery_driver_locations",
    "select=order_id,driver_id,lat,lng,updated_at&limit=10000"
  );
  return new Map(rows.map((r) => [r.order_id, r]));
}
const DUTY_UUID_PREFIX = "00000000-0000-0000-0000-";
function dutyDriverUuid(driverId) {
  return `${DUTY_UUID_PREFIX}${String(driverId).padStart(12, "0")}`;
}
function dutyDriverIdFromUuid(uuid) {
  if (!uuid || !uuid.startsWith(DUTY_UUID_PREFIX)) return null;
  const tail = uuid.slice(DUTY_UUID_PREFIX.length);
  if (!/^\d{12}$/.test(tail)) return null;
  const id = Number.parseInt(tail, 10);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}
async function fetchDutyLocationMap(sb) {
  const rows = await sb.select(
    "delivery_driver_locations",
    "select=order_id,driver_id,lat,lng,updated_at&driver_id=not.is.null&limit=10000"
  );
  const map = /* @__PURE__ */ new Map();
  for (const row of rows) {
    const driverId = dutyDriverIdFromUuid(row.driver_id);
    if (driverId != null) map.set(driverId, row);
  }
  return map;
}
function splitUnit(unit) {
  const clean = unit.trim().replace(/^#+/, "").trim();
  if (!clean) return { level: "", unitNo: "" };
  const dash = clean.indexOf("-");
  if (dash > 0) {
    return { level: clean.slice(0, dash).trim(), unitNo: clean.slice(dash + 1).trim() };
  }
  return { level: "", unitNo: clean };
}
function joinUnit(level, unitNo) {
  const l = (level ?? "").trim();
  const u = (unitNo ?? "").trim();
  if (l && u) return `#${l}-${u}`;
  if (u) return `#${u}`;
  if (l) return `#${l}`;
  return "";
}
function parseStops(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (s) => typeof s === "object" && s !== null && typeof s.address === "string"
  ).map((s) => ({
    address: s.address,
    lat: typeof s.lat === "number" ? s.lat : null,
    lng: typeof s.lng === "number" ? s.lng : null,
    unit: typeof s.unit === "string" ? s.unit : ""
  }));
}
function orderTotalCents(row) {
  if (typeof row.fare_cents === "number") return row.fare_cents;
  if (typeof row.price === "number") return Math.round(row.price * 100);
  return 0;
}
// Voucher marker in existing vehicle_type text:
// promo15:<CODE>:<discountCents> (legacy promo15:<discountCents>).
// fare_cents stays FULL fare (split base); price is discounted collect.
// Company pays discount; driver/subagent split on full fare.
// NEWYEAR15 28 Dec 2026-1 Jan 2027; SG15 1-31 Jan 2027 (SGT, end exclusive).
const PROMOS = {
  NEWYEAR15: { start: Date.UTC(2026, 11, 27, 16, 0, 0), end: Date.UTC(2027, 0, 1, 16, 0, 0), startLabel: "Mon 28 Dec 2026", endLabel: "1 Jan 2027" },
  SG15: { start: Date.UTC(2026, 11, 31, 16, 0, 0), end: Date.UTC(2027, 0, 31, 16, 0, 0), startLabel: "1 Jan 2027", endLabel: "31 Jan 2027" }
};
function promoDiscountCents(row) {
  const m = /^promo15:(?:[A-Z0-9]+:)?(\d+)$/.exec(String(row?.vehicle_type ?? ""));
  return m ? Number(m[1]) : 0;
}
function promoCodeOf(row) {
  const m = /^promo15:([A-Z0-9]+):\d+$/.exec(String(row?.vehicle_type ?? ""));
  if (m) return m[1];
  return promoDiscountCents(row) > 0 ? "NEWYEAR15" : "";
}
function promoInfo(code, now = new Date()) {
  const c = String(code ?? "").trim().toUpperCase();
  const t = now.getTime();
  const promo = PROMOS[c];
  const requested = Boolean(c);
  const valid = Boolean(requested && promo && t >= promo.start && t < promo.end);
  let message = "";
  if (requested && !valid) {
    if (!promo) message = "Promotion code not valid. No discount applied.";
    else if (t < promo.start) message = `${c} starts ${promo.startLabel}. No discount applied.`;
    else message = `${c} expired after ${promo.endLabel}. No discount applied.`;
  }
  return { code: c, requested, valid, message };
}
function fareBreakdown(row, stopsCount) {
  const vehicleKey = row.vehicle ?? "car";
  const v = VEHICLES[vehicleKey] ?? VEHICLES.car;
  const baseFeeCents = v.baseCents;
  const distanceKm = row.distance_km ?? 0;
  const distanceFeeCents = Math.round(distanceKm * v.perKmCents);
  const stopsFeeCents = stopsCount * STOP_FEE_CENTS;
  const totalCents = orderTotalCents(row);
  const speed = row.delivery_speed ?? "regular";
  const multiplier = (SPEED_TIERS[speed] ?? SPEED_TIERS.regular).multiplier;
  let subtotalCents = totalCents;
  let speedFeeCents = 0;
  if (multiplier !== 1) {
    const approx = Math.round(totalCents / multiplier);
    let found = false;
    for (let s = Math.max(0, approx - 40); s <= approx + 40 && !found; s++) {
      const fee = Math.round(s * (multiplier - 1) / 10) * 10;
      if (s + fee === totalCents) {
        subtotalCents = s;
        speedFeeCents = fee;
        found = true;
      }
    }
    if (!found) {
      subtotalCents = approx;
      speedFeeCents = totalCents - approx;
    }
  }
  const addonsFeeCents = Math.max(
    0,
    subtotalCents - baseFeeCents - distanceFeeCents - stopsFeeCents
  );
  return { baseFeeCents, distanceFeeCents, stopsFeeCents, addonsFeeCents, speedFeeCents, totalCents };
}
// One ERP gantry crossing recorded on an order. ERP is a pass-through
// charge on top of the fare: the customer pays it, the driver keeps
// 100% of it, and it is never part of the fare split (driver 85% /
// subagent 5% / admin 10% applies to the fare only).
const erpChargeSchema = import_space_sdk.z.object({
  gantryId: import_space_sdk.z.string(),
  gantryName: import_space_sdk.z.string(),
  rateGroup: import_space_sdk.z.string(),
  crossedAt: import_space_sdk.z.string(),
  amountCents: import_space_sdk.z.number(),
  source: import_space_sdk.z.string()
});
// The stored erp_charges jsonb list, read tolerantly: anything that is
// not a list of charge-shaped objects reads as no charges, so an order
// recorded before the ERP columns existed (or with a partial row)
// never breaks the order views.
function parseErpCharges(raw) {
  if (!Array.isArray(raw)) return [];
  const charges = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) continue;
    const r = entry;
    charges.push({
      gantryId: typeof r.gantry_id === "string" ? r.gantry_id : "",
      gantryName: typeof r.gantry_name === "string" ? r.gantry_name : "",
      rateGroup: typeof r.rate_group === "string" ? r.rate_group : "",
      crossedAt: typeof r.crossed_at === "string" ? r.crossed_at : "",
      amountCents: typeof r.amount_cents === "number" ? Math.round(r.amount_cents) : 0,
      source: typeof r.source === "string" ? r.source : ""
    });
  }
  return charges;
}
const orderSchema = import_space_sdk.z.object({
  id: import_space_sdk.z.number(),
  pickupAddress: import_space_sdk.z.string(),
  pickupLat: import_space_sdk.z.number().nullable(),
  pickupLng: import_space_sdk.z.number().nullable(),
  pickupUnit: import_space_sdk.z.string(),
  dropoffAddress: import_space_sdk.z.string(),
  dropoffLat: import_space_sdk.z.number().nullable(),
  dropoffLng: import_space_sdk.z.number().nullable(),
  dropoffUnit: import_space_sdk.z.string(),
  stops: import_space_sdk.z.array(pointSchema),
  vehicle: import_space_sdk.z.string(),
  addons: import_space_sdk.z.array(import_space_sdk.z.string()),
  distanceKm: import_space_sdk.z.number(),
  distanceEstimated: import_space_sdk.z.boolean(),
  baseFeeCents: import_space_sdk.z.number(),
  distanceFeeCents: import_space_sdk.z.number(),
  stopsFeeCents: import_space_sdk.z.number(),
  addonsFeeCents: import_space_sdk.z.number(),
  speed: import_space_sdk.z.string(),
  speedFeeCents: import_space_sdk.z.number(),
  totalCents: import_space_sdk.z.number(),
  discountCents: import_space_sdk.z.number(),
  discountedFareCents: import_space_sdk.z.number(),
  collectCents: import_space_sdk.z.number(),
  promoCode: import_space_sdk.z.string(),
  // ERP pass-through: the gantry crossings recorded after pickup and
  // their total in cents, on top of totalCents (the fare). Both read
  // as empty / 0 until the ERP columns exist and a crossing is
  // recorded.
  erpCharges: import_space_sdk.z.array(erpChargeSchema),
  erpTotalCents: import_space_sdk.z.number(),
  itemType: import_space_sdk.z.string(),
  itemWeight: import_space_sdk.z.string(),
  itemLengthCm: import_space_sdk.z.number().nullable(),
  itemWidthCm: import_space_sdk.z.number().nullable(),
  itemHeightCm: import_space_sdk.z.number().nullable(),
  itemWeightKg: import_space_sdk.z.number().nullable(),
  pickupWindowStart: import_space_sdk.z.string().nullable(),
  pickupWindowEnd: import_space_sdk.z.string().nullable(),
  deliveryWindowStart: import_space_sdk.z.string().nullable(),
  deliveryWindowEnd: import_space_sdk.z.string().nullable(),
  notes: import_space_sdk.z.string(),
  senderName: import_space_sdk.z.string(),
  senderPhone: import_space_sdk.z.string(),
  recipientName: import_space_sdk.z.string(),
  recipientPhone: import_space_sdk.z.string(),
  paymentMethod: import_space_sdk.z.string(),
  // Card payments (HitPay gateway): brand + last 4 digits only, plus the
  // gateway name and the payment reference recorded for the order. All
  // null for Cash / Wallet orders.
  cardBrand: import_space_sdk.z.string().nullable(),
  cardLast4: import_space_sdk.z.string().nullable(),
  paymentGateway: import_space_sdk.z.string().nullable(),
  paymentRef: import_space_sdk.z.string().nullable(),
  paymentStatus: import_space_sdk.z.string().nullable(),
  refundNeeded: import_space_sdk.z.boolean(),
  scheduleType: import_space_sdk.z.string(),
  scheduledAt: import_space_sdk.z.string().nullable(),
  status: import_space_sdk.z.string(),
  driverName: import_space_sdk.z.string().nullable(),
  driverVehicle: import_space_sdk.z.string().nullable(),
  driverPlate: import_space_sdk.z.string().nullable(),
  driverLat: import_space_sdk.z.number().nullable(),
  driverLng: import_space_sdk.z.number().nullable(),
  driverLocationAt: import_space_sdk.z.string().nullable(),
  pickupPhotoUrl: import_space_sdk.z.string().nullable(),
  deliveryPhotoUrl: import_space_sdk.z.string().nullable(),
  cancelledBy: import_space_sdk.z.string().nullable(),
  cancelReason: import_space_sdk.z.string().nullable(),
  acceptedAt: import_space_sdk.z.string().nullable(),
  arrivedAt: import_space_sdk.z.string().nullable(),
  pickedUpAt: import_space_sdk.z.string().nullable(),
  deliveredAt: import_space_sdk.z.string().nullable(),
  createdAt: import_space_sdk.z.string()
});
async function toOrder(sb, row, numericId, location) {
  const [pickupPhotoUrl, deliveryPhotoUrl] = await Promise.all([
    sb.signedPhotoUrl(row.pickup_photo_path),
    sb.signedPhotoUrl(row.delivery_photo_path || row.dropoff_photo_path)
  ]);
  const stops = parseStops(row.stops);
  const fees = fareBreakdown(row, stops.length);
  const erpCharges = parseErpCharges(row.erp_charges);
  // The stored total wins when present; otherwise the total is the sum
  // of the listed crossings, so the two can never disagree on screen.
  const erpTotalCents =
    typeof row.erp_total_cents === "number"
      ? row.erp_total_cents
      : erpCharges.reduce((sum, c) => sum + c.amountCents, 0);
  const scheduledAt = row.scheduled_at ?? row.pickup_at ?? null;
  const payment = (row.payment_method ?? "cash").toLowerCase();
  return {
    id: numericId,
    pickupAddress: row.pickup_address,
    pickupLat: row.pickup_lat,
    pickupLng: row.pickup_lng,
    pickupUnit: joinUnit(row.pickup_level, row.pickup_unit),
    dropoffAddress: row.dropoff_address,
    dropoffLat: row.dropoff_lat,
    dropoffLng: row.dropoff_lng,
    dropoffUnit: joinUnit(row.dropoff_level, row.dropoff_unit),
    stops,
    vehicle: row.vehicle ?? "car",
    // The chosen add-ons have no column in Supabase (see fareBreakdown);
    // their fee is still part of the stored total.
    addons: [],
    distanceKm: row.distance_km ?? 0,
    distanceEstimated: row.pickup_lat == null || row.dropoff_lat == null,
    baseFeeCents: fees.baseFeeCents,
    distanceFeeCents: fees.distanceFeeCents,
    stopsFeeCents: fees.stopsFeeCents,
    addonsFeeCents: fees.addonsFeeCents,
    speed: row.delivery_speed ?? "regular",
    speedFeeCents: fees.speedFeeCents,
    totalCents: fees.totalCents,
    discountCents: promoDiscountCents(row),
    discountedFareCents: fees.totalCents - promoDiscountCents(row),
    collectCents: payment === "card" ? 0 : fees.totalCents - promoDiscountCents(row),
    promoCode: promoCodeOf(row),
    erpCharges,
    erpTotalCents,
    itemType: row.item_description ?? "Parcel",
    itemWeight: row.item_weight_kg != null ? `${row.item_weight_kg} kg` : "",
    itemLengthCm: row.item_length_cm != null ? Number(row.item_length_cm) : null,
    itemWidthCm: row.item_width_cm != null ? Number(row.item_width_cm) : null,
    itemHeightCm: row.item_height_cm != null ? Number(row.item_height_cm) : null,
    itemWeightKg: row.item_weight_kg != null ? Number(row.item_weight_kg) : null,
    pickupWindowStart: row.pickup_window_start ?? null,
    pickupWindowEnd: row.pickup_window_end ?? null,
    deliveryWindowStart: row.delivery_window_start ?? null,
    deliveryWindowEnd: row.delivery_window_end ?? null,
    notes: "",
    senderName: row.sender_name ?? "",
    senderPhone: row.sender_phone ?? "",
    recipientName: row.recipient_name ?? "",
    recipientPhone: row.recipient_phone ?? "",
    paymentMethod: payment === "card" ? "Card" : payment === "wallet" ? "Wallet" : "Cash",
    cardBrand: row.card_brand,
    cardLast4: row.card_last4,
    paymentGateway: row.payment_gateway,
    paymentRef: row.payment_reference,
    paymentStatus: row.payment_status ?? null,
    refundNeeded: row.payment_status === "refund_needed",
    scheduleType: scheduledAt ? "later" : "now",
    scheduledAt,
    status: row.status,
    driverName: row.driver_name,
    driverVehicle: row.driver_vehicle,
    driverPlate: row.driver_plate,
    driverLat: location?.lat ?? null,
    driverLng: location?.lng ?? null,
    driverLocationAt: location?.updated_at ?? null,
    pickupPhotoUrl,
    deliveryPhotoUrl,
    cancelledBy: row.cancelled_by,
    cancelReason: row.cancel_reason,
    acceptedAt: row.accepted_at,
    // Supabase has no arrived-at column; the arrival step itself is
    // recorded by the status change to at_pickup.
    arrivedAt: null,
    pickedUpAt: row.picked_up_at,
    deliveredAt: row.delivered_at,
    createdAt: row.created_at
  };
}
const quoteRequest = import_space_sdk.z.object({
  pickup: pointSchema,
  stops: import_space_sdk.z.array(pointSchema).max(3),
  dropoff: pointSchema,
  vehicle: import_space_sdk.z.string().min(1).max(20),
  addons: import_space_sdk.z.array(import_space_sdk.z.string().max(30)).max(6),
  speed: import_space_sdk.z.enum(["regular", "priority", "pooling"]).default("regular"),
  promoCode: import_space_sdk.z.string().trim().max(30).default("")
});
const quoteResponse = import_space_sdk.z.object({
  distanceKm: import_space_sdk.z.number(),
  estimated: import_space_sdk.z.boolean(),
  baseFeeCents: import_space_sdk.z.number(),
  distanceFeeCents: import_space_sdk.z.number(),
  stopsFeeCents: import_space_sdk.z.number(),
  addonsFeeCents: import_space_sdk.z.number(),
  speedFeeCents: import_space_sdk.z.number(),
  fareCents: import_space_sdk.z.number(),
  discountCents: import_space_sdk.z.number(),
  discountedFareCents: import_space_sdk.z.number(),
  promoCode: import_space_sdk.z.string(),
  promoMessage: import_space_sdk.z.string(),
  cardFeeCents: import_space_sdk.z.number(),
  totalCents: import_space_sdk.z.number(),
  totalCardCents: import_space_sdk.z.number()
});
const VEHICLE_KEYS = Object.keys(VEHICLES);
const VEHICLE_NAME_TO_KEY = {
  "E-bike": "ebike",
  Courier: "motorcycle",
  Car: "car",
  MPV: "mpv",
  "Van 1.7m": "van17",
  "Van 2.4m": "van24",
  "Lorry 10ft": "lorry10",
  "Lorry 14ft": "lorry14",
  "Lorry 24ft": "lorry24",
  "Bike Towing": "bike_towing",
  "Car Towing": "car_towing"
};
function ownVehicleKey(vehicle) {
  if (VEHICLE_KEYS.includes(vehicle)) return vehicle;
  return VEHICLE_NAME_TO_KEY[vehicle] ?? null;
}
function parseVehicleKeyList(raw) {
  if (raw == null) return null;
  let list = raw;
  if (typeof raw === "string") {
    try {
      list = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(list)) return null;
  return VEHICLE_KEYS.filter((k) => list.includes(k));
}
function driverUnlockedTypes(row) {
  const stored = parseVehicleKeyList(row.job_types_unlocked);
  if (stored) return stored;
  const own = ownVehicleKey(row.mode_of_transport ?? "");
  return own ? [own] : [];
}
function driverEnabledTypes(row) {
  const unlocked = driverUnlockedTypes(row);
  const stored = parseVehicleKeyList(row.job_types_enabled);
  const base = stored ?? unlocked;
  return base.filter((k) => unlocked.includes(k));
}
async function saveDriverUnlockedTypes(sb, row, unlocked) {
  const clean = VEHICLE_KEYS.filter((k) => unlocked.includes(k));
  const storedEnabled = parseVehicleKeyList(row.job_types_enabled);
  const enabledTypes = storedEnabled ? storedEnabled.filter((k) => clean.includes(k)) : clean;
  const patch = { job_types_unlocked: clean };
  if (storedEnabled) {
    patch.job_types_enabled = enabledTypes;
  }
  await sb.update("delivery_drivers", `id=eq.${row.id}`, patch);
  return { unlockedTypes: clean, enabledTypes };
}
const jobTypeUnlocksResponse = import_space_sdk.z.object({
  ok: import_space_sdk.z.literal(true),
  // The driver's unlocked types after the save, and the types still ON
  // for them (a freshly locked type is OFF).
  unlockedTypes: import_space_sdk.z.array(import_space_sdk.z.string()),
  enabledTypes: import_space_sdk.z.array(import_space_sdk.z.string())
});
const driverJobTypesResponse = import_space_sdk.z.object({
  driverId: import_space_sdk.z.number(),
  jobTypesUnlocked: import_space_sdk.z.array(import_space_sdk.z.string()),
  jobTypesEnabled: import_space_sdk.z.array(import_space_sdk.z.string()),
  referralCode: import_space_sdk.z.string()
});
const driverRefreshResponse = import_space_sdk.z.object({
  driver: import_space_sdk.z.object({
    id: import_space_sdk.z.number(),
    name: import_space_sdk.z.string().nullable(),
    surname: import_space_sdk.z.string().nullable(),
    gender: import_space_sdk.z.string().nullable(),
    dateOfBirth: import_space_sdk.z.string().nullable(),
    email: import_space_sdk.z.string().nullable(),
    phone: import_space_sdk.z.string().nullable(),
    homeAddress: import_space_sdk.z.string().nullable(),
    postalCode: import_space_sdk.z.string().nullable(),
    referredBy: import_space_sdk.z.string().nullable(),
    vehicle: import_space_sdk.z.string().nullable(),
    plate: import_space_sdk.z.string().nullable(),
    licenceClasses: import_space_sdk.z.string().nullable(),
    jobType: import_space_sdk.z.string().nullable(),
    referralCode: import_space_sdk.z.string(),
    jobTypesUnlocked: import_space_sdk.z.array(import_space_sdk.z.string()),
    jobTypesEnabled: import_space_sdk.z.array(import_space_sdk.z.string())
  })
});
const PICKUP_DISTANCE_CHOICES = ["any", "3", "5", "10", "30plus"];
const driverPickupDistanceResponse = import_space_sdk.z.object({
  driverId: import_space_sdk.z.number(),
  choice: import_space_sdk.z.enum(PICKUP_DISTANCE_CHOICES)
});
function driverPickupDistanceKey(driverId) {
  return `driver_pickup_distance:${driverId}`;
}
const driverDestinationResponse = import_space_sdk.z.object({
  driverId: import_space_sdk.z.number(),
  address: import_space_sdk.z.string(),
  lat: import_space_sdk.z.number().nullable(),
  lng: import_space_sdk.z.number().nullable()
});
function driverDestinationKey(driverId) {
  return `driver_destination:${driverId}`;
}
function referralCodeBase(name, surname) {
  const clean = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const tokens = name.toLowerCase().split(/\s+/).map(clean).filter(Boolean);
  const first = tokens[0] ?? "member";
  const rest = tokens.slice(1);
  const sur = clean(surname);
  let middle = sur;
  const restAfterSurname = [];
  let surnameConsumed = false;
  for (const token of rest) {
    if (!surnameConsumed && middle && token === middle) {
      surnameConsumed = true;
      continue;
    }
    restAfterSurname.push(token);
  }
  if (!middle && restAfterSurname.length > 0) {
    middle = restAfterSurname.shift() ?? "";
  }
  const initials = restAfterSurname.map((t) => t.charAt(0)).join("");
  const tail = middle + initials;
  return tail ? `${first}.${tail}` : first;
}
async function referralCodeTaken(sb, code) {
  const [drivers, subagents] = await Promise.all([
    sb.select(
      "delivery_drivers",
      `my_referral_code=eq.${enc(code)}&select=id&limit=1`
    ),
    sb.select(
      "delivery_subagents",
      `my_referral_code=eq.${enc(code)}&select=id&limit=1`
    )
  ]);
  return drivers.length > 0 || subagents.length > 0;
}
async function newReferralCode(sb, name, surname) {
  const base = referralCodeBase(name, surname);
  for (let attempt = 0; attempt < 12; attempt++) {
    const bytes = new Uint8Array(2);
    crypto.getRandomValues(bytes);
    const num = 1e4 + ((bytes[0] ?? 0) * 256 + (bytes[1] ?? 0)) % 9e4;
    const code = `${base}${num}`;
    if (!await referralCodeTaken(sb, code)) return code;
  }
  throw new Error("Could not create a referral code. Please try again.");
}
async function ensureDriverReferralCode(sb, row) {
  if ((row.my_referral_code ?? "").trim()) return row;
  const code = await newReferralCode(sb, row.full_name ?? "", row.surname ?? "");
  const updated = await sb.update("delivery_drivers", `id=eq.${row.id}`, {
    my_referral_code: code
  });
  return updated[0] ?? { ...row, my_referral_code: code };
}
async function ensureSubagentReferralCode(sb, row) {
  if ((row.my_referral_code ?? "").trim()) return row;
  const code = await newReferralCode(sb, row.full_name ?? "", row.surname ?? "");
  const updated = await sb.update(
    "delivery_subagents",
    `id=eq.${row.id}`,
    { my_referral_code: code }
  );
  return updated[0] ?? { ...row, my_referral_code: code };
}
function licencesToText(raw) {
  if (Array.isArray(raw)) {
    return raw.filter((x) => typeof x === "string").join(" ");
  }
  if (typeof raw === "string") return raw;
  return "";
}
function licencesToJson(text) {
  return text.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
}
const driverAccountSchema = import_space_sdk.z.object({
  id: import_space_sdk.z.number(),
  name: import_space_sdk.z.string(),
  surname: import_space_sdk.z.string(),
  gender: import_space_sdk.z.string(),
  dateOfBirth: import_space_sdk.z.string(),
  email: import_space_sdk.z.string(),
  phone: import_space_sdk.z.string(),
  homeAddress: import_space_sdk.z.string(),
  postalCode: import_space_sdk.z.string(),
  nric: import_space_sdk.z.string(),
  referralCode: import_space_sdk.z.string(),
  referredBy: import_space_sdk.z.string(),
  vehicle: import_space_sdk.z.string(),
  plate: import_space_sdk.z.string(),
  licenceClasses: import_space_sdk.z.string(),
  jobType: import_space_sdk.z.string(),
  bankName: import_space_sdk.z.string(),
  bankAccount: import_space_sdk.z.string(),
  // My Job Types: the vehicle types unlocked for this driver (set from
  // the Admin page, or by their subagent) and the types the driver has
  // switched ON — the Pickup list shows only ON types.
  jobTypesUnlocked: import_space_sdk.z.array(import_space_sdk.z.string()),
  jobTypesEnabled: import_space_sdk.z.array(import_space_sdk.z.string())
});
const driverAccountResponse = import_space_sdk.z.object({ driver: driverAccountSchema });
const driverSessionResponse = import_space_sdk.z.object({
  driver: driverAccountSchema,
  sessionToken: import_space_sdk.z.string()
});
function toDriverAccount(row) {
  return {
    id: row.id,
    name: row.full_name ?? "",
    surname: row.surname ?? "",
    gender: row.gender ?? "",
    dateOfBirth: row.date_of_birth ?? "",
    email: row.email ?? "",
    phone: row.phone,
    homeAddress: row.home_address ?? "",
    postalCode: row.postal_code ?? "",
    nric: row.nric_id ?? "",
    referralCode: row.my_referral_code ?? "",
    referredBy: row.referred_by ?? "",
    vehicle: row.mode_of_transport ?? "",
    plate: row.plate_number ?? "",
    licenceClasses: licencesToText(row.licences),
    jobType: row.job_type ?? "",
    bankName: row.bank_name ?? "",
    bankAccount: row.bank_account_number ?? "",
    jobTypesUnlocked: driverUnlockedTypes(row),
    jobTypesEnabled: driverEnabledTypes(row)
  };
}
const driverProfileFields = {
  name: import_space_sdk.z.string().trim().min(1, "Enter your full name.").max(80),
  surname: import_space_sdk.z.string().trim().max(80).default(""),
  gender: import_space_sdk.z.string().trim().max(20).default(""),
  dateOfBirth: import_space_sdk.z.string().trim().max(10).default(""),
  email: import_space_sdk.z.string().trim().max(120).default(""),
  phone: import_space_sdk.z.string().trim().min(1, "Enter your phone number.").max(30),
  homeAddress: import_space_sdk.z.string().trim().max(300).default(""),
  postalCode: import_space_sdk.z.string().trim().max(10).default(""),
  nric: import_space_sdk.z.string().trim().max(20).default(""),
  referralCode: import_space_sdk.z.string().trim().max(60).default(""),
  referredBy: import_space_sdk.z.string().trim().max(60).default(""),
  vehicle: import_space_sdk.z.string().trim().min(1, "Choose your mode of transport.").max(80),
  plate: import_space_sdk.z.string().trim().min(1, "Enter your vehicle plate number.").max(20),
  licenceClasses: import_space_sdk.z.string().trim().max(40).default(""),
  jobType: import_space_sdk.z.string().trim().max(20).default("")
};
const driverRecordFields = {
  ...driverProfileFields,
  bankName: import_space_sdk.z.string().trim().max(80).default(""),
  bankAccount: import_space_sdk.z.string().trim().max(40).default("")
};
function recordToColumns(args) {
  return {
    full_name: args.name,
    surname: args.surname,
    gender: args.gender,
    date_of_birth: args.dateOfBirth,
    email: args.email,
    home_address: args.homeAddress,
    postal_code: args.postalCode,
    nric_id: args.nric,
    my_referral_code: args.referralCode,
    referred_by: args.referredBy,
    mode_of_transport: args.vehicle,
    plate_number: args.plate,
    licences: licencesToJson(args.licenceClasses),
    job_type: args.jobType,
    bank_name: args.bankName,
    bank_account_number: args.bankAccount
  };
}
function profileToColumns(args) {
  return {
    full_name: args.name,
    surname: args.surname,
    gender: args.gender,
    date_of_birth: args.dateOfBirth,
    email: args.email,
    home_address: args.homeAddress,
    postal_code: args.postalCode,
    nric_id: args.nric,
    my_referral_code: args.referralCode,
    referred_by: args.referredBy,
    mode_of_transport: args.vehicle,
    plate_number: args.plate,
    licences: licencesToJson(args.licenceClasses),
    job_type: args.jobType
  };
}
const PROFILE_FIELD_LABELS = {
  name: "Full name",
  surname: "Surname",
  gender: "Gender",
  dateOfBirth: "Date of birth",
  email: "Email",
  phone: "Phone number",
  homeAddress: "Home address",
  postalCode: "Postal code",
  nric: "NRIC / ID",
  referralCode: "Referral code",
  referredBy: "Referred by",
  vehicle: "Mode of transport",
  plate: "Plate number",
  licenceClasses: "Driving licence classes",
  jobType: "Job type",
  bankName: "Bank",
  bankAccount: "Bank account"
};
function driverProfileSnapshot(row) {
  const account = toDriverAccount(row);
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
    bankAccount: maskBankAccount(account.bankAccount)
  };
}
function diffProfileSnapshots(before, after) {
  const changes = [];
  for (const key of Object.keys(PROFILE_FIELD_LABELS)) {
    const b = before[key] ?? "";
    const a = after[key] ?? "";
    if (b !== a) {
      changes.push({ key, label: PROFILE_FIELD_LABELS[key] ?? key, before: b, after: a });
    }
  }
  return changes;
}
async function recordDriverProfileHistory(ctx, before, after, source) {
  const changes = diffProfileSnapshots(
    driverProfileSnapshot(before),
    driverProfileSnapshot(after)
  );
  if (changes.length === 0) return;
  const driverName = [after.full_name ?? "", after.surname ?? ""].map((s) => s.trim()).filter(Boolean).join(" ");
  localstore.addHistory({
    driverId: after.id,
    driverName: driverName || (before.full_name ?? ""),
    source,
    changes: JSON.stringify(changes)
  });
}
async function createProfileChangeRequest(ctx, sb, driver, message) {
  const driverName = [driver.full_name ?? "", driver.surname ?? ""].map((s) => s.trim()).filter(Boolean).join(" ");
  const saved = await sb.insert("delivery_profile_requests", {
    driver_id: driver.id,
    driver_name: driverName,
    driver_phone: driver.phone,
    message,
    status: "pending"
  });
  localstore.setBaseline(saved.id, driver.id, JSON.stringify(driverProfileSnapshot(driver)));
  return saved;
}
async function profileEditedSinceRequest(ctx, request, driver) {
  const baseline = localstore.getBaseline(request.id);
  if (baseline) {
    let before = {};
    try {
      const parsed = JSON.parse(baseline.snapshot);
      if (parsed && typeof parsed === "object") {
        before = parsed;
      }
    } catch {
      before = {};
    }
    const changes = diffProfileSnapshots(before, driverProfileSnapshot(driver)).filter(
      (c) => c.key !== "bankName" && c.key !== "bankAccount"
    );
    return changes.length > 0;
  }
  const requestedAt = Date.parse(request.created_at);
  const entries = localstore.listHistoryByDriver(request.driver_id, 50);
  return entries.some((e) => e.source === "admin" && e.createdAt.getTime() > requestedAt);
}
const SUSPENSION_COLUMNS_SQL = "alter table delivery_drivers add column if not exists suspended boolean not null default false, add column if not exists suspended_reason text, add column if not exists suspended_at timestamptz;";
function isMissingSuspensionColumnError(e) {
  const msg = e instanceof Error ? e.message : String(e);
  return /suspended/i.test(msg) && /column|schema cache/i.test(msg);
}
function suspensionColumnsMissingError() {
  return new Error(
    `Suspending drivers is not switched on in the database yet \u2014 the suspension columns are missing from delivery_drivers. Run this SQL in the Supabase SQL Editor first, then try again: ${SUSPENSION_COLUMNS_SQL}`
  );
}
async function recordSuspensionEvent(ctx, driver, action, reason) {
  const driverName = [driver.full_name ?? "", driver.surname ?? ""].map((s) => s.trim()).filter(Boolean).join(" ");
  localstore.addSuspensionEvent({
    driverId: driver.id,
    driverName: driverName || (driver.full_name ?? ""),
    action,
    reason
  });
}
function normalizePhone(phone) {
  return phone.replace(/[\s-]/g, "");
}
async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function hashPassword(phone, password) {
  return sha256Hex(`sg-delivery-driver:${phone}:${password}`);
}
async function hashAdminPassword(username, password) {
  return sha256Hex(`sg-delivery-admin:${username.trim().toLowerCase()}:${password}`);
}
async function hashSubagentPassword(username, password) {
  return sha256Hex(`sg-delivery-subagent:${username.trim().toLowerCase()}:${password}`);
}
async function hashCustomerPassword(phone, password) {
  return sha256Hex(`sg-delivery-customer:${phone}:${password}`);
}
async function createSession(sb, role, accountId) {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const token = Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
  await sb.insert("delivery_sessions", {
    token: await sha256Hex(`sg-delivery-session:${token}`),
    role,
    account_id: accountId,
    expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1e3).toISOString()
  });
  return token;
}
async function findSession(sb, role, token) {
  const hash = await sha256Hex(`sg-delivery-session:${token}`);
  const rows = await sb.select(
    "delivery_sessions",
    `token=eq.${enc(hash)}&role=eq.${role}&select=account_id,expires_at&limit=1`
  );
  const row = rows[0];
  if (!row || Date.parse(row.expires_at) <= Date.now()) return null;
  return { accountId: row.account_id };
}
async function revokeSession(sb, role, token) {
  const hash = await sha256Hex(`sg-delivery-session:${token}`);
  await sb.remove("delivery_sessions", `token=eq.${enc(hash)}&role=eq.${role}`);
}
async function requireAdminSession(sb, token) {
  const session = await findSession(sb, "admin", token);
  if (!session) {
    throw new Error("Your admin session has expired \u2014 log out and log in again.");
  }
}
async function fetchAdminAccounts(sb) {
  return sb.select("delivery_admins", "order=id.asc&limit=1000");
}
async function requireSubagentSession(sb, token) {
  const session = await findSession(sb, "subagent", token);
  if (!session || session.accountId == null) {
    throw new Error("Your subagent session has expired \u2014 log out and log in again.");
  }
  const rows = await sb.select(
    "delivery_subagents",
    `id=eq.${session.accountId}&limit=1`
  );
  const sub = rows[0];
  if (!sub) throw new Error("Subagent account not found.");
  return sub;
}
async function requireCustomerSession(sb, token) {
  const session = await findSession(sb, "customer", token);
  if (!session || session.accountId == null) {
    throw new Error("Your customer session has expired \u2014 sign out and log in again.");
  }
  const rows = await sb.select(
    "delivery_customers",
    `id=eq.${session.accountId}&limit=1`
  );
  const account = rows[0];
  if (!account) throw new Error("Customer account not found.");
  return account;
}
async function findCustomerByLoginId(sb, loginId) {
  const id = loginId.trim();
  if (!id) return null;
  const byPhone = await sb.select(
    "delivery_customers",
    `phone=eq.${enc(normalizePhone(id))}&limit=1`
  );
  if (byPhone[0]) return byPhone[0];
  const byEmail = await sb.select(
    "delivery_customers",
    `email=eq.${enc(id.toLowerCase())}&limit=1`
  );
  return byEmail[0] ?? null;
}
async function fetchDriverById(sb, id) {
  const rows = await sb.select("delivery_drivers", `id=eq.${id}&limit=1`);
  const row = rows[0];
  if (!row) throw new Error("Driver account not found.");
  return row;
}
async function fetchDriverByPhone(sb, phone) {
  const rows = await sb.select(
    "delivery_drivers",
    `phone=eq.${enc(phone)}&limit=1`
  );
  return rows[0] ?? null;
}
async function findDriverByLoginId(sb, loginId) {
  const id = loginId.trim();
  if (!id) return null;
  if (id.includes("@")) {
    const rows = await sb.select(
      "delivery_drivers",
      `email=ilike.${enc(id)}&limit=5`
    );
    return rows.find((r) => (r.email ?? "").toLowerCase() === id.toLowerCase()) ?? null;
  }
  return fetchDriverByPhone(sb, normalizePhone(id));
}
function findSubagentByLoginId(all, loginId) {
  const id = loginId.trim().toLowerCase();
  if (!id) return null;
  return all.find((s) => s.username.toLowerCase() === id) ?? all.find((s) => (s.email ?? "").toLowerCase() === id) ?? null;
}
function platformFeeCents(totalCents) {
  return Math.round(totalCents * 0.15) + 50;
}
function subagentShareCents(totalCents) {
  return Math.round(totalCents * 0.05);
}
function singaporeTodayStartMs() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Singapore",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(/* @__PURE__ */ new Date());
  const part = (type) => Number(parts.find((p) => p.type === type)?.value ?? "0");
  return Date.UTC(part("year"), part("month") - 1, part("day")) - 8 * 60 * 60 * 1e3;
}
const HITPAY_API_BASE = "https://api.hit-pay.com/v1";
async function hitpayCredentials(ctx) {
  return await (0, import_supabase.getStoredHitPayCredentials)(ctx);
}
async function hitpayRequest(apiKey, method, path, form) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 15e3);
  try {
    const res = await fetch(`${HITPAY_API_BASE}${path}`, {
      method,
      headers: {
        "X-BUSINESS-API-KEY": apiKey,
        "X-Requested-With": "XMLHttpRequest",
        ...form ? { "Content-Type": "application/x-www-form-urlencoded" } : {}
      },
      body: form ? form.toString() : void 0,
      signal: ctl.signal
    });
    const text = await res.text();
    let data = null;
    if (text) {
      try {
        const parsed = JSON.parse(text);
        if (typeof parsed === "object" && parsed !== null) {
          data = parsed;
        }
      } catch {
        data = null;
      }
    }
    return { status: res.status, data };
  } finally {
    clearTimeout(timer);
  }
}
async function hitpayJsonRequest(apiKey, method, path, json) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 2e4);
  try {
    const res = await fetch(`${HITPAY_API_BASE}${path}`, {
      method,
      headers: {
        "X-BUSINESS-API-KEY": apiKey,
        "X-Requested-With": "XMLHttpRequest",
        "Content-Type": "application/json"
      },
      body: JSON.stringify(json),
      signal: ctl.signal
    });
    const text = await res.text();
    let data = null;
    if (text) {
      try {
        const parsed = JSON.parse(text);
        if (typeof parsed === "object" && parsed !== null) {
          data = parsed;
        }
      } catch {
        data = null;
      }
    }
    return { status: res.status, data };
  } finally {
    clearTimeout(timer);
  }
}
const BANK_SWIFT_CODES = {
  dbs: "DBSSSGSGXXX",
  posb: "DBSSSGSGXXX",
  // POSB is part of DBS — same SWIFT code
  ocbc: "OCBCSGSGXXX",
  uob: "UOVBSGSGXXX",
  "standard chartered": "SCBLSG22XXX",
  hsbc: "HSBCSGSGXXX",
  citibank: "CITISGSGXXX",
  maybank: "MBBESGSGXXX",
  cimb: "CIBBSGSGXXX",
  "bank of china": "BKCHSGSGXXX",
  icbc: "ICBKSGSGXXX",
  "bank of india": "BKIDSGSGXXX",
  "bank of east asia": "BEASSGSGXXX",
  rhb: "RHBBSGSGXXX",
  "deutsche bank": "DEUTSGSGXXX",
  "bnp paribas": "BNPASGSGXXX",
  anz: "ANZBSGSGXXX",
  "bank of america": "BOFASG2XXXX",
  "jpmorgan chase": "CHASSGSGXXX",
  mufg: "BOTKSGSGXXX",
  mizuho: "MHCBSGSGXXX",
  "sumitomo mitsui": "SMBCSGSGXXX"
};
function swiftCodeForBank(bankName) {
  return BANK_SWIFT_CODES[bankName.trim().toLowerCase()] ?? null;
}
async function sendHitPayPayout(apiKey, args) {
  let result;
  try {
    result = await hitpayJsonRequest(apiKey, "POST", "/transfers", {
      source_currency: "sgd",
      payment_amount: args.amountCents / 100,
      beneficiary: {
        country: "sg",
        transfer_method: "bank_transfer",
        transfer_type: "local",
        currency: "sgd",
        holder_type: "individual",
        holder_name: args.holderName,
        bank_swift_code: args.bankSwiftCode,
        account_number: args.accountNumber
      }
    });
  } catch {
    throw new Error(
      "Couldn't reach HitPay to send the payout. The payout was NOT recorded as paid \u2014 it's still pending, so you can try again in a moment."
    );
  }
  const ref = typeof result.data?.id === "string" ? result.data.id : "";
  if (result.status < 200 || result.status >= 300 || !ref) {
    let reason = "";
    const data = result.data;
    if (data) {
      if (typeof data.message === "string" && data.message) {
        reason = data.message;
      } else if (typeof data.errors === "object" && data.errors !== null) {
        const first = Object.values(data.errors).flatMap((v) => Array.isArray(v) ? v : [v]).find((v) => typeof v === "string");
        if (typeof first === "string" && first) reason = first;
      }
    }
    throw new Error(
      `HitPay refused the transfer${reason ? `: ${reason}` : ""}. The payout was NOT recorded as paid \u2014 it's still pending, so you can fix the problem and try again.`
    );
  }
  const status = typeof result.data?.status === "string" ? result.data.status : "sent";
  return { ref, status };
}
function hitpayPayoutKey(withdrawalId) {
  return `hitpay_payout:${withdrawalId}`;
}
async function storeHitPayPayoutTransfer(ctx, withdrawalId, transfer) {
  await (0, import_supabase.setAppSetting)(ctx, hitpayPayoutKey(withdrawalId), JSON.stringify(transfer));
}
async function hitPayPayoutTransfer(ctx, withdrawalId) {
  const raw = await (0, import_supabase.getAppSetting)(ctx, hitpayPayoutKey(withdrawalId));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed.ref === "string" && parsed.ref) {
      return {
        ref: parsed.ref,
        status: typeof parsed.status === "string" && parsed.status ? parsed.status : "sent"
      };
    }
  } catch {
  }
  return null;
}
async function probeHitPay(apiKey) {
  try {
    const { status } = await hitpayRequest(apiKey, "GET", "/payment-requests?per_page=1");
    if (status >= 200 && status < 300) return "ok";
    if (status === 401 || status === 403) return "rejected";
    return "unreachable";
  } catch {
    return "unreachable";
  }
}
function maskSecret(value) {
  const v = value.trim();
  if (v.length > 8) return `${v.slice(0, 4)}\u2022\u2022\u2022\u2022\u2022\u2022${v.slice(-4)}`;
  return "\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022";
}
function cardBrandFor(digits) {
  if (digits.startsWith("4")) return "Visa";
  if (/^5[1-5]/.test(digits) || /^2[2-7]/.test(digits)) return "Mastercard";
  if (/^3[47]/.test(digits)) return "American Express";
  if (/^6/.test(digits)) return "Discover";
  return "Card";
}
function luhnValid(digits) {
  let sum = 0;
  let doubleDigit = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return false;
    if (doubleDigit) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    doubleDigit = !doubleDigit;
  }
  return digits.length > 0 && sum % 10 === 0;
}
function validateCardPayment(card) {
  if (!card.name.trim()) {
    throw new Error("Enter the cardholder name for the card payment.");
  }
  const digits = card.number.replace(/[\s-]/g, "");
  if (!/^\d{13,19}$/.test(digits) || !luhnValid(digits)) {
    throw new Error("That card number doesn't look right \u2014 check the number and try again.");
  }
  const m = /^(\d{2})\/(\d{2})$/.exec(card.expiry.trim());
  const month = m ? Number(m[1]) : 0;
  const year = m ? 2e3 + Number(m[2]) : 0;
  if (!m || month < 1 || month > 12) {
    throw new Error("Enter the card expiry date as MM/YY.");
  }
  const now = /* @__PURE__ */ new Date();
  if (year < now.getFullYear() || year === now.getFullYear() && month < now.getMonth() + 1) {
    throw new Error("That card has expired \u2014 use a card that is still in date.");
  }
  if (!/^\d{3,4}$/.test(card.cvc.trim())) {
    throw new Error("Enter the 3\u20134 digit CVC from the card.");
  }
  return { brand: cardBrandFor(digits), last4: digits.slice(-4) };
}
async function newPaymentRef(sb) {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  for (let attempt = 0; attempt < 10; attempt++) {
    const bytes = new Uint8Array(8);
    crypto.getRandomValues(bytes);
    const ref = "HP-" + Array.from(bytes).map((b) => alphabet[b % alphabet.length] ?? "X").join("");
    const clash = await sb.select(
      "delivery_orders",
      `payment_reference=eq.${enc(ref)}&select=id&limit=1`
    );
    if (clash.length === 0) return ref;
  }
  throw new Error("Could not record the card payment. Please try again.");
}
async function insertOrderRecord(sb, args, customer, payment) {
  const q = quote([args.pickup, ...args.stops, args.dropoff], args.vehicle, args.addons, args.speed, args.promoCode ?? "");
  if (args.promoCode && q.promoMessage && !args.promoSnapshot) throw new Error(q.promoMessage);
  if (args.promoSnapshot && q.discountCents === 0 && args.promoCode) {
    // Paid snapshot at promo boundary: discount was valid when HitPay started.
    q.discountCents = Math.round(q.fareCents * 0.15);
    q.discountedFareCents = q.fareCents - q.discountCents;
    q.cardFeeCents = Math.round(q.discountedFareCents * 0.028) + 50;
    q.totalCents = q.discountedFareCents;
    q.totalCardCents = q.discountedFareCents + q.cardFeeCents;
    q.promoCode = String(args.promoCode ?? "").trim().toUpperCase() || "SG15";
  }
  const collectCents = args.paymentMethod === "Card" ? q.totalCardCents : q.totalCents;
  const pickupUnit = splitUnit(args.pickup.unit);
  const dropoffUnit = splitUnit(args.dropoff.unit);
  const scheduledIso = args.scheduleType === "later" && args.scheduledAt ? new Date(args.scheduledAt).toISOString() : null;
  const inserted = await sb.insert("delivery_orders", {
    status: "searching",
    customer_id: customer?.id ?? null,
    customer_name: customer?.name ?? args.senderName,
    pickup_address: args.pickup.address,
    pickup_lat: args.pickup.lat,
    pickup_lng: args.pickup.lng,
    pickup_level: pickupUnit.level || null,
    pickup_unit: pickupUnit.unitNo || null,
    sender_name: args.senderName,
    sender_phone: args.senderPhone,
    stops: args.stops.map((s) => ({
      address: s.address,
      lat: s.lat,
      lng: s.lng,
      unit: s.unit
    })),
    dropoff_address: args.dropoff.address,
    dropoff_lat: args.dropoff.lat,
    dropoff_lng: args.dropoff.lng,
    dropoff_level: dropoffUnit.level || null,
    dropoff_unit: dropoffUnit.unitNo || null,
    recipient_name: args.recipientName,
    recipient_phone: args.recipientPhone,
    vehicle: args.vehicle,
    delivery_speed: args.speed,
    distance_km: q.distanceKm,
    fare_cents: q.fareCents,
    vehicle_type: q.discountCents > 0 ? `promo15:${q.promoCode || "SG15"}:${q.discountCents}` : null,
    price: collectCents / 100,
    payment_method: args.paymentMethod.toLowerCase(),
    payment_gateway: payment.gateway,
    payment_reference: payment.ref,
    card_brand: payment.brand,
    card_last4: payment.last4,
    pickup_at: scheduledIso,
    scheduled_at: scheduledIso
  });
  const numbers = await orderNumberMap(sb);
  const numericId = numbers.get(inserted.id);
  if (numericId == null) throw new Error("Could not place the order. Please try again.");
  return { id: numericId, totalCents: collectCents, distanceKm: q.distanceKm };
}
const hitpayPendingSchema = import_space_sdk.z.object({
  booking: import_space_sdk.z.object({
    pickup: pointSchema,
    stops: import_space_sdk.z.array(pointSchema).max(3),
    dropoff: pointSchema,
    vehicle: import_space_sdk.z.string().min(1).max(20),
    addons: import_space_sdk.z.array(import_space_sdk.z.string().max(30)).max(6),
    speed: import_space_sdk.z.enum(["regular", "priority", "pooling"]),
    senderName: import_space_sdk.z.string().max(80),
    senderPhone: import_space_sdk.z.string().max(30),
    recipientName: import_space_sdk.z.string().max(80),
    recipientPhone: import_space_sdk.z.string().max(30),
    scheduleType: import_space_sdk.z.enum(["now", "later"]),
    scheduledAt: import_space_sdk.z.string().max(40).nullable(),
    promoCode: import_space_sdk.z.string().max(30).default("")
  }),
  customerId: import_space_sdk.z.number().int().positive(),
  totalCents: import_space_sdk.z.number().int().positive(),
  referenceNumber: import_space_sdk.z.string().min(1).max(60),
  createdAt: import_space_sdk.z.string().max(40)
});
function hitpayPendingKey(paymentRequestId) {
  return `hitpay_pending:${paymentRequestId}`;
}
function deliveredOrdersForDriver(driver, delivered) {
  const plate = driver.plate_number ?? "";
  const byPlate = delivered.filter(
    (r) => r.driver_plate && plate && r.driver_plate.toLowerCase() === plate.toLowerCase()
  );
  if (byPlate.length > 0) return byPlate;
  const name = (driver.full_name ?? "").toLowerCase();
  return delivered.filter((r) => (r.driver_name ?? "").toLowerCase() === name);
}
function maskBankAccount(account) {
  return account ? `\u2022\u2022\u2022\u2022 ${account.slice(-4)}` : "";
}
// NRIC masking: the overview/list only ever carries the masked form.
// The full number is returned only by adminDriverDocuments, which the
// admin opens deliberately (View documents) with a live admin session.
function maskNricValue(nric) {
  const t = String(nric ?? "").trim();
  return t ? `\u2022\u2022\u2022\u2022${t.slice(-4)}` : "";
}
const DRIVER_DOCUMENT_TYPES = [
  ["profile_photo", "Profile photo"],
  ["nric_front", "NRIC / ID \u2014 front"],
  ["nric_back", "NRIC / ID \u2014 back"],
  ["licence_front", "Driving licence \u2014 front"],
  ["licence_back", "Driving licence \u2014 back"],
  ["vehicle_insurance", "Vehicle insurance"],
  ["vehicle_registration", "Vehicle registration / log card"],
  ["vehicle_photo", "Vehicle photo (plate visible)"]
];
const DOCUMENTS_SQL_HINT = "Run supabase-schema-delivery-driver-documents.sql once in the Supabase SQL Editor first (private driver-documents bucket + delivery_driver_documents table).";
async function fetchDriverDocumentRows(sb) {
  try {
    return { rows: await sb.select("delivery_driver_documents", "order=driver_id.asc,doc_type.asc&limit=10000"), setupRequired: false };
  } catch (e) {
    if (/delivery_driver_documents/i.test(e instanceof Error ? e.message : "")) {
      return { rows: [], setupRequired: true };
    }
    throw e;
  }
}
function documentStatusesFor(rows, driverId) {
  const mine = new Map(rows.filter((r) => r.driver_id === driverId).map((r) => [r.doc_type, r]));
  return DRIVER_DOCUMENT_TYPES.map(([type, label]) => ({
    type,
    label,
    uploaded: mine.has(type),
    uploadedAt: mine.get(type)?.uploaded_at ?? null
  }));
}
// Same validation as the Driver server's document upload: the file type
// is sniffed from the bytes (never trusted from the client), 8 MB cap,
// JPG/PNG/WebP/PDF only, stored in the private driver-documents bucket
// at driver-<id>/<doc_type>.<ext>, one row per slot (replace in place).
function sniffDocumentMime(bytes) {
  if (bytes.length > 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  if (bytes.length > 8 && bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71) return "image/png";
  if (bytes.length > 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  if (bytes.length > 5 && bytes.toString("ascii", 0, 5) === "%PDF-") return "application/pdf";
  return null;
}
function decodeDocumentBase64(value) {
  const raw = String(value ?? "").trim();
  const comma = raw.indexOf(",");
  const b64 = raw.startsWith("data:") && comma >= 0 ? raw.slice(comma + 1) : raw;
  if (!b64 || !/^[A-Za-z0-9+/=\s]+$/.test(b64)) return null;
  try {
    const bytes = Buffer.from(b64, "base64");
    return bytes.length ? bytes : null;
  } catch {
    return null;
  }
}
async function storeAdminDriverDocument(sb, driverId, docType, dataBase64) {
  if (!DRIVER_DOCUMENT_TYPES.some(([type]) => type === docType)) {
    throw new Error("That document type is not recognised.");
  }
  const bytes = decodeDocumentBase64(dataBase64);
  if (!bytes) throw new Error("No file was received. Please choose the document again.");
  if (bytes.length > 8 * 1024 * 1024) throw new Error("That file is too large (max 8 MB).");
  const mimeType = sniffDocumentMime(bytes);
  if (!mimeType) throw new Error("Please upload a photo (JPG/PNG) or a PDF.");
  const ext = mimeType === "application/pdf" ? "pdf" : mimeType === "image/png" ? "png" : mimeType === "image/webp" ? "webp" : "jpg";
  const objectPath = `driver-${driverId}/${docType}.${ext}`;
  try {
    await sb.uploadObject("driver-documents", objectPath, bytes, mimeType);
    const existing = await sb.select(
      "delivery_driver_documents",
      `select=id&driver_id=eq.${driverId}&doc_type=eq.${docType}&limit=1`
    );
    const row = {
      driver_id: driverId,
      doc_type: docType,
      storage_path: objectPath,
      mime_type: mimeType,
      file_size: bytes.length,
      uploaded_at: (/* @__PURE__ */ new Date()).toISOString()
    };
    if (existing.length > 0) {
      await sb.update("delivery_driver_documents", `id=eq.${existing[0].id}`, row);
    } else {
      await sb.insert("delivery_driver_documents", row);
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    if (/delivery_driver_documents|driver-documents|bucket/i.test(msg)) {
      throw new Error(DOCUMENTS_SQL_HINT);
    }
    throw e;
  }
}
// Shared payload for the admin document viewer and the admin upload
// action's response, so the UI refreshes in place after an upload.
async function adminDriverDocumentsPayload(sb, row) {
  const { rows, setupRequired } = await fetchDriverDocumentRows(sb);
  const mine = new Map(rows.filter((r) => r.driver_id === row.id).map((r) => [r.doc_type, r]));
  const documents = [];
  for (const [type, label] of DRIVER_DOCUMENT_TYPES) {
    const doc = mine.get(type);
    documents.push({
      type,
      label,
      uploaded: Boolean(doc),
      uploadedAt: doc?.uploaded_at ?? null,
      mimeType: doc?.mime_type ?? null,
      url: doc ? await sb.signedObjectUrl("driver-documents", doc.storage_path, 600) : null
    });
  }
  return {
    driverId: row.id,
    driverName: row.full_name ?? "",
    nricFull: row.nric_id ?? "",
    setupRequired,
    documents
  };
}
const withdrawalSchema = import_space_sdk.z.object({
  id: import_space_sdk.z.number(),
  amountCents: import_space_sdk.z.number(),
  bankName: import_space_sdk.z.string(),
  // Only the masked form ("•••• 6237") ever leaves the server.
  bankAccountMasked: import_space_sdk.z.string(),
  status: import_space_sdk.z.string(),
  createdAt: import_space_sdk.z.string(),
  decidedAt: import_space_sdk.z.string().nullable(),
  // When this paid row is a payout the admin approved with HitPay
  // connected, the HitPay transfer's reference and status, so the
  // driver can see the money was sent through HitPay. Null when the
  // payout was recorded in the app only (or for the driver's own
  // withdrawal requests, which never go through HitPay).
  hitpayTransferRef: import_space_sdk.z.string().nullable(),
  hitpayTransferStatus: import_space_sdk.z.string().nullable()
});
function toWithdrawal(row, transfer) {
  return {
    id: row.id,
    amountCents: row.amount_cents,
    bankName: row.bank_name,
    bankAccountMasked: maskBankAccount(row.bank_account_masked),
    status: row.status,
    createdAt: row.created_at,
    decidedAt: row.decided_at,
    hitpayTransferRef: transfer?.ref ?? null,
    hitpayTransferStatus: transfer?.status ?? null
  };
}
const driverWalletResponse = import_space_sdk.z.object({
  earnedCents: import_space_sdk.z.number(),
  pendingCents: import_space_sdk.z.number(),
  paidCents: import_space_sdk.z.number(),
  availableCents: import_space_sdk.z.number(),
  completedJobs: import_space_sdk.z.number(),
  withdrawals: import_space_sdk.z.array(withdrawalSchema)
});
async function loadDriverWallet(sb, driver) {
  const [deliveredRows, withdrawalRows] = await Promise.all([
    sb.select(
      "delivery_orders",
      "status=eq.delivered&order=created_at.desc&limit=1000"
    ),
    sb.select(
      "delivery_withdrawals",
      `driver_id=eq.${driver.id}&order=id.desc&limit=200`
    )
  ]);
  const mine = deliveredOrdersForDriver(driver, deliveredRows);
  const earnedCents = mine.reduce(
    (sum, r) => sum + (orderTotalCents(r) - platformFeeCents(orderTotalCents(r))),
    0
  );
  const pendingCents = withdrawalRows.filter((w) => w.status === "pending").reduce((sum, w) => sum + w.amount_cents, 0);
  const paidCents = withdrawalRows.filter((w) => w.status === "paid").reduce((sum, w) => sum + w.amount_cents, 0);
  return {
    earnedCents,
    pendingCents,
    paidCents,
    availableCents: earnedCents - pendingCents - paidCents,
    completedJobs: mine.length,
    withdrawalRows
  };
}
const driverStatementEntrySchema = import_space_sdk.z.object({
  orderNumber: import_space_sdk.z.number(),
  deliveredAt: import_space_sdk.z.string(),
  pickupAddress: import_space_sdk.z.string(),
  dropoffAddress: import_space_sdk.z.string(),
  fareCents: import_space_sdk.z.number(),
  platformFeeCents: import_space_sdk.z.number(),
  payoutCents: import_space_sdk.z.number(),
  // Platform-worker CPF inputs (see ./cpf): the order's vehicle picks
  // the FEDA rate, ERP is 100% driver gross, payment method splits
  // cash collected from card, discount is the voucher (NEWYEAR15/SG15) amount the
  // company absorbs (cash collected is the discounted fare + ERP).
  vehicle: import_space_sdk.z.string(),
  paymentMethod: import_space_sdk.z.string(),
  erpTotalCents: import_space_sdk.z.number(),
  discountCents: import_space_sdk.z.number()
});
const driverStatementsResponse = import_space_sdk.z.object({
  entries: import_space_sdk.z.array(driverStatementEntrySchema),
  // The driver's CPF record: cohort is mandatory (born >= 1995),
  // opt-in, medisave-only, or unknown when no date of birth is on
  // file. cpfOptIn reads false until the cpf_opt_in columns exist.
  dateOfBirth: import_space_sdk.z.string(),
  cpfOptIn: import_space_sdk.z.boolean(),
  cpfOptInAt: import_space_sdk.z.string().nullable(),
  cpfCohort: import_space_sdk.z.string(),
  // Credited promotion bonuses (gross earnings for CPF), counted in
  // the month credited. Empty until the bonuses table exists.
  bonuses: import_space_sdk.z.array(import_space_sdk.z.object({
    periodType: import_space_sdk.z.string(),
    periodStart: import_space_sdk.z.string(),
    bonusCents: import_space_sdk.z.number(),
    creditedAt: import_space_sdk.z.string().nullable()
  })),
  // NE already counted in earlier months of the same calendar year,
  // per "YYYY-MM" — feeds the S$102,000 annual NE ceiling in the
  // client's monthly CPF calculation.
  cpfAnnualNeBeforeCentsByMonth: import_space_sdk.z.record(import_space_sdk.z.string(), import_space_sdk.z.number())
});
async function loadDriverStatementEntries(sb, driver) {
  const rows = await sb.select(
    "delivery_orders",
    "status=eq.delivered&order=created_at.desc&limit=1000"
  );
  const mine = deliveredOrdersForDriver(driver, rows);
  const numbers = await orderNumberMap(sb);
  const cutoff = Date.now() - 100 * 24 * 60 * 60 * 1e3;
  const entries = [];
  for (const r of mine) {
    const deliveredAt = r.delivered_at ?? r.updated_at ?? null;
    if (!deliveredAt) continue;
    const atMs = new Date(deliveredAt).getTime();
    if (!Number.isFinite(atMs) || atMs < cutoff) continue;
    const fareCents = orderTotalCents(r);
    const feeCents = platformFeeCents(fareCents);
    entries.push({
      orderNumber: numbers.get(r.id) ?? 0,
      deliveredAt,
      pickupAddress: r.pickup_address,
      dropoffAddress: r.dropoff_address,
      fareCents,
      platformFeeCents: feeCents,
      payoutCents: fareCents - feeCents,
      vehicle: r.vehicle ?? "",
      paymentMethod: cpf.paymentMethodOf(r),
      erpTotalCents: cpf.erpTotalCents(r),
      discountCents: cpf.orderDiscountCents(r)
    });
  }
  entries.sort((a, b) => b.deliveredAt.localeCompare(a.deliveredAt));
  return entries;
}
const customerAccountSchema = import_space_sdk.z.object({
  id: import_space_sdk.z.number(),
  name: import_space_sdk.z.string(),
  phone: import_space_sdk.z.string(),
  email: import_space_sdk.z.string()
});
function toCustomerAccount(row) {
  return { id: row.id, name: row.name, phone: row.phone, email: row.email };
}
const customerAuthResponse = import_space_sdk.z.object({
  customer: customerAccountSchema,
  token: import_space_sdk.z.string()
});
const SUBAGENT_PERMISSION_KEYS = [
  "dashboard",
  "orders",
  "drivers",
  "customers",
  "payments",
  "add",
  "profile"
];
function subagentPermissionsOf(row) {
  let raw = row.permissions;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(raw)) return [];
  return SUBAGENT_PERMISSION_KEYS.filter((k) => raw.includes(k));
}
const subagentAccountSchema = import_space_sdk.z.object({
  id: import_space_sdk.z.number(),
  name: import_space_sdk.z.string(),
  surname: import_space_sdk.z.string(),
  gender: import_space_sdk.z.string(),
  dateOfBirth: import_space_sdk.z.string(),
  email: import_space_sdk.z.string(),
  phone: import_space_sdk.z.string(),
  homeAddress: import_space_sdk.z.string(),
  postalCode: import_space_sdk.z.string(),
  nric: import_space_sdk.z.string(),
  referralCode: import_space_sdk.z.string(),
  referredBy: import_space_sdk.z.string(),
  vehicle: import_space_sdk.z.string(),
  plate: import_space_sdk.z.string(),
  licenceClasses: import_space_sdk.z.string(),
  jobType: import_space_sdk.z.string(),
  bankName: import_space_sdk.z.string(),
  bankAccount: import_space_sdk.z.string(),
  username: import_space_sdk.z.string(),
  code: import_space_sdk.z.string(),
  // The Subagent-page sections the admin has ticked for this subagent.
  permissions: import_space_sdk.z.array(import_space_sdk.z.string())
});
function toSubagentAccount(row) {
  return {
    id: row.id,
    name: row.full_name ?? "",
    surname: row.surname ?? "",
    gender: row.gender ?? "",
    dateOfBirth: row.date_of_birth ?? "",
    email: row.email ?? "",
    phone: row.phone ?? "",
    homeAddress: row.home_address ?? "",
    postalCode: row.postal_code ?? "",
    nric: row.nric_id ?? "",
    referralCode: row.my_referral_code ?? "",
    referredBy: row.referred_by ?? "",
    vehicle: row.mode_of_transport ?? "",
    plate: row.plate_number ?? "",
    licenceClasses: licencesToText(row.licences),
    jobType: row.job_type ?? "",
    bankName: row.bank_name ?? "",
    bankAccount: row.bank_account_number ?? "",
    username: row.username,
    code: row.code,
    permissions: subagentPermissionsOf(row)
  };
}
const subagentAuthResponse = import_space_sdk.z.object({
  subagent: subagentAccountSchema,
  token: import_space_sdk.z.string()
});
async function newSubagentCode(sb) {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  for (let attempt = 0; attempt < 10; attempt++) {
    const bytes = new Uint8Array(6);
    crypto.getRandomValues(bytes);
    const code = "SUB-" + Array.from(bytes).map((b) => alphabet[b % alphabet.length] ?? "X").join("");
    const clash = await sb.select(
      "delivery_subagents",
      `code=eq.${enc(code)}&select=id&limit=1`
    );
    if (clash.length === 0) return code;
  }
  throw new Error("Could not create a subagent code. Please try again.");
}
const customerOrderSchema = import_space_sdk.z.object({
  id: import_space_sdk.z.number(),
  createdAt: import_space_sdk.z.string(),
  pickupAddress: import_space_sdk.z.string(),
  pickupUnit: import_space_sdk.z.string(),
  dropoffAddress: import_space_sdk.z.string(),
  dropoffUnit: import_space_sdk.z.string(),
  vehicle: import_space_sdk.z.string(),
  totalCents: import_space_sdk.z.number(),
  discountCents: import_space_sdk.z.number(),
  promoCode: import_space_sdk.z.string(),
  status: import_space_sdk.z.string(),
  pickupPhotoUrl: import_space_sdk.z.string().nullable(),
  deliveryPhotoUrl: import_space_sdk.z.string().nullable()
});
async function customerOrderFromRow(sb, row, numericId) {
  const [pickupPhotoUrl, deliveryPhotoUrl] = await Promise.all([
    sb.signedPhotoUrl(row.pickup_photo_path),
    sb.signedPhotoUrl(row.delivery_photo_path || row.dropoff_photo_path)
  ]);
  return {
    id: numericId,
    createdAt: row.created_at,
    pickupAddress: row.pickup_address ?? "",
    pickupUnit: joinUnit(row.pickup_level, row.pickup_unit),
    dropoffAddress: row.dropoff_address ?? "",
    dropoffUnit: joinUnit(row.dropoff_level, row.dropoff_unit),
    vehicle: row.vehicle ?? "",
    totalCents: orderTotalCents(row) - promoDiscountCents(row),
    discountCents: promoDiscountCents(row),
    promoCode: promoCodeOf(row),
    status: row.status,
    pickupPhotoUrl,
    deliveryPhotoUrl
  };
}
const subagentOverviewResponse = import_space_sdk.z.object({
  subagent: subagentAccountSchema,
  stats: import_space_sdk.z.object({
    // Orders created today (Singapore time) taken by this subagent's
    // drivers, all statuses.
    ordersToday: import_space_sdk.z.number(),
    // This subagent's total 5% earnings from completed orders.
    earningsCents: import_space_sdk.z.number(),
    // The payout shares owed to this subagent's drivers from completed
    // orders, and how many drivers have a payout waiting.
    payoutsPendingCents: import_space_sdk.z.number(),
    payoutRequestCount: import_space_sdk.z.number(),
    activeDrivers: import_space_sdk.z.number(),
    totalDrivers: import_space_sdk.z.number()
  }),
  drivers: import_space_sdk.z.array(
    import_space_sdk.z.object({
      id: import_space_sdk.z.number(),
      name: import_space_sdk.z.string(),
      phone: import_space_sdk.z.string(),
      vehicle: import_space_sdk.z.string(),
      plate: import_space_sdk.z.string(),
      onDuty: import_space_sdk.z.boolean(),
      // Whether the admin has suspended this driver (read-only here —
      // suspending and reinstating are admin-only). False when the
      // suspension columns have not been added to the database yet.
      suspended: import_space_sdk.z.boolean(),
      deliveredJobs: import_space_sdk.z.number(),
      // This subagent's 5% shares from this driver's completed orders.
      shareCents: import_space_sdk.z.number(),
      // This driver's own payout share of their completed orders.
      payoutCents: import_space_sdk.z.number(),
      // My Job Types for this driver: the vehicle types unlocked for
      // them (the Subagent page's unlock control edits exactly this
      // list, for their own drivers only) and the types they have ON.
      jobTypesUnlocked: import_space_sdk.z.array(import_space_sdk.z.string()),
      jobTypesEnabled: import_space_sdk.z.array(import_space_sdk.z.string())
    })
  ),
  // Every order one of this subagent's drivers has taken, any status,
  // newest first — the same order shape the Admin page uses.
  orders: import_space_sdk.z.array(orderSchema),
  // Customers from this subagent's drivers' orders only, grouped by
  // contact number, exactly as the Admin page groups them. Each
  // customer carries their own orders (from this subagent's drivers
  // only), newest first, for the Customers tab's tap-to-expand history.
  customers: import_space_sdk.z.array(
    import_space_sdk.z.object({
      name: import_space_sdk.z.string(),
      phone: import_space_sdk.z.string(),
      orderCount: import_space_sdk.z.number(),
      totalSpentCents: import_space_sdk.z.number(),
      lastOrderAt: import_space_sdk.z.string().nullable(),
      orders: import_space_sdk.z.array(customerOrderSchema)
    })
  ),
  // One payout row per driver of this subagent with completed jobs; the
  // bank account is masked to its last 4 digits, like the Admin page.
  // earnedCents is the driver's total payout from the jobs, paidCents
  // what the payout ledger already shows as paid to them, amountCents
  // what's still owed; status is "paid" once nothing is owed, with the
  // latest payment date — the same figures the Admin page shows.
  payouts: import_space_sdk.z.array(
    import_space_sdk.z.object({
      driverId: import_space_sdk.z.number().nullable(),
      driverName: import_space_sdk.z.string(),
      driverVehicle: import_space_sdk.z.string(),
      driverPlate: import_space_sdk.z.string(),
      jobs: import_space_sdk.z.number(),
      earnedCents: import_space_sdk.z.number(),
      paidCents: import_space_sdk.z.number(),
      amountCents: import_space_sdk.z.number(),
      status: import_space_sdk.z.string(),
      paidAt: import_space_sdk.z.string().nullable(),
      bankName: import_space_sdk.z.string(),
      bankAccountMasked: import_space_sdk.z.string()
    })
  ),
  // This subagent's drivers' wallet withdrawal requests, newest first,
  // bank account masked. Read-only here — the Admin page decides them.
  withdrawals: import_space_sdk.z.array(
    import_space_sdk.z.object({
      id: import_space_sdk.z.number(),
      driverId: import_space_sdk.z.number(),
      driverName: import_space_sdk.z.string(),
      driverPlate: import_space_sdk.z.string(),
      amountCents: import_space_sdk.z.number(),
      bankName: import_space_sdk.z.string(),
      bankAccountMasked: import_space_sdk.z.string(),
      status: import_space_sdk.z.string(),
      createdAt: import_space_sdk.z.string(),
      decidedAt: import_space_sdk.z.string().nullable()
    })
  ),
  // Per completed order by this subagent's drivers: the fare, the
  // driver's payout, and this subagent's 5% share of the fare.
  earnings: import_space_sdk.z.array(
    import_space_sdk.z.object({
      orderId: import_space_sdk.z.number(),
      driverName: import_space_sdk.z.string(),
      totalCents: import_space_sdk.z.number(),
      discountCents: import_space_sdk.z.number(),
      promoCode: import_space_sdk.z.string(),
      payoutCents: import_space_sdk.z.number(),
      shareCents: import_space_sdk.z.number(),
      deliveredAt: import_space_sdk.z.string().nullable()
    })
  ),
  totals: import_space_sdk.z.object({
    driverCount: import_space_sdk.z.number(),
    completedOrders: import_space_sdk.z.number(),
    earningsCents: import_space_sdk.z.number()
  })
});
const adminAuthResponse = import_space_sdk.z.object({
  ok: import_space_sdk.z.literal(true),
  username: import_space_sdk.z.string(),
  token: import_space_sdk.z.string()
});
const adminDriverLocationsResponse = import_space_sdk.z.object({
  drivers: import_space_sdk.z.array(
    import_space_sdk.z.object({
      id: import_space_sdk.z.number(),
      name: import_space_sdk.z.string(),
      vehicle: import_space_sdk.z.string(),
      plate: import_space_sdk.z.string(),
      lat: import_space_sdk.z.number().nullable(),
      lng: import_space_sdk.z.number().nullable(),
      locationUpdatedAt: import_space_sdk.z.string().nullable()
    })
  )
});
// What adminSetDriverLocation returns: the position the admin placed,
// echoed back with the moment it was recorded, so the Admin page can
// confirm exactly what was saved.
const adminSetDriverLocationResponse = import_space_sdk.z.object({
  ok: import_space_sdk.z.literal(true),
  driverId: import_space_sdk.z.number(),
  lat: import_space_sdk.z.number(),
  lng: import_space_sdk.z.number(),
  updatedAt: import_space_sdk.z.string()
});
const adminOverviewResponse = import_space_sdk.z.object({
  stats: import_space_sdk.z.object({
    ordersToday: import_space_sdk.z.number(),
    totalOrders: import_space_sdk.z.number(),
    totalEarningsCents: import_space_sdk.z.number(),
    // Of the platform's 15% + S$0.50 take: the subagents' 5%-of-fare
    // shares, and what the platform itself keeps (10% + S$0.50 per order).
    subagentSharesCents: import_space_sdk.z.number(),
    adminNetCents: import_space_sdk.z.number(),
    payoutsPendingCents: import_space_sdk.z.number(),
    payoutRequestCount: import_space_sdk.z.number(),
    activeDrivers: import_space_sdk.z.number(),
    totalDrivers: import_space_sdk.z.number(),
    // Dashboard figures computed from dedicated full-table reads (not
    // the 200-row order list below, which can under-count): the fares
    // of orders created today, Singapore time, cancelled excluded; how
    // many orders are still waiting for a driver; and the all-time
    // delivered / cancelled totals behind the completion rate.
    revenueTodayCents: import_space_sdk.z.number(),
    pendingOrders: import_space_sdk.z.number(),
    deliveredOrders: import_space_sdk.z.number(),
    cancelledOrders: import_space_sdk.z.number()
  }),
  // The last 7 Singapore days (oldest first, today last) for the
  // Dashboard's "Orders & revenue" chart: how many orders were created
  // each day, and the sum of their fares with cancelled orders
  // excluded. Built from its own read of every order created in the
  // window, so the 200-row cap on `orders` cannot under-count it.
  last7Days: import_space_sdk.z.array(
    import_space_sdk.z.object({
      dayLabel: import_space_sdk.z.string(),
      dateLabel: import_space_sdk.z.string(),
      orders: import_space_sdk.z.number(),
      revenueCents: import_space_sdk.z.number()
    })
  ),
  orders: import_space_sdk.z.array(orderSchema),
  drivers: import_space_sdk.z.array(
    import_space_sdk.z.object({
      id: import_space_sdk.z.number(),
      name: import_space_sdk.z.string(),
      phone: import_space_sdk.z.string(),
      vehicle: import_space_sdk.z.string(),
      plate: import_space_sdk.z.string(),
      onDuty: import_space_sdk.z.boolean(),
      // Staff approval state: false until an admin approves the driver
      // from the Drivers tab (delivery_drivers.approved).
      approved: import_space_sdk.z.boolean(),
      rejected: import_space_sdk.z.boolean(),
      // Email OTP (2026-12-24): false only for a new driver who has
      // not verified yet; missing column / grandfathered reads true.
      emailVerified: import_space_sdk.z.boolean(),
      createdAt: import_space_sdk.z.string().nullable(),
      // Suspension state (delivery_drivers.suspended / suspended_reason
      // / suspended_at, set by the admin-only suspend / reinstate
      // actions): false / "" / null while the driver is not suspended —
      // and also when the suspension columns have not been added to the
      // database yet, so this overview keeps working either way.
      suspended: import_space_sdk.z.boolean(),
      suspendedReason: import_space_sdk.z.string(),
      suspendedAt: import_space_sdk.z.string().nullable(),
      deliveredJobs: import_space_sdk.z.number(),
      payoutCents: import_space_sdk.z.number(),
      // The subagent this driver belongs to ("" name/code and a null id
      // when they have none). The id is what the Admin page's "Assign to
      // subagent" picker saves through adminAssignDriverSubagent.
      subagentId: import_space_sdk.z.number().nullable(),
      subagentName: import_space_sdk.z.string(),
      subagentCode: import_space_sdk.z.string(),
      // My Job Types for this driver: the vehicle types unlocked for
      // them (the Admin page's unlock control edits exactly this list)
      // and the types they have ON.
      jobTypesUnlocked: import_space_sdk.z.array(import_space_sdk.z.string()),
      jobTypesEnabled: import_space_sdk.z.array(import_space_sdk.z.string()),
      // The driver's full profile record (the bank account number
      // itself never leaves the server — only its masked form, below),
      // so the Admin page's Drivers tab can show the full detail and
      // edit the profile for the driver — drivers themselves can't
      // edit it after sign-up.
      surname: import_space_sdk.z.string(),
      gender: import_space_sdk.z.string(),
      dateOfBirth: import_space_sdk.z.string(),
      // Platform-worker CPF (see ./cpf): opt-in state (false / null
      // until the cpf_opt_in columns exist), cohort (mandatory /
      // opt-in / medisave-only / unknown when DOB is missing), and
      // this calendar month's CPF figures from delivered orders +
      // credited bonuses. Amounts are 0 / rates null for unknown DOB.
      cpfOptIn: import_space_sdk.z.boolean(),
      cpfOptInAt: import_space_sdk.z.string().nullable(),
      cpfCohort: import_space_sdk.z.string(),
      cpfCurrentMonth: import_space_sdk.z.object({
        month: import_space_sdk.z.string(),
        grossCents: import_space_sdk.z.number(),
        bonusCents: import_space_sdk.z.number(),
        netEarningsCents: import_space_sdk.z.number(),
        contributoryNeCents: import_space_sdk.z.number(),
        cashCollectedCents: import_space_sdk.z.number(),
        fedaPercent: import_space_sdk.z.number().nullable(),
        age: import_space_sdk.z.number().nullable(),
        totalRatePercent: import_space_sdk.z.number().nullable(),
        workerRatePercent: import_space_sdk.z.number().nullable(),
        operatorRatePercent: import_space_sdk.z.number().nullable(),
        totalCents: import_space_sdk.z.number(),
        workerCents: import_space_sdk.z.number(),
        operatorCents: import_space_sdk.z.number()
      }),
      email: import_space_sdk.z.string(),
      homeAddress: import_space_sdk.z.string(),
      postalCode: import_space_sdk.z.string(),
      nric: import_space_sdk.z.string(),
      referralCode: import_space_sdk.z.string(),
      referredBy: import_space_sdk.z.string(),
      licenceClasses: import_space_sdk.z.string(),
      jobType: import_space_sdk.z.string(),
      bankName: import_space_sdk.z.string(),
      // The driver's bank account number, masked to its last 4 digits —
      // shown in the full driver detail so staff can check the record
      // before approving. The full number never leaves the server.
      bankAccountMasked: import_space_sdk.z.string(),
      // Document upload status only (no URLs/paths): the signed URLs
      // come from adminDriverDocuments when the admin opens the viewer.
      documents: import_space_sdk.z.array(import_space_sdk.z.object({
        type: import_space_sdk.z.string(),
        label: import_space_sdk.z.string(),
        uploaded: import_space_sdk.z.boolean(),
        uploadedAt: import_space_sdk.z.string().nullable()
      }))
    })
  ),
  documentsSetupRequired: import_space_sdk.z.boolean(),
  // Drivers' profile-change requests, pending first, then done —
  // newest first inside each group. The admin applies a request by
  // editing that driver's profile on the Drivers tab, then marks the
  // request done.
  profileRequests: import_space_sdk.z.array(
    import_space_sdk.z.object({
      id: import_space_sdk.z.number(),
      driverId: import_space_sdk.z.number(),
      driverName: import_space_sdk.z.string(),
      driverPhone: import_space_sdk.z.string(),
      message: import_space_sdk.z.string(),
      status: import_space_sdk.z.string(),
      createdAt: import_space_sdk.z.string(),
      decidedAt: import_space_sdk.z.string().nullable()
    })
  ),
  // The driver profile history: every profile change ever applied,
  // newest first, each with the previous value kept beside the new one
  // (the old record is never overwritten away). Grouped by the Admin
  // page under each driver's card. Bank account numbers appear only
  // masked, as everywhere else.
  profileHistory: import_space_sdk.z.array(
    import_space_sdk.z.object({
      id: import_space_sdk.z.number(),
      driverId: import_space_sdk.z.number(),
      driverName: import_space_sdk.z.string(),
      // "admin" (the admin applied a profile edit) or "driver_bank"
      // (the driver saved their own bank details).
      source: import_space_sdk.z.string(),
      changes: import_space_sdk.z.array(
        import_space_sdk.z.object({ label: import_space_sdk.z.string(), before: import_space_sdk.z.string(), after: import_space_sdk.z.string() })
      ),
      createdAt: import_space_sdk.z.string()
    })
  ),
  // The driver suspension history: every suspend / reinstate event,
  // newest first, kept in the app's own store (the delivery_drivers
  // columns only hold the current state). Grouped by the Admin page
  // under each driver's card as their suspension timeline.
  suspensionHistory: import_space_sdk.z.array(
    import_space_sdk.z.object({
      id: import_space_sdk.z.number(),
      driverId: import_space_sdk.z.number(),
      driverName: import_space_sdk.z.string(),
      // "suspended" or "reinstated".
      action: import_space_sdk.z.string(),
      // The reason the admin gave for the suspension (on a reinstate
      // entry, the reason of the suspension that was lifted).
      reason: import_space_sdk.z.string(),
      createdAt: import_space_sdk.z.string()
    })
  ),
  subagents: import_space_sdk.z.array(
    import_space_sdk.z.object({
      id: import_space_sdk.z.number(),
      name: import_space_sdk.z.string(),
      // The subagent's login username (their phone number for accounts
      // created before usernames existed).
      username: import_space_sdk.z.string(),
      phone: import_space_sdk.z.string(),
      email: import_space_sdk.z.string(),
      code: import_space_sdk.z.string(),
      driverCount: import_space_sdk.z.number(),
      completedOrders: import_space_sdk.z.number(),
      earningsCents: import_space_sdk.z.number(),
      // The Subagent-page sections the admin has ticked for this
      // subagent — the Admin page's tick boxes edit exactly this list.
      permissions: import_space_sdk.z.array(import_space_sdk.z.string())
    })
  ),
  customers: import_space_sdk.z.array(
    import_space_sdk.z.object({
      name: import_space_sdk.z.string(),
      phone: import_space_sdk.z.string(),
      orderCount: import_space_sdk.z.number(),
      totalSpentCents: import_space_sdk.z.number(),
      lastOrderAt: import_space_sdk.z.string().nullable(),
      // This customer's orders, newest first, for the Customers tab's
      // tap-to-expand history.
      orders: import_space_sdk.z.array(customerOrderSchema)
    })
  ),
  payouts: import_space_sdk.z.array(
    import_space_sdk.z.object({
      // The driver account behind these jobs, when the jobs match one
      // (same plate, else same name) — the Approve payout action pays
      // this account. Null for jobs that match no account.
      driverId: import_space_sdk.z.number().nullable(),
      driverName: import_space_sdk.z.string(),
      driverVehicle: import_space_sdk.z.string(),
      driverPlate: import_space_sdk.z.string(),
      jobs: import_space_sdk.z.number(),
      // Total payout earned from the completed jobs, what the payout
      // ledger already shows as paid to this driver, and what is still
      // owed (amountCents = earnedCents − paidCents). Status is "paid"
      // once nothing is still owed, with the latest payment date.
      earnedCents: import_space_sdk.z.number(),
      paidCents: import_space_sdk.z.number(),
      amountCents: import_space_sdk.z.number(),
      status: import_space_sdk.z.string(),
      paidAt: import_space_sdk.z.string().nullable(),
      bankName: import_space_sdk.z.string(),
      // Only the last 4 digits of the driver's bank account ever leave
      // the server ("•••• 6237"); the full number stays in the account.
      bankAccountMasked: import_space_sdk.z.string(),
      // When the driver's most recent payout was sent through HitPay,
      // that transfer's reference and status; null when the latest
      // payout was recorded in the app only.
      hitpayTransferRef: import_space_sdk.z.string().nullable(),
      hitpayTransferStatus: import_space_sdk.z.string().nullable()
    })
  ),
  // Driver wallet withdrawal requests, newest first. Pending ones wait
  // for the admin's decision on the Payments tab; the bank account is
  // masked to its last 4 digits, like the payout rows above.
  withdrawals: import_space_sdk.z.array(
    import_space_sdk.z.object({
      id: import_space_sdk.z.number(),
      driverId: import_space_sdk.z.number(),
      driverName: import_space_sdk.z.string(),
      driverPlate: import_space_sdk.z.string(),
      amountCents: import_space_sdk.z.number(),
      bankName: import_space_sdk.z.string(),
      bankAccountMasked: import_space_sdk.z.string(),
      status: import_space_sdk.z.string(),
      createdAt: import_space_sdk.z.string(),
      decidedAt: import_space_sdk.z.string().nullable()
    })
  ),
  earnings: import_space_sdk.z.array(
    import_space_sdk.z.object({
      orderId: import_space_sdk.z.number(),
      driverName: import_space_sdk.z.string(),
      totalCents: import_space_sdk.z.number(),
      discountCents: import_space_sdk.z.number(),
      promoCode: import_space_sdk.z.string(),
      feeCents: import_space_sdk.z.number(),
      payoutCents: import_space_sdk.z.number(),
      // The three-way split of the fare: the subagent's 5% of the fare
      // (0 when the driver has no subagent), and what the platform keeps
      // after paying it (10% of the fare + the full S$0.50).
      subagentName: import_space_sdk.z.string(),
      subagentShareCents: import_space_sdk.z.number(),
      adminShareCents: import_space_sdk.z.number(),
      deliveredAt: import_space_sdk.z.string().nullable()
    })
  )
});
const setSubagentPermissionsResponse = import_space_sdk.z.object({
  ok: import_space_sdk.z.literal(true),
  // The subagent's ticked sections after the save, in canonical order.
  permissions: import_space_sdk.z.array(import_space_sdk.z.string())
});
const assignDriverSubagentResponse = import_space_sdk.z.object({
  ok: import_space_sdk.z.literal(true),
  // The subagent the driver now belongs to (null when the assignment
  // was removed and the driver has no subagent).
  subagentId: import_space_sdk.z.number().nullable()
});
const orderBookingRequest = quoteRequest.extend({
  // The booking form no longer asks what is being sent; these stay
  // optional so older clients can still send them, defaulting to the
  // same values the form used to submit untouched. (Supabase's order
  // table has no item columns, so they are not stored.)
  itemType: import_space_sdk.z.string().trim().min(1).max(60).default("Parcel"),
  itemWeight: import_space_sdk.z.string().trim().max(30).default(""),
  notes: import_space_sdk.z.string().trim().max(500).default(""),
  senderName: import_space_sdk.z.string().trim().max(80),
  // Contact numbers are required: the driver must be able to reach both
  // the customer (sender) at pickup and the recipient at drop-off.
  senderPhone: import_space_sdk.z.string().trim().min(1, "Add the sender's contact number.").max(30),
  recipientName: import_space_sdk.z.string().trim().max(80),
  recipientPhone: import_space_sdk.z.string().trim().min(1, "Add the recipient's contact number.").max(30),
  paymentMethod: import_space_sdk.z.enum(["Cash", "Card", "Wallet"]),
  // Card details from the HitPay card form, used only when the payment
  // method is "Card" AND HitPay is not connected (the in-app recorded
  // payment). The full number and CVC are validated and then discarded —
  // only the brand and last 4 digits are stored on the order. When
  // HitPay is connected the customer pays on HitPay's own checkout page
  // instead and these stay empty.
  cardName: import_space_sdk.z.string().trim().max(80).default(""),
  cardNumber: import_space_sdk.z.string().trim().max(30).default(""),
  cardExpiry: import_space_sdk.z.string().trim().max(10).default(""),
  cardCvc: import_space_sdk.z.string().trim().max(8).default(""),
  scheduleType: import_space_sdk.z.enum(["now", "later"]),
  scheduledAt: import_space_sdk.z.string().max(40).nullable(),
  // The logged-in customer's session token. The Customer side only
  // opens for a logged-in customer, so bookings carry it and the
  // order is stamped with that customer's account id, which is what
  // puts it in their My Orders. Absent (a caller that predates
  // customer accounts), the order is placed unlinked, as before.
  customerToken: import_space_sdk.z.string().trim().max(200).default("")
});
const AI_REPLIES_SETTING = "ai_admin_replies_enabled";
async function aiRepliesEnabled(ctx) {
  return await (0, import_supabase.getAppSetting)(ctx, AI_REPLIES_SETTING) !== "off";
}
function toClientSender(row, participantRole) {
  if (row.sender === "assistant") return "ai";
  if (row.sender === "admin") return "admin";
  return participantRole;
}
function toSharedSender(sender) {
  if (sender === "ai") return "assistant";
  if (sender === "admin") return "admin";
  return "participant";
}
const adminChatMessageSchema = import_space_sdk.z.object({
  id: import_space_sdk.z.string(),
  sender: import_space_sdk.z.string(),
  body: import_space_sdk.z.string(),
  createdAt: import_space_sdk.z.string(),
  // Fetchable URL of the photo attached to this message (a driver can
  // attach one from their "Message Admin" chat), or null when the
  // message carries no photo.
  photoUrl: import_space_sdk.z.string().nullable()
});
const adminThreadResponse = import_space_sdk.z.object({
  messages: import_space_sdk.z.array(adminChatMessageSchema),
  aiRepliesEnabled: import_space_sdk.z.boolean(),
  adminPresent: import_space_sdk.z.boolean(),
  hasConversation: import_space_sdk.z.boolean()
});
async function toAdminChatMessage(sb, row, participantRole) {
  return {
    id: row.id,
    sender: toClientSender(row, participantRole),
    body: row.body,
    createdAt: row.created_at,
    // The photo bytes live in the shared proof-photos bucket, so a
    // signed URL minted by this server reads them back from either
    // app. One exception:
    // photos the driver app migrated from its own blob store carry a
    // "localblob:" path — those bytes never left that app's storage
    // and cannot be read from here, so the message shows without its
    // picture rather than with a broken image link.
    photoUrl: row.photo_path && !row.photo_path.startsWith("localblob:") ? await sb.signedPhotoUrl(row.photo_path) : null
  };
}
async function toAdminChatMessages(sb, rows, participantRole) {
  return Promise.all(rows.map((row) => toAdminChatMessage(sb, row, participantRole)));
}
async function findAdminConversation(sb, role, participantId) {
  const rows = await sb.select(
    "delivery_admin_conversations",
    `participant_role=eq.${enc(role)}&participant_id=eq.${participantId}&limit=1`
  );
  return rows[0] ?? null;
}
async function findOrCreateAdminConversation(sb, role, participantId, name) {
  const existing = await findAdminConversation(sb, role, participantId);
  if (existing) {
    if ((existing.participant_name ?? "") !== name) {
      const updated = await sb.update(
        "delivery_admin_conversations",
        `id=eq.${enc(existing.id)}`,
        { participant_name: name }
      );
      return updated[0] ?? existing;
    }
    return existing;
  }
  return sb.insert("delivery_admin_conversations", {
    participant_role: role,
    participant_id: participantId,
    participant_name: name
  });
}
async function listAdminMessages(sb, conversationId) {
  return sb.select(
    "delivery_admin_messages",
    `conversation_id=eq.${enc(conversationId)}&order=created_at.asc&limit=300`
  );
}
async function touchAdminConversation(sb, conversationId, extra = {}) {
  await sb.update("delivery_admin_conversations", `id=eq.${enc(conversationId)}`, {
    ...extra,
    updated_at: (/* @__PURE__ */ new Date()).toISOString()
  });
}
async function appendAdminMessage(sb, conversationId, sender, body, photoPath) {
  await sb.insert("delivery_admin_messages", {
    conversation_id: conversationId,
    sender: toSharedSender(sender),
    body,
    photo_path: photoPath ?? null
  });
  await touchAdminConversation(sb, conversationId);
}
async function setConversationFlags(sb, conversationId, flags) {
  const extra = {};
  if (flags.needsAdmin !== void 0) extra.needs_admin = flags.needsAdmin;
  if (flags.adminPresent !== void 0) extra.admin_present = flags.adminPresent;
  await touchAdminConversation(sb, conversationId, extra);
}
async function loadAdminThread(ctx, sb, conversation) {
  return {
    messages: conversation ? await toAdminChatMessages(
      sb,
      await listAdminMessages(sb, conversation.id),
      conversation.participant_role
    ) : [],
    aiRepliesEnabled: await aiRepliesEnabled(ctx),
    adminPresent: conversation ? conversation.admin_present : false,
    hasConversation: conversation != null
  };
}
async function adminParticipantDetail(sb, role, participantId) {
  try {
    if (role === "customer") {
      const rows2 = await sb.select(
        "delivery_customers",
        `id=eq.${participantId}&limit=1`
      );
      const c = rows2[0];
      return c ? `${c.phone} \xB7 ${c.email}` : "";
    }
    const rows = await sb.select(
      "delivery_drivers",
      `id=eq.${participantId}&limit=1`
    );
    const d = rows[0];
    if (!d) return "";
    return [d.phone, d.mode_of_transport ?? "", d.plate_number ?? ""].filter(Boolean).join(" \xB7 ");
  } catch {
    return "";
  }
}
const AI_VEHICLE_NAMES = {
  ebike: "E-bike (small parcel only)",
  motorcycle: "Courier (motorcycle)",
  car: "Car",
  mpv: "MPV",
  van17: "Van 1.7m",
  van24: "Van 2.4m",
  lorry10: "Lorry 10ft",
  lorry14: "Lorry 14ft",
  lorry24: "Lorry 24ft",
  bike_towing: "Bike Towing",
  car_towing: "Car Towing"
};
function aiMoney(cents) {
  return `S$${(cents / 100).toFixed(2)}`;
}
function aiDateTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("en-SG", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit"
  });
}
function aiOrderLine(no, r) {
  const parts = [
    `Order SG-${String(no).padStart(5, "0")}`,
    `status: ${r.status}`,
    `vehicle: ${AI_VEHICLE_NAMES[r.vehicle ?? ""] ?? r.vehicle ?? "not recorded"}`,
    `fare: ${aiMoney(orderTotalCents(r))}`,
    `payment: ${r.payment_method ?? "not recorded"}${r.payment_gateway ? ` via ${r.payment_gateway}` : ""}`,
    `pickup: ${r.pickup_address}`,
    `drop-off: ${r.dropoff_address}`
  ];
  const stops = Array.isArray(r.stops) ? r.stops.length : 0;
  if (stops > 0) parts.push(`extra stops: ${stops}`);
  if (r.driver_name) {
    parts.push(
      `driver: ${r.driver_name}${r.driver_vehicle ? ` (${r.driver_vehicle}${r.driver_plate ? `, plate ${r.driver_plate}` : ""})` : ""}`
    );
  } else if (r.status === "searching") {
    parts.push("driver: none assigned yet \u2014 still searching");
  }
  if (r.scheduled_at) parts.push(`scheduled pickup: ${aiDateTime(r.scheduled_at)}`);
  parts.push(`booked: ${aiDateTime(r.created_at)}`);
  if (r.accepted_at) parts.push(`accepted: ${aiDateTime(r.accepted_at)}`);
  if (r.picked_up_at) parts.push(`picked up: ${aiDateTime(r.picked_up_at)}`);
  if (r.delivered_at) parts.push(`delivered: ${aiDateTime(r.delivered_at)}`);
  if (r.status === "cancelled") {
    parts.push(`cancelled by: ${r.cancelled_by ?? "not recorded"}`);
    if (r.cancel_reason) parts.push(`cancel reason: ${r.cancel_reason}`);
  }
  return parts.join(" \xB7 ");
}
async function customerAiContext(sb, customer) {
  const [rows, numbers] = await Promise.all([
    sb.select(
      "delivery_orders",
      `customer_id=eq.${customer.id}&order=created_at.desc,id.desc&limit=15`
    ),
    orderNumberMap(sb)
  ]);
  const lines = [
    `Sender: a customer of SG Delivery.`,
    `Account: name ${customer.name}; phone ${customer.phone}; email ${customer.email}; customer since ${aiDateTime(customer.created_at)}.`
  ];
  if (rows.length === 0) {
    lines.push("This customer has no orders in the app yet.");
  } else {
    lines.push(`This customer's orders (newest first, ${rows.length} shown):`);
    for (const r of rows) lines.push("- " + aiOrderLine(numbers.get(r.id) ?? 0, r));
  }
  lines.push(
    "How things work for customers: an order is 'searching' until a driver accepts it, then accepted \u2192 at pickup \u2192 picked up \u2192 delivered. Card payments are recorded through HitPay when it is connected. A customer can cancel an order themselves from My Orders before pickup."
  );
  return lines.join("\n");
}
async function driverAiContext(sb, driver) {
  const name = [driver.full_name ?? "", driver.surname ?? ""].filter(Boolean).join(" ").trim();
  const wallet = await loadDriverWallet(sb, driver);
  const [allOrders, numbers] = await Promise.all([
    sb.select("delivery_orders", "order=created_at.desc,id.desc&limit=1000"),
    orderNumberMap(sb)
  ]);
  const mine = allOrders.filter((r) => {
    if (driver.phone && r.driver_phone && r.driver_phone === driver.phone) return true;
    if (driver.plate_number && r.driver_plate && r.driver_plate.toLowerCase() === driver.plate_number.toLowerCase()) {
      return true;
    }
    return name !== "" && (r.driver_name ?? "").toLowerCase() === name.toLowerCase();
  });
  const active = mine.filter((r) => ["accepted", "at_pickup", "picked_up"].includes(r.status));
  const recent = mine.filter((r) => ["delivered", "cancelled"].includes(r.status)).slice(0, 8);
  const lines = [
    `Sender: a driver of SG Delivery.`,
    `Account: name ${name || "not recorded"}; phone ${driver.phone}; email ${driver.email ?? "not recorded"}; vehicle (Mode of Transport): ${driver.mode_of_transport ?? "not recorded"}; plate: ${driver.plate_number ?? "not recorded"}; job type: ${driver.job_type ?? "not recorded"}; on duty now: ${driver.on_duty ? "yes" : "no"}; driver since ${aiDateTime(driver.created_at)}.`,
    `Job types unlocked for this driver: ${driverUnlockedTypes(driver).map((k) => AI_VEHICLE_NAMES[k] ?? k).join(", ") || "none"}. Job types switched ON by the driver: ${driverEnabledTypes(driver).map((k) => AI_VEHICLE_NAMES[k] ?? k).join(", ") || "none"}. Only unlocked types can be switched on; the admin (or the driver's subagent) unlocks more.`,
    `Bank details on file: ${driver.bank_name ? `${driver.bank_name}, account ending ${String(driver.bank_account_number ?? "").slice(-4) || "\u2014"}` : "none saved"}.`,
    `Wallet: earned from completed jobs ${aiMoney(wallet.earnedCents)} (each completed fare minus the platform's 15% + S$0.50); completed jobs: ${wallet.completedJobs}; withdrawal requests pending: ${aiMoney(wallet.pendingCents)}; already paid out: ${aiMoney(wallet.paidCents)}; available to withdraw now: ${aiMoney(wallet.availableCents)}.`
  ];
  if (wallet.withdrawalRows.length > 0) {
    lines.push("This driver's withdrawal requests (newest first):");
    for (const w of wallet.withdrawalRows.slice(0, 8)) {
      lines.push(
        `- ${aiMoney(w.amount_cents)} to ${w.bank_name} (${w.bank_account_masked}) \u2014 status: ${w.status}, requested ${aiDateTime(w.created_at)}${w.decided_at ? `, decided ${aiDateTime(w.decided_at)}` : ""}`
      );
    }
  } else {
    lines.push("This driver has no withdrawal requests yet.");
  }
  if (active.length > 0) {
    lines.push("This driver's active jobs right now:");
    for (const r of active) lines.push("- " + aiOrderLine(numbers.get(r.id) ?? 0, r));
  } else {
    lines.push("This driver has no active jobs right now.");
  }
  if (recent.length > 0) {
    lines.push("This driver's recent finished jobs:");
    for (const r of recent) lines.push("- " + aiOrderLine(numbers.get(r.id) ?? 0, r));
  }
  lines.push(
    "How payouts work for drivers: when a job is delivered, the driver's share (fare minus the platform's 15% + S$0.50) goes into their wallet. From the Wallet tab they can cash out to their saved Singapore bank; the request shows as Pending until the admin approves it on the Admin Payments tab. When HitPay is connected, an approved payout is sent through HitPay to the driver's bank; otherwise it is recorded in the app only."
  );
  return lines.join("\n");
}
const aiReplySchema = import_space_sdk.z.object({
  reply: import_space_sdk.z.string(),
  needsAdmin: import_space_sdk.z.boolean()
});
async function maybeAiReply(ctx, sb, conversation, contextText) {
  if (!await aiRepliesEnabled(ctx)) return;
  const history = await listAdminMessages(sb, conversation.id);
  const transcript = history.slice(-14).map((m) => {
    const who = m.sender === "assistant" ? "SG Delivery assistant (AI)" : m.sender === "admin" ? "Admin (human)" : conversation.participant_role === "customer" ? "Customer" : "Driver";
    const text = m.photo_path ? `[attached a photo you cannot view]${m.body ? ` ${m.body}` : ""}` : m.body;
    return `${who}: ${text}`;
  }).join("\n");
  const system = [
    "You are the SG Delivery assistant, an automated assistant inside the SG Delivery app, answering a message that a customer or driver sent to the admin. You are not a human and never claim to be one; if asked, say you are the automated SG Delivery assistant and the admin can also reply here.",
    "Answer in English, briefly and helpfully, in plain friendly words.",
    "Answer from the real app data provided below and the fare table below. Never invent an order, an order number, a driver, a time, a status or a payout that is not in the data. The only fare figures you may give are estimates computed from the fare table below, or a fare already shown in the data. If neither the data nor the fare table contains the answer, say plainly that you don't have that information.",
    fareContext.fareQuoteContext(),
    "You can only answer questions. You must NEVER cancel or change an order, reassign a driver, change or promise a payout or refund, change any account detail, or promise that any of those will be done. You have no ability to do them.",
    "Profile details (phone number, home address, vehicle plate, name, email, NRIC, licence, job type) can only be changed by the admin \u2014 never by you and never by the driver. If the sender asks for any profile detail to be changed, never say that you have changed it, will change it, or that it is now updated: say that only the admin can change profiles, that the request has been passed to the admin, and that the admin will follow up \u2014 and set needsAdmin to true.",
    "You cannot view photos. If the conversation shows the sender attached a photo, never describe or guess what is in it \u2014 say the admin will look at the photo.",
    "Set needsAdmin to true \u2014 and in the reply say that the admin will follow up \u2014 whenever the sender asks for any action or change (cancelling, reassigning, refunds, payout changes, account or profile changes, complaints that need a decision), or when you cannot answer from the data or the fare table, or when the sender is upset and needs a human. For a straightforward question you can answer from the data, set needsAdmin to false."
  ].join("\n");
  const prompt = [
    "Real app data about the sender (the only facts you may use):",
    contextText,
    "",
    "The conversation so far (oldest first; the last message is the one to answer):",
    transcript,
    "",
    "Write the assistant's reply to the last message."
  ].join("\n");
  try {
    const result = await (0, import_inference.completeInference)(prompt, {
      system,
      schema: aiReplySchema,
      timeout_secs: 12
    });
    const reply = result.reply.trim().slice(0, 2e3);
    if (!reply) throw new Error("empty reply");
    await appendAdminMessage(sb, conversation.id, "ai", reply);
    if (result.needsAdmin) {
      await setConversationFlags(sb, conversation.id, { needsAdmin: true });
    }
  } catch {
    // LLM failure/timeout/no key: ONE holding reply per burst (history
    // already loaded above), flag for admin, invent nothing.
    if (holding.shouldSendHoldingReply(history)) {
      await appendAdminMessage(sb, conversation.id, "ai", holding.HOLDING_REPLY);
    }
    await setConversationFlags(sb, conversation.id, { needsAdmin: true });
  }
}
async function replyToPhotoMessage(ctx, sb, conversation) {
  await setConversationFlags(sb, conversation.id, { needsAdmin: true });
  if (!await aiRepliesEnabled(ctx)) return;
  await appendAdminMessage(
    sb,
    conversation.id,
    "ai",
    "Thanks for sending the photo. I can't view photos, so I've flagged this conversation for the admin \u2014 they'll look at your photo and follow up here."
  );
}
const PROFILE_CHANGE_FIXED_REPLY = "Only the admin can change your profile \u2014 I can't update it from here. I've passed your request to the admin, and they'll follow up with you here once it's done. Your profile stays as it is until the admin makes the change.";
function looksLikeProfileChangeRequest(text) {
  const noun = /\b(phone|number|address|plate|profile|name|email|nric|licen[cs]e|vehicle|job type|date of birth|postal|gender)\b/i;
  const verb = /\b(change|update|edit|new|wrong|correct|replace|switch|amend|different|fix)\b/i;
  return noun.test(text) && verb.test(text);
}
async function handleProfileChangeChatRequest(ctx, sb, conversation, driver, messageText) {
  await createProfileChangeRequest(ctx, sb, driver, messageText);
  await setConversationFlags(sb, conversation.id, { needsAdmin: true });
  if (!await aiRepliesEnabled(ctx)) return;
  await appendAdminMessage(sb, conversation.id, "ai", PROFILE_CHANGE_FIXED_REPLY);
}
const feedbackEntrySchema = import_space_sdk.z.object({
  id: import_space_sdk.z.string(),
  // Who sent it, as stored on the feedback row at send time.
  fromName: import_space_sdk.z.string(),
  fromPhone: import_space_sdk.z.string(),
  // 1–5 stars, or null when the sender gave no rating.
  rating: import_space_sdk.z.number().nullable(),
  message: import_space_sdk.z.string(),
  // The SG order number (creation rank) of the order the feedback is
  // about; null for general feedback with no order, or when the order
  // is no longer in the order list.
  orderNumber: import_space_sdk.z.number().nullable(),
  createdAt: import_space_sdk.z.string()
});
const feedbackResponse = import_space_sdk.z.object({
  customerFeedback: import_space_sdk.z.array(feedbackEntrySchema),
  driverFeedback: import_space_sdk.z.array(feedbackEntrySchema)
});
async function fetchFeedbackRows(sb) {
  try {
    return await sb.select(
      "delivery_feedback",
      "order=created_at.desc,id.desc&limit=500"
    );
  } catch {
    return [];
  }
}
function splitFeedback(rows, numbers, allowCustomer, allowDriver) {
  const entry = (r) => ({
    id: r.id,
    fromName: r.from_name ?? "",
    fromPhone: r.from_phone ?? "",
    rating: typeof r.rating === "number" ? r.rating : null,
    message: r.message ?? "",
    orderNumber: r.order_id ? numbers.get(r.order_id) ?? null : null,
    createdAt: r.created_at
  });
  return {
    customerFeedback: rows.filter((r) => r.from_type === "customer" && allowCustomer(r)).map(entry),
    driverFeedback: rows.filter((r) => r.from_type === "driver" && allowDriver(r)).map(entry)
  };
}
const Actions = {
  // -------------------------------------------------------------------------
  // Supabase connection settings. The admin pastes the project's
  // Publishable key once; it is stored server-side and used for every
  // Supabase call the app makes. The key itself is never sent back to
  // any client — only whether one is saved, whether it currently
  // connects, and its last 4 characters so the admin can recognise it.
  // -------------------------------------------------------------------------
  getSupabaseSettings: (0, import_space_sdk.defineAction)({
    description: "Reports the app's Supabase connection state for the setup notice and the Admin settings screen: whether a Publishable key has been saved, whether Supabase answers with it right now, the project URL, and the saved key's last 4 characters. The key itself is never returned.",
    request: import_space_sdk.z.object({}),
    response: import_space_sdk.z.object({
      configured: import_space_sdk.z.boolean(),
      connected: import_space_sdk.z.boolean(),
      projectUrl: import_space_sdk.z.string(),
      keyHint: import_space_sdk.z.string()
    }),
    async handler(ctx) {
      const key = await (0, import_supabase.getStoredSupabaseKey)(ctx);
      if (!key) {
        return { configured: false, connected: false, projectUrl: import_supabase.SUPABASE_URL, keyHint: "" };
      }
      const connected = await new import_supabase.SupabaseClient(key).probe();
      return {
        configured: true,
        connected,
        projectUrl: import_supabase.SUPABASE_URL,
        keyHint: (0, import_supabase.supabaseKeyHint)(key)
      };
    }
  }),
  saveSupabaseKey: (0, import_space_sdk.defineAction)({
    description: "Saves the Supabase Publishable key the admin pastes into the setup notice or the Admin settings screen. Only a Publishable key is accepted \u2014 the Secret (service_role) key is refused, because it bypasses Row Level Security and must never be stored in this app. The key is tested against Supabase first and only saved when Supabase accepts it. The first save (no key stored yet) needs no login \u2014 nothing can log in before the app is connected; replacing a saved key requires a live admin session token.",
    request: import_space_sdk.z.object({
      key: import_space_sdk.z.string().trim().min(10, "Paste the full Publishable key.").max(400),
      token: import_space_sdk.z.string().max(200).default("")
    }),
    response: import_space_sdk.z.object({ ok: import_space_sdk.z.literal(true), connected: import_space_sdk.z.literal(true) }),
    async handler(ctx, args) {
      const existing = await (0, import_supabase.getStoredSupabaseKey)(ctx);
      if (existing) {
        if (!args.token) {
          throw new Error("Log in as admin to change the saved Supabase key.");
        }
        await requireAdminSession(new import_supabase.SupabaseClient(existing), args.token);
      }
      if (!(0, import_supabase.isSupabasePublishableKey)(args.key)) {
        throw new Error(
          "That is not the Publishable key. Paste the Publishable key from the project's API Keys page (it starts with sb_publishable_). Never paste the Secret key here \u2014 it belongs only in the SUPABASE_SECRET_KEY environment variable on the Render server."
        );
      }
      const candidate = new import_supabase.SupabaseClient(args.key);
      if (!await candidate.probe()) {
        throw new Error(
          "Supabase did not accept that key. Check that you pasted the full Publishable key from the project's API Keys page (it starts with sb_publishable_)."
        );
      }
      await (0, import_supabase.storeSupabaseKey)(ctx, args.key);
      ctx.invalidateQueries();
      return { ok: true, connected: true };
    }
  }),
  // -------------------------------------------------------------------------
  // HitPay connection settings — the admin pastes the HitPay API key and
  // salt here (Settings → HitPay connection), never in chat. They are
  // stored server-side in the app's settings store, tested against
  // HitPay when saved, and never returned in full: the settings screen
  // only ever receives masked hints (first and last few characters).
  // Admin only — every one of these requires a live admin session.
  // -------------------------------------------------------------------------
  getHitPaySettings: (0, import_space_sdk.defineAction)({
    description: "Reports the app's HitPay connection state for the Admin settings screen: whether an API key and salt are saved, whether HitPay accepts the saved API key right now (a live test read), and masked hints of the saved values (first and last few characters only \u2014 the full key and salt are never returned). Requires a live admin session token.",
    request: import_space_sdk.z.object({ token: import_space_sdk.z.string().min(1).max(200) }),
    response: import_space_sdk.z.object({
      saved: import_space_sdk.z.boolean(),
      connected: import_space_sdk.z.boolean(),
      apiKeyMasked: import_space_sdk.z.string(),
      saltMasked: import_space_sdk.z.string()
    }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      await requireAdminSession(sb, args.token);
      await sweepAutoCancel(sb);
      const creds = await hitpayCredentials(ctx);
      if (!creds) {
        return { saved: false, connected: false, apiKeyMasked: "", saltMasked: "" };
      }
      const probe = await probeHitPay(creds.apiKey);
      return {
        saved: true,
        connected: probe === "ok",
        apiKeyMasked: maskSecret(creds.apiKey),
        saltMasked: maskSecret(creds.salt)
      };
    }
  }),
  saveHitPaySettings: (0, import_space_sdk.defineAction)({
    description: "Saves the HitPay API key and salt the admin pastes into the Admin settings screen. The API key is tested against HitPay first (a read that creates nothing) and the pair is only saved when HitPay accepts the key; a refused or unreachable test saves nothing. Replaces any previously saved pair. Requires a live admin session token.",
    request: import_space_sdk.z.object({
      token: import_space_sdk.z.string().min(1).max(200),
      apiKey: import_space_sdk.z.string().trim().min(10, "Paste the full HitPay API key.").max(400),
      salt: import_space_sdk.z.string().trim().min(4, "Paste the full HitPay salt.").max(400)
    }),
    response: import_space_sdk.z.object({ ok: import_space_sdk.z.literal(true), connected: import_space_sdk.z.literal(true) }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      await requireAdminSession(sb, args.token);
      const probe = await probeHitPay(args.apiKey);
      if (probe === "rejected") {
        throw new Error(
          "HitPay didn't accept that API key. Paste the API key from your HitPay dashboard (Settings \u2192 Payment Gateway \u2192 API Keys) and try again \u2014 nothing was saved."
        );
      }
      if (probe === "unreachable") {
        throw new Error(
          "Couldn't reach HitPay to test the key, so nothing was saved. Check the connection and try again in a moment."
        );
      }
      await (0, import_supabase.storeHitPayCredentials)(ctx, args.apiKey, args.salt);
      ctx.invalidateQueries();
      return { ok: true, connected: true };
    }
  }),
  removeHitPaySettings: (0, import_space_sdk.defineAction)({
    description: "Removes the saved HitPay API key and salt, disconnecting HitPay: card payments go back to being recorded in this app only and payouts stay recorded in-app, with no real money moving. Requires a live admin session token.",
    request: import_space_sdk.z.object({ token: import_space_sdk.z.string().min(1).max(200) }),
    response: import_space_sdk.z.object({ ok: import_space_sdk.z.literal(true) }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      await requireAdminSession(sb, args.token);
      await (0, import_supabase.removeHitPayCredentials)(ctx);
      ctx.invalidateQueries();
      return { ok: true };
    }
  }),
  searchAddress: (0, import_space_sdk.defineAction)({
    description: 'Live address autocomplete for Singapore, Google-Maps style: matches partial, lowercase or abbreviated typing (e.g. "852 jurong west", "orchard rd") and returns suggestions with coordinates.',
    request: import_space_sdk.z.object({ query: import_space_sdk.z.string().trim().min(2).max(120) }),
    response: import_space_sdk.z.object({
      results: import_space_sdk.z.array(
        import_space_sdk.z.object({
          address: import_space_sdk.z.string(),
          postal: import_space_sdk.z.string(),
          lat: import_space_sdk.z.number(),
          lng: import_space_sdk.z.number(),
          // Two-line suggestion display: a bold main line (place name or
          // street address) and a dimmer detail line (area + postal code).
          title: import_space_sdk.z.string(),
          detail: import_space_sdk.z.string()
        })
      )
    }),
    async handler(_ctx, args) {
      const query = args.query.trim();
      async function fetchJson(url) {
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), 6e3);
        try {
          const res = await fetch(url, {
            headers: {
              Accept: "application/json",
              "User-Agent": "MuseDeliveryApp/1.0 (personal delivery booking app)"
            },
            signal: ctl.signal
          });
          return await res.json();
        } catch {
          return null;
        } finally {
          clearTimeout(timer);
        }
      }
      async function fromOneMap(q) {
        const url = "https://www.onemap.gov.sg/api/common/elastic/search?searchVal=" + encodeURIComponent(q) + "&returnGeom=Y&getAddrDetails=Y&pageNum=1";
        const raw = await fetchJson(url);
        const list = typeof raw === "object" && raw !== null && Array.isArray(raw.results) ? raw.results : [];
        const out = [];
        for (const r of list) {
          const address = typeof r.ADDRESS === "string" ? r.ADDRESS : "";
          const lat = Number(r.LATITUDE);
          const lng = Number(r.LONGITUDE);
          if (!address || !Number.isFinite(lat) || !Number.isFinite(lng)) continue;
          const postal = typeof r.POSTAL === "string" ? r.POSTAL : "";
          const title = postal ? address.replace(new RegExp(`\\s*SINGAPORE\\s+${postal}\\s*$`, "i"), "").trim() : address;
          out.push({
            address,
            postal,
            lat,
            lng,
            title: titleCase(title),
            detail: postal ? `Singapore ${postal}` : "Singapore"
          });
        }
        return out;
      }
      const SG_BBOX = "103.59,1.21,104.06,1.49";
      async function fromPhoton(q) {
        const url = "https://photon.komoot.io/api/?q=" + encodeURIComponent(q) + "&limit=10&lat=1.3521&lon=103.8198&bbox=" + SG_BBOX + "&lang=en";
        const raw = await fetchJson(url);
        const features = typeof raw === "object" && raw !== null && Array.isArray(raw.features) ? raw.features : [];
        const out = [];
        for (const f of features) {
          const p = typeof f.properties === "object" && f.properties !== null ? f.properties : {};
          const g = typeof f.geometry === "object" && f.geometry !== null ? f.geometry : {};
          const coords = Array.isArray(g.coordinates) ? g.coordinates : [];
          const lng = Number(coords[0]);
          const lat = Number(coords[1]);
          if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
          if (p.countrycode !== "SG") continue;
          const str = (k) => typeof p[k] === "string" ? p[k].trim() : "";
          const postal = str("postcode");
          const streetLine = [str("housenumber"), str("street")].filter(Boolean).join(" ");
          const name = /^\d+$/.test(str("name")) ? "" : str("name");
          const district = str("district") || str("city");
          const nameIsStreet = name.toLowerCase() === streetLine.toLowerCase();
          const title = name && !nameIsStreet ? name : streetLine || name || district;
          if (!title) continue;
          const detailParts = [
            name && !nameIsStreet && streetLine ? streetLine : "",
            district && district.toLowerCase() !== title.toLowerCase() ? district : "",
            postal ? `Singapore ${postal}` : "Singapore"
          ].filter(Boolean);
          const base = [name && !nameIsStreet ? name : "", streetLine].filter(Boolean).join(" ") || title;
          const address = base.toUpperCase().replace(/\s+/g, " ") + (postal ? ` SINGAPORE ${postal}` : " SINGAPORE");
          out.push({ address, postal, lat, lng, title, detail: detailParts.join(" \xB7 ") });
        }
        return out;
      }
      function titleCase(s) {
        return s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
      }
      const ABBREV = {
        rd: "road",
        st: "street",
        ave: "avenue",
        av: "avenue",
        dr: "drive",
        ln: "lane",
        pl: "place",
        ter: "terrace",
        cres: "crescent",
        jln: "jalan",
        lor: "lorong",
        bt: "bukit",
        upp: "upper",
        hwy: "highway",
        blk: ""
      };
      function expandAbbreviations(q) {
        return q.split(/\s+/).map((tok) => {
          const key = tok.toLowerCase().replace(/\.$/, "");
          return key in ABBREV ? ABBREV[key] : tok;
        }).filter(Boolean).join(" ");
      }
      const [oneMapResults, photonResults] = await Promise.all([
        fromOneMap(query),
        fromPhoton(query)
      ]);
      let merged = [...oneMapResults, ...photonResults];
      if (merged.length < 3) {
        const expanded = expandAbbreviations(query);
        if (expanded.toLowerCase() !== query.toLowerCase()) {
          merged = [...merged, ...await fromPhoton(expanded)];
        }
      }
      const seen = /* @__PURE__ */ new Set();
      const results = [];
      for (const r of merged) {
        const key = r.address.toUpperCase();
        if (seen.has(key)) continue;
        seen.add(key);
        results.push(r);
        if (results.length >= 8) break;
      }
      return { results };
    }
  }),
  reverseGeocode: (0, import_space_sdk.defineAction)({
    description: "Turns GPS coordinates into the nearest Singapore street address using OpenStreetMap data, for the booking form's 'use my current location' pickup.",
    request: import_space_sdk.z.object({
      lat: import_space_sdk.z.number().min(-90).max(90),
      lng: import_space_sdk.z.number().min(-180).max(180)
    }),
    response: import_space_sdk.z.object({ address: import_space_sdk.z.string().nullable(), postal: import_space_sdk.z.string() }),
    async handler(_ctx, args) {
      const url = "https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&addressdetails=1&lat=" + encodeURIComponent(String(args.lat)) + "&lon=" + encodeURIComponent(String(args.lng));
      let raw = null;
      try {
        const res = await fetch(url, {
          headers: {
            Accept: "application/json",
            "User-Agent": "MuseDeliveryApp/1.0 (personal delivery booking app)"
          }
        });
        raw = await res.json();
      } catch {
        return { address: null, postal: "" };
      }
      const rec = typeof raw === "object" && raw !== null ? raw : {};
      const a = typeof rec.address === "object" && rec.address !== null ? rec.address : {};
      const part = (k) => typeof a[k] === "string" ? a[k].trim() : "";
      const postal = part("postcode");
      const roadLine = [part("house_number"), part("road")].filter(Boolean).join(" ");
      const placeName = part("building") || part("amenity") || part("tourism") || part("shop");
      let address = "";
      if (roadLine) {
        const named = placeName && !roadLine.toUpperCase().includes(placeName.toUpperCase()) ? `${roadLine} ${placeName}` : roadLine;
        address = named.toUpperCase() + (postal ? ` SINGAPORE ${postal}` : "");
      } else if (typeof rec.display_name === "string") {
        address = rec.display_name.split(",").slice(0, 3).map((s) => s.trim()).filter(Boolean).join(", ");
      }
      return { address: address || null, postal };
    }
  }),
  getQuote: (0, import_space_sdk.defineAction)({
    description: "Computes the upfront delivery price for a route, vehicle, add-ons and delivery speed tier (Regular, Priority or Pooling).",
    request: quoteRequest,
    response: quoteResponse,
    async handler(_ctx, args) {
      return quote([args.pickup, ...args.stops, args.dropoff], args.vehicle, args.addons, args.speed, args.promoCode);
    }
  }),
  createOrder: (0, import_space_sdk.defineAction)({
    description: "Places a delivery order in Supabase and returns its order number and confirmed total. When the booking carries a logged-in customer's session token, the token is verified and the order is stamped with that customer's account id so it belongs to their My Orders. When the payment method is Card and HitPay is not connected, the card details are validated and the payment is recorded as a HitPay gateway payment on the order (brand + last 4 digits + payment reference only \u2014 the full number and CVC are never stored) with no live charge. When HitPay is connected, card payment goes through startHitPayPayment / completeHitPayPayment instead and this action is not used for it.",
    request: orderBookingRequest,
    response: import_space_sdk.z.object({ id: import_space_sdk.z.number(), totalCents: import_space_sdk.z.number(), distanceKm: import_space_sdk.z.number() }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      let customer = null;
      if (args.customerToken) {
        customer = await requireCustomerSession(sb, args.customerToken);
      }
      let card = null;
      let paymentRef = null;
      if (args.paymentMethod === "Card") {
        card = validateCardPayment({
          name: args.cardName,
          number: args.cardNumber,
          expiry: args.cardExpiry,
          cvc: args.cardCvc
        });
        paymentRef = await newPaymentRef(sb);
      }
      const placed = await insertOrderRecord(
        sb,
        {
          pickup: args.pickup,
          stops: args.stops,
          dropoff: args.dropoff,
          vehicle: args.vehicle,
          addons: args.addons,
          speed: args.speed,
          senderName: args.senderName,
          senderPhone: args.senderPhone,
          recipientName: args.recipientName,
          recipientPhone: args.recipientPhone,
          paymentMethod: args.paymentMethod,
          promoCode: args.promoCode,
          scheduleType: args.scheduleType,
          scheduledAt: args.scheduledAt
        },
        customer,
        {
          gateway: card ? "HitPay" : null,
          ref: paymentRef,
          brand: card?.brand ?? null,
          last4: card?.last4 ?? null
        }
      );
      ctx.invalidateQueries();
      return placed;
    }
  }),
  // -------------------------------------------------------------------------
  // HitPay hosted checkout — used for card payments once the admin has
  // saved a HitPay API key (getPaymentGatewayStatus tells the booking
  // page which card flow to show). The customer pays on HitPay's own
  // checkout page; this app never receives a card number in this flow.
  // -------------------------------------------------------------------------
  getPaymentGatewayStatus: (0, import_space_sdk.defineAction)({
    description: "Reports whether card payments currently go through HitPay's hosted checkout: true when the admin has saved a HitPay API key and salt in the Admin settings screen. Only the boolean is returned \u2014 never the key or salt. The booking page uses it to choose between the HitPay checkout and the in-app recorded card form.",
    request: import_space_sdk.z.object({}),
    response: import_space_sdk.z.object({ hitpayConnected: import_space_sdk.z.boolean() }),
    async handler(ctx) {
      const creds = await hitpayCredentials(ctx);
      return { hitpayConnected: creds !== null };
    }
  }),
  startHitPayPayment: (0, import_space_sdk.defineAction)({
    description: "Starts a card payment on HitPay's hosted checkout for a booking: verifies the customer's session, recomputes the fare server-side, creates a real HitPay payment request for that total in SGD (payment method: card) with the saved API key, parks the booking server-side under HitPay's payment request id, and returns the checkout URL for the customer to pay on. No order is placed yet \u2014 completeHitPayPayment places it once HitPay confirms the payment. Fails plainly when HitPay is not connected.",
    request: orderBookingRequest.extend({
      // Where HitPay sends the customer back after its checkout — the
      // app page the customer is booking from.
      redirectUrl: import_space_sdk.z.string().trim().min(1).max(600)
    }),
    response: import_space_sdk.z.object({
      paymentRequestId: import_space_sdk.z.string(),
      checkoutUrl: import_space_sdk.z.string(),
      totalCents: import_space_sdk.z.number()
    }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      const creds = await hitpayCredentials(ctx);
      if (!creds) {
        throw new Error(
          "HitPay isn't connected yet \u2014 card payment can't start. The admin can connect it in Admin \u2192 Settings \u2192 HitPay connection."
        );
      }
      if (!args.customerToken) {
        throw new Error("Log in to pay by card.");
      }
      const customer = await requireCustomerSession(sb, args.customerToken);
      const q = quote([args.pickup, ...args.stops, args.dropoff], args.vehicle, args.addons, args.speed, args.promoCode ?? "");
  if (args.promoCode && q.promoMessage && !args.promoSnapshot) throw new Error(q.promoMessage);
  if (args.promoSnapshot && q.discountCents === 0 && args.promoCode) {
    // Paid snapshot at promo boundary: discount was valid when HitPay started.
    q.discountCents = Math.round(q.fareCents * 0.15);
    q.discountedFareCents = q.fareCents - q.discountCents;
    q.cardFeeCents = Math.round(q.discountedFareCents * 0.028) + 50;
    q.totalCents = q.discountedFareCents;
    q.totalCardCents = q.discountedFareCents + q.cardFeeCents;
    q.promoCode = String(args.promoCode ?? "").trim().toUpperCase() || "SG15";
  }
  const collectCents = args.paymentMethod === "Card" ? q.totalCardCents : q.totalCents;
      const referenceNumber = await newPaymentRef(sb);
      const form = new URLSearchParams();
      form.set("amount", (q.totalCardCents / 100).toFixed(2));
      form.set("currency", "SGD");
      form.append("payment_methods[]", "card");
      form.set("reference_number", referenceNumber);
      form.set("redirect_url", args.redirectUrl);
      form.set("name", args.senderName);
      form.set("email", customer.email);
      form.set("phone", args.senderPhone);
      form.set("purpose", "SG Delivery booking payment");
      let created;
      try {
        created = await hitpayRequest(creds.apiKey, "POST", "/payment-requests", form);
      } catch {
        throw new Error("Couldn't reach HitPay to start the payment. Please try again in a moment.");
      }
      const paymentRequestId = created.data && typeof created.data.id === "string" ? created.data.id : "";
      const checkoutUrl = created.data && typeof created.data.url === "string" ? created.data.url : "";
      if (created.status < 200 || created.status >= 300 || !paymentRequestId || !checkoutUrl) {
        throw new Error(
          "HitPay couldn't start this payment. Check the HitPay connection in Admin \u2192 Settings, then try again."
        );
      }
      const pending = {
        booking: {
          pickup: args.pickup,
          stops: args.stops,
          dropoff: args.dropoff,
          vehicle: args.vehicle,
          addons: args.addons,
          speed: args.speed,
          senderName: args.senderName,
          senderPhone: args.senderPhone,
          recipientName: args.recipientName,
          recipientPhone: args.recipientPhone,
          scheduleType: args.scheduleType,
          scheduledAt: args.scheduledAt,
          promoCode: q.promoCode
        },
        customerId: customer.id,
        totalCents: q.totalCardCents,
        referenceNumber,
        createdAt: (/* @__PURE__ */ new Date()).toISOString()
      };
      await (0, import_supabase.setAppSetting)(ctx, hitpayPendingKey(paymentRequestId), JSON.stringify(pending));
      return { paymentRequestId, checkoutUrl, totalCents: q.totalCardCents };
    }
  }),
  completeHitPayPayment: (0, import_space_sdk.defineAction)({
    description: "Checks a HitPay checkout payment with HitPay itself and, only when HitPay reports it completed for the exact booking amount, places the parked booking as an order paid via HitPay \u2014 HitPay's own payment request id is stored as the order's payment reference. Safe to call repeatedly: once the order exists it is returned again instead of placing a second one. When HitPay has not confirmed the payment, nothing is placed and HitPay's status is returned so the customer can finish paying and check again.",
    request: import_space_sdk.z.object({
      paymentRequestId: import_space_sdk.z.string().trim().min(1).max(120),
      customerToken: import_space_sdk.z.string().trim().min(1).max(200)
    }),
    response: import_space_sdk.z.object({
      placed: import_space_sdk.z.boolean(),
      status: import_space_sdk.z.string(),
      orderId: import_space_sdk.z.number().nullable()
    }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      const customer = await requireCustomerSession(sb, args.customerToken);
      const existing = await sb.select(
        "delivery_orders",
        `payment_reference=eq.${enc(args.paymentRequestId)}&select=id,customer_id&limit=1`
      );
      const existingRow = existing[0];
      if (existingRow) {
        if (existingRow.customer_id !== customer.id) {
          throw new Error("This payment belongs to a different customer account.");
        }
        const numbers = await orderNumberMap(sb);
        return {
          placed: true,
          status: "completed",
          orderId: numbers.get(existingRow.id) ?? null
        };
      }
      const rawPending = await (0, import_supabase.getAppSetting)(ctx, hitpayPendingKey(args.paymentRequestId));
      if (!rawPending) {
        return { placed: false, status: "expired", orderId: null };
      }
      let pending;
      try {
        pending = hitpayPendingSchema.parse(JSON.parse(rawPending));
      } catch {
        return { placed: false, status: "expired", orderId: null };
      }
      if (pending.customerId !== customer.id) {
        throw new Error("This payment belongs to a different customer account.");
      }
      const creds = await hitpayCredentials(ctx);
      if (!creds) {
        throw new Error(
          "HitPay isn't connected anymore \u2014 the admin needs to reconnect it in Admin \u2192 Settings before this payment can be confirmed."
        );
      }
      let check;
      try {
        check = await hitpayRequest(
          creds.apiKey,
          "GET",
          `/payment-requests/${encodeURIComponent(args.paymentRequestId)}`
        );
      } catch {
        throw new Error("Couldn't reach HitPay to check the payment. Please try again in a moment.");
      }
      if (check.status < 200 || check.status >= 300 || !check.data) {
        throw new Error("HitPay couldn't confirm this payment just now. Please try again in a moment.");
      }
      const hitpayStatus = typeof check.data.status === "string" ? check.data.status : "";
      if (hitpayStatus !== "completed") {
        return { placed: false, status: hitpayStatus || "pending", orderId: null };
      }
      const reference = typeof check.data.reference_number === "string" ? check.data.reference_number : "";
      if (reference && reference !== pending.referenceNumber) {
        throw new Error("HitPay's payment doesn't match this booking, so the order hasn't been placed.");
      }
      const amountRaw = check.data.amount;
      const amountCents = typeof amountRaw === "string" || typeof amountRaw === "number" ? Math.round(Number(amountRaw) * 100) : NaN;
      if (!Number.isFinite(amountCents) || amountCents !== pending.totalCents) {
        throw new Error("HitPay's payment amount doesn't match this booking, so the order hasn't been placed.");
      }
      const placed = await insertOrderRecord(
        sb,
        { ...pending.booking, paymentMethod: "Card", promoSnapshot: true },
        customer,
        {
          gateway: "HitPay",
          ref: args.paymentRequestId,
          // The customer paid on HitPay's page, so this app never saw
          // the card — no brand or last 4 digits are stored.
          brand: null,
          last4: null
        }
      );
      await (0, import_supabase.deleteAppSetting)(ctx, hitpayPendingKey(args.paymentRequestId));
      ctx.invalidateQueries();
      return { placed: true, status: "completed", orderId: placed.id };
    }
  }),
  listOrders: (0, import_space_sdk.defineAction)({
    description: "Lists delivery orders from Supabase, newest first.",
    request: import_space_sdk.z.object({ limit: import_space_sdk.z.number().int().positive().max(100).default(50) }),
    response: import_space_sdk.z.object({ orders: import_space_sdk.z.array(orderSchema) }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      await sweepAutoCancel(sb);
      const [rows, numbers, locations] = await Promise.all([
        sb.select(
          "delivery_orders",
          `order=created_at.desc,id.desc&limit=${args.limit}`
        ),
        orderNumberMap(sb),
        fetchLocationMap(sb)
      ]);
      return {
        orders: await Promise.all(rows.map((row) => toOrder(sb, row, numbers.get(row.id) ?? 0, locations.get(row.id))))
      };
    }
  }),
  registerCustomer: (0, import_space_sdk.defineAction)({
    description: "Creates a customer account in Supabase from the sign-up form (name, phone number, email and password \u2014 all starting empty for the customer to fill in) and logs the customer straight in, returning their account and a session token. The phone number and the email are each unique: either one can be used with the password to log in afterwards.",
    request: import_space_sdk.z.object({
      name: import_space_sdk.z.string().trim().min(1, "Enter your name.").max(80),
      phone: import_space_sdk.z.string().trim().min(1, "Enter your phone number.").max(30),
      email: import_space_sdk.z.string().trim().min(1, "Enter your email address.").max(120).refine((v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), "Enter a valid email address."),
      password: import_space_sdk.z.string().min(6, "Use a password of at least 6 characters.").max(100)
    }),
    response: customerAuthResponse,
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      const phone = normalizePhone(args.phone);
      const email = args.email.trim().toLowerCase();
      const byPhone = await sb.select(
        "delivery_customers",
        `phone=eq.${enc(phone)}&limit=1`
      );
      if (byPhone.length > 0) {
        throw new Error(
          "That phone number is already registered. Log in instead \u2014 or use Forgot password if you can't remember it."
        );
      }
      const byEmail = await sb.select(
        "delivery_customers",
        `email=eq.${enc(email)}&limit=1`
      );
      if (byEmail.length > 0) {
        throw new Error(
          "That email address is already registered. Log in instead \u2014 or use Forgot password if you can't remember it."
        );
      }
      const row = await sb.insert("delivery_customers", {
        name: args.name,
        phone,
        email,
        password_hash: await hashCustomerPassword(phone, args.password)
      });
      const token = await createSession(sb, "customer", row.id);
      ctx.invalidateQueries();
      return { customer: toCustomerAccount(row), token };
    }
  }),
  loginCustomer: (0, import_space_sdk.defineAction)({
    description: "Logs a customer in with the phone number or email address on their Supabase account plus their password, returning their account and a session token. The token is what the customer actions (My Orders, placing an order) verify server-side.",
    request: import_space_sdk.z.object({
      loginId: import_space_sdk.z.string().trim().min(1, "Enter your phone number or email address.").max(120),
      password: import_space_sdk.z.string().min(1, "Enter your password.").max(100)
    }),
    response: customerAuthResponse,
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      const row = await findCustomerByLoginId(sb, args.loginId);
      if (!row) {
        throw new Error(
          "No customer account uses that phone number or email yet. Sign up as a new customer first."
        );
      }
      if (row.password_hash !== await hashCustomerPassword(row.phone, args.password)) {
        throw new Error(
          "That password doesn't match this account. Try again, or reset it below."
        );
      }
      const token = await createSession(sb, "customer", row.id);
      return { customer: toCustomerAccount(row), token };
    }
  }),
  resetCustomerPassword: (0, import_space_sdk.defineAction)({
    description: "DISABLED 2026-12-23: direct password reset (login id + new password, no proof of ownership) was removed because anyone who knew the login id could take over the account. Use requestPasswordReset / completePasswordReset — the single-use link emailed to the registered email.",
    request: import_space_sdk.z.object({
      loginId: import_space_sdk.z.string().trim().min(1, "Enter the phone number or email on your account.").max(120),
      newPassword: import_space_sdk.z.string().min(6, "Use a password of at least 6 characters.").max(100)
    }),
    response: import_space_sdk.z.object({ ok: import_space_sdk.z.literal(true) }),
    async handler(ctx, args) {
      throw new Error("Password reset now works by email link. Tap Forgot password and use the link sent to your registered email.");
    }
  }),
  logoutCustomer: (0, import_space_sdk.defineAction)({
    description: "Logs the customer out by revoking the customer session token in Supabase, so it can no longer be used to read their orders or place orders for their account.",
    request: import_space_sdk.z.object({ token: import_space_sdk.z.string().min(1).max(200) }),
    response: import_space_sdk.z.object({ ok: import_space_sdk.z.literal(true) }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      await revokeSession(sb, "customer", args.token);
      return { ok: true };
    }
  }),
  listCustomerOrders: (0, import_space_sdk.defineAction)({
    description: "Lists the logged-in customer's own orders from Supabase, newest first \u2014 only the orders stamped with their account id when they booked. Requires a live customer session token issued by loginCustomer / registerCustomer; orders placed before customer accounts existed belong to no account and are never returned here.",
    request: import_space_sdk.z.object({
      token: import_space_sdk.z.string().min(1).max(200),
      limit: import_space_sdk.z.number().int().positive().max(100).default(50)
    }),
    response: import_space_sdk.z.object({ orders: import_space_sdk.z.array(orderSchema) }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      const customer = await requireCustomerSession(sb, args.token);
      await sweepAutoCancel(sb);
      const [rows, numbers, locations] = await Promise.all([
        sb.select(
          "delivery_orders",
          `customer_id=eq.${customer.id}&order=created_at.desc,id.desc&limit=${args.limit}`
        ),
        orderNumberMap(sb),
        fetchLocationMap(sb)
      ]);
      return {
        orders: await Promise.all(rows.map((row) => toOrder(sb, row, numbers.get(row.id) ?? 0, locations.get(row.id))))
      };
    }
  }),
  cancelOrder: (0, import_space_sdk.defineAction)({
    description: "Cancels an order that has not been picked up yet.",
    request: import_space_sdk.z.object({ id: import_space_sdk.z.number().int().positive() }),
    response: import_space_sdk.z.object({ ok: import_space_sdk.z.literal(true) }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      const { uuid } = await resolveOrderUuid(sb, args.id);
      const row = await fetchOrderByUuid(sb, uuid);
      if (row.status === "picked_up" || row.status === "delivered") {
        throw new Error("This order can no longer be cancelled.");
      }
      if (row.status === "cancelled") return { ok: true };
      await sb.update("delivery_orders", `id=eq.${enc(uuid)}`, {
        status: "cancelled",
        cancelled_by: "customer",
        updated_at: (/* @__PURE__ */ new Date()).toISOString()
      });
      ctx.invalidateQueries();
      return { ok: true };
    }
  }),
  acceptOrder: (0, import_space_sdk.defineAction)({
    description: "Assigns a driver to an order that is still searching for one.",
    request: import_space_sdk.z.object({
      id: import_space_sdk.z.number().int().positive(),
      driverName: import_space_sdk.z.string().trim().min(1).max(80),
      driverVehicle: import_space_sdk.z.string().trim().min(1).max(80),
      driverPlate: import_space_sdk.z.string().trim().min(1).max(20)
    }),
    response: import_space_sdk.z.object({ ok: import_space_sdk.z.literal(true) }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      await sweepAutoCancel(sb);
      const { uuid } = await resolveOrderUuid(sb, args.id);
      const row = await fetchOrderByUuid(sb, uuid);
      if (row.status !== "searching") throw new Error("This job has already been taken.");
      const driverRows = await sb.select(
        "delivery_drivers",
        "order=id.asc&limit=1000"
      );
      const account = driverRows.find((d) => {
        const plate = d.plate_number ?? "";
        return plate !== "" && plate.toLowerCase() === args.driverPlate.toLowerCase();
      }) ?? driverRows.find(
        (d) => (d.full_name ?? "").toLowerCase() === args.driverName.toLowerCase()
      );
      let subagentCode = null;
      if (account?.subagent_id != null) {
        const subs = await sb.select(
          "delivery_subagents",
          `id=eq.${account.subagent_id}&select=code&limit=1`
        );
        subagentCode = subs[0]?.code ?? null;
      }
      const now = (/* @__PURE__ */ new Date()).toISOString();
      await sb.update("delivery_orders", `id=eq.${enc(uuid)}`, {
        status: "accepted",
        driver_name: args.driverName,
        driver_phone: account?.phone ?? null,
        driver_vehicle: args.driverVehicle,
        driver_plate: args.driverPlate,
        subagent_code: subagentCode,
        accepted_at: now,
        updated_at: now
      });
      ctx.invalidateQueries();
      return { ok: true };
    }
  }),
  updateDriverLocation: (0, import_space_sdk.defineAction)({
    description: "Saves the driver's current GPS position on an in-progress order (in Supabase's delivery_driver_locations) so the customer can track the driver live. Called repeatedly by the Driver page while location sharing is on.",
    request: import_space_sdk.z.object({
      id: import_space_sdk.z.number().int().positive(),
      lat: import_space_sdk.z.number().min(-90).max(90),
      lng: import_space_sdk.z.number().min(-180).max(180)
    }),
    response: import_space_sdk.z.object({ ok: import_space_sdk.z.literal(true) }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      const { uuid } = await resolveOrderUuid(sb, args.id);
      const row = await fetchOrderByUuid(sb, uuid);
      if (row.status !== "accepted" && row.status !== "at_pickup" && row.status !== "picked_up") {
        throw new Error("Live location can only be shared while a job is in progress.");
      }
      const existing = await sb.select(
        "delivery_driver_locations",
        `order_id=eq.${enc(uuid)}&select=order_id&limit=1`
      );
      const now = (/* @__PURE__ */ new Date()).toISOString();
      if (existing.length > 0) {
        await sb.update("delivery_driver_locations", `order_id=eq.${enc(uuid)}`, {
          lat: args.lat,
          lng: args.lng,
          updated_at: now
        });
      } else {
        await sb.insert("delivery_driver_locations", {
          order_id: uuid,
          lat: args.lat,
          lng: args.lng,
          updated_at: now
        });
      }
      return { ok: true };
    }
  }),
  uploadPickupPhoto: (0, import_space_sdk.defineAction)({
    description: "Uploads the photo the driver took of the item at pickup to the proof-photos bucket in Supabase Storage and stores its path on the order. Required after arriving, before the item can be marked picked up.",
    request: import_space_sdk.z.object({
      id: import_space_sdk.z.number().int().positive(),
      dataBase64: import_space_sdk.z.string().min(1).max(14e6),
      mimeType: import_space_sdk.z.enum(["image/jpeg", "image/png"])
    }),
    response: import_space_sdk.z.object({ ok: import_space_sdk.z.literal(true) }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      const { uuid } = await resolveOrderUuid(sb, args.id);
      const row = await fetchOrderByUuid(sb, uuid);
      if (row.status !== "at_pickup") {
        throw new Error("The pickup photo can only be taken after you've arrived at pickup.");
      }
      const bytes = Buffer.from(args.dataBase64, "base64");
      if (bytes.length === 0) throw new Error("That photo came through empty. Please try again.");
      if (bytes.length > 10 * 1024 * 1024) throw new Error("That photo is too large. Please try again.");
      const ext = args.mimeType === "image/png" ? "png" : "jpg";
      const path = `pickup-photo/order-${args.id}.${ext}`;
      await sb.uploadPhoto(path, bytes, args.mimeType);
      await sb.update("delivery_orders", `id=eq.${enc(uuid)}`, {
        pickup_photo_path: path,
        updated_at: (/* @__PURE__ */ new Date()).toISOString()
      });
      ctx.invalidateQueries();
      return { ok: true };
    }
  }),
  advanceOrder: (0, import_space_sdk.defineAction)({
    description: "Moves an accepted order to its next delivery stage (arrived, picked up, delivered).",
    request: import_space_sdk.z.object({
      id: import_space_sdk.z.number().int().positive(),
      stage: import_space_sdk.z.enum(["at_pickup", "picked_up", "delivered"])
    }),
    response: import_space_sdk.z.object({ ok: import_space_sdk.z.literal(true) }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      const { uuid } = await resolveOrderUuid(sb, args.id);
      const row = await fetchOrderByUuid(sb, uuid);
      const flow = {
        accepted: "at_pickup",
        at_pickup: "picked_up",
        picked_up: "delivered"
      };
      if (flow[row.status] !== args.stage) {
        throw new Error("That step is not available for this order right now.");
      }
      if (args.stage === "picked_up" && !row.pickup_photo_path) {
        throw new Error("Take a photo of the item at pickup first, then you can start the delivery.");
      }
      if (args.stage === "delivered" && !row.delivery_photo_path) {
        throw new Error(
          "Take a photo at drop-off first \u2014 proof of delivery is required to complete this order."
        );
      }
      const now = (/* @__PURE__ */ new Date()).toISOString();
      const patch = { status: args.stage, updated_at: now };
      if (args.stage === "picked_up") patch.picked_up_at = now;
      if (args.stage === "delivered") patch.delivered_at = now;
      await sb.update("delivery_orders", `id=eq.${enc(uuid)}`, patch);
      ctx.invalidateQueries();
      return { ok: true };
    }
  }),
  uploadDeliveryPhoto: (0, import_space_sdk.defineAction)({
    description: "Uploads the photo the driver takes at drop-off to the proof-photos bucket in Supabase Storage as proof of delivery and stores its path on the order. Required while the order is on the way, before it can be completed.",
    request: import_space_sdk.z.object({
      id: import_space_sdk.z.number().int().positive(),
      dataBase64: import_space_sdk.z.string().min(1).max(14e6),
      mimeType: import_space_sdk.z.enum(["image/jpeg", "image/png"])
    }),
    response: import_space_sdk.z.object({ ok: import_space_sdk.z.literal(true) }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      const { uuid } = await resolveOrderUuid(sb, args.id);
      const row = await fetchOrderByUuid(sb, uuid);
      if (row.status !== "picked_up") {
        throw new Error("The delivery photo can only be taken after the item has been picked up.");
      }
      const bytes = Buffer.from(args.dataBase64, "base64");
      if (bytes.length === 0) throw new Error("That photo came through empty. Please try again.");
      if (bytes.length > 10 * 1024 * 1024) throw new Error("That photo is too large. Please try again.");
      const ext = args.mimeType === "image/png" ? "png" : "jpg";
      const path = `delivery-photo/order-${args.id}.${ext}`;
      await sb.uploadPhoto(path, bytes, args.mimeType);
      await sb.update("delivery_orders", `id=eq.${enc(uuid)}`, {
        delivery_photo_path: path,
        updated_at: (/* @__PURE__ */ new Date()).toISOString()
      });
      ctx.invalidateQueries();
      return { ok: true };
    }
  }),
  driverCancelOrder: (0, import_space_sdk.defineAction)({
    description: "Lets the assigned driver cancel a job they have accepted but not yet picked up, recording the reason for the customer.",
    request: import_space_sdk.z.object({
      id: import_space_sdk.z.number().int().positive(),
      reason: import_space_sdk.z.string().trim().min(1).max(200)
    }),
    response: import_space_sdk.z.object({ ok: import_space_sdk.z.literal(true) }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      const { uuid } = await resolveOrderUuid(sb, args.id);
      const row = await fetchOrderByUuid(sb, uuid);
      if (row.status === "cancelled") return { ok: true };
      if (row.status !== "accepted" && row.status !== "at_pickup") {
        throw new Error("This job can no longer be cancelled by the driver.");
      }
      await sb.update("delivery_orders", `id=eq.${enc(uuid)}`, {
        status: "cancelled",
        cancelled_by: "driver",
        cancel_reason: args.reason,
        updated_at: (/* @__PURE__ */ new Date()).toISOString()
      });
      ctx.invalidateQueries();
      return { ok: true };
    }
  }),
  listMessages: (0, import_space_sdk.defineAction)({
    description: "Lists the in-app chat messages on an order, oldest first.",
    request: import_space_sdk.z.object({ orderId: import_space_sdk.z.number().int().positive() }),
    response: import_space_sdk.z.object({
      messages: import_space_sdk.z.array(
        import_space_sdk.z.object({
          id: import_space_sdk.z.number(),
          sender: import_space_sdk.z.string(),
          body: import_space_sdk.z.string(),
          createdAt: import_space_sdk.z.string()
        })
      )
    }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      const { uuid } = await resolveOrderUuid(sb, args.orderId);
      const rows = await sb.select(
        "delivery_order_messages",
        `order_id=eq.${enc(uuid)}&select=sender_role,body,created_at&order=created_at.asc,id.asc&limit=200`
      );
      return {
        // Message ids in Supabase are uuids; the client numbers the
        // messages of one order by their order in the thread, which is
        // all it ever uses the id for.
        messages: rows.map((m, i) => ({
          id: i + 1,
          sender: m.sender_role,
          body: m.body,
          createdAt: m.created_at
        }))
      };
    }
  }),
  sendMessage: (0, import_space_sdk.defineAction)({
    description: "Sends an in-app chat message on an order, from either the customer or the driver side.",
    request: import_space_sdk.z.object({
      orderId: import_space_sdk.z.number().int().positive(),
      sender: import_space_sdk.z.enum(["customer", "driver"]),
      body: import_space_sdk.z.string().trim().min(1).max(500)
    }),
    response: import_space_sdk.z.object({ ok: import_space_sdk.z.literal(true) }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      const { uuid } = await resolveOrderUuid(sb, args.orderId);
      const row = await fetchOrderByUuid(sb, uuid);
      if (row.status === "cancelled") throw new Error("This order was cancelled, so chat is closed.");
      await sb.insert("delivery_order_messages", {
        order_id: uuid,
        sender_role: args.sender,
        body: args.body
      });
      ctx.invalidateQueries();
      return { ok: true };
    }
  }),
  registerDriver: (0, import_space_sdk.defineAction)({
    description: "Creates a driver account in Supabase from the manual sign-up form: the full driver record (personal details, who referred them, mode of transport and plate, licence classes, job type, bank details) plus a password. The system generates the driver's own referral code \u2014 the driver never types one. The phone number becomes the login id; signing up also logs the driver in and issues their driver session token. An optional subagent code signs the driver up under that subagent.",
    request: import_space_sdk.z.object({
      ...driverRecordFields,
      password: import_space_sdk.z.string().min(6, "Use a password of at least 6 characters.").max(100),
      // Optional: the code of the subagent this driver signs up under.
      // Blank means the driver belongs to no subagent.
      subagentCode: import_space_sdk.z.string().trim().max(30).default("")
    }),
    response: driverSessionResponse,
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      const phone = normalizePhone(args.phone);
      const existing = await fetchDriverByPhone(sb, phone);
      if (existing) {
        throw new Error(
          "That phone number is already registered. Log in instead \u2014 or use Forgot password if you can't remember it."
        );
      }
      let subagentId = null;
      const code = args.subagentCode.trim().toUpperCase();
      if (code) {
        const subs = await sb.select(
          "delivery_subagents",
          `code=eq.${enc(code)}&limit=1`
        );
        const sub = subs[0];
        if (!sub) {
          throw new Error(
            "That subagent code doesn't match any subagent. Check the code with your subagent, or leave it blank to sign up without one."
          );
        }
        subagentId = sub.id;
      }
      const referralCode = await newReferralCode(sb, args.name, args.surname);
      const row = await sb.insert("delivery_drivers", {
        ...recordToColumns({ ...args, referralCode }),
        phone,
        subagent_id: subagentId,
        // New drivers wait for staff approval before they can drive.
        approved: false,
        password_hash: await hashPassword(phone, args.password)
      });
      ctx.invalidateQueries();
      return {
        driver: toDriverAccount(row),
        sessionToken: await createSession(sb, "driver", row.id)
      };
    }
  }),
  updateDriverBankDetails: (0, import_space_sdk.defineAction)({
    description: "Saves a logged-in driver's bank details (bank name and bank account number) from their Profile page \u2014 the only part of the driver record the driver can still edit after sign-up. The profile fields are locked to the driver and are never written by this action; returns the updated record.",
    request: import_space_sdk.z.object({
      driverId: import_space_sdk.z.number().int().positive(),
      bankName: import_space_sdk.z.string().trim().max(80).default(""),
      bankAccount: import_space_sdk.z.string().trim().max(40).default("")
    }),
    response: driverAccountResponse,
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      const before = await fetchDriverById(sb, args.driverId);
      const updated = await sb.update("delivery_drivers", `id=eq.${args.driverId}`, {
        bank_name: args.bankName,
        bank_account_number: args.bankAccount
      });
      const saved = updated[0];
      if (!saved) throw new Error("Could not save your bank details. Please try again.");
      await recordDriverProfileHistory(ctx, before, saved, "driver_bank");
      const next = await ensureDriverReferralCode(sb, saved);
      ctx.invalidateQueries();
      return { driver: toDriverAccount(next) };
    }
  }),
  requestProfileChange: (0, import_space_sdk.defineAction)({
    description: "Sends a driver's profile-change request to the admin: the driver writes what they want changed on their locked profile (a new phone number, address, plate, \u2026) and the message is stored in Supabase's delivery_profile_requests table as Pending, with the driver's name and phone, for the admin to apply from the Admin page's Drivers tab.",
    request: import_space_sdk.z.object({
      driverId: import_space_sdk.z.number().int().positive(),
      message: import_space_sdk.z.string().trim().min(1, "Write what you want changed.").max(1e3)
    }),
    response: import_space_sdk.z.object({ ok: import_space_sdk.z.literal(true), id: import_space_sdk.z.number() }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      const row = await fetchDriverById(sb, args.driverId);
      const saved = await createProfileChangeRequest(ctx, sb, row, args.message);
      ctx.invalidateQueries();
      return { ok: true, id: saved.id };
    }
  }),
  loginDriver: (0, import_space_sdk.defineAction)({
    description: "Logs a driver in with the phone number or email address on their Supabase account plus their password, returning the saved driver details plus a driver session token for this login. A driver who signed up before referral codes existed is given a system-generated one at login, so every driver has their own code.",
    request: import_space_sdk.z.object({
      loginId: import_space_sdk.z.string().trim().min(1, "Enter your phone number or email address.").max(120),
      password: import_space_sdk.z.string().min(1, "Enter your password.").max(100)
    }),
    response: driverSessionResponse,
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      const found = await findDriverByLoginId(sb, args.loginId);
      if (!found) {
        throw new Error(
          "No driver account uses that phone number or email yet. Sign up as a new driver first."
        );
      }
      if (found.password_hash !== await hashPassword(found.phone, args.password)) {
        throw new Error("That password doesn't match this account. Try again, or reset it below.");
      }
      const row = await ensureDriverReferralCode(sb, found);
      return {
        driver: toDriverAccount(row),
        sessionToken: await createSession(sb, "driver", row.id)
      };
    }
  }),
  resetDriverPassword: (0, import_space_sdk.defineAction)({
    description: "DISABLED 2026-12-23: direct password reset (login id + new password, no proof of ownership) was removed because anyone who knew the login id could take over the account. Use requestPasswordReset / completePasswordReset — the single-use link emailed to the registered email.",
    request: import_space_sdk.z.object({
      phone: import_space_sdk.z.string().trim().min(1, "Enter your registered phone number.").max(30),
      newPassword: import_space_sdk.z.string().min(6, "Use a password of at least 6 characters.").max(100)
    }),
    response: import_space_sdk.z.object({ ok: import_space_sdk.z.literal(true) }),
    async handler(ctx, args) {
      throw new Error("Password reset now works by email link. Tap Forgot password and use the link sent to your registered email.");
    }
  }),
  setDriverDuty: (0, import_space_sdk.defineAction)({
    description: "Saves whether a driver is on duty (Go Online / Go offline on the Driver side) in Supabase, so the Admin page can show which drivers are on duty right now.",
    request: import_space_sdk.z.object({
      driverId: import_space_sdk.z.number().int().positive(),
      onDuty: import_space_sdk.z.boolean()
    }),
    response: import_space_sdk.z.object({ ok: import_space_sdk.z.literal(true) }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      await sb.update("delivery_drivers", `id=eq.${args.driverId}`, {
        on_duty: args.onDuty
      });
      ctx.invalidateQueries();
      return { ok: true };
    }
  }),
  saveDriverDutyLocation: (0, import_space_sdk.defineAction)({
    description: "Saves a driver's current GPS position while they are On Duty (in Supabase's delivery_driver_locations, one row per driver keyed by their duty key \u2014 see dutyDriverUuid) so the Admin live driver map shows them from the moment they go On Duty, not only once they start a job. The Driver side calls this with the first fix on going On Duty and repeatedly while they stay On Duty; it is never called while Offline, and a call for a driver whose account is not On Duty saves nothing. Only the Admin page reads these positions, behind the admin session check.",
    request: import_space_sdk.z.object({
      driverId: import_space_sdk.z.number().int().positive(),
      lat: import_space_sdk.z.number().min(-90).max(90),
      lng: import_space_sdk.z.number().min(-180).max(180)
    }),
    response: import_space_sdk.z.object({ ok: import_space_sdk.z.literal(true) }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      const driver = await fetchDriverById(sb, args.driverId);
      if (driver.on_duty !== true && driver.on_duty !== 1) return { ok: true };
      const key = dutyDriverUuid(args.driverId);
      const now = (/* @__PURE__ */ new Date()).toISOString();
      const existing = await sb.select(
        "delivery_driver_locations",
        `driver_id=eq.${enc(key)}&select=order_id&limit=1`
      );
      if (existing.length > 0) {
        await sb.update("delivery_driver_locations", `driver_id=eq.${enc(key)}`, {
          lat: args.lat,
          lng: args.lng,
          updated_at: now
        });
      } else {
        await sb.insert("delivery_driver_locations", {
          // order_id stays null: it is a foreign key to delivery_orders
          // and the driver is on duty, not on a job — a made-up id is
          // rejected by that constraint, which is why duty positions
          // never saved before. The row is keyed by driver_id alone.
          order_id: null,
          driver_id: key,
          lat: args.lat,
          lng: args.lng,
          updated_at: now
        });
      }
      return { ok: true };
    }
  }),
  getDriverAccount: (0, import_space_sdk.defineAction)({
    description: "Re-reads the fields of a driver's record that can change after login, so the Driver side picks up changes saved since the driver logged in: My Job Types unlocks from an admin or their subagent, and the profile details the admin can edit from a profile-change request (name, phone, email, home address, postal code, vehicle, plate, licence classes, job type). The personal profile fields are only served when the caller presents this driver's live session token (issued by loginDriver / registerDriver) and it matches the account id \u2014 otherwise they come back null and only the My Job Types lists and referral code are returned, exactly what this action returned before. The NRIC and bank details are never part of this response. A driver who signed up before referral codes existed is given a system-generated one here, so every driver has a code.",
    request: import_space_sdk.z.object({
      driverId: import_space_sdk.z.number().int().positive(),
      // The driver's session token from login / sign-up. Optional so a
      // login saved before tokens existed still gets the narrow
      // refresh; the personal fields stay null until the next login.
      token: import_space_sdk.z.string().max(200).default("")
    }),
    response: driverRefreshResponse,
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      const row = await ensureDriverReferralCode(sb, await fetchDriverById(sb, args.driverId));
      const account = toDriverAccount(row);
      let authed = false;
      if (args.token) {
        const session = await findSession(sb, "driver", args.token);
        authed = session?.accountId === row.id;
      }
      return {
        driver: {
          id: account.id,
          name: authed ? account.name : null,
          surname: authed ? account.surname : null,
          gender: authed ? account.gender : null,
          dateOfBirth: authed ? account.dateOfBirth : null,
          email: authed ? account.email : null,
          phone: authed ? account.phone : null,
          homeAddress: authed ? account.homeAddress : null,
          postalCode: authed ? account.postalCode : null,
          referredBy: authed ? account.referredBy : null,
          vehicle: authed ? account.vehicle : null,
          plate: authed ? account.plate : null,
          licenceClasses: authed ? account.licenceClasses : null,
          jobType: authed ? account.jobType : null,
          referralCode: account.referralCode,
          jobTypesUnlocked: account.jobTypesUnlocked,
          jobTypesEnabled: account.jobTypesEnabled
        }
      };
    }
  }),
  setDriverJobTypes: (0, import_space_sdk.defineAction)({
    description: "Saves a driver's My Job Types ON/OFF choices in Supabase: the vehicle types they want to receive jobs for. Only types unlocked for the driver (by the admin, or by their subagent) can be ON \u2014 anything else in the request is dropped server-side, so a locked type can never be turned on from the Driver side. The Pickup list then shows only jobs of the ON types. Returns only the driver's two vehicle-type lists, like getDriverAccount.",
    request: import_space_sdk.z.object({
      driverId: import_space_sdk.z.number().int().positive(),
      enabled: import_space_sdk.z.array(import_space_sdk.z.string().trim().min(1).max(30)).max(10)
    }),
    response: driverJobTypesResponse,
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      const row = await fetchDriverById(sb, args.driverId);
      const unlocked = driverUnlockedTypes(row);
      const enabled = VEHICLE_KEYS.filter(
        (k) => unlocked.includes(k) && args.enabled.includes(k)
      );
      const updated = await sb.update("delivery_drivers", `id=eq.${args.driverId}`, {
        job_types_enabled: enabled
      });
      const saved = updated[0];
      if (!saved) throw new Error("Could not save your job types. Please try again.");
      const next = await ensureDriverReferralCode(sb, saved);
      ctx.invalidateQueries();
      return {
        driverId: next.id,
        jobTypesUnlocked: driverUnlockedTypes(next),
        jobTypesEnabled: driverEnabledTypes(next),
        referralCode: next.my_referral_code ?? ""
      };
    }
  }),
  // -------------------------------------------------------------------------
  // Driver pickup-distance choice — the Pickup sidebar on the Driver
  // side, where every driver picks how far away a job's pickup may be:
  // "any" (no limit), "3", "5" or "10" (pickup within that many km of
  // the driver's current GPS position), or "30plus" (pickup 30 km or
  // further away). The choice is a per-driver display preference, not
  // account data, so — like the admin support chat — it lives in the
  // app's own settings store keyed by the driver's Supabase id
  // (delivery_drivers has no column for it and the app cannot add one).
  // The Pickup list itself does the filtering client-side from the
  // driver's live GPS fix; with no fix it does not filter at all.
  // -------------------------------------------------------------------------
  getDriverPickupDistance: (0, import_space_sdk.defineAction)({
    description: "Reads one driver's saved pickup-distance choice for the Pickup sidebar (any / within 3 km / within 5 km / within 10 km / 30 km and above). Defaults to any distance when the driver has never picked one.",
    request: import_space_sdk.z.object({ driverId: import_space_sdk.z.number().int().positive() }),
    response: driverPickupDistanceResponse,
    async handler(ctx, args) {
      const raw = await (0, import_supabase.getAppSetting)(ctx, driverPickupDistanceKey(args.driverId));
      const choice = PICKUP_DISTANCE_CHOICES.find((c) => c === raw) ?? "any";
      return { driverId: args.driverId, choice };
    }
  }),
  saveDriverPickupDistance: (0, import_space_sdk.defineAction)({
    description: "Saves one driver's pickup-distance choice from the Pickup sidebar, so it stays picked for that driver account. The Pickup list then shows only jobs whose pickup is within that distance of the driver's current GPS position (or 30 km and above); with no GPS fix the list is not filtered by distance.",
    request: import_space_sdk.z.object({
      driverId: import_space_sdk.z.number().int().positive(),
      choice: import_space_sdk.z.enum(PICKUP_DISTANCE_CHOICES)
    }),
    response: driverPickupDistanceResponse,
    async handler(ctx, args) {
      await (0, import_supabase.setAppSetting)(ctx, driverPickupDistanceKey(args.driverId), args.choice);
      ctx.invalidateQueries();
      return { driverId: args.driverId, choice: args.choice };
    }
  }),
  // -------------------------------------------------------------------------
  // Driver "heading home" destination — the Pickup tab lets a driver
  // set where they want to end up (their home, or any address they
  // pick from the same address search as the booking page, or any
  // address typed in as-is). The Pickup list then shows only jobs
  // whose final drop-off is near that destination, nearest first.
  // Like the pickup-distance choice, the destination is a per-driver
  // display preference, not account data, so it lives in the app's own
  // settings store keyed by the driver's Supabase id (delivery_drivers
  // has no column for it and the app cannot add one). The destination
  // only ever filters what this driver sees — it never touches any
  // order. The Pickup list does the filtering client-side from the
  // saved coordinates; a destination saved as typed text alone (no
  // coordinates) filters nothing.
  // -------------------------------------------------------------------------
  getDriverDestination: (0, import_space_sdk.defineAction)({
    description: "Reads one driver's saved heading-home destination for the Pickup tab: the address and, when they picked it from the address search, its coordinates. An empty address means no destination is set.",
    request: import_space_sdk.z.object({ driverId: import_space_sdk.z.number().int().positive() }),
    response: driverDestinationResponse,
    async handler(ctx, args) {
      const raw = await (0, import_supabase.getAppSetting)(ctx, driverDestinationKey(args.driverId));
      if (raw) {
        try {
          const parsed = JSON.parse(raw);
          if (typeof parsed.address === "string" && parsed.address.trim() !== "") {
            return {
              driverId: args.driverId,
              address: parsed.address,
              lat: typeof parsed.lat === "number" ? parsed.lat : null,
              lng: typeof parsed.lng === "number" ? parsed.lng : null
            };
          }
        } catch {
        }
      }
      return { driverId: args.driverId, address: "", lat: null, lng: null };
    }
  }),
  saveDriverDestination: (0, import_space_sdk.defineAction)({
    description: "Saves one driver's heading-home destination from the Pickup tab, so it stays set for that driver account; an empty address clears it and brings back the full job list. The Pickup list then shows only jobs whose final drop-off is near the destination, nearest first \u2014 the destination never changes any order.",
    request: import_space_sdk.z.object({
      driverId: import_space_sdk.z.number().int().positive(),
      address: import_space_sdk.z.string().trim().max(300),
      lat: import_space_sdk.z.number().min(-90).max(90).nullable(),
      lng: import_space_sdk.z.number().min(-180).max(180).nullable()
    }),
    response: driverDestinationResponse,
    async handler(ctx, args) {
      if (args.address === "") {
        await (0, import_supabase.setAppSetting)(ctx, driverDestinationKey(args.driverId), "");
        ctx.invalidateQueries();
        return { driverId: args.driverId, address: "", lat: null, lng: null };
      }
      const stored = { address: args.address, lat: args.lat, lng: args.lng };
      await (0, import_supabase.setAppSetting)(ctx, driverDestinationKey(args.driverId), JSON.stringify(stored));
      ctx.invalidateQueries();
      return { driverId: args.driverId, ...stored };
    }
  }),
  // -------------------------------------------------------------------------
  // Driver wallet gateway — the driver's withdrawable balance and their
  // withdrawal requests. Submitting a request holds the amount; the admin
  // decides it on the Admin Payments tab (Paid keeps it deducted,
  // Rejected returns it to the balance). Prototype gateway: requests are
  // recorded in the app only and no real money moves.
  // -------------------------------------------------------------------------
  getDriverWallet: (0, import_space_sdk.defineAction)({
    description: "A driver's wallet gateway view: their payout earnings from completed jobs (each fare minus the platform's 15% + S$0.50), the amount held by pending withdrawal requests, the amount already paid out, the balance still available to withdraw, and their withdrawal requests with their Pending / Paid / Rejected statuses (bank accounts masked).",
    request: import_space_sdk.z.object({ driverId: import_space_sdk.z.number().int().positive() }),
    response: driverWalletResponse,
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      const driver = await fetchDriverById(sb, args.driverId);
      const w = await loadDriverWallet(sb, driver);
      const withdrawals = await Promise.all(
        w.withdrawalRows.map(
          async (row) => toWithdrawal(
            row,
            row.status === "paid" ? await hitPayPayoutTransfer(ctx, row.id) : null
          )
        )
      );
      return {
        earnedCents: w.earnedCents,
        pendingCents: w.pendingCents,
        paidCents: w.paidCents,
        availableCents: w.availableCents,
        completedJobs: w.completedJobs,
        withdrawals
      };
    }
  }),
  getDriverStatements: (0, import_space_sdk.defineAction)({
    description: "The per-job entries behind a driver's Payments statements (Wallet \u2192 Payments): for each of the driver's completed jobs delivered in the last 100 days, the job's number, when it was delivered, its pickup and drop-off, the fare, the platform's share of that fare (15% + S$0.50) and the driver's payout (fare minus the share). The client groups the entries into the daily / weekly (Mon - Sun) / monthly statement periods covering the last 90 days and lists them as payment activity.",
    request: import_space_sdk.z.object({ driverId: import_space_sdk.z.number().int().positive() }),
    response: driverStatementsResponse,
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      const driver = await fetchDriverById(sb, args.driverId);
      const entries = await loadDriverStatementEntries(sb, driver);
      // CPF inputs: credited bonuses + the annual-ceiling running NE
      // (delivered orders since 1 Jan last year, Singapore time, so a
      // statement month early this year still sees last year's tail).
      const sgtYear = new Date(Date.now() + 8 * 60 * 60 * 1e3).getUTCFullYear();
      const [bonusRows, yearOrders] = await Promise.all([
        cpf.fetchBonuses(sb, driver.phone),
        cpf.fetchDeliveredOrdersSince(sb, sgtYear - 1)
      ]);
      const cpfOptIn = driver.cpf_opt_in === true || driver.cpf_opt_in === 1;
      const cpfOptInAt = driver.cpf_opt_in_at ?? null;
      return {
        entries,
        dateOfBirth: driver.date_of_birth ?? "",
        cpfOptIn,
        cpfOptInAt,
        cpfCohort: cpf.cpfCohort({ dateOfBirth: driver.date_of_birth ?? "", cpfOptIn, cpfOptInAt }),
        bonuses: bonusRows.map((b) => ({
          periodType: b.period_type ?? "",
          periodStart: b.period_start ?? "",
          bonusCents: typeof b.bonus_cents === "number" ? Math.round(b.bonus_cents) : 0,
          creditedAt: b.credited_at ?? null
        })),
        cpfAnnualNeBeforeCentsByMonth: cpf.annualNeBeforeByMonth(
          driver,
          deliveredOrdersForDriver(driver, yearOrders),
          bonusRows
        )
      };
    }
  }),
  requestWithdrawal: (0, import_space_sdk.defineAction)({
    description: "Submits a wallet withdrawal request for a driver: the amount (up to their available wallet balance) to be paid to the bank they choose. The request starts Pending \u2014 the amount is held so it cannot be withdrawn twice \u2014 and appears on the Admin Payments tab for an admin to mark Paid or Rejected. Only the masked bank account is stored in Supabase. Prototype gateway: recorded in the app only, no real money moves.",
    request: import_space_sdk.z.object({
      driverId: import_space_sdk.z.number().int().positive(),
      amountCents: import_space_sdk.z.number().int().min(100, "Enter at least S$1.00."),
      bankName: import_space_sdk.z.string().trim().min(1, "Choose the bank to withdraw to.").max(80),
      bankAccount: import_space_sdk.z.string().trim().min(1, "Enter the bank account number.").max(40)
    }),
    response: import_space_sdk.z.object({ ok: import_space_sdk.z.literal(true), id: import_space_sdk.z.number() }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      const driver = await fetchDriverById(sb, args.driverId);
      const w = await loadDriverWallet(sb, driver);
      if (args.amountCents > w.availableCents) {
        throw new Error(
          `You can withdraw up to S$${(w.availableCents / 100).toFixed(2)} \u2014 that's your available wallet balance right now.`
        );
      }
      const row = await sb.insert("delivery_withdrawals", {
        driver_id: driver.id,
        amount_cents: args.amountCents,
        bank_name: args.bankName,
        bank_account_masked: maskBankAccount(args.bankAccount),
        status: "pending"
      });
      ctx.invalidateQueries();
      return { ok: true, id: row.id };
    }
  }),
  decideWithdrawal: (0, import_space_sdk.defineAction)({
    description: "Admin decision on a driver's wallet withdrawal request, from the Admin Payments tab: 'paid' marks it Paid and the amount stays deducted from the driver's wallet balance; 'rejected' marks it Rejected and the amount returns to the driver's available balance. Requires a live admin session token issued by loginAdmin / setupAdmin.",
    request: import_space_sdk.z.object({
      token: import_space_sdk.z.string().min(1).max(200),
      id: import_space_sdk.z.number().int().positive(),
      decision: import_space_sdk.z.enum(["paid", "rejected"])
    }),
    response: import_space_sdk.z.object({ ok: import_space_sdk.z.literal(true) }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      await requireAdminSession(sb, args.token);
      const rows = await sb.select(
        "delivery_withdrawals",
        `id=eq.${args.id}&limit=1`
      );
      const row = rows[0];
      if (!row) throw new Error("Withdrawal request not found.");
      if (row.status !== "pending") {
        throw new Error("This withdrawal request has already been decided.");
      }
      await sb.update("delivery_withdrawals", `id=eq.${args.id}`, {
        status: args.decision,
        decided_at: (/* @__PURE__ */ new Date()).toISOString()
      });
      ctx.invalidateQueries();
      return { ok: true };
    }
  }),
  approvePayout: (0, import_space_sdk.defineAction)({
    description: "Admin approval of one driver's payout on the Admin Payments tab: records the driver's whole still-unpaid payout (their completed jobs' payout shares, less anything already paid out) as Paid, in the same payout ledger the driver Wallet reads \u2014 so the amount stops counting as pending on the Admin page and the driver sees it as Paid out in their Wallet, with the date. The amount is recomputed server-side from the driver's real completed orders; nothing is taken from the caller's word. Blocked while a withdrawal request from this driver is still pending, so the same money can't be paid twice. When HitPay is connected (API key and salt saved in Admin Settings) and the driver has bank details on file, the approval first instructs HitPay \u2014 server-side, with the saved key \u2014 to send the amount in SGD to the driver's bank account via FAST (POST /v1/transfers, funded from the business's HitPay balance), and the transfer's reference and status are recorded on the payout and returned. When HitPay is not connected, the driver has no bank details, or their bank has no known SWIFT code, the payout is recorded as Paid in the app only and the response says plainly that no HitPay transfer was sent and why. When HitPay refuses the transfer or cannot be reached, the action fails and NOTHING is recorded as paid \u2014 the payout stays pending so it can be tried again. Requires a live admin session token issued by loginAdmin / setupAdmin.",
    request: import_space_sdk.z.object({
      token: import_space_sdk.z.string().min(1).max(200),
      driverId: import_space_sdk.z.number().int().positive()
    }),
    response: import_space_sdk.z.object({
      ok: import_space_sdk.z.literal(true),
      amountCents: import_space_sdk.z.number(),
      paidAt: import_space_sdk.z.string(),
      // Whether a real HitPay transfer was sent for this payout, and
      // when it was, HitPay's transfer reference and its status.
      hitpaySent: import_space_sdk.z.boolean(),
      hitpayRef: import_space_sdk.z.string().nullable(),
      hitpayStatus: import_space_sdk.z.string().nullable(),
      // Plain-language note for the admin: where the money went, or why
      // no HitPay transfer was sent.
      note: import_space_sdk.z.string()
    }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      await requireAdminSession(sb, args.token);
      const driver = await fetchDriverById(sb, args.driverId);
      const [deliveredRows, withdrawalRows] = await Promise.all([
        sb.select(
          "delivery_orders",
          "status=eq.delivered&order=created_at.desc&limit=1000"
        ),
        sb.select(
          "delivery_withdrawals",
          `driver_id=eq.${driver.id}&order=id.desc&limit=200`
        )
      ]);
      const mine = deliveredOrdersForDriver(driver, deliveredRows);
      const earnedCents = mine.reduce(
        (sum, r) => sum + (orderTotalCents(r) - platformFeeCents(orderTotalCents(r))),
        0
      );
      const paidCents = withdrawalRows.filter((w) => w.status === "paid").reduce((sum, w) => sum + w.amount_cents, 0);
      const heldCents = withdrawalRows.filter((w) => w.status === "pending").reduce((sum, w) => sum + w.amount_cents, 0);
      const amountCents = earnedCents - paidCents;
      if (amountCents <= 0) {
        throw new Error(
          "There's nothing left to pay out for this driver \u2014 their completed jobs' payouts are already recorded as paid."
        );
      }
      if (heldCents > 0) {
        throw new Error(
          `${driver.full_name ?? "This driver"} has a withdrawal request of S$${(heldCents / 100).toFixed(2)} still pending. Decide that request in Withdrawal requests above first, so the same money isn't paid twice.`
        );
      }
      const bankName = (driver.bank_name ?? "").trim();
      const accountNumber = (driver.bank_account_number ?? "").trim();
      const holderName = (driver.account_holder_name ?? "").trim() || [driver.full_name, driver.surname].map((s) => (s ?? "").trim()).filter(Boolean).join(" ");
      const creds = await hitpayCredentials(ctx);
      let transfer = null;
      let note;
      if (!creds) {
        note = "No HitPay transfer was sent \u2014 HitPay isn't connected yet (Admin \u2192 Settings \u2192 HitPay connection). The payout is recorded as Paid in this app only.";
      } else if (!bankName || !accountNumber) {
        note = "No HitPay transfer was sent \u2014 this driver has no bank details on file, so there's no bank account to send it to. The payout is recorded as Paid in this app only.";
      } else {
        const swift = swiftCodeForBank(bankName);
        if (!swift) {
          note = `No HitPay transfer was sent \u2014 HitPay sends bank payouts by SWIFT/BIC code, and there's no code on record here for ${bankName}. The payout is recorded as Paid in this app only.`;
        } else if (!holderName) {
          note = "No HitPay transfer was sent \u2014 this driver's record has no account holder name for the bank account. The payout is recorded as Paid in this app only.";
        } else if (amountCents < 100 || amountCents > 2e7) {
          note = `No HitPay transfer was sent \u2014 HitPay FAST transfers must be between S$1.00 and S$200,000.00, and this payout is S$${(amountCents / 100).toFixed(2)}. The payout is recorded as Paid in this app only.`;
        } else {
          transfer = await sendHitPayPayout(creds.apiKey, {
            amountCents,
            holderName,
            bankSwiftCode: swift,
            accountNumber
          });
          note = `Sent through HitPay to ${bankName} ${maskBankAccount(accountNumber)} via FAST \u2014 transfer ${transfer.ref} (status: ${transfer.status}). The money comes out of your HitPay balance.`;
        }
      }
      const paidAt = (/* @__PURE__ */ new Date()).toISOString();
      const row = await sb.insert("delivery_withdrawals", {
        driver_id: driver.id,
        amount_cents: amountCents,
        bank_name: driver.bank_name ?? "",
        bank_account_masked: maskBankAccount(driver.bank_account_number ?? ""),
        status: "paid",
        decided_at: paidAt
      });
      if (transfer) {
        await storeHitPayPayoutTransfer(ctx, row.id, transfer);
      }
      ctx.invalidateQueries();
      return {
        ok: true,
        amountCents,
        paidAt,
        hitpaySent: transfer !== null,
        hitpayRef: transfer?.ref ?? null,
        hitpayStatus: transfer?.status ?? null,
        note
      };
    }
  }),
  // -------------------------------------------------------------------------
  // Subagents — their own login (a username or the email address on
  // the account, plus a password — both work as the login id, like
  // the customer and driver logins), separate from the driver login.
  // A subagent
  // signs up with a username and password plus the same full record as
  // the driver sign-up (personal details, referral codes, mode of
  // transport and plate, licence classes, job type, bank details — all
  // starting empty), and gets their own subagent code; drivers join them
  // by entering that code at driver sign-up, or the subagent adds
  // drivers under them directly. The record shows on the subagent's own
  // page and is editable there. On each completed order by one of their
  // drivers the subagent earns 5% of the fare, taken out of the
  // platform's 15% share (the platform keeps 10% + the full S$0.50; the
  // driver keeps 85% of the fare minus S$0.50).
  // -------------------------------------------------------------------------
  registerSubagent: (0, import_space_sdk.defineAction)({
    description: "Creates a subagent account in Supabase from the sign-up form: a username and password for login plus the same full record as the driver sign-up (personal details, who referred them, mode of transport and plate, licence classes, job type, bank details), gives it its own subagent code that drivers enter at sign-up to join them, and generates the subagent's own personal referral code (separate from the subagent join code). The username and the email address on the account are both login ids afterwards, like the customer and driver logins; signing up also logs the subagent in.",
    request: import_space_sdk.z.object({
      username: import_space_sdk.z.string().trim().min(1, "Choose a username.").max(40),
      ...driverRecordFields,
      password: import_space_sdk.z.string().min(6, "Use a password of at least 6 characters.").max(100)
    }),
    response: subagentAuthResponse,
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      const username = args.username.trim();
      const phone = normalizePhone(args.phone);
      const all = await sb.select(
        "delivery_subagents",
        "order=id.asc&limit=1000"
      );
      if (all.some((s) => s.username.toLowerCase() === username.toLowerCase())) {
        throw new Error(
          "That username is already taken by a subagent account. Choose another username, or log in with it."
        );
      }
      if (all.some((s) => (s.phone ?? "") === phone)) {
        throw new Error(
          "That phone number is already registered as a subagent. Log in instead \u2014 or use Forgot password if you can't remember it."
        );
      }
      const email = args.email.trim().toLowerCase();
      if (email && all.some((s) => (s.email ?? "").toLowerCase() === email)) {
        throw new Error(
          "That email address is already registered as a subagent. Log in instead \u2014 or use Forgot password if you can't remember it."
        );
      }
      const referralCode = await newReferralCode(sb, args.name, args.surname);
      const row = await sb.insert("delivery_subagents", {
        ...recordToColumns({ ...args, referralCode }),
        username,
        phone,
        code: await newSubagentCode(sb),
        permissions: ["profile"],
        password_hash: await hashSubagentPassword(username, args.password)
      });
      const token = await createSession(sb, "subagent", row.id);
      ctx.invalidateQueries();
      return { subagent: toSubagentAccount(row), token };
    }
  }),
  updateSubagentProfile: (0, import_space_sdk.defineAction)({
    description: "Saves edits to the logged-in subagent's own record in Supabase from their Profile tab (personal details, who referred them, transport, licence, job type, bank details) and returns the updated record. The subagent's own referral code is system-generated and is never overwritten by this save \u2014 the stored code (or a freshly generated one, for accounts from before referral codes existed) is kept. The username \u2014 the login id the password hash is salted with \u2014 is not editable. Requires a live subagent session token.",
    request: import_space_sdk.z.object({
      token: import_space_sdk.z.string().min(1).max(200),
      ...driverRecordFields
    }),
    response: import_space_sdk.z.object({ subagent: subagentAccountSchema }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      const sessionSub = await requireSubagentSession(sb, args.token);
      const sub = await ensureSubagentReferralCode(sb, sessionSub);
      if (!subagentPermissionsOf(sub).includes("profile")) {
        throw new Error(
          "The admin hasn't ticked Profile for your account, so you can't edit it right now."
        );
      }
      const phone = normalizePhone(args.phone);
      if (phone !== (sub.phone ?? "")) {
        const clash = await sb.select(
          "delivery_subagents",
          `phone=eq.${enc(phone)}&select=id&limit=1`
        );
        if (clash.length > 0) {
          throw new Error("That phone number is already used by another subagent account.");
        }
      }
      const email = args.email.trim();
      if (email && email.toLowerCase() !== (sub.email ?? "").toLowerCase()) {
        const clash = await sb.select(
          "delivery_subagents",
          `email=ilike.${enc(email)}&select=id,email&limit=5`
        );
        if (clash.some(
          (r) => r.id !== sub.id && (r.email ?? "").toLowerCase() === email.toLowerCase()
        )) {
          throw new Error("That email address is already used by another subagent account.");
        }
      }
      const updated = await sb.update("delivery_subagents", `id=eq.${sub.id}`, {
        // The referral code is the system's, not a form field: the
        // stored (ensured) code is written back unchanged.
        ...recordToColumns({ ...args, referralCode: sub.my_referral_code ?? "" }),
        phone
      });
      const next = updated[0];
      if (!next) throw new Error("Could not save your details. Please try again.");
      ctx.invalidateQueries();
      return { subagent: toSubagentAccount(next) };
    }
  }),
  loginSubagent: (0, import_space_sdk.defineAction)({
    description: "Logs a subagent in with the username or the email address on their Supabase subagent account plus their password \u2014 either one works as the login id, like the customer and driver logins \u2014 returning their record (including their subagent code and their own referral code) and a session token. A subagent who signed up before referral codes existed is given a system-generated one at login.",
    request: import_space_sdk.z.object({
      loginId: import_space_sdk.z.string().trim().min(1, "Enter your username or email address.").max(120),
      password: import_space_sdk.z.string().min(1, "Enter your password.").max(100)
    }),
    response: subagentAuthResponse,
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      const all = await sb.select(
        "delivery_subagents",
        "order=id.asc&limit=1000"
      );
      const found = findSubagentByLoginId(all, args.loginId);
      if (!found) {
        throw new Error(
          "No subagent account uses that username or email yet. Sign up as a new subagent first."
        );
      }
      if (found.password_hash !== await hashSubagentPassword(found.username, args.password)) {
        throw new Error("That password doesn't match this account. Try again, or reset it below.");
      }
      const row = await ensureSubagentReferralCode(sb, found);
      const token = await createSession(sb, "subagent", row.id);
      return { subagent: toSubagentAccount(row), token };
    }
  }),
  resetSubagentPassword: (0, import_space_sdk.defineAction)({
    description: "DISABLED 2026-12-23: direct password reset (login id + new password, no proof of ownership) was removed because anyone who knew the login id could take over the account. Use requestPasswordReset / completePasswordReset — the single-use link emailed to the registered email.",
    request: import_space_sdk.z.object({
      loginId: import_space_sdk.z.string().trim().min(1, "Enter your username or email address.").max(120),
      newPassword: import_space_sdk.z.string().min(6, "Use a password of at least 6 characters.").max(100)
    }),
    response: import_space_sdk.z.object({ ok: import_space_sdk.z.literal(true) }),
    async handler(ctx, args) {
      throw new Error("Password reset now works by email link. Tap Forgot password and use the link sent to your registered email.");
    }
  }),
  logoutSubagent: (0, import_space_sdk.defineAction)({
    description: "Logs the subagent out by revoking the subagent session token in Supabase, so it can no longer be used to read subagent data.",
    request: import_space_sdk.z.object({ token: import_space_sdk.z.string().min(1).max(200) }),
    response: import_space_sdk.z.object({ ok: import_space_sdk.z.literal(true) }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      await revokeSession(sb, "subagent", args.token);
      return { ok: true };
    }
  }),
  deleteSubagentAccount: (0, import_space_sdk.defineAction)({
    description: "Permanently deletes the logged-in subagent's own account from Supabase (delivery_subagents) after they re-enter their password to confirm. Every session for the account is revoked, so the subagent is signed out everywhere. Their drivers keep their own accounts, orders and payouts \u2014 the drivers are simply unlinked (delivery_drivers.subagent_id set to null), so past orders and payouts stay in the admin's records with no subagent name, phone number or bank details attached. There is no admin equivalent: the admin account cannot be deleted. Requires a live subagent session token.",
    request: import_space_sdk.z.object({
      token: import_space_sdk.z.string().min(1).max(200),
      password: import_space_sdk.z.string().min(1, "Enter your password to confirm.").max(100)
    }),
    response: import_space_sdk.z.object({ ok: import_space_sdk.z.literal(true) }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      const sub = await requireSubagentSession(sb, args.token);
      if (sub.password_hash !== await hashSubagentPassword(sub.username, args.password)) {
        throw new Error(
          "That password doesn't match your account. Check it and try again \u2014 nothing has been deleted."
        );
      }
      await sb.update("delivery_drivers", `subagent_id=eq.${sub.id}`, {
        subagent_id: null
      });
      await sb.remove(
        "delivery_sessions",
        `role=eq.subagent&account_id=eq.${sub.id}`
      );
      await sb.remove("delivery_subagents", `id=eq.${sub.id}`);
      ctx.invalidateQueries();
      return { ok: true };
    }
  }),
  getSubagentOverview: (0, import_space_sdk.defineAction)({
    description: "Everything the Subagent page shows, for the logged-in subagent only, mirroring the Admin page but scoped to their own drivers: today's order count from their drivers, their total 5% earnings, their drivers' payouts pending and active drivers, the full order list of their drivers' orders (all statuses), their drivers with duty state and payouts, the customers from their drivers' orders, their drivers' payout rows and wallet withdrawal requests (bank accounts masked), and the 5% earnings split per completed order. A subagent never receives other subagents' drivers, orders, customers or payouts, or the platform-wide totals. Each section is further gated by the admin-ticked permissions on the subagent's account: an unticked section's data is never sent (empty lists, zeroed figures), and customer names and phone numbers are blanked out of the orders when Customers is unticked. Requires a live subagent session token issued by loginSubagent / registerSubagent.",
    request: import_space_sdk.z.object({ token: import_space_sdk.z.string().min(1).max(200) }),
    response: subagentOverviewResponse,
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      const sub = await ensureSubagentReferralCode(
        sb,
        await requireSubagentSession(sb, args.token)
      );
      await sweepAutoCancel(sb);
      const [myDrivers, orderRows, withdrawalRows, numbers, locations] = await Promise.all([
        sb.select(
          "delivery_drivers",
          `subagent_id=eq.${sub.id}&order=id.asc&limit=1000`
        ),
        sb.select(
          "delivery_orders",
          "order=created_at.desc,id.desc&limit=500"
        ),
        sb.select(
          "delivery_withdrawals",
          "order=id.desc&limit=100"
        ),
        orderNumberMap(sb),
        fetchLocationMap(sb)
      ]);
      const ownerOf = (o) => myDrivers.find(
        (d) => o.driver_plate && (d.plate_number ?? "") && o.driver_plate.toLowerCase() === (d.plate_number ?? "").toLowerCase()
      ) ?? myDrivers.find(
        (d) => (o.driver_name ?? "").toLowerCase() === (d.full_name ?? "").toLowerCase()
      );
      const mine = orderRows.filter((o) => ownerOf(o) !== void 0);
      const orders = await Promise.all(mine.map(
        (row) => toOrder(sb, row, numbers.get(row.id) ?? 0, locations.get(row.id))
      ));
      const todayStartMs = singaporeTodayStartMs();
      const ordersToday = mine.filter(
        (r) => Date.parse(r.created_at) >= todayStartMs
      ).length;
      const delivered = mine.filter((r) => r.status === "delivered");
      const earnings = delivered.map((r) => ({
        orderId: numbers.get(r.id) ?? 0,
        driverName: r.driver_name ?? "",
        totalCents: orderTotalCents(r),
        discountCents: promoDiscountCents(r),
        promoCode: promoCodeOf(r),
        payoutCents: orderTotalCents(r) - platformFeeCents(orderTotalCents(r)),
        shareCents: subagentShareCents(orderTotalCents(r)),
        deliveredAt: r.delivered_at ?? r.updated_at ?? null
      }));
      const earningsCents = earnings.reduce((sum, e) => sum + e.shareCents, 0);
      const drivers = myDrivers.map((d) => {
        const jobs = delivered.filter((o) => ownerOf(o)?.id === d.id);
        return {
          id: d.id,
          name: d.full_name ?? "",
          phone: d.phone,
          vehicle: d.mode_of_transport ?? "",
          plate: d.plate_number ?? "",
          onDuty: d.on_duty === true || d.on_duty === 1,
          suspended: d.suspended === true || d.suspended === 1,
          deliveredJobs: jobs.length,
          shareCents: jobs.reduce((sum, o) => sum + subagentShareCents(orderTotalCents(o)), 0),
          payoutCents: jobs.reduce(
            (sum, o) => sum + (orderTotalCents(o) - platformFeeCents(orderTotalCents(o))),
            0
          ),
          jobTypesUnlocked: driverUnlockedTypes(d),
          jobTypesEnabled: driverEnabledTypes(d)
        };
      });
      const paidByDriver = /* @__PURE__ */ new Map();
      for (const w of withdrawalRows) {
        if (w.status !== "paid") continue;
        const entry = paidByDriver.get(w.driver_id) ?? { paidCents: 0, lastPaidAt: null };
        entry.paidCents += w.amount_cents;
        if (w.decided_at && (!entry.lastPaidAt || w.decided_at > entry.lastPaidAt)) {
          entry.lastPaidAt = w.decided_at;
        }
        paidByDriver.set(w.driver_id, entry);
      }
      const payouts = drivers.filter((d) => d.deliveredJobs > 0).map((d) => {
        const account = myDrivers.find((m) => m.id === d.id);
        const paid = paidByDriver.get(d.id);
        const paidCents = Math.min(paid?.paidCents ?? 0, d.payoutCents);
        const amountCents = d.payoutCents - paidCents;
        return {
          driverId: d.id,
          driverName: d.name,
          driverVehicle: d.vehicle,
          driverPlate: d.plate,
          jobs: d.deliveredJobs,
          earnedCents: d.payoutCents,
          paidCents,
          amountCents,
          status: amountCents > 0 ? "pending" : "paid",
          paidAt: amountCents === 0 ? paid?.lastPaidAt ?? null : null,
          bankName: account?.bank_name ?? "",
          bankAccountMasked: maskBankAccount(account?.bank_account_number ?? "")
        };
      }).sort((a, b) => b.amountCents - a.amountCents || b.earnedCents - a.earnedCents);
      const payoutsStillOwedCents = payouts.reduce((sum, p) => sum + p.amountCents, 0);
      await Promise.all(mine.flatMap((r) => [
        sb.signedPhotoUrl(r.pickup_photo_path),
        sb.signedPhotoUrl(r.delivery_photo_path || r.dropoff_photo_path)
      ]));
      const customerByKey = /* @__PURE__ */ new Map();
      for (const r of mine) {
        const name = (r.sender_name ?? "").trim();
        const phone = (r.sender_phone ?? "").trim();
        if (!name && !phone) continue;
        const key = (phone || name).toLowerCase();
        const entry = customerByKey.get(key) ?? {
          name,
          phone,
          orderCount: 0,
          totalSpentCents: 0,
          lastMs: 0,
          orders: []
        };
        if (!entry.name && name) entry.name = name;
        if (!entry.phone && phone) entry.phone = phone;
        entry.orderCount += 1;
        if (r.status !== "cancelled") entry.totalSpentCents += orderTotalCents(r) - promoDiscountCents(r);
        entry.lastMs = Math.max(entry.lastMs, Date.parse(r.created_at));
        entry.orders.push(await customerOrderFromRow(sb, r, numbers.get(r.id) ?? 0));
        customerByKey.set(key, entry);
      }
      const customers = [...customerByKey.values()].sort((a, b) => b.orderCount - a.orderCount || b.lastMs - a.lastMs).map((c) => ({
        name: c.name,
        phone: c.phone,
        orderCount: c.orderCount,
        totalSpentCents: c.totalSpentCents,
        lastOrderAt: c.lastMs > 0 ? new Date(c.lastMs).toISOString() : null,
        orders: [...c.orders].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id)
      }));
      const myDriverById = new Map(myDrivers.map((d) => [d.id, d]));
      const withdrawals = withdrawalRows.filter((w) => myDriverById.has(w.driver_id)).map((w) => {
        const driver = myDriverById.get(w.driver_id);
        return {
          id: w.id,
          driverId: w.driver_id,
          driverName: driver?.full_name ?? "Unknown driver",
          driverPlate: driver?.plate_number ?? "",
          amountCents: w.amount_cents,
          bankName: w.bank_name,
          bankAccountMasked: maskBankAccount(w.bank_account_masked),
          status: w.status,
          createdAt: w.created_at,
          decidedAt: w.decided_at
        };
      });
      const perms = subagentPermissionsOf(sub);
      const can = (key) => perms.includes(key);
      const visibleOrders = can("orders") || can("dashboard") ? can("customers") ? orders : orders.map((o) => ({
        ...o,
        senderName: "",
        senderPhone: "",
        recipientName: "",
        recipientPhone: ""
      })) : [];
      const showStats = can("dashboard") || can("payments");
      return {
        subagent: toSubagentAccount(sub),
        stats: showStats ? {
          ordersToday,
          earningsCents,
          payoutsPendingCents: payoutsStillOwedCents,
          payoutRequestCount: payouts.filter((p) => p.status === "pending").length,
          activeDrivers: myDrivers.filter((d) => d.on_duty === true || d.on_duty === 1).length,
          totalDrivers: myDrivers.length
        } : {
          ordersToday: 0,
          earningsCents: 0,
          payoutsPendingCents: 0,
          payoutRequestCount: 0,
          activeDrivers: 0,
          totalDrivers: 0
        },
        drivers: can("drivers") ? drivers : [],
        orders: visibleOrders,
        customers: can("customers") ? customers : [],
        payouts: can("payments") ? payouts : [],
        withdrawals: can("payments") ? withdrawals : [],
        earnings: can("payments") ? earnings : [],
        totals: can("payments") ? {
          driverCount: myDrivers.length,
          completedOrders: earnings.length,
          earningsCents
        } : { driverCount: 0, completedOrders: 0, earningsCents: 0 }
      };
    }
  }),
  getAdminFeedback: (0, import_space_sdk.defineAction)({
    description: `All feedback sent from the customer and driver apps (the delivery_feedback table), split into the customer list and the driver list, newest first: each entry's star rating, message, sender name and phone, date, and the SG order number when the feedback is about an order. Read-only \u2014 replies go through the Message Admin chat. The delivery_feedback table is new and may not exist in the project yet; until it does, this returns two empty lists (the tab shows "No feedback yet") instead of an error. Requires a live admin session token issued by loginAdmin / setupAdmin.`,
    request: import_space_sdk.z.object({ token: import_space_sdk.z.string().min(1).max(200) }),
    response: feedbackResponse,
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      await requireAdminSession(sb, args.token);
      const rows = await fetchFeedbackRows(sb);
      const numbers = rows.some((r) => r.order_id) ? await orderNumberMap(sb) : /* @__PURE__ */ new Map();
      return splitFeedback(rows, numbers, () => true, () => true);
    }
  }),
  getSubagentFeedback: (0, import_space_sdk.defineAction)({
    description: "The Feedback tab for the logged-in subagent, scoped to their own drivers: driver feedback sent by their drivers only, and customer feedback only when it is about an order one of their drivers took (matched to the driver account the same way as the subagent overview \u2014 same plate, else same name). General customer feedback with no order is admin-only and is never sent. Newest first; read-only. Until the delivery_feedback table exists in the project, this returns two empty lists instead of an error. Requires a live subagent session token issued by loginSubagent / registerSubagent.",
    request: import_space_sdk.z.object({ token: import_space_sdk.z.string().min(1).max(200) }),
    response: feedbackResponse,
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      const sub = await requireSubagentSession(sb, args.token);
      const [myDrivers, rows, orderRows] = await Promise.all([
        sb.select(
          "delivery_drivers",
          `subagent_id=eq.${sub.id}&order=id.asc&limit=1000`
        ),
        fetchFeedbackRows(sb),
        sb.select(
          "delivery_orders",
          "order=created_at.desc,id.desc&limit=500"
        )
      ]);
      const ownerOf = (o) => myDrivers.find(
        (d) => o.driver_plate && (d.plate_number ?? "") && o.driver_plate.toLowerCase() === (d.plate_number ?? "").toLowerCase()
      ) ?? myDrivers.find(
        (d) => (o.driver_name ?? "").toLowerCase() === (d.full_name ?? "").toLowerCase()
      );
      const myOrderIds = new Set(
        orderRows.filter((o) => ownerOf(o) !== void 0).map((o) => o.id)
      );
      const myDriverIds = new Set(myDrivers.map((d) => d.id));
      const numbers = rows.some((r) => r.order_id) ? await orderNumberMap(sb) : /* @__PURE__ */ new Map();
      return splitFeedback(
        rows,
        numbers,
        (r) => r.order_id != null && myOrderIds.has(r.order_id),
        (r) => r.from_id != null && myDriverIds.has(r.from_id)
      );
    }
  }),
  subagentAddDriver: (0, import_space_sdk.defineAction)({
    description: "Adds a driver under the logged-in subagent: creates the driver account in Supabase from the full driver record plus a password, already linked to this subagent, so the driver can log in on the Driver side with their phone number and password. The system generates the new driver's own referral code, like at driver sign-up. Requires a live subagent session token.",
    request: import_space_sdk.z.object({
      token: import_space_sdk.z.string().min(1).max(200),
      ...driverRecordFields,
      password: import_space_sdk.z.string().min(6, "Use a password of at least 6 characters.").max(100)
    }),
    response: driverAccountResponse,
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      const sub = await requireSubagentSession(sb, args.token);
      if (!subagentPermissionsOf(sub).includes("add")) {
        throw new Error(
          "The admin hasn't ticked Add driver for your account, so you can't add drivers right now."
        );
      }
      const phone = normalizePhone(args.phone);
      const existing = await fetchDriverByPhone(sb, phone);
      if (existing) {
        throw new Error(
          "That phone number is already registered as a driver. The driver can log in on the Driver side instead."
        );
      }
      const referralCode = await newReferralCode(sb, args.name, args.surname);
      const row = await sb.insert("delivery_drivers", {
        ...recordToColumns({ ...args, referralCode }),
        phone,
        subagent_id: sub.id,
        // Drivers added by a subagent also wait for staff approval
        // before they can drive.
        approved: false,
        password_hash: await hashPassword(phone, args.password)
      });
      ctx.invalidateQueries();
      return { driver: toDriverAccount(row) };
    }
  }),
  subagentSetDriverJobTypeUnlocks: (0, import_space_sdk.defineAction)({
    description: "Saves which vehicle types are unlocked for one of the logged-in subagent's own drivers (the Subagent page's Drivers tab unlock control). The driver can only turn ON unlocked types on their My Job Types page; locking a type turns it OFF for them. A subagent can only change unlocks for drivers under them \u2014 anyone else's driver is refused. Requires a live subagent session token and the admin-ticked Drivers section.",
    request: import_space_sdk.z.object({
      token: import_space_sdk.z.string().min(1).max(200),
      driverId: import_space_sdk.z.number().int().positive(),
      unlocked: import_space_sdk.z.array(import_space_sdk.z.string().trim().min(1).max(30)).max(10)
    }),
    response: jobTypeUnlocksResponse,
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      const sub = await requireSubagentSession(sb, args.token);
      if (!subagentPermissionsOf(sub).includes("drivers")) {
        throw new Error(
          "The admin hasn't ticked Drivers for your account, so you can't change driver job types right now."
        );
      }
      const row = await fetchDriverById(sb, args.driverId);
      if (row.subagent_id !== sub.id) {
        throw new Error("That driver isn't one of yours.");
      }
      const result = await saveDriverUnlockedTypes(sb, row, args.unlocked);
      ctx.invalidateQueries();
      return { ok: true, ...result };
    }
  }),
  // -------------------------------------------------------------------------
  // Admin — the SGDELIVERY backend-staff page. It has its own login (an
  // admin username + password), separate from driver accounts. The first
  // admin account is set up from the Admin login page itself; afterwards
  // the master admin (that original, first account) can add further
  // admin accounts from Settings, and every admin account logs in with
  // its own username and password. Only a salted SHA-256 hash of the
  // password is stored, salted with the username.
  // -------------------------------------------------------------------------
  adminStatus: (0, import_space_sdk.defineAction)({
    description: "Reports whether the SGDELIVERY admin account has been set up in Supabase yet, so the Admin login page can offer first-time setup or ask for the admin username and password.",
    request: import_space_sdk.z.object({}),
    response: import_space_sdk.z.object({ configured: import_space_sdk.z.boolean() }),
    async handler(ctx) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      const rows = await sb.select(
        "delivery_admins",
        "select=id&limit=1"
      );
      return { configured: rows.length > 0 };
    }
  }),
  setupAdmin: (0, import_space_sdk.defineAction)({
    description: "Creates the one SGDELIVERY admin account (username + password) in Supabase the first time the Admin page is used, and logs the admin in. The username is the account's one login id and may itself be an email address, in which case the admin logs in with that email. Refused once an admin account exists.",
    request: import_space_sdk.z.object({
      username: import_space_sdk.z.string().trim().min(1, "Enter an admin username.").max(120),
      password: import_space_sdk.z.string().min(6, "Use a password of at least 6 characters.").max(100)
    }),
    response: adminAuthResponse,
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      const existing = await sb.select(
        "delivery_admins",
        "select=id&limit=1"
      );
      if (existing.length > 0) {
        throw new Error("The admin account is already set up \u2014 log in with its username and password.");
      }
      const username = args.username.trim();
      const row = await sb.insert("delivery_admins", {
        username,
        password_hash: await hashAdminPassword(username, args.password)
      });
      const token = await createSession(sb, "admin", row.id);
      ctx.invalidateQueries();
      return { ok: true, username, token };
    }
  }),
  loginAdmin: (0, import_space_sdk.defineAction)({
    description: "Logs backend staff into the Admin page with an admin login id and password. Each admin account has one login id (its username); where that username is an email address \u2014 as the live admin accounts' are \u2014 the admin logs in with that email address. The login id is matched case-insensitively against every admin account, so admins added by the master admin sign in the same way, with the same full admin rights.",
    request: import_space_sdk.z.object({
      loginId: import_space_sdk.z.string().trim().min(1, "Enter the admin username or email address.").max(120),
      password: import_space_sdk.z.string().min(1, "Enter the admin password.").max(100)
    }),
    response: adminAuthResponse,
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      const rows = await fetchAdminAccounts(sb);
      if (rows.length === 0) {
        throw new Error("No admin account has been set up yet \u2014 create one first.");
      }
      const loginId = args.loginId.trim().toLowerCase();
      const row = rows.find((r) => r.username.toLowerCase() === loginId);
      if (!row) {
        throw new Error("That username or email doesn't match an admin account.");
      }
      if (row.password_hash !== await hashAdminPassword(row.username, args.password)) {
        throw new Error("That password doesn't match the admin account. Try again.");
      }
      const token = await createSession(sb, "admin", row.id);
      return { ok: true, username: row.username, token };
    }
  }),
  resetAdminPassword: (0, import_space_sdk.defineAction)({
    description: "DISABLED 2026-12-23: direct password reset (login id + new password, no proof of ownership) was removed because anyone who knew the login id could take over the account. Use requestPasswordReset / completePasswordReset — the single-use link emailed to the registered email.",
    request: import_space_sdk.z.object({
      loginId: import_space_sdk.z.string().trim().min(1, "Enter the admin username or email address.").max(120),
      newPassword: import_space_sdk.z.string().min(6, "Use a password of at least 6 characters.").max(100)
    }),
    response: import_space_sdk.z.object({ ok: import_space_sdk.z.literal(true) }),
    async handler(ctx, args) {
      throw new Error("Password reset now works by email link. Tap Forgot password and use the link sent to your registered email.");
    }
  }),
  updateAdminCredentials: (0, import_space_sdk.defineAction)({
    description: "Changes the admin username and/or password from the Admin page's Settings tab. Requires a live admin session and the current password; the new password is optional (blank keeps the current one). Returns the admin username after the change so the page can show it.",
    request: import_space_sdk.z.object({
      token: import_space_sdk.z.string().min(1).max(200),
      currentPassword: import_space_sdk.z.string().min(1, "Enter your current password.").max(100),
      newUsername: import_space_sdk.z.string().trim().min(1, "Enter an admin username.").max(120),
      newPassword: import_space_sdk.z.string().max(100)
    }),
    response: import_space_sdk.z.object({ ok: import_space_sdk.z.literal(true), username: import_space_sdk.z.string() }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      const session = await findSession(sb, "admin", args.token);
      if (!session || session.accountId == null) {
        throw new Error("Your admin session has expired \u2014 log out and log in again.");
      }
      const rows = await sb.select(
        "delivery_admins",
        `id=eq.${session.accountId}&select=id,username,password_hash&limit=1`
      );
      const row = rows[0];
      if (!row) throw new Error("Admin account not found.");
      if (row.password_hash !== await hashAdminPassword(row.username, args.currentPassword)) {
        throw new Error("That current password doesn't match the admin account. Try again.");
      }
      const newUsername = args.newUsername.trim();
      const password = args.newPassword ? args.newPassword : null;
      if (password !== null && password.length < 6) {
        throw new Error("Use a new password of at least 6 characters.");
      }
      if (newUsername === row.username && password === null) {
        throw new Error("Nothing changed \u2014 enter a new username or a new password.");
      }
      const finalPassword = password ?? args.currentPassword;
      await sb.update("delivery_admins", `id=eq.${row.id}`, {
        username: newUsername,
        password_hash: await hashAdminPassword(newUsername, finalPassword)
      });
      ctx.invalidateQueries();
      return { ok: true, username: newUsername };
    }
  }),
  listAdminAccounts: (0, import_space_sdk.defineAction)({
    description: "Lists every SGDELIVERY admin account (email / username and when it was added, oldest first) for the Admin Settings 'Admin accounts' section, and says whether the signed-in admin is the master admin \u2014 the original, first admin account \u2014 since only the master admin sees the Add admin form. Requires a live admin session; no password hashes are ever returned.",
    request: import_space_sdk.z.object({ token: import_space_sdk.z.string().min(1).max(200) }),
    response: import_space_sdk.z.object({
      accounts: import_space_sdk.z.array(
        import_space_sdk.z.object({
          id: import_space_sdk.z.number(),
          username: import_space_sdk.z.string(),
          createdAt: import_space_sdk.z.string(),
          isMaster: import_space_sdk.z.boolean()
        })
      ),
      viewerIsMaster: import_space_sdk.z.boolean()
    }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      const session = await findSession(sb, "admin", args.token);
      if (!session || session.accountId == null) {
        throw new Error("Your admin session has expired \u2014 log out and log in again.");
      }
      const rows = await fetchAdminAccounts(sb);
      const master = rows[0];
      return {
        accounts: rows.map((r) => ({
          id: r.id,
          username: r.username,
          createdAt: r.created_at,
          isMaster: master != null && r.id === master.id
        })),
        viewerIsMaster: master != null && session.accountId === master.id
      };
    }
  }),
  addAdminAccount: (0, import_space_sdk.defineAction)({
    description: "Adds a new SGDELIVERY admin account from Admin Settings: an email address (stored as the account's username, so the new admin signs in with that email) and a password, hashed exactly like the existing admin login. Only the master admin \u2014 the original, first admin account \u2014 may add admins; any other admin session (and any subagent) is refused server-side. The email must not already belong to an admin account (matched case-insensitively). The new admin has the same full admin rights, except adding further admins.",
    request: import_space_sdk.z.object({
      token: import_space_sdk.z.string().min(1).max(200),
      email: import_space_sdk.z.string().trim().min(1, "Enter the new admin's email address.").max(120),
      password: import_space_sdk.z.string().min(6, "Use a password of at least 6 characters.").max(100)
    }),
    response: import_space_sdk.z.object({ ok: import_space_sdk.z.literal(true), username: import_space_sdk.z.string() }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      const session = await findSession(sb, "admin", args.token);
      if (!session || session.accountId == null) {
        throw new Error("Your admin session has expired \u2014 log out and log in again.");
      }
      const rows = await fetchAdminAccounts(sb);
      const master = rows[0];
      if (!master) {
        throw new Error("No admin account has been set up yet \u2014 create one first.");
      }
      if (session.accountId !== master.id) {
        throw new Error("Only the main admin account can add new admins.");
      }
      const email = args.email.trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        throw new Error("Enter a valid email address for the new admin.");
      }
      if (rows.some((r) => r.username.toLowerCase() === email.toLowerCase())) {
        throw new Error("That email address is already an admin account.");
      }
      await sb.insert("delivery_admins", {
        username: email,
        password_hash: await hashAdminPassword(email, args.password)
      });
      ctx.invalidateQueries();
      return { ok: true, username: email };
    }
  }),
  logoutAdmin: (0, import_space_sdk.defineAction)({
    description: "Logs the admin out by revoking the admin session token in Supabase, so it can no longer be used to read admin data.",
    request: import_space_sdk.z.object({ token: import_space_sdk.z.string().min(1).max(200) }),
    response: import_space_sdk.z.object({ ok: import_space_sdk.z.literal(true) }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      await revokeSession(sb, "admin", args.token);
      return { ok: true };
    }
  }),
  getAdminOverview: (0, import_space_sdk.defineAction)({
    description: "Everything the Admin page shows, computed live from the app's real orders and driver accounts in Supabase: today's order count (Singapore time), platform earnings and driver payouts pending from completed orders (platform keeps 15% + S$0.50 per completed order; a subagent's driver earns the subagent 5% of the fare out of that share, so the platform keeps 10% + S$0.50), drivers on duty and which subagent each driver belongs to, the subagent list with their 5% earnings, plus the full order list, customer list (from the orders' sender details), per-driver payout requests (bank account masked to its last 4 digits, what's already been paid out netted off, ready for the admin's Approve payout on the Admin page), driver wallet withdrawal requests awaiting an approve / reject decision, per-order earnings with the three-way split, each driver's full profile record (bank account number excluded) for the admin's profile editor, the drivers' profile-change requests (pending first), the driver profile history \u2014 every applied profile change with the previous values kept \u2014 each driver's suspension state (suspended, reason, since when; all clear when the suspension columns have not been added to the database yet), and the suspension history of suspend / reinstate events. It also returns the Dashboard's last-7-days orders-and-revenue aggregate, today's revenue (cancelled excluded), the count of orders still waiting for a driver, and the all-time delivered / cancelled totals behind the completion rate \u2014 each from its own dedicated read, so the order list's 200-row cap cannot under-count them. Each order also carries its ERP pass-through charges \u2014 the gantry crossings recorded from the driver's GPS after pickup, with gantry name, crossing time and amount, plus their total in cents \u2014 which sit on top of the fare, go 100% to the driver and are never part of the fare split; both read empty until the ERP columns are added to delivery_orders and a crossing is recorded. Requires a live admin session token issued by loginAdmin / setupAdmin; anonymous calls are refused.",
    request: import_space_sdk.z.object({ token: import_space_sdk.z.string().min(1).max(200) }),
    response: adminOverviewResponse,
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      await requireAdminSession(sb, args.token);
      const weekStartMs = singaporeTodayStartMs() - 6 * 24 * 60 * 60 * 1e3;
      const [orderRows, driverRows, subagentRows, withdrawalRows, profileRequestRows, numbers, locations, weekRows, searchingRows, deliveredCountRows, cancelledCountRows, driverDocuments, cpfOrderRows, cpfBonusRows] = await Promise.all([
        sb.select(
          "delivery_orders",
          "order=created_at.desc,id.desc&limit=200"
        ),
        sb.select("delivery_drivers", "order=id.asc&limit=1000"),
        sb.select("delivery_subagents", "order=id.asc&limit=1000"),
        sb.select(
          "delivery_withdrawals",
          "order=id.desc&limit=100"
        ),
        sb.select(
          "delivery_profile_requests",
          "order=created_at.desc,id.desc&limit=200"
        ),
        orderNumberMap(sb),
        fetchLocationMap(sb),
        sb.select(
          "delivery_orders",
          `select=created_at,status,fare_cents,price&created_at=gte.${new Date(weekStartMs).toISOString()}&order=created_at.asc&limit=10000`
        ),
        sb.select(
          "delivery_orders",
          "select=id&status=eq.searching&limit=10000"
        ),
        sb.select(
          "delivery_orders",
          "select=id&status=eq.delivered&limit=100000"
        ),
        sb.select(
          "delivery_orders",
          "select=id&status=eq.cancelled&limit=100000"
        ),
        fetchDriverDocumentRows(sb),
        // Platform-worker CPF: this year's delivered orders + credited
        // bonuses (guarded reads in ./cpf — missing ERP columns or
        // bonuses table degrade to 0, never break the overview).
        cpf.fetchDeliveredOrdersSince(sb, new Date(Date.now() + 8 * 60 * 60 * 1e3).getUTCFullYear()),
        cpf.fetchBonuses(sb)
      ]);
      for (let i = 0; i < driverRows.length; i++) {
        const d = driverRows[i];
        if (d && !(d.my_referral_code ?? "").trim()) {
          driverRows[i] = await ensureDriverReferralCode(sb, d);
        }
      }
      for (let i = 0; i < subagentRows.length; i++) {
        const s = subagentRows[i];
        if (s && !(s.my_referral_code ?? "").trim()) {
          subagentRows[i] = await ensureSubagentReferralCode(sb, s);
        }
      }
      const orders = await Promise.all(orderRows.map(
        (row) => toOrder(sb, row, numbers.get(row.id) ?? 0, locations.get(row.id))
      ));
      const subagentById = new Map(subagentRows.map((s) => [s.id, s]));
      const accountForOrder = (driverName, driverPlate) => driverRows.find(
        (d) => driverPlate && (d.plate_number ?? "") && driverPlate.toLowerCase() === (d.plate_number ?? "").toLowerCase()
      ) ?? driverRows.find(
        (d) => (driverName ?? "").toLowerCase() === (d.full_name ?? "").toLowerCase()
      );
      const subagentForOrder = (driverName, driverPlate) => {
        const account = accountForOrder(driverName, driverPlate);
        return account?.subagent_id != null ? subagentById.get(account.subagent_id) : void 0;
      };
      const todayStartMs = singaporeTodayStartMs();
      const ordersToday = weekRows.filter(
        (r) => Date.parse(r.created_at) >= todayStartMs
      ).length;
      const DAY_MS = 24 * 60 * 60 * 1e3;
      const last7Days = Array.from({ length: 7 }, (_, i) => {
        const start = weekStartMs + i * DAY_MS;
        const end = start + DAY_MS;
        const dayRows = weekRows.filter((r) => {
          const t = Date.parse(r.created_at);
          return t >= start && t < end;
        });
        const midday = new Date(start + 12 * 60 * 60 * 1e3);
        return {
          dayLabel: new Intl.DateTimeFormat("en-SG", {
            timeZone: "Asia/Singapore",
            weekday: "short"
          }).format(midday),
          dateLabel: new Intl.DateTimeFormat("en-SG", {
            timeZone: "Asia/Singapore",
            day: "numeric",
            month: "short"
          }).format(midday),
          orders: dayRows.length,
          revenueCents: dayRows.filter((r) => r.status !== "cancelled").reduce((sum, r) => sum + orderTotalCents(r) - promoDiscountCents(r), 0)
        };
      });
      const revenueTodayCents = last7Days[6]?.revenueCents ?? 0;
      const delivered = orderRows.filter((r) => r.status === "delivered");
      let totalEarningsCents = 0;
      let subagentSharesCents = 0;
      let payoutsPendingCents = 0;
      const earningsWithRows = delivered.map((r) => {
        const totalCents = orderTotalCents(r);
        const feeCents = platformFeeCents(totalCents);
        const payoutCents = totalCents - feeCents;
        const sub = subagentForOrder(r.driver_name, r.driver_plate);
        const shareCents = sub ? subagentShareCents(totalCents) : 0;
        totalEarningsCents += feeCents - promoDiscountCents(r);
        subagentSharesCents += shareCents;
        return {
          row: r,
          entry: {
            orderId: numbers.get(r.id) ?? 0,
            driverName: r.driver_name ?? "",
            totalCents,
            discountCents: promoDiscountCents(r),
            promoCode: promoCodeOf(r),
            feeCents,
            payoutCents,
            subagentName: sub?.full_name ?? "",
            subagentShareCents: shareCents,
            adminShareCents: feeCents - shareCents - promoDiscountCents(r),
            deliveredAt: r.delivered_at ?? r.updated_at ?? null
          }
        };
      });
      const earnings = earningsWithRows.map((x) => x.entry);
      const paidByDriver = /* @__PURE__ */ new Map();
      for (const w of withdrawalRows) {
        if (w.status !== "paid") continue;
        const entry = paidByDriver.get(w.driver_id) ?? {
          paidCents: 0,
          lastPaidAt: null,
          lastPaidRowId: null
        };
        entry.paidCents += w.amount_cents;
        if (w.decided_at && (!entry.lastPaidAt || w.decided_at > entry.lastPaidAt)) {
          entry.lastPaidAt = w.decided_at;
          entry.lastPaidRowId = w.id;
        }
        paidByDriver.set(w.driver_id, entry);
      }
      const hitpayByDriver = /* @__PURE__ */ new Map();
      for (const [driverId, info] of paidByDriver) {
        if (info.lastPaidRowId == null) continue;
        const t = await hitPayPayoutTransfer(ctx, info.lastPaidRowId);
        if (t) hitpayByDriver.set(driverId, t);
      }
      const payoutByKey = /* @__PURE__ */ new Map();
      for (const { row, entry: e } of earningsWithRows) {
        const account = accountForOrder(e.driverName, row.driver_plate);
        const key = account ? `driver:${account.id}` : `${(e.driverName || "Unassigned driver").toLowerCase()}|${(row.driver_plate ?? "").toLowerCase()}`;
        const group = payoutByKey.get(key) ?? {
          driverId: account?.id ?? null,
          driverName: account?.full_name || e.driverName || "Unassigned driver",
          driverVehicle: account?.mode_of_transport || row.driver_vehicle || "",
          driverPlate: account?.plate_number || row.driver_plate || "",
          jobs: 0,
          earnedCents: 0,
          bankName: account?.bank_name ?? "",
          bankAccountMasked: maskBankAccount(account?.bank_account_number ?? "")
        };
        group.jobs += 1;
        group.earnedCents += e.payoutCents;
        payoutByKey.set(key, group);
      }
      const payouts = [...payoutByKey.values()].map((g) => {
        const paid = g.driverId != null ? paidByDriver.get(g.driverId) : void 0;
        const paidCents = Math.min(paid?.paidCents ?? 0, g.earnedCents);
        const amountCents = g.earnedCents - paidCents;
        const transfer = g.driverId != null ? hitpayByDriver.get(g.driverId) : void 0;
        return {
          ...g,
          amountCents,
          paidCents,
          status: amountCents > 0 ? "pending" : "paid",
          paidAt: amountCents === 0 ? paid?.lastPaidAt ?? null : null,
          hitpayTransferRef: transfer?.ref ?? null,
          hitpayTransferStatus: transfer?.status ?? null
        };
      }).sort((a, b) => b.amountCents - a.amountCents || b.earnedCents - a.earnedCents);
      payoutsPendingCents = payouts.reduce((sum, p) => sum + p.amountCents, 0);
      const cpfSummaries = cpf.currentMonthSummaries(driverRows, cpfOrderRows, cpfBonusRows);
      const drivers = driverRows.map((d) => {
        const mine = earningsWithRows.filter(({ row, entry: e }) => {
          const plate = row.driver_plate;
          return plate !== null && plate !== "" && (d.plate_number ?? "") !== "" && plate.toLowerCase() === (d.plate_number ?? "").toLowerCase() || e.driverName.toLowerCase() === (d.full_name ?? "").toLowerCase();
        }).map((x) => x.entry);
        const sub = d.subagent_id != null ? subagentById.get(d.subagent_id) : void 0;
        return {
          id: d.id,
          name: d.full_name ?? "",
          phone: d.phone,
          vehicle: d.mode_of_transport ?? "",
          plate: d.plate_number ?? "",
          onDuty: d.on_duty === true || d.on_duty === 1,
          approved: d.approved === true || d.approved === 1,
          rejected: d.rejected === true || d.rejected === 1,
          emailVerified: !("email_verified_at" in d) || Boolean(d.email_verified_at),
          createdAt: d.created_at ?? null,
          // Suspension: a missing column (SQL not run yet) reads as
          // not suspended, so the overview never breaks over it.
          suspended: d.suspended === true || d.suspended === 1,
          suspendedReason: d.suspended_reason ?? "",
          suspendedAt: d.suspended_at ?? null,
          deliveredJobs: mine.length,
          payoutCents: mine.reduce((sum, e) => sum + e.payoutCents, 0),
          subagentId: d.subagent_id ?? null,
          subagentName: sub?.full_name ?? "",
          subagentCode: sub?.code ?? "",
          jobTypesUnlocked: driverUnlockedTypes(d),
          jobTypesEnabled: driverEnabledTypes(d),
          // The driver's full profile record, so the Admin page can edit
          // it (drivers can't edit their own profile after sign-up —
          // they send a profile-change request instead) and so staff can
          // read the whole sign-up record in the full driver detail
          // before approving. The bank account number itself never
          // leaves the server — only its masked form (last 4 digits) is
          // included, as on the payout cards, and the admin editor
          // never touches the driver's bank details.
          surname: d.surname ?? "",
          gender: d.gender ?? "",
          dateOfBirth: d.date_of_birth ?? "",
          cpfOptIn: d.cpf_opt_in === true || d.cpf_opt_in === 1,
          cpfOptInAt: d.cpf_opt_in_at ?? null,
          cpfCohort: cpf.cpfCohort({
            dateOfBirth: d.date_of_birth ?? "",
            cpfOptIn: d.cpf_opt_in === true || d.cpf_opt_in === 1,
            cpfOptInAt: d.cpf_opt_in_at ?? null
          }),
          cpfCurrentMonth: (() => {
            const c = cpfSummaries.get(d.id);
            return {
              month: c.month,
              grossCents: c.grossCents,
              bonusCents: c.bonusCents,
              netEarningsCents: c.netEarningsCents,
              contributoryNeCents: c.contributoryNeCents,
              cashCollectedCents: c.cashCollectedCents,
              fedaPercent: c.fedaPercent,
              age: c.age,
              totalRatePercent: c.totalRatePercent,
              workerRatePercent: c.workerRatePercent,
              operatorRatePercent: c.operatorRatePercent,
              totalCents: c.totalCents,
              workerCents: c.workerCents,
              operatorCents: c.operatorCents
            };
          })(),
          email: d.email ?? "",
          homeAddress: d.home_address ?? "",
          postalCode: d.postal_code ?? "",
          nric: maskNricValue(d.nric_id ?? ""),
          referralCode: d.my_referral_code ?? "",
          referredBy: d.referred_by ?? "",
          licenceClasses: licencesToText(d.licences),
          jobType: d.job_type ?? "",
          bankName: d.bank_name ?? "",
          bankAccountMasked: maskBankAccount(d.bank_account_number ?? ""),
          documents: documentStatusesFor(driverDocuments.rows, d.id)
        };
      });
      const profileRequests = [
        ...profileRequestRows.filter((r) => r.status === "pending"),
        ...profileRequestRows.filter((r) => r.status !== "pending")
      ].map((r) => ({
        id: r.id,
        driverId: r.driver_id,
        driverName: r.driver_name ?? "",
        driverPhone: r.driver_phone ?? "",
        message: r.message,
        status: r.status,
        createdAt: r.created_at,
        decidedAt: r.decided_at
      }));
      const subagents = subagentRows.map((s) => {
        const myEarnings = earningsWithRows.filter(({ row, entry: e }) => subagentForOrder(e.driverName, row.driver_plate)?.id === s.id).map((x) => x.entry);
        return {
          id: s.id,
          name: s.full_name ?? "",
          username: s.username,
          phone: s.phone ?? "",
          email: s.email ?? "",
          code: s.code,
          driverCount: driverRows.filter((d) => d.subagent_id === s.id).length,
          completedOrders: myEarnings.length,
          earningsCents: myEarnings.reduce((sum, e) => sum + e.subagentShareCents, 0),
          permissions: subagentPermissionsOf(s)
        };
      });
      await Promise.all(orderRows.flatMap((r) => [
        sb.signedPhotoUrl(r.pickup_photo_path),
        sb.signedPhotoUrl(r.delivery_photo_path || r.dropoff_photo_path)
      ]));
      const customerByKey = /* @__PURE__ */ new Map();
      for (const r of orderRows) {
        const name = (r.sender_name ?? "").trim();
        const phone = (r.sender_phone ?? "").trim();
        if (!name && !phone) continue;
        const key = (phone || name).toLowerCase();
        const entry = customerByKey.get(key) ?? {
          name,
          phone,
          orderCount: 0,
          totalSpentCents: 0,
          lastMs: 0,
          orders: []
        };
        if (!entry.name && name) entry.name = name;
        if (!entry.phone && phone) entry.phone = phone;
        entry.orderCount += 1;
        if (r.status !== "cancelled") entry.totalSpentCents += orderTotalCents(r) - promoDiscountCents(r);
        entry.lastMs = Math.max(entry.lastMs, Date.parse(r.created_at));
        entry.orders.push(await customerOrderFromRow(sb, r, numbers.get(r.id) ?? 0));
        customerByKey.set(key, entry);
      }
      const customers = [...customerByKey.values()].sort((a, b) => b.orderCount - a.orderCount || b.lastMs - a.lastMs).map((c) => ({
        name: c.name,
        phone: c.phone,
        orderCount: c.orderCount,
        totalSpentCents: c.totalSpentCents,
        lastOrderAt: c.lastMs > 0 ? new Date(c.lastMs).toISOString() : null,
        orders: [...c.orders].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id)
      }));
      const historyRows = localstore.listHistory(300);
      const profileHistory = historyRows.map((h) => {
        let changes = [];
        try {
          const parsed = JSON.parse(h.changes);
          if (Array.isArray(parsed)) {
            changes = parsed.filter(
              (c) => !!c && typeof c === "object" && typeof c.label === "string"
            ).map((c) => ({
              label: c.label,
              before: typeof c.before === "string" ? c.before : "",
              after: typeof c.after === "string" ? c.after : ""
            }));
          }
        } catch {
          changes = [];
        }
        return {
          id: h.id,
          driverId: h.driverId,
          driverName: h.driverName,
          source: h.source,
          changes,
          createdAt: h.createdAt.toISOString()
        };
      });
      const suspensionRows = localstore.listSuspensionHistory(300);
      const suspensionHistory = suspensionRows.map((h) => ({
        id: h.id,
        driverId: h.driverId,
        driverName: h.driverName,
        action: h.action,
        reason: h.reason,
        createdAt: h.createdAt.toISOString()
      }));
      const driverById = new Map(driverRows.map((d) => [d.id, d]));
      const withdrawals = withdrawalRows.map((w) => {
        const driver = driverById.get(w.driver_id);
        return {
          id: w.id,
          driverId: w.driver_id,
          driverName: driver?.full_name ?? "Unknown driver",
          driverPlate: driver?.plate_number ?? "",
          amountCents: w.amount_cents,
          bankName: w.bank_name,
          bankAccountMasked: maskBankAccount(w.bank_account_masked),
          status: w.status,
          createdAt: w.created_at,
          decidedAt: w.decided_at
        };
      });
      return {
        stats: {
          ordersToday,
          totalOrders: orderRows.length,
          totalEarningsCents,
          subagentSharesCents,
          adminNetCents: totalEarningsCents - subagentSharesCents,
          payoutsPendingCents,
          payoutRequestCount: payouts.filter((p) => p.status === "pending").length,
          activeDrivers: driverRows.filter((d) => d.on_duty === true || d.on_duty === 1).length,
          totalDrivers: driverRows.length,
          revenueTodayCents,
          pendingOrders: searchingRows.length,
          deliveredOrders: deliveredCountRows.length,
          cancelledOrders: cancelledCountRows.length
        },
        last7Days,
        orders,
        drivers,
        documentsSetupRequired: driverDocuments.setupRequired,
        subagents,
        customers,
        payouts,
        withdrawals,
        earnings,
        profileRequests,
        profileHistory,
        suspensionHistory
      };
    }
  }),
  getAdminDriverLocations: (0, import_space_sdk.defineAction)({
    description: "The Admin Dashboard's live driver map data: every driver currently On Duty, with the last position the app recorded for them (delivery_driver_locations) and when it was recorded \u2014 their on-duty position, saved from the moment they go On Duty and refreshed while they stay On Duty, or a position recorded while they worked a job, whichever was recorded most recently. A driver with no recorded position comes back with null coordinates \u2014 no position is ever invented. Offline drivers are not included at all. Requires a live admin session token; no other role can read this.",
    request: import_space_sdk.z.object({ token: import_space_sdk.z.string().min(1).max(200) }),
    response: adminDriverLocationsResponse,
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      await requireAdminSession(sb, args.token);
      const [driverRows, orderRows, locations, dutyLocations] = await Promise.all([
        sb.select("delivery_drivers", "order=id.asc&limit=1000"),
        sb.select(
          "delivery_orders",
          "select=id,driver_name,driver_phone,driver_plate&order=created_at.desc,id.desc&limit=1000"
        ),
        fetchLocationMap(sb),
        fetchDutyLocationMap(sb)
      ]);
      const belongsTo = (o, d) => {
        if (o.driver_phone && o.driver_phone === d.phone) return true;
        if (o.driver_plate && (d.plate_number ?? "") && o.driver_plate.toLowerCase() === (d.plate_number ?? "").toLowerCase()) {
          return true;
        }
        const orderName = (o.driver_name ?? "").trim().toLowerCase();
        const driverName = (d.full_name ?? "").trim().toLowerCase();
        return orderName !== "" && driverName !== "" && orderName === driverName;
      };
      const drivers = driverRows.filter((d) => d.on_duty === true || d.on_duty === 1).map((d) => {
        let latest = null;
        for (const o of orderRows) {
          if (!belongsTo(o, d)) continue;
          const loc = locations.get(o.id);
          if (!loc) continue;
          if (!latest || Date.parse(loc.updated_at) > Date.parse(latest.updated_at)) {
            latest = loc;
          }
        }
        const dutyLoc = dutyLocations.get(d.id);
        if (dutyLoc && (!latest || Date.parse(dutyLoc.updated_at) > Date.parse(latest.updated_at))) {
          latest = dutyLoc;
        }
        return {
          id: d.id,
          name: d.full_name ?? "",
          vehicle: d.mode_of_transport ?? "",
          plate: d.plate_number ?? "",
          lat: latest?.lat ?? null,
          lng: latest?.lng ?? null,
          locationUpdatedAt: latest?.updated_at ?? null
        };
      });
      return { drivers };
    }
  }),
  adminSetDriverLocation: (0, import_space_sdk.defineAction)({
    description: "Places one On Duty driver on the Admin live driver map by hand: the admin taps a point on the map for a driver who has no recorded position yet, and this saves that point as the driver's on-duty position (delivery_driver_locations, the same one-row-per-driver duty row saveDriverDutyLocation writes, keyed by dutyDriverUuid with order_id null). The driver's own app replaces it with their live position the next time it shares one — this only fills the gap until then. Coordinates are accepted only inside Singapore (lat 1.2–1.5, lng 103.6–104.1). Requires a live admin session token; the session is verified before anything is written, and no other role can call this.",
    request: import_space_sdk.z.object({
      token: import_space_sdk.z.string().min(1).max(200),
      driverId: import_space_sdk.z.number().int().positive(),
      lat: import_space_sdk.z.number().min(1.2).max(1.5),
      lng: import_space_sdk.z.number().min(103.6).max(104.1)
    }),
    response: adminSetDriverLocationResponse,
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      // Admin-only, verified before any read or write: a caller
      // without a live admin session is refused here and nothing is
      // saved.
      await requireAdminSession(sb, args.token);
      // The driver must exist (throws "Driver account not found.").
      await fetchDriverById(sb, args.driverId);
      const key = dutyDriverUuid(args.driverId);
      const now = new Date().toISOString();
      const existing = await sb.select(
        "delivery_driver_locations",
        `driver_id=eq.${enc(key)}&select=order_id&limit=1`
      );
      if (existing.length > 0) {
        await sb.update("delivery_driver_locations", `driver_id=eq.${enc(key)}`, {
          lat: args.lat,
          lng: args.lng,
          updated_at: now
        });
      } else {
        await sb.insert("delivery_driver_locations", {
          // order_id stays null, exactly like the driver's own on-duty
          // position rows: it is a foreign key to delivery_orders and
          // this position is not tied to a job.
          order_id: null,
          driver_id: key,
          lat: args.lat,
          lng: args.lng,
          updated_at: now
        });
      }
      return {
        ok: true,
        driverId: args.driverId,
        lat: args.lat,
        lng: args.lng,
        updatedAt: now
      };
    }
  }),
  setSubagentPermissions: (0, import_space_sdk.defineAction)({
    description: "Saves the Admin page's tick boxes for one subagent: the sections of the Subagent page that subagent may see (Dashboard, Orders, Drivers, Customers, Payments, Add driver, Profile). Stored on the subagent's account in Supabase and enforced server-side by their session \u2014 an unticked section's data is never sent to that subagent. Requires a live admin session token.",
    request: import_space_sdk.z.object({
      token: import_space_sdk.z.string().min(1).max(200),
      subagentId: import_space_sdk.z.number().int().positive(),
      permissions: import_space_sdk.z.array(import_space_sdk.z.string().trim().min(1).max(20)).max(7)
    }),
    response: setSubagentPermissionsResponse,
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      await requireAdminSession(sb, args.token);
      const rows = await sb.select(
        "delivery_subagents",
        `id=eq.${args.subagentId}&select=id&limit=1`
      );
      if (rows.length === 0) {
        throw new Error("That subagent account no longer exists.");
      }
      const clean = SUBAGENT_PERMISSION_KEYS.filter((k) => args.permissions.includes(k));
      await sb.update("delivery_subagents", `id=eq.${args.subagentId}`, {
        permissions: clean
      });
      ctx.invalidateQueries();
      return { ok: true, permissions: clean };
    }
  }),
  setDriverJobTypeUnlocks: (0, import_space_sdk.defineAction)({
    description: "Saves which vehicle types are unlocked for one driver (the Admin page's Drivers tab unlock control). The driver can only turn ON unlocked types on their My Job Types page; locking a type turns it OFF for them, and their Pickup list then shows only jobs of the types still ON. Requires a live admin session token.",
    request: import_space_sdk.z.object({
      token: import_space_sdk.z.string().min(1).max(200),
      driverId: import_space_sdk.z.number().int().positive(),
      unlocked: import_space_sdk.z.array(import_space_sdk.z.string().trim().min(1).max(30)).max(10)
    }),
    response: jobTypeUnlocksResponse,
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      await requireAdminSession(sb, args.token);
      const row = await fetchDriverById(sb, args.driverId).catch(() => null);
      if (!row) {
        throw new Error("That driver account no longer exists.");
      }
      const result = await saveDriverUnlockedTypes(sb, row, args.unlocked);
      ctx.invalidateQueries();
      return { ok: true, ...result };
    }
  }),
  adminAssignDriverSubagent: (0, import_space_sdk.defineAction)({
    description: "Assigns one driver to a subagent account from the Admin page's Drivers tab (or removes the assignment when subagentId is null) \u2014 for drivers who signed up without entering a subagent's code. The link is saved on the driver's record in Supabase (delivery_drivers.subagent_id), the same column the sign-up code sets, so the subagent then sees the driver in their Drivers list and the driver's completed orders pay that subagent their 5% share. Requires a live admin session token.",
    request: import_space_sdk.z.object({
      token: import_space_sdk.z.string().min(1).max(200),
      driverId: import_space_sdk.z.number().int().positive(),
      subagentId: import_space_sdk.z.number().int().positive().nullable()
    }),
    response: assignDriverSubagentResponse,
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      await requireAdminSession(sb, args.token);
      const row = await fetchDriverById(sb, args.driverId).catch(() => null);
      if (!row) {
        throw new Error("That driver account no longer exists.");
      }
      if (args.subagentId != null) {
        const subs = await sb.select(
          "delivery_subagents",
          `id=eq.${args.subagentId}&select=id&limit=1`
        );
        if (subs.length === 0) {
          throw new Error("That subagent account no longer exists.");
        }
      }
      await sb.update("delivery_drivers", `id=eq.${args.driverId}`, {
        subagent_id: args.subagentId
      });
      ctx.invalidateQueries();
      return { ok: true, subagentId: args.subagentId };
    }
  }),
  adminApproveDriver: (0, import_space_sdk.defineAction)({
    description: "Approves a waiting driver from the Admin page's Drivers tab: sets delivery_drivers.approved = true, so the driver can go on duty and take jobs. New drivers sign up unapproved and stay unable to drive until this runs. Approval is admin-only \u2014 a live admin session token is required and checked server-side.",
    request: import_space_sdk.z.object({
      token: import_space_sdk.z.string().min(1).max(200),
      driverId: import_space_sdk.z.number().int().positive()
    }),
    response: import_space_sdk.z.object({ ok: import_space_sdk.z.literal(true) }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      await requireAdminSession(sb, args.token);
      const row = await fetchDriverById(sb, args.driverId).catch(() => null);
      if (!row) {
        throw new Error("That driver account no longer exists.");
      }
      try {
        await sb.update("delivery_drivers", `id=eq.${args.driverId}`, {
          approved: true,
          rejected: false
        });
      } catch (e) {
        if (!/rejected/i.test(e instanceof Error ? e.message : "")) throw e;
        await sb.update("delivery_drivers", `id=eq.${args.driverId}`, { approved: true });
      }
      ctx.invalidateQueries();
      return { ok: true };
    }
  }),
  adminImportDrivers: (0, import_space_sdk.defineAction)({
    description: "Bulk-imports drivers from an Excel/CSV file parsed in the Admin Drivers tab (only full_name + phone required; email, plate_number, mode_of_transport optional). Admin-only. Every row is re-validated server-side; duplicates by phone (in file or already registered) are skipped, invalid rows fail with a reason, NRIC/address/date-of-birth fields are rejected. Imported drivers are Pending (approved=false) until admin approves after documents, with a random unusable password — the driver sets their own password via Forgot Password email (no email = admin must help). Cap 500 rows per file.",
    request: import_space_sdk.z.object({
      token: import_space_sdk.z.string().trim().min(1),
      rows: import_space_sdk.z.array(import_space_sdk.z.object({
        full_name: import_space_sdk.z.string().max(200).default(""),
        phone: import_space_sdk.z.string().max(40).default(""),
        email: import_space_sdk.z.string().max(200).default(""),
        plate_number: import_space_sdk.z.string().max(40).default(""),
        mode_of_transport: import_space_sdk.z.string().max(60).default("")
      }).passthrough()).max(500)
    }),
    response: import_space_sdk.z.object({
      ok: import_space_sdk.z.literal(true),
      imported: import_space_sdk.z.number(),
      skippedDuplicate: import_space_sdk.z.number(),
      failed: import_space_sdk.z.number(),
      noEmail: import_space_sdk.z.number(),
      results: import_space_sdk.z.array(import_space_sdk.z.object({
        index: import_space_sdk.z.number(),
        name: import_space_sdk.z.string(),
        phone: import_space_sdk.z.string(),
        status: import_space_sdk.z.string(),
        reason: import_space_sdk.z.string()
      }))
    }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      await requireAdminSession(sb, args.token);
      if (args.rows.length > driverImport.MAX_ROWS) {
        throw new Error(`Too many rows — import at most ${driverImport.MAX_ROWS} drivers per file.`);
      }
      const existing = await sb.select("delivery_drivers", "select=phone&limit=5000");
      const checked = driverImport.validateImportRows(args.rows, existing.map((d) => d.phone));
      const results = [];
      let imported = 0, skippedDuplicate = 0, failed = 0, noEmail = 0;
      for (const item of checked) {
        const raw = args.rows[item.index] ?? {};
        const base = { index: item.index, name: String(raw.full_name ?? ""), phone: String(raw.phone ?? "") };
        if (item.status === "duplicate") {
          skippedDuplicate++;
          results.push({ ...base, status: "duplicate", reason: item.reason });
          continue;
        }
        if (item.status !== "valid") {
          failed++;
          results.push({ ...base, status: "failed", reason: item.reason });
          continue;
        }
        try {
          const r = item.row;
          const referralCode = await newReferralCode(sb, r.full_name, "");
          const randomBytes = new Uint8Array(24);
          crypto.getRandomValues(randomBytes);
          const randomPassword = Array.from(randomBytes).map((b) => b.toString(16).padStart(2, "0")).join("");
          // buildDriverInsertRow: empty optionals as null — date_of_birth
          // is a date column, "" fails every insert (2027-01-02 bug).
          const insertRow = driverImport.buildDriverInsertRow(
            r, referralCode, await hashPassword(r.phone, randomPassword));
          try {
            await sb.insert("delivery_drivers", insertRow);
          } catch (e) {
            // email_verified_at column may not exist on older schemas.
            if (!/email_verified_at/i.test(e instanceof Error ? e.message : "")) throw e;
            const { email_verified_at, ...withoutVerified } = insertRow;
            await sb.insert("delivery_drivers", withoutVerified);
          }
          imported++;
          if (!r.email) noEmail++;
          results.push({ ...base, phone: r.phone, status: "imported", reason: item.reason });
        } catch (e) {
          failed++;
          results.push({ ...base, status: "failed", reason: e instanceof Error ? e.message : "Import failed for this row." });
        }
      }
      ctx.invalidateQueries();
      return { ok: true, imported, skippedDuplicate, failed, noEmail, results };
    }
  }),
  adminRejectDriver: (0, import_space_sdk.defineAction)({
    description: "Rejects a driver from the Admin Drivers tab: sets delivery_drivers.rejected = true, approved = false and takes them off duty. The record is kept (not deleted) so it can be approved later. Admin-only. Needs the rejected column SQL run once in Supabase; until then answers with that SQL.",
    request: import_space_sdk.z.object({
      token: import_space_sdk.z.string().min(1).max(200),
      driverId: import_space_sdk.z.number().int().positive()
    }),
    response: import_space_sdk.z.object({ ok: import_space_sdk.z.literal(true) }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      await requireAdminSession(sb, args.token);
      const row = await fetchDriverById(sb, args.driverId).catch(() => null);
      if (!row) throw new Error("That driver account no longer exists.");
      try {
        await sb.update("delivery_drivers", `id=eq.${args.driverId}`, {
          rejected: true,
          approved: false,
          on_duty: false
        });
      } catch (e) {
        if (/rejected/i.test(e instanceof Error ? e.message : "")) {
          throw new Error("Run this once in Supabase SQL Editor first: alter table delivery_drivers add column if not exists rejected boolean not null default false;");
        }
        throw e;
      }
      ctx.invalidateQueries();
      return { ok: true };
    }
  }),
  adminDeleteDriver: (0, import_space_sdk.defineAction)({
    description: "Deletes a driver account from the Admin Drivers tab. Orders keep their recorded driver name/plate. Admin-only; the UI asks for confirmation first.",
    request: import_space_sdk.z.object({
      token: import_space_sdk.z.string().min(1).max(200),
      driverId: import_space_sdk.z.number().int().positive()
    }),
    response: import_space_sdk.z.object({ ok: import_space_sdk.z.literal(true) }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      await requireAdminSession(sb, args.token);
      const row = await fetchDriverById(sb, args.driverId).catch(() => null);
      if (!row) throw new Error("That driver account no longer exists.");
      await sb.remove("delivery_drivers", `id=eq.${args.driverId}`);
      ctx.invalidateQueries();
      return { ok: true };
    }
  }),
  adminDriverDocuments: (0, import_space_sdk.defineAction)({
    description: "Admin-only driver document viewer: returns every document slot for one driver with a short-lived (10 minute) signed URL for each uploaded file from the private driver-documents bucket, missing slots marked honestly, plus the full NRIC. This deliberate open is the only place the full NRIC and document URLs leave the server; the drivers list/overview carries masked NRIC and upload status only. Requires a live admin session token; subagents cannot call it.",
    request: import_space_sdk.z.object({
      token: import_space_sdk.z.string().min(1).max(200),
      driverId: import_space_sdk.z.number().int().positive()
    }),
    response: import_space_sdk.z.object({
      driverId: import_space_sdk.z.number(),
      driverName: import_space_sdk.z.string(),
      nricFull: import_space_sdk.z.string(),
      setupRequired: import_space_sdk.z.boolean(),
      documents: import_space_sdk.z.array(import_space_sdk.z.object({
        type: import_space_sdk.z.string(),
        label: import_space_sdk.z.string(),
        uploaded: import_space_sdk.z.boolean(),
        uploadedAt: import_space_sdk.z.string().nullable(),
        mimeType: import_space_sdk.z.string().nullable(),
        url: import_space_sdk.z.string().nullable()
      }))
    }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      await requireAdminSession(sb, args.token);
      const row = await fetchDriverById(sb, args.driverId).catch(() => null);
      if (!row) throw new Error("That driver account no longer exists.");
      return adminDriverDocumentsPayload(sb, row);
    }
  }),
  adminUploadDriverDocument: (0, import_space_sdk.defineAction)({
    description: "Admin-only upload/replace of one driver document from inside its box in Staff Admin Drivers. Requires a live admin session token (subagents cannot call it). Same validation as the driver's own upload: type sniffed from the bytes, JPG/PNG/WebP/PDF only, 8 MB cap, stored in the private driver-documents bucket with no public URL. Returns the refreshed document viewer payload with short-lived signed URLs.",
    request: import_space_sdk.z.object({
      token: import_space_sdk.z.string().min(1),
      driverId: import_space_sdk.z.number().int().positive(),
      docType: import_space_sdk.z.enum(DRIVER_DOCUMENT_TYPES.map(([type]) => type)),
      dataBase64: import_space_sdk.z.string().min(1).max(14e6)
    }),
    response: import_space_sdk.z.object({
      driverId: import_space_sdk.z.number(),
      driverName: import_space_sdk.z.string(),
      nricFull: import_space_sdk.z.string(),
      setupRequired: import_space_sdk.z.boolean(),
      documents: import_space_sdk.z.array(import_space_sdk.z.object({
        type: import_space_sdk.z.string(),
        label: import_space_sdk.z.string(),
        uploaded: import_space_sdk.z.boolean(),
        uploadedAt: import_space_sdk.z.string().nullable(),
        mimeType: import_space_sdk.z.string().nullable(),
        url: import_space_sdk.z.string().nullable()
      }))
    }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      await requireAdminSession(sb, args.token);
      const row = await fetchDriverById(sb, args.driverId).catch(() => null);
      if (!row) throw new Error("That driver account no longer exists.");
      await storeAdminDriverDocument(sb, args.driverId, args.docType, args.dataBase64);
      ctx.invalidateQueries();
      return adminDriverDocumentsPayload(sb, row);
    }
  }),
  adminSuspendDriver: (0, import_space_sdk.defineAction)({
    description: "Suspends a driver from the Admin page's Drivers tab: sets delivery_drivers.suspended = true with the admin's reason and the time (suspended_reason / suspended_at) and takes the driver off duty. The event is kept in the driver's suspension history (shown as the timeline on their card), so it survives a later reinstatement. Suspension is admin-only \u2014 a live admin session token is required and checked server-side. The suspension columns are added by the admin in the Supabase SQL Editor; until they exist this action answers with a plain message naming the SQL to run, and every other screen keeps working with the driver shown as not suspended.",
    request: import_space_sdk.z.object({
      token: import_space_sdk.z.string().min(1).max(200),
      driverId: import_space_sdk.z.number().int().positive(),
      reason: import_space_sdk.z.string().trim().min(1, "Give the reason for suspending this driver.").max(300)
    }),
    response: import_space_sdk.z.object({ ok: import_space_sdk.z.literal(true) }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      await requireAdminSession(sb, args.token);
      const row = await fetchDriverById(sb, args.driverId).catch(() => null);
      if (!row) {
        throw new Error("That driver account no longer exists.");
      }
      if (row.suspended === true || row.suspended === 1) {
        throw new Error("This driver is already suspended.");
      }
      try {
        await sb.update("delivery_drivers", `id=eq.${args.driverId}`, {
          suspended: true,
          suspended_reason: args.reason,
          suspended_at: (/* @__PURE__ */ new Date()).toISOString(),
          // A suspended driver is taken off duty straight away.
          on_duty: false
        });
      } catch (e) {
        if (isMissingSuspensionColumnError(e)) throw suspensionColumnsMissingError();
        throw e;
      }
      await recordSuspensionEvent(ctx, row, "suspended", args.reason);
      ctx.invalidateQueries();
      return { ok: true };
    }
  }),
  adminReinstateDriver: (0, import_space_sdk.defineAction)({
    description: "Reinstates a suspended driver from the Admin page's Drivers tab: clears delivery_drivers.suspended / suspended_reason / suspended_at, so the driver can go on duty and take jobs again. The reinstatement is kept in the driver's suspension history beside the suspension it lifts (with that suspension's reason), so the timeline stays complete. Admin-only \u2014 a live admin session token is required and checked server-side. Until the suspension columns exist in the database this action answers with a plain message naming the SQL to run.",
    request: import_space_sdk.z.object({
      token: import_space_sdk.z.string().min(1).max(200),
      driverId: import_space_sdk.z.number().int().positive()
    }),
    response: import_space_sdk.z.object({ ok: import_space_sdk.z.literal(true) }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      await requireAdminSession(sb, args.token);
      const row = await fetchDriverById(sb, args.driverId).catch(() => null);
      if (!row) {
        throw new Error("That driver account no longer exists.");
      }
      if (!(row.suspended === true || row.suspended === 1)) {
        throw new Error("This driver is not suspended.");
      }
      try {
        await sb.update("delivery_drivers", `id=eq.${args.driverId}`, {
          suspended: false,
          suspended_reason: null,
          suspended_at: null
        });
      } catch (e) {
        if (isMissingSuspensionColumnError(e)) throw suspensionColumnsMissingError();
        throw e;
      }
      await recordSuspensionEvent(ctx, row, "reinstated", row.suspended_reason ?? "");
      ctx.invalidateQueries();
      return { ok: true };
    }
  }),
  adminUpdateDriverProfile: (0, import_space_sdk.defineAction)({
    description: "Saves the Admin page's edits to one driver's profile record in Supabase (personal details, referral codes, transport, licence, job type) \u2014 drivers can't edit their own profile after sign-up, so the admin applies changes for them, usually from a profile-change request. Bank name is editable; the bank account number and NRIC are replace-only (masked/blank keeps the stored value, typing a new one replaces it) and the password is never touched. Vehicle and plate may stay blank for imported drivers; blank optionals save as null. Phone must be a valid Singapore number unique vs other drivers. Before the new values are saved, the previous values are kept in the driver's profile history (shown on the Admin Drivers tab), so the old record is never lost. Requires a live admin session token.",
    request: import_space_sdk.z.object({
      token: import_space_sdk.z.string().min(1).max(200),
      driverId: import_space_sdk.z.number().int().positive(),
      ...driverProfileFields,
      // Admin edit only: imported drivers may not have a vehicle/plate
      // yet, so both may stay blank here (sign-up still requires them).
      vehicle: import_space_sdk.z.string().trim().max(80).default(""),
      plate: import_space_sdk.z.string().trim().max(20).default(""),
      bankName: import_space_sdk.z.string().trim().max(80).default(""),
      bankAccount: import_space_sdk.z.string().trim().max(40).default("")
    }),
    response: driverAccountResponse,
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      await requireAdminSession(sb, args.token);
      const row = await fetchDriverById(sb, args.driverId).catch(() => null);
      if (!row) {
        throw new Error("That driver account no longer exists.");
      }
      const others = await sb.select("delivery_drivers", "select=id,phone&limit=5000");
      const { errors, columns } = driverEdit.buildDriverUpdate(
        args, row, others.filter((d) => d.id !== args.driverId).map((d) => d.phone));
      if (errors.length) {
        throw new Error(errors.join(" "));
      }
      const updated = await sb.update("delivery_drivers", `id=eq.${args.driverId}`, columns);
      const next = updated[0];
      if (!next) throw new Error("Could not save the driver's profile. Please try again.");
      await recordDriverProfileHistory(ctx, row, next, "admin");
      ctx.invalidateQueries();
      return { driver: toDriverAccount(next) };
    }
  }),
  decideProfileRequest: (0, import_space_sdk.defineAction)({
    description: `Decides a driver's profile-change request from the Admin page (the Drivers tab's request list and the Dashboard's Bank Changes card): decision "done" marks it Done once the admin has applied the change to the driver's profile \u2014 unless the request carries force, the driver's current record is first compared with the record as it stood when the request was made, and if nothing has been edited since, nothing is marked done and the response carries a warning instead, so an unapplied change is never silently discarded. Decision "rejected" closes the request as Rejected without applying anything, and never carries the warning. Requires a live admin session token issued by loginAdmin / setupAdmin.`,
    request: import_space_sdk.z.object({
      token: import_space_sdk.z.string().min(1).max(200),
      requestId: import_space_sdk.z.number().int().positive(),
      force: import_space_sdk.z.boolean().default(false),
      decision: import_space_sdk.z.enum(["done", "rejected"]).default("done")
    }),
    response: import_space_sdk.z.object({ ok: import_space_sdk.z.boolean(), warning: import_space_sdk.z.string() }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      await requireAdminSession(sb, args.token);
      const rows = await sb.select(
        "delivery_profile_requests",
        `id=eq.${args.requestId}&limit=1`
      );
      const row = rows[0];
      if (!row) throw new Error("Profile-change request not found.");
      if (row.status !== "pending") {
        throw new Error("This request has already been decided.");
      }
      if (args.decision === "rejected") {
        await sb.update("delivery_profile_requests", `id=eq.${args.requestId}`, {
          status: "rejected",
          decided_at: (/* @__PURE__ */ new Date()).toISOString()
        });
        ctx.invalidateQueries();
        return { ok: true, warning: "" };
      }
      if (!args.force) {
        const driver = await fetchDriverById(sb, row.driver_id).catch(() => null);
        if (!driver) {
          return {
            ok: false,
            warning: "That driver account no longer exists, so there's no record to check this request against. Mark it done anyway only if you're sure nothing needs to be applied."
          };
        }
        const edited = await profileEditedSinceRequest(ctx, row, driver);
        if (!edited) {
          return {
            ok: false,
            warning: `This driver's record hasn't been changed since this request was made (${aiDateTime(row.created_at)}). Marking it done now would close the request with the old record still in place. Apply the change first with the profile editor on the driver's card below \u2014 or mark done anyway if no change is needed.`
          };
        }
      }
      await sb.update("delivery_profile_requests", `id=eq.${args.requestId}`, {
        status: "done",
        decided_at: (/* @__PURE__ */ new Date()).toISOString()
      });
      ctx.invalidateQueries();
      return { ok: true, warning: "" };
    }
  }),
  adminReassignOrder: (0, import_space_sdk.defineAction)({
    description: "Reassigns a job to a different driver from the Admin page's Orders tab: the chosen registered driver is stamped on the order (name, phone, vehicle, plate and their subagent link, exactly as if they had accepted the job themselves), so it leaves the previous driver's lists and appears in the new driver's Record \u2192 Ongoing; a still-searching job becomes that driver's accepted job. The pickup, drop-off, booked vehicle, fare and payment stay as booked. Delivered and already-cancelled jobs cannot be reassigned. Requires a live admin session token.",
    request: import_space_sdk.z.object({
      token: import_space_sdk.z.string().min(1).max(200),
      orderId: import_space_sdk.z.number().int().positive(),
      driverId: import_space_sdk.z.number().int().positive()
    }),
    response: import_space_sdk.z.object({ ok: import_space_sdk.z.literal(true) }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      await requireAdminSession(sb, args.token);
      const { uuid } = await resolveOrderUuid(sb, args.orderId);
      const row = await fetchOrderByUuid(sb, uuid);
      if (row.status === "delivered" || row.status === "cancelled") {
        throw new Error("This job is finished, so it can't be reassigned.");
      }
      const driver = await fetchDriverById(sb, args.driverId).catch(() => null);
      if (!driver) {
        throw new Error("That driver account no longer exists.");
      }
      let subagentCode = null;
      if (driver.subagent_id != null) {
        const subs = await sb.select(
          "delivery_subagents",
          `id=eq.${driver.subagent_id}&select=code&limit=1`
        );
        subagentCode = subs[0]?.code ?? null;
      }
      const now = (/* @__PURE__ */ new Date()).toISOString();
      const patch = {
        driver_name: driver.full_name ?? "",
        driver_phone: driver.phone,
        driver_vehicle: driver.mode_of_transport ?? "",
        driver_plate: driver.plate_number ?? "",
        subagent_code: subagentCode,
        updated_at: now
      };
      if (row.status === "searching") {
        patch.status = "accepted";
        patch.accepted_at = now;
      }
      await sb.update("delivery_orders", `id=eq.${enc(uuid)}`, patch);
      ctx.invalidateQueries();
      return { ok: true };
    }
  }),
  adminCancelOrder: (0, import_space_sdk.defineAction)({
    description: "Cancels a job from the Admin page's Orders tab: the order becomes cancelled, recorded as cancelled by the admin, so it leaves the driver's lists and the customer sees it as cancelled in My Orders. Delivered and already-cancelled jobs cannot be cancelled. Requires a live admin session token.",
    request: import_space_sdk.z.object({
      token: import_space_sdk.z.string().min(1).max(200),
      orderId: import_space_sdk.z.number().int().positive()
    }),
    response: import_space_sdk.z.object({ ok: import_space_sdk.z.literal(true) }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      await requireAdminSession(sb, args.token);
      const { uuid } = await resolveOrderUuid(sb, args.orderId);
      const row = await fetchOrderByUuid(sb, uuid);
      if (row.status === "delivered") {
        throw new Error("This job has been delivered, so it can't be cancelled.");
      }
      if (row.status === "cancelled") {
        throw new Error("This job has already been cancelled.");
      }
      await sb.update("delivery_orders", `id=eq.${enc(uuid)}`, {
        status: "cancelled",
        cancelled_by: "admin",
        updated_at: (/* @__PURE__ */ new Date()).toISOString()
      });
      ctx.invalidateQueries();
      return { ok: true };
    }
  }),
  // -------------------------------------------------------------------------
  // "Message Admin" support chat — the customer / driver side. A
  // logged-in customer (by session token) or driver (by account id, like
  // every other driver action) reads their own conversation with the
  // admin and writes to it. Sending a message can trigger an automatic
  // reply from the SG Delivery assistant (see maybeAiReply above); the
  // reply is part of the thread these actions return.
  // -------------------------------------------------------------------------
  getCustomerAdminChat: (0, import_space_sdk.defineAction)({
    description: "Returns the logged-in customer's 'Message Admin' conversation: every message between them, the admin and the SG Delivery assistant, oldest first. Requires a live customer session token.",
    request: import_space_sdk.z.object({ token: import_space_sdk.z.string().min(1).max(200) }),
    response: adminThreadResponse,
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      const customer = await requireCustomerSession(sb, args.token);
      const conversation = await findAdminConversation(sb, "customer", customer.id);
      return loadAdminThread(ctx, sb, conversation);
    }
  }),
  sendCustomerAdminMessage: (0, import_space_sdk.defineAction)({
    description: "Sends a message from the logged-in customer to the admin in their 'Message Admin' conversation, then \u2014 when automatic replies are on and the admin has not stepped into the conversation \u2014 the SG Delivery assistant answers it straight away from the customer's real orders and account data. Returns the whole updated thread. Requires a live customer session token.",
    request: import_space_sdk.z.object({
      token: import_space_sdk.z.string().min(1).max(200),
      body: import_space_sdk.z.string().trim().min(1, "Type a message first.").max(1e3)
    }),
    response: adminThreadResponse,
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      const customer = await requireCustomerSession(sb, args.token);
      const conversation = await findOrCreateAdminConversation(
        sb,
        "customer",
        customer.id,
        customer.name
      );
      await appendAdminMessage(sb, conversation.id, "customer", args.body);
      const context = await customerAiContext(sb, customer);
      await maybeAiReply(ctx, sb, conversation, context);
      const fresh = await findAdminConversation(sb, "customer", customer.id) ?? conversation;
      ctx.invalidateQueries();
      return loadAdminThread(ctx, sb, fresh);
    }
  }),
  getDriverAdminChat: (0, import_space_sdk.defineAction)({
    description: "Returns a driver's 'Message Admin' conversation: every message between them, the admin and the SG Delivery assistant, oldest first.",
    request: import_space_sdk.z.object({ driverId: import_space_sdk.z.number().int().positive() }),
    response: adminThreadResponse,
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      await fetchDriverById(sb, args.driverId);
      const conversation = await findAdminConversation(sb, "driver", args.driverId);
      return loadAdminThread(ctx, sb, conversation);
    }
  }),
  sendDriverAdminMessage: (0, import_space_sdk.defineAction)({
    description: "Sends a message from a driver to the admin in their 'Message Admin' conversation, with an optional photo attached (taken with the camera or chosen from the phone; the photo bytes are kept in the shared proof-photos bucket in Supabase and only its path on the message, so the admin can view it from either app). Then \u2014 when automatic replies are on and the admin has not stepped into the conversation \u2014 the SG Delivery assistant answers a text message straight away from the driver's real jobs, wallet, payouts and job types. A message with a photo gets the assistant's fixed reply instead: it cannot view photos, so it says so and flags the conversation as needing the admin, who will look at the photo. A message asking to change the driver's profile (phone, address, plate, \u2026) also gets a fixed reply \u2014 only the admin can change profiles, so the assistant never promises an update \u2014 the conversation is flagged as needing the admin, and the ask is filed as a Pending profile-change request on the Admin Drivers tab. Returns the whole updated thread.",
    request: import_space_sdk.z.object({
      driverId: import_space_sdk.z.number().int().positive(),
      // A photo can be sent with no words at all, so the body may be
      // empty when a photo is attached; the handler refuses a message
      // that has neither.
      body: import_space_sdk.z.string().trim().max(1e3).default(""),
      photo: import_space_sdk.z.object({
        dataBase64: import_space_sdk.z.string().min(1).max(14e6),
        mimeType: import_space_sdk.z.enum(["image/jpeg", "image/png"])
      }).optional()
    }),
    response: adminThreadResponse,
    async handler(ctx, args) {
      if (!args.body && !args.photo) {
        throw new Error("Type a message first, or attach a photo.");
      }
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      const driver = await fetchDriverById(sb, args.driverId);
      const name = [driver.full_name ?? "", driver.surname ?? ""].filter(Boolean).join(" ").trim();
      const conversation = await findOrCreateAdminConversation(
        sb,
        "driver",
        driver.id,
        name || driver.phone
      );
      let photoPath;
      if (args.photo) {
        const bytes = Buffer.from(args.photo.dataBase64, "base64");
        if (bytes.length === 0) throw new Error("That photo came through empty. Please try again.");
        if (bytes.length > 10 * 1024 * 1024) {
          throw new Error("That photo is too large. Please try again.");
        }
        const ext = args.photo.mimeType === "image/png" ? "png" : "jpg";
        photoPath = `admin-chat-photo/driver-${driver.id}/${Date.now()}-${Math.random().toString(36).slice(2, 10)}.${ext}`;
        await sb.uploadPhoto(photoPath, bytes, args.photo.mimeType);
      }
      await appendAdminMessage(sb, conversation.id, "driver", args.body, photoPath);
      if (photoPath) {
        await replyToPhotoMessage(ctx, sb, conversation);
      } else if (looksLikeProfileChangeRequest(args.body)) {
        await handleProfileChangeChatRequest(ctx, sb, conversation, driver, args.body);
      } else {
        const context = await driverAiContext(sb, driver);
        await maybeAiReply(ctx, sb, conversation, context);
      }
      const fresh = await findAdminConversation(sb, "driver", driver.id) ?? conversation;
      ctx.invalidateQueries();
      return loadAdminThread(ctx, sb, fresh);
    }
  }),
  // -------------------------------------------------------------------------
  // "Message Admin" support chat — the Admin inbox. Every action here
  // requires a live admin session. The admin sees every customer and
  // driver conversation (including the assistant's replies), can reply
  // themselves — replying steps them into the conversation, which
  // silences the assistant there until they leave — and can switch the
  // automatic AI replies on or off for the whole app.
  // -------------------------------------------------------------------------
  getAdminInbox: (0, import_space_sdk.defineAction)({
    description: "Lists every customer and driver 'Message Admin' conversation for the Admin inbox: who it belongs to, the latest message, whether it is flagged as needing the admin, and whether the admin has stepped into it. Also returns whether the automatic AI replies are switched on, and how many driver profile-change requests are still Pending (asked for in chat or from the Profile page) so the inbox can show that count too. Conversations needing the admin come first, then most recently updated. Requires a live admin session token.",
    request: import_space_sdk.z.object({ token: import_space_sdk.z.string().min(1).max(200) }),
    response: import_space_sdk.z.object({
      aiRepliesEnabled: import_space_sdk.z.boolean(),
      pendingProfileRequests: import_space_sdk.z.number(),
      conversations: import_space_sdk.z.array(
        import_space_sdk.z.object({
          id: import_space_sdk.z.string(),
          participantRole: import_space_sdk.z.string(),
          participantName: import_space_sdk.z.string(),
          participantDetail: import_space_sdk.z.string(),
          needsAdmin: import_space_sdk.z.boolean(),
          adminPresent: import_space_sdk.z.boolean(),
          messageCount: import_space_sdk.z.number(),
          lastSender: import_space_sdk.z.string(),
          lastMessage: import_space_sdk.z.string(),
          updatedAt: import_space_sdk.z.string()
        })
      )
    }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      await requireAdminSession(sb, args.token);
      const rows = await sb.select(
        "delivery_admin_conversations",
        "order=updated_at.desc&limit=200"
      );
      const conversations = await Promise.all(
        rows.map(async (c) => {
          const messages = await listAdminMessages(sb, c.id);
          const last = messages[messages.length - 1];
          return {
            id: c.id,
            participantRole: c.participant_role,
            participantName: c.participant_name ?? "",
            participantDetail: await adminParticipantDetail(sb, c.participant_role, c.participant_id),
            needsAdmin: c.needs_admin,
            adminPresent: c.admin_present,
            messageCount: messages.length,
            lastSender: last ? toClientSender(last, c.participant_role) : "",
            // A photo sent with no words still previews as a message.
            lastMessage: last ? last.body || (last.photo_path ? "Photo" : "") : "",
            updatedAt: c.updated_at
          };
        })
      );
      conversations.sort((a, b) => Number(b.needsAdmin) - Number(a.needsAdmin));
      const pendingRequests = await sb.select(
        "delivery_profile_requests",
        "status=eq.pending&select=id&limit=500"
      );
      return {
        aiRepliesEnabled: await aiRepliesEnabled(ctx),
        pendingProfileRequests: pendingRequests.length,
        conversations
      };
    }
  }),
  getAdminConversation: (0, import_space_sdk.defineAction)({
    description: "Returns one 'Message Admin' conversation for the Admin inbox: who it belongs to, its needs-admin and admin-present flags, and every message in it (the participant's, the assistant's and the admin's), oldest first. Requires a live admin session token.",
    request: import_space_sdk.z.object({
      token: import_space_sdk.z.string().min(1).max(200),
      conversationId: import_space_sdk.z.string().min(1).max(100)
    }),
    response: import_space_sdk.z.object({
      conversation: import_space_sdk.z.object({
        id: import_space_sdk.z.string(),
        participantRole: import_space_sdk.z.string(),
        participantName: import_space_sdk.z.string(),
        participantDetail: import_space_sdk.z.string(),
        needsAdmin: import_space_sdk.z.boolean(),
        adminPresent: import_space_sdk.z.boolean()
      }),
      messages: import_space_sdk.z.array(adminChatMessageSchema)
    }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      await requireAdminSession(sb, args.token);
      const rows = await sb.select(
        "delivery_admin_conversations",
        `id=eq.${enc(args.conversationId)}&limit=1`
      );
      const c = rows[0];
      if (!c) throw new Error("That conversation could not be found.");
      const messages = await listAdminMessages(sb, c.id);
      return {
        conversation: {
          id: c.id,
          participantRole: c.participant_role,
          participantName: c.participant_name ?? "",
          participantDetail: await adminParticipantDetail(sb, c.participant_role, c.participant_id),
          needsAdmin: c.needs_admin,
          adminPresent: c.admin_present
        },
        messages: await toAdminChatMessages(sb, messages, c.participant_role)
      };
    }
  }),
  adminReplyAdminChat: (0, import_space_sdk.defineAction)({
    description: "Sends the admin's own reply in a 'Message Admin' conversation from the Admin inbox. Replying steps the admin into the conversation: the needs-admin flag clears and the SG Delivery assistant stays quiet in that conversation until the admin leaves it. Requires a live admin session token.",
    request: import_space_sdk.z.object({
      token: import_space_sdk.z.string().min(1).max(200),
      conversationId: import_space_sdk.z.string().min(1).max(100),
      body: import_space_sdk.z.string().trim().min(1, "Type a message first.").max(1e3)
    }),
    response: import_space_sdk.z.object({ ok: import_space_sdk.z.literal(true) }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      await requireAdminSession(sb, args.token);
      const rows = await sb.select(
        "delivery_admin_conversations",
        `id=eq.${enc(args.conversationId)}&limit=1`
      );
      if (!rows[0]) throw new Error("That conversation could not be found.");
      await appendAdminMessage(sb, args.conversationId, "admin", args.body);
      await setConversationFlags(sb, args.conversationId, { adminPresent: true, needsAdmin: false });
      ctx.invalidateQueries();
      return { ok: true };
    }
  }),
  adminLeaveAdminChat: (0, import_space_sdk.defineAction)({
    description: "The admin leaves a 'Message Admin' conversation they had stepped into: the SG Delivery assistant can answer new messages in it again (when automatic replies are on). Requires a live admin session token.",
    request: import_space_sdk.z.object({
      token: import_space_sdk.z.string().min(1).max(200),
      conversationId: import_space_sdk.z.string().min(1).max(100)
    }),
    response: import_space_sdk.z.object({ ok: import_space_sdk.z.literal(true) }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      await requireAdminSession(sb, args.token);
      await setConversationFlags(sb, args.conversationId, { adminPresent: false });
      ctx.invalidateQueries();
      return { ok: true };
    }
  }),
  setAiAdminReplies: (0, import_space_sdk.defineAction)({
    description: "Switches the SG Delivery assistant's automatic replies to 'Message Admin' chats on or off for the whole app. When off, new messages simply wait in the Admin inbox for the admin to reply. Requires a live admin session token.",
    request: import_space_sdk.z.object({
      token: import_space_sdk.z.string().min(1).max(200),
      enabled: import_space_sdk.z.boolean()
    }),
    response: import_space_sdk.z.object({ aiRepliesEnabled: import_space_sdk.z.boolean() }),
    async handler(ctx, args) {
      const sb = await (0, import_supabase.requireSupabase)(ctx);
      await requireAdminSession(sb, args.token);
      await (0, import_supabase.setAppSetting)(ctx, AI_REPLIES_SETTING, args.enabled ? "on" : "off");
      ctx.invalidateQueries();
      return { aiRepliesEnabled: args.enabled };
    }
  })
};
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  ADDONS,
  Actions,
  SPEED_TIERS,
  STOP_FEE_CENTS,
  VEHICLES
});
