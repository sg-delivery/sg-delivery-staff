// SG Delivery Staff — platform-worker CPF (Platform Workers Act).
// Standalone-only addition kept out of the ported actions bundle
// (server/actions.js); server/index.js merges adminSetDriverCpf into
// Actions (same pattern as ./promotion), and actions.js requires this
// module only for the pure calculations behind the admin overview's
// per-driver CPF fields and the driver statement entries.
//
// Official CPF contribution table for platform workers, 2025–2029.
// Monthly Net Earnings (NE) = gross earnings after the Fixed Expense
// Deduction Amount (FEDA). Age bands: <=35, 36–45, 46–50, 51–55,
// 56–60, 61–65, 66–70, >70. "Increased" cohort = born in/after 1995
// (mandatory) or born before 1995 and opted in. Rates below are
// [total%, worker%] of NE when NE > S$750; operator% = total − worker
// (2025: 3.5, 2026: 7, 2027: 10.5 / 9 at 66–70 / 7.5 above 70,
// 2028: 14 / 13 at 61–65 / 9 / 7.5, 2029: 17 / 13 / 9 / 7.5).
// Years before 2025 use the 2025 table, after 2029 the 2029 table.
//
// Thresholds (increased cohort): NE <= S$50 nil; S$50 < NE <= S$500
// operator share only; S$500 < NE <= S$750 worker share phases in as
// worker% × 0.03 × (NE − 500) (worker% in percentage points, so it
// reaches the full worker% × NE at NE = 750) and total = operator% ×
// NE + worker; NE > S$750 full rates. Total is rounded to the nearest
// dollar, worker share rounded down to the dollar, operator pays the
// difference. Annual NE ceiling S$102,000: only NE up to the ceiling
// (less NE already counted earlier in the calendar year) contributes.
//
// Non-opt-in cohort (born before 1995, not opted in): MediSave only,
// worker pays, operator 0. Rates when NE > S$750 by age band
// (<=35 / 36–45 / 46–50 / >50): 8 / 9 / 10 / 10.5%. NE <= S$500 nil;
// S$500 < NE <= S$750: coefficient × (NE − 500) with coefficients
// 0.24 / 0.27 / 0.30 / 0.315. The MediSave amount is rounded down to
// the dollar and total = worker (operator stays 0).
//
// FEDA (expense deduction from gross): car / MPV / van / lorry /
// towing 60%, courier / e-bike 35%, unknown vehicle 20%. Applied per
// order by that order's vehicle. Gross per order = driver payout
// share (fare − 15% − S$0.50) + ERP (100% to driver) ; promotion
// bonuses add to gross with FEDA at the driver's own vehicle rate
// (unknown → 20%). Cash and card orders both count. Cash collected
// (what the driver physically took) = discounted fare + ERP on cash
// orders only.
//
// Driver CPF columns on delivery_drivers (added by SQL, see
// CPF_COLUMNS_SQL): cpf_opt_in boolean, cpf_opt_in_at timestamptz.
// date_of_birth already exists. Until the SQL is run, reads treat
// opt-in as false and adminSetDriverCpf answers with the SQL to run.
"use strict";

const crypto = require("crypto");
const { defineAction, z } = require("./shim");
const { SupabaseClient, getStoredSupabaseKey, NOT_CONNECTED_MESSAGE } = require("./supabase");

const CPF_COLUMNS_SQL =
  "alter table delivery_drivers add column if not exists cpf_opt_in boolean not null default false, " +
  "add column if not exists cpf_opt_in_at timestamptz;";

const AGE_BAND_LIMITS = [35, 45, 50, 55, 60, 65, 70]; // last band is >70
const ANNUAL_NE_CEILING_CENTS = 102000 * 100;

// [total%, worker%] per age band, NE > S$750, increased cohort.
const INCREASED_RATES = {
  2025: [[14, 10.5], [15, 11.5], [16, 12.5], [16.5, 13], [16.5, 13], [14, 10.5], [14, 10.5], [12.5, 9]],
  2026: [[20, 13], [21, 14], [22, 15], [22.5, 15.5], [22.5, 15.5], [19.5, 12.5], [16.5, 9.5], [12.5, 5.5]],
  2027: [[26, 15.5], [27, 16.5], [28, 17.5], [28.5, 18], [28.5, 18], [23.5, 13], [16.5, 7.5], [12.5, 5]],
  2028: [[32, 18], [33, 19], [34, 20], [34, 20], [34, 20], [26, 13], [16.5, 7.5], [12.5, 5]],
  2029: [[37, 20], [37, 20], [37, 20], [37, 20], [37, 20], [26, 13], [16.5, 7.5], [12.5, 5]],
};
// MediSave-only (non-opt-in, born before 1995): [rate% >S$750, phase-in coefficient]
// for age bands <=35, 36–45, 46–50, >50.
const MEDISAVE_RATES = [[8, 0.24], [9, 0.27], [10, 0.3], [10.5, 0.315]];

const SGT_OFFSET_MS = 8 * 60 * 60 * 1000;

// ---------- pure helpers (unit-tested in cpf.test.js) ----------

// Parse YYYY-MM-DD strictly; returns {y, m, d} or null.
function parseDob(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value ?? "").trim());
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const t = new Date(Date.UTC(y, mo - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return null;
  return { y, m: mo, d };
}

// Age in whole years on a calendar date {y, m, d}.
function ageOn(dob, on) {
  let age = on.y - dob.y;
  if (on.m < dob.m || (on.m === dob.m && on.d < dob.d)) age -= 1;
  return age;
}

function ageBandIndex(age) {
  for (let i = 0; i < AGE_BAND_LIMITS.length; i++) {
    if (age <= AGE_BAND_LIMITS[i]) return i;
  }
  return AGE_BAND_LIMITS.length; // >70
}

// Cohort for a driver at a reference instant (ms). Opt-in only counts
// once cpfOptInAt has passed (a missing opt-in date counts as already
// effective). Unknown / invalid DOB → "unknown" (never guessed).
function cpfCohort({ dateOfBirth, cpfOptIn, cpfOptInAt }, atMs = Date.now()) {
  const dob = parseDob(dateOfBirth);
  if (!dob) return "unknown";
  if (dob.y >= 1995) return "mandatory";
  if (cpfOptIn) {
    const optMs = cpfOptInAt ? parseTimestampMs(cpfOptInAt) : NaN;
    if (!Number.isFinite(optMs) || optMs <= atMs) return "opt-in";
  }
  return "medisave-only";
}

// FEDA % for a vehicle key ("car", "ebike", …) or display name
// ("Car", "E-bike", "Van 1.7m", …). Unknown / empty → 20.
function fedaPercentForVehicle(vehicle) {
  const v = String(vehicle ?? "").trim().toLowerCase().replace(/[\s_-]+/g, "");
  if (!v) return 20;
  if (v === "ebike" || v === "courier" || v === "motorcycle") return 35;
  if (
    ["car", "mpv", "van17", "van24", "van1.7m", "van2.4m", "lorry10", "lorry14", "lorry24",
     "lorry10ft", "lorry14ft", "lorry24ft", "biketowing", "cartowing"].includes(v)
  ) return 60;
  return 20;
}

// One month's CPF from that month's NE. `year`/`month` (1–12) pick the
// rate table and the age (age at month end). annualNeBeforeCents is
// NE already counted earlier in the same calendar year (ceiling).
// Returns cents amounts (whole dollars) plus the rates used; cohort
// "unknown" returns zeros with null rates — DOB must be recorded first.
function cpfForMonth({ dateOfBirth, cpfOptIn, cpfOptInAt, year, month, netEarningsCents, annualNeBeforeCents = 0 }) {
  const monthEnd = { y: year, m: month, d: new Date(Date.UTC(year, month, 0)).getUTCDate() };
  const monthEndMs = Date.UTC(year, month - 1, monthEnd.d) - SGT_OFFSET_MS + 24 * 60 * 60 * 1000 - 1;
  const cohort = cpfCohort({ dateOfBirth, cpfOptIn, cpfOptInAt }, monthEndMs);
  const base = {
    cohort,
    age: null,
    totalRatePercent: null,
    workerRatePercent: null,
    operatorRatePercent: null,
    contributoryNeCents: 0,
    totalCents: 0,
    workerCents: 0,
    operatorCents: 0,
  };
  const dob = parseDob(dateOfBirth);
  if (!dob || cohort === "unknown") return base;
  const age = ageOn(dob, monthEnd);
  base.age = age;
  const neCents = Math.max(0, Math.round(netEarningsCents || 0));
  const remainingCeiling = Math.max(0, ANNUAL_NE_CEILING_CENTS - Math.max(0, annualNeBeforeCents || 0));
  const effNeCents = Math.min(neCents, remainingCeiling);
  base.contributoryNeCents = effNeCents;
  if (effNeCents <= 0) return base;
  const ne = effNeCents / 100; // dollars

  if (cohort === "medisave-only") {
    const band = age <= 35 ? 0 : age <= 45 ? 1 : age <= 50 ? 2 : 3;
    const [rate, coeff] = MEDISAVE_RATES[band];
    base.totalRatePercent = rate;
    base.workerRatePercent = rate;
    base.operatorRatePercent = 0;
    let workerDollars = 0;
    if (ne > 750) workerDollars = (rate / 100) * ne;
    else if (ne > 500) workerDollars = coeff * (ne - 500);
    const worker = Math.floor(workerDollars);
    base.workerCents = worker * 100;
    base.totalCents = worker * 100;
    base.operatorCents = 0;
    return base;
  }

  const tableYear = Math.min(2029, Math.max(2025, year));
  const [totalRate, workerRate] = INCREASED_RATES[tableYear][ageBandIndex(age)];
  const operatorRate = Math.round((totalRate - workerRate) * 10) / 10;
  base.totalRatePercent = totalRate;
  base.workerRatePercent = workerRate;
  base.operatorRatePercent = operatorRate;
  if (ne <= 50) return base;
  let totalDollars, workerDollars;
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

// ---------- order-row money (mirrors actions.js fare rules) ----------

function orderFareCents(row) {
  if (typeof row.fare_cents === "number") return row.fare_cents;
  if (typeof row.price === "number") return Math.round(row.price * 100);
  return 0;
}
function orderDiscountCents(row) {
  const m = /^promo15:(?:[A-Z0-9]+:)?(\d+)$/.exec(String(row?.vehicle_type ?? ""));
  return m ? Number(m[1]) : 0;
}
function erpTotalCents(row) {
  if (typeof row.erp_total_cents === "number") return Math.round(row.erp_total_cents);
  if (Array.isArray(row.erp_charges)) {
    return row.erp_charges.reduce(
      (sum, c) => sum + (c && typeof c.amount_cents === "number" ? Math.round(c.amount_cents) : 0),
      0
    );
  }
  return 0;
}
function driverPayoutCents(row) {
  const fare = orderFareCents(row);
  return fare - (Math.round(fare * 0.15) + 50);
}
function paymentMethodOf(row) {
  const p = String(row.payment_method ?? "cash").toLowerCase();
  return p === "card" ? "Card" : p === "wallet" ? "Wallet" : "Cash";
}

// Naive timestamps are UTC — append Z when parsing (as in promotion.js).
function parseTimestampMs(value) {
  if (!value) return NaN;
  const s = String(value).trim();
  if (!s) return NaN;
  const hasZone = /([zZ]|[+-]\d{2}:?\d{2})$/.test(s);
  return Date.parse(hasZone ? s : `${s.replace(" ", "T")}Z`);
}

// Singapore calendar month key "YYYY-MM" for an instant, or null.
function sgtMonthKey(ms) {
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms + SGT_OFFSET_MS);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}
function orderMonthKey(row) {
  return sgtMonthKey(parseTimestampMs(row.delivered_at ?? row.updated_at));
}
// A bonus counts in the month it was credited (paid); period_start
// (a plain date) is the fallback when credited_at is missing.
function bonusMonthKey(row) {
  const credited = sgtMonthKey(parseTimestampMs(row.credited_at));
  if (credited) return credited;
  const m = /^(\d{4})-(\d{2})/.exec(String(row.period_start ?? ""));
  return m ? `${m[1]}-${m[2]}` : null;
}

// Aggregate one driver's delivered orders + bonuses for one month
// ("YYYY-MM") into gross / NE / cash collected, then the CPF amounts.
// bonusFedaVehicle: the driver's own vehicle (bonus FEDA rate).
function summarizeDriverMonth({ driver, orders, bonuses, monthKey, annualNeBeforeCents = 0 }) {
  let grossCents = 0;
  let neCentsExact = 0;
  let cashCollectedCents = 0;
  let bonusCents = 0;
  let fedaWeighted = 0; // sum(gross × feda%) for the displayed average
  for (const row of orders) {
    if (orderMonthKey(row) !== monthKey) continue;
    const erp = erpTotalCents(row);
    const gross = driverPayoutCents(row) + erp;
    const feda = fedaPercentForVehicle(row.vehicle);
    grossCents += gross;
    neCentsExact += (gross * (100 - feda)) / 100;
    fedaWeighted += gross * feda;
    if (paymentMethodOf(row) === "Cash") {
      cashCollectedCents += orderFareCents(row) - orderDiscountCents(row) + erp;
    }
  }
  for (const row of bonuses || []) {
    if (bonusMonthKey(row) !== monthKey) continue;
    const bonus = typeof row.bonus_cents === "number" ? Math.round(row.bonus_cents) : 0;
    if (!bonus) continue;
    const feda = fedaPercentForVehicle(driver.mode_of_transport ?? driver.vehicle);
    bonusCents += bonus;
    grossCents += bonus;
    neCentsExact += (bonus * (100 - feda)) / 100;
    fedaWeighted += bonus * feda;
  }
  const netEarningsCents = Math.round(neCentsExact);
  const [year, month] = monthKey.split("-").map(Number);
  const cpf = cpfForMonth({
    dateOfBirth: driver.date_of_birth ?? driver.dateOfBirth ?? "",
    cpfOptIn: driver.cpf_opt_in === true || driver.cpf_opt_in === 1 || driver.cpfOptIn === true,
    cpfOptInAt: driver.cpf_opt_in_at ?? driver.cpfOptInAt ?? null,
    year,
    month,
    netEarningsCents,
    annualNeBeforeCents,
  });
  return {
    month: monthKey,
    grossCents,
    bonusCents,
    netEarningsCents,
    cashCollectedCents,
    fedaPercent: grossCents > 0 ? Math.round((fedaWeighted / grossCents) * 10) / 10 : null,
    ...cpf,
  };
}

// NE per month for one driver (for the annual-ceiling running total).
function neByMonth(driver, orders, bonuses) {
  const months = new Map();
  const add = (key, gross, feda) => {
    if (!key) return;
    months.set(key, (months.get(key) || 0) + (gross * (100 - feda)) / 100);
  };
  for (const row of orders) {
    add(orderMonthKey(row), driverPayoutCents(row) + erpTotalCents(row), fedaPercentForVehicle(row.vehicle));
  }
  for (const row of bonuses || []) {
    const bonus = typeof row.bonus_cents === "number" ? Math.round(row.bonus_cents) : 0;
    add(bonusMonthKey(row), bonus, fedaPercentForVehicle(driver.mode_of_transport ?? driver.vehicle));
  }
  for (const [k, v] of months) months.set(k, Math.round(v));
  return months;
}

// { "YYYY-MM": NE cents counted in earlier months of that year }.
function annualNeBeforeByMonth(driver, orders, bonuses) {
  const byMonth = neByMonth(driver, orders, bonuses);
  const out = {};
  const years = new Set([...byMonth.keys()].map((k) => k.slice(0, 4)));
  for (const year of years) {
    let running = 0;
    for (let m = 1; m <= 12; m++) {
      const key = `${year}-${String(m).padStart(2, "0")}`;
      out[key] = running;
      running += byMonth.get(key) || 0;
    }
  }
  return out;
}

// Which driver an order belongs to: phone first, then plate, then
// name (the overview's existing matching, made exclusive so one order
// is never counted for two drivers).
function assignOrdersToDrivers(driverRows, orders) {
  const byPhone = new Map();
  const byPlate = new Map();
  const byName = new Map();
  for (const d of driverRows) {
    if (d.phone) byPhone.set(String(d.phone).replace(/[\s-]/g, ""), d);
    if (d.plate_number) byPlate.set(String(d.plate_number).toLowerCase(), d);
    if (d.full_name) byName.set(String(d.full_name).toLowerCase(), d);
  }
  const mine = new Map(driverRows.map((d) => [d.id, []]));
  for (const row of orders) {
    const driver =
      (row.driver_phone && byPhone.get(String(row.driver_phone).replace(/[\s-]/g, ""))) ||
      (row.driver_plate && byPlate.get(String(row.driver_plate).toLowerCase())) ||
      (row.driver_name && byName.get(String(row.driver_name).toLowerCase())) ||
      null;
    if (driver) mine.get(driver.id).push(row);
  }
  return mine;
}

// Current-month CPF summary per driver id, from delivered orders and
// bonuses since 1 Jan (Singapore) of the current year — the year-to-
// date NE feeds the S$102,000 annual ceiling.
function currentMonthSummaries(driverRows, orders, bonuses, nowMs = Date.now()) {
  const monthKey = sgtMonthKey(nowMs);
  const ordersByDriver = assignOrdersToDrivers(driverRows, orders);
  const bonusesByPhone = new Map();
  for (const b of bonuses || []) {
    if (!b.driver_phone) continue;
    if (!bonusesByPhone.has(b.driver_phone)) bonusesByPhone.set(b.driver_phone, []);
    bonusesByPhone.get(b.driver_phone).push(b);
  }
  const out = new Map();
  for (const d of driverRows) {
    const mine = ordersByDriver.get(d.id) || [];
    const myBonuses = bonusesByPhone.get(d.phone) || [];
    const annualBefore = annualNeBeforeByMonth(d, mine, myBonuses)[monthKey] || 0;
    out.set(d.id, summarizeDriverMonth({
      driver: d, orders: mine, bonuses: myBonuses, monthKey, annualNeBeforeCents: annualBefore,
    }));
  }
  return out;
}

// ---------- Supabase reads (guarded: missing tables/columns degrade) ----------

const ORDER_SELECT =
  "select=id,status,driver_phone,driver_name,driver_plate,vehicle,vehicle_type," +
  "fare_cents,price,payment_method,erp_total_cents,erp_charges,delivered_at,updated_at";
const ORDER_SELECT_NO_ERP =
  "select=id,status,driver_phone,driver_name,driver_plate,vehicle,vehicle_type," +
  "fare_cents,price,payment_method,delivered_at,updated_at";

// Delivered orders since 1 Jan (Singapore) of `sinceYear`. Tries the
// ERP columns first; if they do not exist yet, retries without them
// (ERP then counts as 0 rather than breaking the page).
async function fetchDeliveredOrdersSince(sb, sinceYear) {
  const sinceIso = new Date(Date.UTC(sinceYear, 0, 1) - SGT_OFFSET_MS).toISOString();
  const filter = `&status=eq.delivered&delivered_at=gte.${sinceIso}&order=delivered_at.desc&limit=10000`;
  try {
    return await sb.select("delivery_orders", ORDER_SELECT + filter);
  } catch {
    try {
      return await sb.select("delivery_orders", ORDER_SELECT_NO_ERP + filter);
    } catch {
      return [];
    }
  }
}

// Promotion bonuses (all drivers, or one phone). Missing table → [].
async function fetchBonuses(sb, driverPhone) {
  try {
    const phoneFilter = driverPhone ? `&driver_phone=eq.${encodeURIComponent(driverPhone)}` : "";
    return await sb.select(
      "delivery_promotion_bonuses",
      `select=driver_phone,period_type,period_start,bonus_cents,credited_at${phoneFilter}&limit=10000`
    );
  } catch {
    return [];
  }
}

// ---------- admin action: adminSetDriverCpf ----------

async function requireAdmin(sb, token) {
  const expired = () => new Error("Your admin session has expired — log out and log in again.");
  if (!token || typeof token !== "string") throw expired();
  const hash = crypto.createHash("sha256").update(`sg-delivery-session:${token}`).digest("hex");
  let rows;
  try {
    rows = await sb.select(
      "delivery_sessions",
      `token=eq.${encodeURIComponent(hash)}&role=eq.admin&select=account_id,expires_at&limit=1`
    );
  } catch {
    throw expired();
  }
  const row = rows[0];
  if (!row || !(parseTimestampMs(row.expires_at) > Date.now())) throw expired();
}

const adminSetDriverCpf = defineAction({
  description:
    "Sets one driver's CPF record from the Admin Drivers tab: date of birth (delivery_drivers.date_of_birth, YYYY-MM-DD or empty to clear) and CPF opt-in (cpf_opt_in / cpf_opt_in_at). Opt-in is irreversible — once true it can never be set back to false. Drivers born in/after 1995 are in the increased CPF cohort whether or not opt-in is ticked. Needs the cpf_opt_in columns SQL run once in Supabase; until then answers with that SQL and changes nothing. Requires a live admin session token.",
  request: z.object({
    token: z.string().min(1).max(200),
    driverId: z.number().int().positive(),
    dateOfBirth: z.string().trim().max(10).default(""),
    cpfOptIn: z.boolean(),
  }),
  response: z.object({
    ok: z.literal(true),
    driverId: z.number(),
    dateOfBirth: z.string(),
    cpfOptIn: z.boolean(),
    cpfOptInAt: z.string().nullable(),
    cpfCohort: z.string(),
  }),
  async handler(ctx, args) {
    const key = await getStoredSupabaseKey(ctx);
    if (!key) throw new Error(NOT_CONNECTED_MESSAGE);
    const sb = new SupabaseClient(key);
    await requireAdmin(sb, args.token);
    return setDriverCpf(sb, args);
  },
});

// Core of adminSetDriverCpf after admin auth (unit-tested with a fake
// Supabase client in cpf.test.js).
async function setDriverCpf(sb, args) {
  const dob = String(args.dateOfBirth ?? "").trim();
  if (dob) {
    const parsed = parseDob(dob);
    if (!parsed) throw new Error("Date of birth must be a real date in YYYY-MM-DD form.");
    const today = new Date(Date.now() + SGT_OFFSET_MS);
    if (ageOn(parsed, { y: today.getUTCFullYear(), m: today.getUTCMonth() + 1, d: today.getUTCDate() }) < 0) {
      throw new Error("Date of birth cannot be in the future.");
    }
  }

  const rows = await sb.select("delivery_drivers", `id=eq.${args.driverId}&limit=1`);
  const driver = rows[0];
  if (!driver) throw new Error("Driver not found.");
  if (!("cpf_opt_in" in driver) || !("cpf_opt_in_at" in driver)) {
    throw new Error(
      `CPF opt-in is not switched on in the database yet — the cpf_opt_in columns are missing from delivery_drivers. Run this SQL in the Supabase SQL Editor first, then try again: ${CPF_COLUMNS_SQL}`
    );
  }
  const wasOptIn = driver.cpf_opt_in === true || driver.cpf_opt_in === 1;
  if (wasOptIn && !args.cpfOptIn) {
    throw new Error("CPF opt-in is irreversible — this driver has already opted in and cannot opt out.");
  }
  const cpfOptInAt = args.cpfOptIn
    ? wasOptIn && driver.cpf_opt_in_at
      ? driver.cpf_opt_in_at
      : new Date().toISOString()
    : null;
  let updated;
  try {
    updated = await sb.update("delivery_drivers", `id=eq.${args.driverId}`, {
      date_of_birth: dob,
      cpf_opt_in: args.cpfOptIn,
      cpf_opt_in_at: cpfOptInAt,
    });
  } catch (e) {
    if (/cpf_opt_in/i.test(e instanceof Error ? e.message : "")) {
      throw new Error(
        `CPF opt-in is not switched on in the database yet — run this SQL in the Supabase SQL Editor first, then try again: ${CPF_COLUMNS_SQL}`
      );
    }
    throw e;
  }
  const row = (updated && updated[0]) || { ...driver, date_of_birth: dob, cpf_opt_in: args.cpfOptIn, cpf_opt_in_at: cpfOptInAt };
  return {
    ok: true,
    driverId: args.driverId,
    dateOfBirth: row.date_of_birth ?? dob,
    cpfOptIn: row.cpf_opt_in === true || row.cpf_opt_in === 1,
    cpfOptInAt: row.cpf_opt_in_at ?? null,
    cpfCohort: cpfCohort({
      dateOfBirth: row.date_of_birth ?? dob,
      cpfOptIn: row.cpf_opt_in === true || row.cpf_opt_in === 1,
      cpfOptInAt: row.cpf_opt_in_at ?? null,
    }),
  };
}

module.exports = {
  CPF_COLUMNS_SQL,
  INCREASED_RATES,
  MEDISAVE_RATES,
  ANNUAL_NE_CEILING_CENTS,
  parseDob,
  ageOn,
  ageBandIndex,
  cpfCohort,
  fedaPercentForVehicle,
  cpfForMonth,
  orderFareCents,
  orderDiscountCents,
  erpTotalCents,
  driverPayoutCents,
  paymentMethodOf,
  parseTimestampMs,
  sgtMonthKey,
  bonusMonthKey,
  summarizeDriverMonth,
  neByMonth,
  annualNeBeforeByMonth,
  assignOrdersToDrivers,
  currentMonthSummaries,
  fetchDeliveredOrdersSince,
  fetchBonuses,
  setDriverCpf,
  // Action definition merged into Actions by server/index.js.
  adminSetDriverCpf,
};
