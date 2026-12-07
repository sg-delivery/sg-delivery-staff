// JSON file store for the Staff app's local (non-Supabase) data.
//
// This replaces the space's drizzle/SQLite store, which held exactly four
// things (see the Staff app's server/src/schema.ts):
//   - appSettings: key/value settings — the saved Supabase Publishable key,
//     the HitPay API key + salt, and the AI auto-reply on/off toggle.
//   - driverProfileHistory: the audit trail of driver profile edits
//     (driver, source, what changed, when).
//   - driverSuspensionHistory: the timeline of suspend / reinstate events
//     (driver, action, reason, when) — the current state lives on the
//     driver row in Supabase, the history only here.
//   - profileRequestBaselines: one snapshot per driver profile-change
//     request, so the admin can tell whether a profile was edited after
//     the request was made.
//
// Everything lives in one file, server/data/store.json, written atomically
// (temp file + rename) like the other standalone apps. History entries are
// stored with ISO timestamps and revived to Date objects on read, because
// the ported actions call .toISOString() / .getTime() on them. History is
// capped at 1000 entries (oldest dropped) so the file cannot grow forever.
const fs = require("fs");
const path = require("path");

const DATA_DIR = path.join(__dirname, "data");
const STORE_PATH = path.join(DATA_DIR, "store.json");

function emptyStore() {
  return { settings: {}, history: [], suspensionHistory: [], baselines: {} };
}

function readStore() {
  try {
    const raw = fs.readFileSync(STORE_PATH, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return emptyStore();
    return {
      settings: parsed.settings && typeof parsed.settings === "object" ? parsed.settings : {},
      history: Array.isArray(parsed.history) ? parsed.history : [],
      suspensionHistory: Array.isArray(parsed.suspensionHistory) ? parsed.suspensionHistory : [],
      baselines: parsed.baselines && typeof parsed.baselines === "object" ? parsed.baselines : {},
    };
  } catch {
    return emptyStore();
  }
}

function writeStore(store) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${STORE_PATH}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2));
  fs.renameSync(tmp, STORE_PATH);
}

// --- app settings (key/value strings) ---

function getSetting(key) {
  const value = readStore().settings[key];
  return typeof value === "string" ? value : undefined;
}

function setSetting(key, value) {
  const store = readStore();
  store.settings[key] = value;
  writeStore(store);
}

function deleteSetting(key) {
  const store = readStore();
  if (key in store.settings) {
    delete store.settings[key];
    writeStore(store);
  }
}

// --- driver profile history ---

function reviveHistoryEntry(e) {
  return {
    id: e.id,
    driverId: e.driverId,
    driverName: e.driverName,
    source: e.source,
    changes: e.changes,
    createdAt: new Date(e.createdAt),
  };
}

function addHistory({ driverId, driverName, source, changes }) {
  const store = readStore();
  const id = store.history.reduce((m, e) => Math.max(m, e.id || 0), 0) + 1;
  const entry = {
    id,
    driverId,
    driverName,
    source,
    changes,
    createdAt: new Date().toISOString(),
  };
  store.history.push(entry);
  if (store.history.length > 1000) store.history = store.history.slice(-1000);
  writeStore(store);
  return reviveHistoryEntry(entry);
}

function listHistory(limit) {
  return [...readStore().history]
    .sort((a, b) => b.id - a.id)
    .slice(0, limit)
    .map(reviveHistoryEntry);
}

function listHistoryByDriver(driverId, limit) {
  return [...readStore().history]
    .filter((e) => e.driverId === driverId)
    .sort((a, b) => b.id - a.id)
    .slice(0, limit)
    .map(reviveHistoryEntry);
}

// --- driver suspension history ---

function reviveSuspensionEntry(e) {
  return {
    id: e.id,
    driverId: e.driverId,
    driverName: e.driverName,
    action: e.action,
    reason: e.reason,
    createdAt: new Date(e.createdAt),
  };
}

function addSuspensionEvent({ driverId, driverName, action, reason }) {
  const store = readStore();
  const id = store.suspensionHistory.reduce((m, e) => Math.max(m, e.id || 0), 0) + 1;
  const entry = {
    id,
    driverId,
    driverName,
    action,
    reason,
    createdAt: new Date().toISOString(),
  };
  store.suspensionHistory.push(entry);
  if (store.suspensionHistory.length > 1000) store.suspensionHistory = store.suspensionHistory.slice(-1000);
  writeStore(store);
  return reviveSuspensionEntry(entry);
}

function listSuspensionHistory(limit) {
  return [...readStore().suspensionHistory]
    .sort((a, b) => b.id - a.id)
    .slice(0, limit)
    .map(reviveSuspensionEntry);
}

// --- profile-change request baselines ---

function setBaseline(requestId, driverId, snapshot) {
  const store = readStore();
  if (store.baselines[String(requestId)]) return; // onConflictDoNothing
  store.baselines[String(requestId)] = { requestId, driverId, snapshot };
  writeStore(store);
}

function getBaseline(requestId) {
  const b = readStore().baselines[String(requestId)];
  return b ? { requestId: b.requestId, driverId: b.driverId, snapshot: b.snapshot } : undefined;
}

module.exports = {
  getSetting,
  setSetting,
  deleteSetting,
  addHistory,
  listHistory,
  listHistoryByDriver,
  addSuspensionEvent,
  listSuspensionHistory,
  setBaseline,
  getBaseline,
};
