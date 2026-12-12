// SG Delivery Staff — driver promotion (Missions & Promos), standalone-only
// addition. Kept out of the ported actions bundle (server/actions.js);
// server/index.js merges getAdminPromotions into Actions before dispatch.
//
// One weekly scheme, two period types (Asia/Singapore):
//   weekend Sat 00:00 – Sun 23:59:59, tiers 13→S$13, 21→S$26, 32→S$49
//   weekday Mon 00:00 – Fri 23:59:59, tiers 10→S$5, 17→S$12, 23→S$25
// Highest tier only, gated on completed orders AND an acceptance rate
// of 90% or above AND 0 no-shows in the period. The driver app credits the
// bonus to the wallet after each period; this handler also lazily credits the last finished period when the admin
// opens Missions & Promos (same rules, insert ignore-duplicates, so the two
// paths can never double-credit). First periods: weekend from Sat
// 2026-12-12, weekday from Mon 2026-12-14 — never credit earlier.
//
// Definitions (verified schema):
//   completed  = status 'delivered', driver_phone set, delivered_at in window
//   no-show    = status 'cancelled', driver_phone set, cancelled_by 'driver',
//                updated_at in window (there is no cancelled_at)
//   acceptance = accepted offers / offers with offered_at in window
//                (delivery_job_offers); 0 offers or missing table → 100%
// Naive timestamps are UTC — append Z when parsing. The promotion tables
// (delivery_job_offers, delivery_promotion_bonuses) may not exist yet, so
// every read/write against them is guarded and degrades gracefully.
"use strict";

const crypto = require("crypto");
const { SupabaseClient, getStoredSupabaseKey, NOT_CONNECTED_MESSAGE } = require("./supabase");

const PROMO_START_WEEKEND = "2026-12-12"; // first Saturday
const PROMO_START_WEEKDAY = "2026-12-14"; // first Monday
const PROMO_TIERS = {
  weekend: [
    { orders: 13, bonusCents: 1300 },
    { orders: 21, bonusCents: 2600 },
    { orders: 32, bonusCents: 4900 },
  ],
  weekday: [
    { orders: 10, bonusCents: 500 },
    { orders: 17, bonusCents: 1200 },
    { orders: 23, bonusCents: 2500 },
  ],
};
// Minimum acceptance rate required to earn a bonus, as a 0–1 fraction
// (acceptanceRate values in this file are fractions, not percent).
const MIN_ACCEPTANCE_RATE = 0.9;
const SGT_OFFSET_MS = 8 * 60 * 60 * 1000; // Asia/Singapore is UTC+8, no DST
const DAY_MS = 24 * 60 * 60 * 1000;

// ---------- pure helpers (unit-tested from /tmp) ----------

// Parse a Supabase timestamp to epoch ms. Naive values (no zone designator)
// are UTC, so append Z; values that already carry Z or an offset parse as-is.
function parseTimestampMs(value) {
  if (!value) return NaN;
  const s = String(value).trim();
  if (!s) return NaN;
  const hasZone = /([zZ]|[+-]\d{2}:?\d{2})$/.test(s);
  return Date.parse(hasZone ? s : `${s.replace(" ", "T")}Z`);
}

function acceptanceRate(acceptedOffers, offers) {
  if (!offers) return 1; // 0 offers (or missing offers table) counts as 100%
  return acceptedOffers / offers;
}

function promoStartFor(periodType) {
  return periodType === "weekend" ? PROMO_START_WEEKEND : PROMO_START_WEEKDAY;
}

// Earned bonus in cents for one driver in one period: highest tier reached,
// but 0 when the acceptance rate is below 90%, with any no-show, or when
// the period predates the scheme. `acceptanceRate` is a 0–1 fraction.
function bonusCentsFor({ periodType, periodStart, completed, noShows, acceptanceRate: rate = 1 }) {
  if (periodStart < promoStartFor(periodType)) return 0;
  if (rate < MIN_ACCEPTANCE_RATE) return 0;
  if (noShows > 0) return 0;
  let bonus = 0;
  for (const tier of PROMO_TIERS[periodType]) {
    if (completed >= tier.orders) bonus = tier.bonusCents;
  }
  return bonus;
}

// Date-string arithmetic on YYYY-MM-DD (treated as a plain calendar date).
function addDays(dateStr, days) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d) + days * DAY_MS);
  const pad = (n) => String(n).padStart(2, "0");
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

// The period containing `nowMs`: Sat/Sun → that weekend (start = Saturday),
// Mon–Fri → that weekday period (start = Monday).
function currentPeriod(nowMs) {
  const sgt = new Date(nowMs + SGT_OFFSET_MS);
  const pad = (n) => String(n).padStart(2, "0");
  const today = `${sgt.getUTCFullYear()}-${pad(sgt.getUTCMonth() + 1)}-${pad(sgt.getUTCDate())}`;
  const dow = sgt.getUTCDay(); // 0 Sun … 6 Sat, in SGT
  if (dow === 6) return { periodType: "weekend", periodStart: today };
  if (dow === 0) return { periodType: "weekend", periodStart: addDays(today, -1) };
  return { periodType: "weekday", periodStart: addDays(today, -(dow - 1)) };
}

// The finished period immediately before `period`: a weekend follows the
// Mon–Fri weekday period (Mon = Sat − 5); a weekday period follows the
// weekend (Sat = Mon − 2).
function previousPeriod(period) {
  if (period.periodType === "weekend") {
    return { periodType: "weekday", periodStart: addDays(period.periodStart, -5) };
  }
  return { periodType: "weekend", periodStart: addDays(period.periodStart, -2) };
}

// [startMs, endMs) in epoch ms for a period: SGT midnight on periodStart,
// plus 2 days (weekend) or 5 days (weekday).
function periodWindow(period) {
  const [y, m, d] = period.periodStart.split("-").map(Number);
  const startMs = Date.UTC(y, m - 1, d) - SGT_OFFSET_MS;
  const days = period.periodType === "weekend" ? 2 : 5;
  return { startMs, endMs: startMs + days * DAY_MS };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function formatDate(dateStr) {
  const [y, m, d] = dateStr.split("-").map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

// e.g. "Weekend · Sat 12 Dec – Sun 13 Dec 2026" /
//      "Weekday · Mon 14 Dec – Fri 18 Dec 2026" (en-GB style).
function periodLabel(period) {
  const endDate = addDays(period.periodStart, period.periodType === "weekend" ? 1 : 4);
  const [sy, sm, sd] = period.periodStart.split("-").map(Number);
  const [ey, em, ed] = endDate.split("-").map(Number);
  const startText =
    sy === ey && sm === em ? `${sd}` : sy === ey ? `${sd} ${MONTHS[sm - 1]}` : formatDate(period.periodStart);
  const days = period.periodType === "weekend" ? "Sat" : "Mon";
  const endDay = period.periodType === "weekend" ? "Sun" : "Fri";
  const name = period.periodType === "weekend" ? "Weekend" : "Weekday";
  return `${name} · ${days} ${startText} – ${endDay} ${ed} ${MONTHS[em - 1]} ${ey}`;
}

// Aggregate raw rows into per-driver stats for one period window.
function aggregatePeriod(period, orders, offers) {
  const { startMs, endMs } = periodWindow(period);
  const inWindow = (ms) => Number.isFinite(ms) && ms >= startMs && ms < endMs;
  const byPhone = new Map();
  const entry = (phone) => {
    if (!byPhone.has(phone)) {
      byPhone.set(phone, { completed: 0, offers: 0, acceptedOffers: 0, noShows: 0 });
    }
    return byPhone.get(phone);
  };
  for (const order of orders) {
    const phone = order.driver_phone;
    if (!phone) continue;
    if (order.status === "delivered" && inWindow(parseTimestampMs(order.delivered_at))) {
      entry(phone).completed += 1;
    } else if (
      order.status === "cancelled" &&
      order.cancelled_by === "driver" &&
      inWindow(parseTimestampMs(order.updated_at))
    ) {
      entry(phone).noShows += 1;
    }
  }
  for (const offer of offers) {
    const phone = offer.driver_phone;
    if (!phone) continue;
    if (!inWindow(parseTimestampMs(offer.offered_at))) continue;
    const e = entry(phone);
    e.offers += 1;
    if (offer.accepted === true || offer.accepted_at) e.acceptedOffers += 1;
  }
  return byPhone;
}

// ---------- handler ----------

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

// Guarded select: a missing promotion table yields [], never an error page.
async function selectOrEmpty(sb, table, query) {
  try {
    return await sb.select(table, query);
  } catch {
    return [];
  }
}

function buildRows(period, driversByPhone, statsByPhone, bonusesByPhone) {
  const rows = [];
  const phones = new Set([...statsByPhone.keys(), ...bonusesByPhone.keys()]);
  for (const phone of phones) {
    const driver = driversByPhone.get(phone);
    if (!driver) continue; // rows are drivers on file with activity this period
    const stats = statsByPhone.get(phone) ?? { completed: 0, offers: 0, acceptedOffers: 0, noShows: 0 };
    const rate = acceptanceRate(stats.acceptedOffers, stats.offers);
    const creditedRow = bonusesByPhone.get(phone);
    const earned = bonusCentsFor({
      periodType: period.periodType,
      periodStart: period.periodStart,
      completed: stats.completed,
      noShows: stats.noShows,
      acceptanceRate: rate,
    });
    rows.push({
      driverName: driver.full_name ?? "",
      driverPhone: phone,
      completed: stats.completed,
      offers: stats.offers,
      acceptedOffers: stats.acceptedOffers,
      acceptanceRate: rate,
      noShows: stats.noShows,
      // A credited row is what was actually paid; show that amount.
      bonusCents: creditedRow ? creditedRow.bonus_cents ?? earned : earned,
      credited: Boolean(creditedRow),
    });
  }
  rows.sort((a, b) => b.completed - a.completed || a.driverName.localeCompare(b.driverName, "en-GB"));
  return rows;
}

// Lazily credit earned bonuses for a finished period. Insert with
// ignore-duplicates on unique(driver_phone, period_type, period_start), so
// re-viewing (or the driver app crediting first) never double-credits.
// Returns the set of phones credited by this call. Fully guarded: a missing
// bonuses table just means nothing is credited from Staff yet.
async function lazyCredit(sb, period, rows) {
  const creditedNow = new Set();
  if (period.periodStart < promoStartFor(period.periodType)) return creditedNow;
  for (const row of rows) {
    if (row.credited || row.bonusCents <= 0) continue;
    try {
      const { status } = await sb.request(
        "POST",
        "/rest/v1/delivery_promotion_bonuses?on_conflict=driver_phone,period_type,period_start",
        {
          body: {
            driver_phone: row.driverPhone,
            period_type: period.periodType,
            period_start: period.periodStart,
            orders_completed: row.completed,
            acceptance_rate: row.acceptanceRate,
            no_shows: row.noShows,
            bonus_cents: row.bonusCents,
            credited_at: new Date().toISOString(),
          },
          prefer: "resolution=ignore-duplicates,return=minimal",
        }
      );
      if (status >= 200 && status < 300) creditedNow.add(row.driverPhone);
    } catch {
      // Table may not exist yet — the bonus stays Pending on the page.
    }
  }
  return creditedNow;
}

async function getAdminPromotions(ctx, args) {
  const key = await getStoredSupabaseKey(ctx);
  if (!key) throw new Error(NOT_CONNECTED_MESSAGE);
  const sb = new SupabaseClient(key);
  await requireAdmin(sb, args?.token);

  const current = currentPeriod(Date.now());
  const last = previousPeriod(current);

  // Volumes are small: fetch recent orders/offers once and aggregate both
  // period windows in JS (naive timestamps parsed as UTC).
  const [drivers, orders, offers, bonusRows] = await Promise.all([
    sb.select("delivery_drivers", "select=id,full_name,phone&limit=1000"),
    sb.select(
      "delivery_orders",
      "select=status,driver_phone,delivered_at,cancelled_by,updated_at" +
        "&status=in.(delivered,cancelled)&driver_phone=not.is.null" +
        "&order=updated_at.desc&limit=10000"
    ),
    selectOrEmpty(sb, "delivery_job_offers", "select=driver_phone,offered_at,accepted,accepted_at&limit=10000"),
    selectOrEmpty(
      sb,
      "delivery_promotion_bonuses",
      "select=driver_phone,period_type,period_start,bonus_cents,credited_at" +
        `&period_start=in.(${current.periodStart},${last.periodStart})&limit=10000`
    ),
  ]);

  const driversByPhone = new Map();
  for (const driver of drivers) {
    if (driver.phone) driversByPhone.set(driver.phone, driver);
  }
  const bonusesFor = (period) => {
    const map = new Map();
    for (const row of bonusRows) {
      if (row.period_type === period.periodType && row.period_start === period.periodStart) {
        map.set(row.driver_phone, row);
      }
    }
    return map;
  };

  const currentRows = buildRows(
    current,
    driversByPhone,
    aggregatePeriod(current, orders, offers),
    bonusesFor(current)
  );

  // Last finished period: credit anything earned but not yet credited
  // (driver app normally does this; Staff viewing is the backstop), then
  // reflect those credits in the rows returned.
  const lastRows = buildRows(last, driversByPhone, aggregatePeriod(last, orders, offers), bonusesFor(last));
  const creditedNow = await lazyCredit(sb, last, lastRows);
  for (const row of lastRows) {
    if (creditedNow.has(row.driverPhone)) row.credited = true;
  }

  const periodPayload = (period, state, rows) => ({
    periodType: period.periodType,
    periodStart: period.periodStart,
    label: periodLabel(period),
    state,
    tiers: PROMO_TIERS[period.periodType],
    rows,
  });

  return {
    minAcceptanceRate: MIN_ACCEPTANCE_RATE,
    tiers: PROMO_TIERS,
    current: periodPayload(current, "in_progress", currentRows),
    last: periodPayload(last, "finished", lastRows),
  };
}

module.exports = {
  MIN_ACCEPTANCE_RATE,
  PROMO_START_WEEKEND,
  PROMO_START_WEEKDAY,
  PROMO_TIERS,
  parseTimestampMs,
  acceptanceRate,
  bonusCentsFor,
  addDays,
  currentPeriod,
  previousPeriod,
  periodWindow,
  periodLabel,
  aggregatePeriod,
  // Action definition merged into Actions by server/index.js. No `request`
  // schema — the dispatcher passes the raw body through when none is set.
  getAdminPromotions: { handler: getAdminPromotions },
};
