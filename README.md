# SG Delivery Staff — standalone

A publicly hostable standalone port of the SG Delivery Staff app (subagent +
admin together, one shared sign-in). Node.js 20 + Express server serving the
API and the built Vite/React client from the same origin, backed by the same
Supabase project (`paylater-sg`) and the same `delivery_*` tables as the live
app. No schema changes, no data migration. Built so it can later be wrapped
as an Android app and published on Google Play, like the Customer and Driver
apps.

## Run it

```bash
npm install
npm run build        # builds the client into client/dist
npm start            # starts the server: node server/index.js
```

Then open http://localhost:3000 (or `$PORT`).

Development (server with watch + Vite dev server):

```bash
npm run dev
```

## First run — setup (do this on the public URL after deploy)

1. Open the app. It opens on a setup screen asking for the Supabase
   **Publishable key**. Paste it and save — the server tests the key
   against Supabase first and only saves it if Supabase accepts it.
2. Sign in as admin or subagent. The app works fully now.
3. For real HitPay payouts, paste the HitPay API key + salt in Admin
   Settings (see below). Without them, payout approval is recorded
   in-app only.
4. Optionally set `LLM_API_KEY` (below) for Message Admin AI auto-replies.

## Environment variables

All optional. Copy `.env.example` to `.env` for local runs; on a host,
set them in the host's environment settings instead.

| Variable | Purpose |
| --- | --- |
| `PORT` | Server port (default `3000`). |
| `LLM_API_KEY` | OpenAI-compatible API key for Message Admin AI auto-replies. **Without it, auto-reply is off**: messages are stored and flagged `needs_admin` for the admin; nothing is invented. |
| `LLM_BASE_URL` | OpenAI-compatible base URL (default `https://api.openai.com/v1`). |
| `LLM_MODEL` | Chat model (default `gpt-4o-mini`). |
| `SUPABASE_PUBLISHABLE_KEY` | Optional deploy-time override for the Supabase Publishable key. Takes precedence over the key saved on the setup screen. Publishable key only. |

The Supabase project URL is hardcoded server-side
(`https://odoayumfghogyxpruvzy.supabase.co`), exactly as the live app does.

## Keys and security — read this

- **Publishable key only.** The server sends the key in the `apikey` header
  and in `Authorization: Bearer`, exactly as the live Staff app does. It
  never stores, accepts, logs or transmits a Supabase Secret
  (`service_role`) key: the setup form refuses `sb_secret_` keys and legacy
  JWTs with `role: "service_role"`, and any legacy `supabase_secret_key`
  entry found in the store is deleted.
- **Changing a saved key.** Once a key is saved, the API refuses to replace
  it without a live admin session token (a signed-in subagent must not be
  able to re-point the app at another project). To change it: delete
  `server/data/store.json` on the server (or set
  `SUPABASE_PUBLISHABLE_KEY`) and save the new key on the setup screen.
- The server's own store is `server/data/store.json` (created on first
  save, atomic write, never committed — see `.gitignore`). It holds only:
  the saved Supabase Publishable key, the HitPay API key + salt, the AI
  auto-reply on/off flag, driver profile history, driver suspension
  history, and profile-change request baselines. It never holds passwords, card numbers or CVCs. API
  responses never return these values — only `keyHint` (last 4 chars of
  the Supabase key) and masked HitPay hints.
- Passwords are stored in Supabase as SHA-256 with a per-role salt prefix
  (`sg-delivery-admin:`, `sg-delivery-subagent:`, `sg-delivery-driver:`,
  `sg-delivery-customer:`). Sessions store only the hash
  `SHA-256("sg-delivery-session:<token>")`, never the raw token.

## What this app does

Both sides of the Staff app, one shared sign-in (Subagent / Admin tabs):

- **Admin:** a dark navy sidebar console (Dashboard, Orders, Drivers,
  Customers, Subagents, Vehicles & Pricing, Earnings & Payouts, Missions
  & Promos, Inbox, Feedback, Settings; admin email + Log Out at the
  foot; drawer on small screens). Dashboard (greeting, stat cards from
  real Supabase data, a last-7-days Orders & revenue chart, a Needs
  attention panel built from real signals, live driver map, live
  orders), Orders (reassign / cancel, item photos on every card),
  Drivers ("Waiting for approval" list + Approve, full driver details,
  job-type editor), Customers (tap-to-expand order lists with item
  photos), Subagents (visibility tick boxes, driver lists), Earnings &
  Payouts (payout approval, platform/subagent/admin splits), Inbox
  (Message Admin chats, AI auto-reply toggle), Settings (HitPay key +
  salt, admin account, AI toggle).
- **Subagent:** the same pages scoped to their own drivers only, with the
  admin's tick boxes deciding what they can see.
- **Driver suspension:** the admin can suspend a driver with a reason
  (which also takes the driver off duty) and reinstate them; each event
  is kept in a suspension timeline on the driver's card. Until the
  suspension columns exist in Supabase the reads treat every driver as
  not suspended and the suspend / reinstate buttons answer with the SQL
  to run.
- **Accounts search + filters:** the Drivers and Customers tabs (Admin
  and Subagent) have a search box and All / Drivers / Customers /
  Suspended pills; driver and customer cards carry Call (tel:) and
  WhatsApp (wa.me) buttons using the phone on file.
- **Bank Changes card:** the Admin Dashboard lists pending driver
  profile-change requests with Approve · Mark done / Reject.
- **Live driver map on top:** the Admin Dashboard opens with the live
  driver map above the welcome note, stats and orders.
- **Dashboard aggregates:** the Dashboard's stat cards, 7-day Orders &
  revenue chart, today's revenue, pending-order count and completion
  rate come from dedicated server-side reads in `getAdminOverview`
  (7-day buckets, today's revenue, pending counts), so the 200-order
  list cap can never under-count them. No average-rating card — there
  is no real rating source.
- **Vehicles & Pricing:** a read-only table of the 10 vehicle types
  with their real base fares and per-km rates, speed tiers and the $6
  extra-stop fee. Pricing lives in the apps' code and there is no
  pricing table, so the page says so plainly ("Pricing is set in the
  app — ask Muse to change a fare") and offers no editor.
- **Missions & Promos:** an honest empty state — there is no missions
  or promos system in the app, so the page says "No missions or
  promos running yet" and that running one needs a promo system built
  first. No promo, discount or code is invented.
- **Add admin (master only):** Admin Settings lists every admin account
  ("Main admin" badge on the original) and, for the master admin only,
  an Add admin form (email + password). Login and forgot-password match
  by email across all admin accounts. There is no remove-admin path.
- **Feedback tab:** Admin and Subagent pages have a Feedback tab with
  Customer feedback and Driver feedback lists, newest first (stars,
  message, sender name/phone, date, SG order number when about an
  order). Read-only; replies go through the Message Admin chat. Until
  the delivery_feedback table exists the tab shows "No feedback yet."
- **Driver approval:** new drivers sign up unapproved and see "Waiting for
  approval"; they cannot go on duty or see/accept jobs until staff approve
  them (enforced in the Driver app; the Approve button lives here).
- **Cancelled orders display $0.00** in Orders lists, Dashboard live
  orders, and per-customer lists (display only; stored fare and
  payouts/earnings untouched).
- **Email login:** subagents and admins can log in and reset their
  password with the email on their account as well as their username
  (case-insensitive, same password).
- **Message Admin AI:** customer and driver chats auto-reply from the
  sender's real Supabase data only; action/change requests get a "the
  admin will follow up" reply and the conversation is flagged "Needs
  admin". Driver-facing replies appear as plain "Admin" replies (drivers
  are never told the AI replies to them); the Inbox labels automatic
  replies "SG Delivery assistant · AI". With no `LLM_API_KEY`, auto-reply
  is off and every message is flagged for the admin.
- **Account deletion:** subagents can delete their own account from
  Profile (admins cannot be deleted from the app).

## HitPay

`getPaymentGatewayStatus` reports `hitpayConnected` — true only when both
the HitPay API key and salt are saved in the server store.

- **Save credentials:** Admin Settings → HitPay, paste the API key + salt.
  The server tests the key against HitPay with a read-only list call that
  creates nothing, and saves it only if HitPay accepts it. The key is
  masked afterwards and can be removed from the same section.
- With HitPay connected, approving a payout calls HitPay transfers
  (POST /v1/transfers, SGD via FAST from the HitPay balance) and only then
  records Paid, showing the transfer reference and status; if HitPay
  refuses or can't be reached, nothing is recorded as paid and the payout
  stays pending. Without a key, approval records in-app only.
- Card payments are not taken in this app (no checkout here); the card fee
  and fare model live in the Customer app.

## API

All actions are `POST /api/<camelCaseActionName>` with a JSON body.
Success: `{ok:true, ...data}`. Failure: `{ok:false, error:"..."}`. The 85
actions are the Staff space's actions, unchanged: `getSupabaseSettings`,
`saveSupabaseKey`, `getHitPaySettings`, `saveHitPaySettings`,
`removeHitPaySettings`, `searchAddress`, `reverseGeocode`, `getQuote`,
`createOrder`, `getPaymentGatewayStatus`, `startHitPayPayment`,
`completeHitPayPayment`, `listOrders`, `registerCustomer`, `loginCustomer`,
`resetCustomerPassword`, `logoutCustomer`, `listCustomerOrders`,
`cancelOrder`, `acceptOrder`, `updateDriverLocation`, `uploadPickupPhoto`,
`advanceOrder`, `uploadDeliveryPhoto`, `driverCancelOrder`, `listMessages`,
`sendMessage`, `registerDriver`, `updateDriverBankDetails`,
`requestProfileChange`, `loginDriver`, `resetDriverPassword`,
`setDriverDuty`, `saveDriverDutyLocation`, `getDriverAccount`,
`setDriverJobTypes`, `getDriverPickupDistance`, `saveDriverPickupDistance`,
`getDriverDestination`, `saveDriverDestination`, `getDriverWallet`,
`getDriverStatements`, `requestWithdrawal`, `decideWithdrawal`,
`approvePayout`, `registerSubagent`, `updateSubagentProfile`,
`loginSubagent`, `resetSubagentPassword`, `logoutSubagent`,
`deleteSubagentAccount`, `getSubagentOverview`, `subagentAddDriver`,
`subagentSetDriverJobTypeUnlocks`, `adminStatus`, `setupAdmin`,
`loginAdmin`, `resetAdminPassword`, `updateAdminCredentials`, `logoutAdmin`,
`getAdminOverview`, `getAdminDriverLocations`, `setSubagentPermissions`,
`setDriverJobTypeUnlocks`, `adminAssignDriverSubagent`,
`adminApproveDriver`, `adminUpdateDriverProfile`, `decideProfileRequest`,
`adminReassignOrder`, `adminCancelOrder`, `getCustomerAdminChat`,
`sendCustomerAdminMessage`, `getDriverAdminChat`, `sendDriverAdminMessage`,
`getAdminInbox`, `getAdminConversation`, `adminReplyAdminChat`,
`adminLeaveAdminChat`, `setAiAdminReplies`, `adminSuspendDriver`,
`adminReinstateDriver`, `listAdminAccounts`, `addAdminAccount`,
`getAdminFeedback`, `getSubagentFeedback`.

## Port notes — what changed from the space version

The client (`client/src/App.tsx`) and the server logic
(`server/actions.js`) are the Staff space's files, ported, not rewritten.
Only the platform pieces changed:

- **Space SDK → local shims.** `createActionClient` became a fetch Proxy
  (`client/src/api.ts`: POST `/api/<name>`, full response body returned).
  `spaceQueryClient` became a local QueryClient with the same defaults
  (30s stale time, no refetch on window focus, no retries, auto-invalidate
  after mutations with no own handler). `SafeAreaTopScrim` and
  `fileToBase64` were reimplemented from the SDK source
  (`client/src/space-shims.tsx`). The `actionFields` macro became a
  build-time generator (`scripts/gen-fields.mjs`, vendored from the SDK's
  field-props logic) that writes `client/src/fields.generated.ts` from the
  server's zod schemas — re-run on every client build.
- **Drizzle/SQLite store → JSON file store** (`server/localstore.js`,
  `server/data/store.json`): app settings, driver profile history, and
  profile-change request baselines. The 4 call sites in the actions that
  used `ctx.db` were rewired to it; everything else in the actions is
  byte-for-byte the transpiled space code.
- **AI inference → `server/inference.js`:** an OpenAI-compatible
  chat-completions call returning `{reply, needsAdmin}`; throws without
  `LLM_API_KEY`, and the caller posts its honest fallback and flags the
  conversation for the admin.
- **Maps → Leaflet + OpenStreetMap** (`client/src/FleetMap.tsx`,
  `client/src/RouteMap.tsx`): the space's bundled HatchMaps runtime does
  not exist outside Muse. The live Admin driver map keeps its initials
  badges (orange, green + larger when selected) and tap-to-select; the
  route map keeps numbered pins, the route line, the driver marker with
  its dashed line, and the place list with Google Maps links. RouteMap is
  only used by the dead customer/driver booking code kept inside App.tsx.
- **Supabase key:** env var `SUPABASE_PUBLISHABLE_KEY` takes precedence
  over the key saved on the setup screen (same as the Customer/Driver
  standalone apps). The Staff app's Supabase client still sends the key in
  both the `apikey` and `Authorization: Bearer` headers, exactly as the
  live Staff app does.
- **Address search** is the Staff app's version (keyless OneMap + Photon
  fallback), ported as-is — it has no OneMap token minting like the
  standalone Customer/Driver servers. It is dead code in this client
  anyway (the Staff pages never search addresses).
- **Typecheck:** `tsc --noEmit` passes with `noImplicitAny: false` (the
  standalone `ApiResponse` type is intentionally `any`, and the dead
  customer/driver code inside App.tsx relies on the space's generated
  server types to infer callback params). The Vite build is the real gate.
- **Not live-tested with a signed-in session:** verified with no key
  (setup screen path) and with a dummy env key (sign-in path, error
  paths). A real sign-in, approval click, and live map still need a real
  key and a browser check after deploy.

## Re-porting (how the Dec 7 2026 re-port was done)

The artifact keeps moving; when it gains features, re-port by
transpiling, not by hand-editing the generated files. The Dec 7
re-port brought in the Admin sidebar redesign (dark navy sidebar,
Dashboard with 7-day chart + Needs attention, Vehicles & Pricing and
Missions & Promos pages). The action set did not change — still 85
actions, none added or renamed; the only server change was the
`getAdminOverview` aggregates. `server/supabase.ts` had no drift:
re-transpiling it reproduced the port file exactly apart from the
unused `__toESM`/`__create`/`__getProtoOf` helpers the original build
emitted. `client/src/theme.css` carries the artifact's new
`.admin-shell` block, with the `tailwindcss-safe-area` import
replaced by the standalone's explicit safe-area `:root` block as
before. The App.tsx diff is the sidebar redesign only (old orange
header + tab pills out, sidebar + new Dashboard in); the Subagent
pages and the admin login are unchanged.

1. Copy `server/src/actions.ts` (and `server/src/supabase.ts`) to a
   staging dir. In the staged copy, drop the `drizzle-orm` and
   `./schema` imports, add `var localstore = require("./localstore");`
   plus `import { completeInference } from "./inference";`, rewrite
   `ctx.inference.complete(` to `completeInference(`, and rewrite each
   `ctx.db` block to the matching `localstore` call (profile history,
   baselines, suspension history — see `localstore.js`).
2. Transpile with the staff client's esbuild (transpile mode, NOT
   bundle — bundle rewrites exported `const`/`class` to `var`):
   `esbuild <staged>.ts --format=cjs --platform=node`. Prepend the
   file's existing header comment (the lines above `"use strict";`).
   In `actions.js`, replace the one `require("@hatch/space-sdk")` with
   `require("./shim")` (`--alias` needs `--bundle`, so this is a
   post-processing step, not a source change). The Supabase key's env
   override comment inside `getStoredSupabaseKey` is also re-inserted
   by hand — esbuild drops comments inside function bodies.
3. Copy `client/src/App.tsx` from the artifact and re-apply the four
   import adaptations only (SDK client import → `./space-shims`,
   `actionFields` macro import → `./fields.generated`, drop the
   `Actions` type import and the `actionFields<typeof Actions>()`
   call). Never copy the artifact's `FleetMap.tsx` / `RouteMap.tsx`
   (HatchMaps) over the port's Leaflet versions.
4. Diff the new files against the old ones: every hunk must map to a
   real artifact change (plus the known cosmetic deltas — the unused
   `__toESM`/`__create`/`__getProtoOf` helpers the original build
   emitted, the `localstore`/`inference` require order, and the
   `desc`/`desc2` helper param name). `server/supabase.ts` had no
   drift in the Dec 6 re-port: re-transpiling it reproduced the port
   file exactly apart from those helpers.
5. Verify: `node --check` on all server files, `npm run build`
   (regenerates `fields.generated.ts` from the new actions — check the
   new actions are in it), `tsc --noEmit`, then the local smoke test
   (`npm start` on a local port: `/api/health` ok,
   `getSupabaseSettings` `configured:false` with no key, a guarded
   action returns the exact "Supabase is not connected yet" message;
   with a dummy env key, `configured:true` and the key-refused path).
