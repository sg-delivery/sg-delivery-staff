// Secure email password reset for the Staff app (2026-12-23).
// Standalone-only addition merged into Actions by server/index.js
// (same pattern as ./promotion), so the ported actions bundle stays
// untouched except its four old direct-reset handlers, which now
// refuse. Roles: customer, driver, subagent, admin. Admin accounts
// have no email column — the reset email goes to the username only
// when the username itself is an email address (as the live admin
// accounts' are); otherwise the generic response is returned and the
// master admin must help.
const crypto = require('crypto');
const { defineAction, z } = require('./shim');
const { requireSupabase } = require('./supabase');
const { createPasswordReset } = require('./password-reset');

function sha256Hex(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}
const normalizePhone = (p) => String(p || '').replace(/[\s-]/g, '');
const normalizeEmail = (e) => String(e || '').trim().toLowerCase();
const enc = encodeURIComponent;

function dbAdapter(sb) {
  const qs = (q) => new URLSearchParams(q || {}).toString();
  return {
    select: (table, q) => sb.select(table, qs(q)),
    insert: async (table, row) => [await sb.insert(table, row)],
    update: (table, row, q) => sb.update(table, qs(q), row),
    remove: (table, q) => sb.remove(table, qs(q)),
  };
}

async function findByPhoneOrEmail(db, table, loginId) {
  const phone = normalizePhone(loginId);
  if (phone && !String(loginId).includes('@')) {
    const rows = await db.select(table, { phone: `eq.${phone}`, limit: '1' });
    if (rows && rows[0]) return rows[0];
  }
  const email = normalizeEmail(loginId);
  if (email.includes('@')) {
    // ilike for case-insensitivity, then exact-match in JS so %/_
    // wildcards in the input can never widen the match.
    const rows = await db.select(table, { email: `ilike.${enc(email)}`, limit: '5' });
    return (rows || []).find((r) => normalizeEmail(r.email) === email) || null;
  }
  return null;
}

const getById = (table) => async (db, id) => {
  const rows = await db.select(table, { id: `eq.${id}`, limit: '1' });
  return rows && rows[0] ? rows[0] : null;
};

function makeReset(sb) {
  return createPasswordReset({
    db: dbAdapter(sb),
    appName: 'SG Delivery',
    defaultAppUrl: 'https://sg-delivery-staff.onrender.com',
    roles: {
      customer: {
        table: 'delivery_customers',
        label: 'customer',
        find: (db, loginId) => findByPhoneOrEmail(db, 'delivery_customers', loginId),
        getById: getById('delivery_customers'),
        email: (row) => row.email,
        passwordHash: (row, pw) => sha256Hex(`sg-delivery-customer:${normalizePhone(row.phone)}:${pw}`),
      },
      driver: {
        table: 'delivery_drivers',
        label: 'driver',
        find: (db, loginId) => findByPhoneOrEmail(db, 'delivery_drivers', loginId),
        getById: getById('delivery_drivers'),
        email: (row) => row.email,
        passwordHash: (row, pw) => sha256Hex(`sg-delivery-driver:${normalizePhone(row.phone)}:${pw}`),
      },
      subagent: {
        table: 'delivery_subagents',
        label: 'subagent',
        find: async (db, loginId) => {
          const id = String(loginId).trim().toLowerCase();
          const all = await db.select('delivery_subagents', { order: 'id.asc', limit: '1000' });
          return (all || []).find((s) => String(s.username).toLowerCase() === id)
            || (all || []).find((s) => normalizeEmail(s.email) === id)
            || null;
        },
        getById: getById('delivery_subagents'),
        email: (row) => row.email,
        passwordHash: (row, pw) => sha256Hex(`sg-delivery-subagent:${String(row.username).trim().toLowerCase()}:${pw}`),
      },
      admin: {
        table: 'delivery_admins',
        label: 'admin',
        find: async (db, loginId) => {
          const id = String(loginId).trim().toLowerCase();
          const all = await db.select('delivery_admins', { order: 'id.asc', limit: '1000' });
          return (all || []).find((r) => String(r.username).toLowerCase() === id) || null;
        },
        getById: getById('delivery_admins'),
        // No email column: only an email-shaped username can receive mail.
        email: (row) => (String(row.username).includes('@') ? row.username : ''),
        passwordHash: (row, pw) => sha256Hex(`sg-delivery-admin:${String(row.username).trim().toLowerCase()}:${pw}`),
      },
    },
  });
}

const requestPasswordReset = defineAction({
  description: 'Emails a single-use, 30-minute password reset link to the registered email for the given role (customer/driver/subagent/admin) and login id. Always returns the same generic message whether or not the account exists. Rate-limited per IP, login id and account.',
  request: z.object({
    role: z.enum(['customer', 'driver', 'subagent', 'admin']),
    loginId: z.string().trim().min(1).max(120),
  }),
  response: z.object({ ok: z.literal(true), message: z.string() }),
  async handler(ctx, args) {
    const sb = await requireSupabase(ctx);
    const result = await makeReset(sb).request({ role: args.role, loginId: args.loginId, ip: ctx.ip });
    return { ok: true, message: result.message };
  },
});

const completePasswordReset = defineAction({
  description: 'Completes an email password reset: claims the single-use token atomically, sets the new password, and revokes all sessions for that account. Expired/used/invalid tokens are refused.',
  request: z.object({
    token: z.string().trim().min(1).max(200),
    newPassword: z.string().min(6).max(100),
  }),
  response: z.object({ ok: z.literal(true), reset: z.boolean(), role: z.string() }),
  async handler(ctx, args) {
    const sb = await requireSupabase(ctx);
    const result = await makeReset(sb).complete({ token: args.token, newPassword: args.newPassword });
    return { ok: true, reset: result.reset, role: result.role };
  },
});

module.exports = { requestPasswordReset, completePasswordReset };
