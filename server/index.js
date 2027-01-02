// SG Delivery Staff — standalone server (Node 20 + Express).
// Serves the API (POST /api/<actionName>) and the built client from
// client/dist, same origin. Publishable Supabase key only (env var
// SUPABASE_SECRET_KEY (server-only, Render env) then
// SUPABASE_PUBLISHABLE_KEY take precedence over the key saved on the
// setup screen); never a Secret key. Actions are the ported Staff space
// actions (server/actions.js): each has a zod `request` schema and a
// `handler(ctx, args)`; the dispatcher validates the request body and
// returns { ok: true, ...data } or { ok: false, error }.
const express = require("express");
const { guard: securityGuard, securityHeaders, jsonErrorHandler } = require("./security-guard");
const path = require("path");
const fs = require("fs");
const { Actions, autoCancelAdapter } = require("./actions");
const autoCancel = require("./auto-cancel");
// Standalone-only additions live outside the ported bundle: the driver
// promotion action (Missions & Promos) is merged into Actions here.
Actions.getAdminPromotions = require("./promotion").getAdminPromotions;
// Platform-worker CPF admin action (DOB + irreversible opt-in), same pattern.
Actions.adminSetDriverCpf = require("./cpf").adminSetDriverCpf;
// AI Security Guard events for the AI Office (admin-only, masked).
Actions.getAdminSecurityEvents = require("./security-admin").getAdminSecurityEvents;
// Secure email password reset (2026-12-23): request/complete actions
// for customer/driver/subagent/admin. The old direct-reset actions in
// the bundle now refuse — reset needs the emailed single-use link.
Object.assign(Actions, require("./password-reset-staff"));
const { getStoredSupabaseKey, SupabaseClient, supabaseKeyHint } = require("./supabase");
const localstore = require("./localstore");
const { completeInference } = require("./inference");

const app = express();
// Render sits behind one proxy hop; trust it so req.ip is the real
// client IP (used only as a hash for password-reset rate limiting).
app.set('trust proxy', 1);
const PORT = process.env.PORT || 3000;

// 20mb: driver/customer photos are sent as base64 in chat and proof photos.
app.use(securityHeaders);
app.use(express.json({ limit: "20mb" }));
app.use(jsonErrorHandler(securityGuard));
app.use(securityGuard.middleware);

app.get("/api/health", (req, res) => res.json({ ok: true, service: "sg-delivery-staff" }));

// Server-side cron data path (2026-12-31): monthly driver statements +
// proof-photo cleanup read/delete through this server (which holds the
// Supabase Secret key in Render env only) because the delivery_* tables
// are RLS-locked. Both routes require the CRON_SHARED_SECRET header and
// are disabled (503) until that env var is set. See server/cron-data.js.
const { cronStatementData, cronPhotoCleanup } = require("./cron-data");
app.post("/api/cronStatementData", cronStatementData);
app.post("/api/cronPhotoCleanup", cronPhotoCleanup);

app.post("/api/:action", async (req, res) => {
  const def = Actions[req.params.action];
  if (!def) {
    securityGuard.recordSuspicious(req.ip || "unknown", req.params.action, "Unknown action");
    return res.status(400).json({ ok: false, error: `Unknown action: ${req.params.action}` });
  }
  // The ctx the ported actions expect. invalidateQueries is a no-op here
  // (it only told the space client to refetch; the standalone client
  // refetches through its own mutation cache instead). db is a stub that
  // throws — the ported actions no longer touch it (see ./localstore);
  // the stub only exists so a missed call site fails loudly, not silently.
  const ctx = {
    db: () => {
      throw new Error("ctx.db is not available in the standalone server — local data lives in ./localstore");
    },
    inference: { complete: (prompt, opts) => completeInference(prompt, opts) },
    invalidateQueries: () => {},
    ip: req.ip,
  };
  try {
    const args = def.request ? def.request.parse(req.body ?? {}) : req.body || {};
    const data = await def.handler(ctx, args);
    res.json({ ok: true, ...(data || {}) });
  } catch (e) {
    const status = e.status && Number.isInteger(e.status) ? e.status : 400;
    const message =
      e.name === "ZodError" ? e.issues?.[0]?.message || e.message : e.message || "Something went wrong. Please try again.";
    console.error(`[api:${req.params.action}]`, message);
    res.status(status).json({ ok: false, error: message });
  }
});

// Password-reset links land on /reset-password?token=... — keep the
// token out of referrers and caches; the client strips it from the
// address bar as soon as it reads it.
app.get('/reset-password', (req, res, next) => {
  res.set('Referrer-Policy', 'no-referrer');
  res.set('Cache-Control', 'no-store');
  next();
});

// Serve the built client (built into client/dist).
const DIST = path.join(__dirname, "..", "client", "dist");
if (fs.existsSync(path.join(DIST, "index.html"))) {
  app.use(express.static(DIST));
  app.use((req, res) => {
    if (req.path.startsWith("/api/")) return res.status(404).json({ ok: false, error: "Not found." });
    res.sendFile(path.join(DIST, "index.html"));
  });
} else {
  app.get("/", (req, res) =>
    res.send(
      "SG Delivery Staff API is running. The client has not been built yet — run <code>npm run build</code> in <code>client/</code> to produce <code>client/dist</code>."
    )
  );
}


// Auto-cancel unaccepted orders after 24h (see auto-cancel.js).
autoCancel.startAutoCancelInterval({
  listSearching: async () => {
    const key = await getStoredSupabaseKey(null);
    if (!key) return [];
    return autoCancelAdapter(new SupabaseClient(key)).listSearching();
  },
  cancelIfSearching: async (row, patch) => {
    const key = await getStoredSupabaseKey(null);
    if (!key) return [];
    return autoCancelAdapter(new SupabaseClient(key)).cancelIfSearching(row, patch);
  },
});

app.listen(PORT, async () => {
  console.log(`[server] listening on port ${PORT}`);
  const fromEnv = !!((process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_PUBLISHABLE_KEY || "").trim());
  const key = await getStoredSupabaseKey(null);
  if (!key) {
    console.log("[server] no Supabase key yet — open the setup screen to paste the Publishable key.");
  } else {
    try {
      const connected = await new SupabaseClient(key).probe();
      console.log(
        `[server] Supabase key ${fromEnv ? "(env)" : "(saved)"} (hint ...${supabaseKeyHint(key)}), connected: ${connected}`
      );
    } catch (e) {
      console.log(`[server] Supabase key ${fromEnv ? "(env)" : "(saved)"} (hint ...${supabaseKeyHint(key)}), probe failed: ${e.message}`);
    }
  }
  if (localstore.getSetting("hitpay_api_key")) console.log("[server] HitPay credentials saved.");
  if (!process.env.LLM_API_KEY) {
    console.log("[server] no LLM_API_KEY set — Message Admin AI auto-reply is off; chats will be flagged for the admin.");
  }
});
