// Admin-only read of the Staff server's AI Security Guard events
// (2027-01-02). Merged into Actions by server/index.js like
// getAdminPromotions. Admin session check mirrors promotion.js
// requireAdmin (sha256 session hash, role=admin, not expired).
// Events are already masked by security-guard.js; this returns the
// Staff guard only — other services guard themselves but their
// in-memory events are not shared, and we do not invent their data.
"use strict";

const crypto = require("crypto");
const { SupabaseClient, getStoredSupabaseKey, NOT_CONNECTED_MESSAGE } = require("./supabase");
const { guard } = require("./security-guard");

async function requireAdmin(sb, token) {
  const expired = () => new Error("Your admin session has expired — log out and log in again.");
  if (!token || typeof token !== "string") throw expired();
  const hash = crypto.createHash("sha256").update(`sg-delivery-session:${token}`).digest("hex");
  let rows;
  try {
    rows = await sb.select(
      "delivery_sessions",
      `token=eq.${encodeURIComponent(hash)}&role=eq.admin&select=account_id,expires_at&limit=1`,
    );
  } catch {
    throw expired();
  }
  const row = rows[0];
  const expires = row ? Date.parse(String(row.expires_at).replace(" ", "T") + (String(row.expires_at).endsWith("Z") ? "" : "Z")) : NaN;
  if (!row || !(expires > Date.now())) throw expired();
}

const getAdminSecurityEvents = {
  // No request schema: dispatcher passes the raw body through.
  async handler(ctx, args) {
    const key = await getStoredSupabaseKey(ctx);
    if (!key) throw new Error(NOT_CONNECTED_MESSAGE);
    await requireAdmin(new SupabaseClient(key), args?.token);
    return { security: guard.summary() };
  },
};

module.exports = { getAdminSecurityEvents };
