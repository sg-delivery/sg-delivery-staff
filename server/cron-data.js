// SG Delivery Staff — server-side cron data path (2026-12-31).
//
// Why: the delivery_* tables are RLS-locked with no anon policies, so the
// local monthly driver-statement generator and the daily proof-photo
// cleanup can no longer read Supabase with the Publishable key. This
// module runs on the Staff Render server, which already holds the
// Supabase Secret key in its environment only (SUPABASE_SECRET_KEY).
// The database stays locked; no anon access is reopened and no secret
// ever reaches a client/browser.
//
// Auth: both endpoints require header `x-cron-secret` matching the
// CRON_SHARED_SECRET environment variable on this Render service
// (timing-safe compare). If CRON_SHARED_SECRET is not set, the endpoints
// are disabled (503) — they never fall open. Jayson sets the same value
// in Render and in the local cron secret file; it is never in chat/git.
//
// Data minimisation for statements: bank account numbers never leave
// this server (only last 4), dates of birth never leave (only the CPF
// worker rate for the requested month), NRIC/address/licence fields are
// not selected at all.
"use strict";
const crypto = require("crypto");
const { getStoredSupabaseKey, SupabaseClient, SUPABASE_URL } = require("./supabase");

const CPF_RATES = [[35, 13], [45, 14], [50, 15], [60, 15.5], [65, 12.5], [70, 9.5], [Infinity, 5.5]];

function cpfRateForAge(age) {
  for (const [maxAge, rate] of CPF_RATES) if (age <= maxAge) return rate;
  return 5.5;
}

function ageAt(dobStr, atDate) {
  if (!dobStr) return null;
  const dob = new Date(`${String(dobStr).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(dob.getTime())) return null;
  let age = atDate.getUTCFullYear() - dob.getUTCFullYear();
  const m = atDate.getUTCMonth() - dob.getUTCMonth();
  if (m < 0 || (m === 0 && atDate.getUTCDate() < dob.getUTCDate())) age -= 1;
  return age;
}

function cronSecretOk(req) {
  const expected = (process.env.CRON_SHARED_SECRET || "").trim();
  if (!expected) return "disabled";
  const given = String(req.get("x-cron-secret") || "");
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

async function selectAll(sb, table, select) {
  const rows = [];
  for (let offset = 0; ; offset += 1000) {
    const batch = await sb.select(table, `select=${select}&limit=1000&offset=${offset}`);
    rows.push(...batch);
    if (batch.length < 1000) break;
  }
  return rows;
}

// POST /api/cronStatementData  { month: "YYYY-MM" }
// Returns { ok, month, drivers, orders, withdrawals } with only the
// fields the statement generator needs. Orders/withdrawals are returned
// in full (all months) because SG numbers are a global creation rank and
// pending balance needs earnings/cashouts up to month end; the generator
// does the month filtering exactly as before.
async function cronStatementData(req, res) {
  const auth = cronSecretOk(req);
  if (auth === "disabled") return res.status(503).json({ ok: false, error: "Cron data path not configured (CRON_SHARED_SECRET not set on this server)." });
  if (!auth) return res.status(401).json({ ok: false, error: "Unauthorized." });
  const month = String(req.body?.month || "");
  if (!/^\d{4}-\d{2}$/.test(month)) return res.status(400).json({ ok: false, error: "month must be YYYY-MM." });
  const [year, mon] = month.split("-").map(Number);
  const monthEnd = new Date(Date.UTC(year, mon, 0)); // last day of month
  try {
    const key = await getStoredSupabaseKey(null);
    if (!key) return res.status(503).json({ ok: false, error: "No Supabase key configured on this server." });
    const sb = new SupabaseClient(key);
    const [driversRaw, orders, withdrawals] = await Promise.all([
      selectAll(sb, "delivery_drivers",
        "id,full_name,email,phone,date_of_birth,bank_name,bank_account_number,mode_of_transport,plate_number,approved,suspended"),
      selectAll(sb, "delivery_orders",
        "id,created_at,delivered_at,status,fare_cents,payment_method,driver_phone,pickup_address,dropoff_address,erp_charges,erp_total_cents"),
      selectAll(sb, "delivery_withdrawals",
        "id,driver_id,amount_cents,bank_name,bank_account_masked,status,created_at,decided_at"),
    ]);
    const drivers = driversRaw.map((d) => {
      const acct = String(d.bank_account_number || "").trim();
      const age = ageAt(d.date_of_birth, monthEnd);
      return {
        id: d.id,
        full_name: d.full_name,
        email: d.email,
        phone: d.phone,
        bank_name: d.bank_name,
        bank_account_last4: acct.length >= 4 ? acct.slice(-4) : "",
        mode_of_transport: d.mode_of_transport,
        plate_number: d.plate_number,
        approved: d.approved,
        suspended: d.suspended,
        cpf_rate: age === null ? null : cpfRateForAge(age),
        cpf_age: age,
      };
    });
    res.set("Cache-Control", "no-store");
    return res.json({ ok: true, month, drivers, orders, withdrawals });
  } catch (e) {
    console.error("[cronStatementData]", e.message);
    return res.status(500).json({ ok: false, error: "Statement data failed on the server. Check server logs." });
  }
}

function threeMonthsAgo(now = new Date()) {
  const d = new Date(now);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - 3);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay));
  return d;
}

// POST /api/cronPhotoCleanup  { dryRun?: boolean }
// Deletes pickup/drop-off photos for orders created more than 3 months
// ago from the proof-photos bucket, then clears the photo paths.
// Order records are otherwise untouched. Same selection rule as the old
// local script. A failed delete leaves the path for tomorrow's retry.
async function cronPhotoCleanup(req, res) {
  const auth = cronSecretOk(req);
  if (auth === "disabled") return res.status(503).json({ ok: false, error: "Cron data path not configured (CRON_SHARED_SECRET not set on this server)." });
  if (!auth) return res.status(401).json({ ok: false, error: "Unauthorized." });
  const dryRun = req.body?.dryRun === true;
  const cutoffIso = threeMonthsAgo().toISOString().replace(/\.\d{3}Z$/, "Z");
  try {
    const key = await getStoredSupabaseKey(null);
    if (!key) return res.status(503).json({ ok: false, error: "No Supabase key configured on this server." });
    const sb = new SupabaseClient(key);
    const orders = await sb.select(
      "delivery_orders",
      "select=id,created_at,pickup_photo_path,delivery_photo_path" +
        `&created_at=lt.${cutoffIso}` +
        "&or=(pickup_photo_path.not.is.null,delivery_photo_path.not.is.null)&limit=500"
    );
    let deleted = 0, wouldDelete = 0, failed = 0;
    const failures = [];
    for (const order of orders) {
      const clear = {};
      for (const col of ["pickup_photo_path", "delivery_photo_path"]) {
        const path = order[col];
        if (!path) continue;
        if (dryRun) { wouldDelete += 1; continue; }
        const encoded = String(path).split("/").map(encodeURIComponent).join("/");
        const del = await fetch(`${SUPABASE_URL}/storage/v1/object/proof-photos/${encoded}`, {
          method: "DELETE",
          headers: {
            apikey: key,
            ...(key.split(".").length === 3 ? { Authorization: `Bearer ${key}` } : {}),
          },
        }).catch(() => null);
        if (del && (del.status === 200 || del.status === 204 || del.status === 404)) {
          clear[col] = null;
          deleted += 1;
        } else {
          failed += 1;
          failures.push({ order_id: order.id, column: col, status: del ? del.status : "unreachable" });
        }
      }
      if (Object.keys(clear).length) {
        try {
          await sb.update("delivery_orders", `id=eq.${order.id}`, clear);
        } catch (e) {
          failed += 1;
          failures.push({ order_id: order.id, column: "clear_paths", status: e.message });
        }
      }
    }
    return res.json({
      ok: failed === 0, dryRun, cutoff: cutoffIso,
      oldOrdersWithPhotos: orders.length, deleted, wouldDelete, failed, failures,
    });
  } catch (e) {
    console.error("[cronPhotoCleanup]", e.message);
    return res.status(500).json({ ok: false, error: "Photo cleanup failed on the server. Check server logs." });
  }
}

module.exports = { cronStatementData, cronPhotoCleanup, _test: { cpfRateForAge, ageAt, threeMonthsAgo } };
