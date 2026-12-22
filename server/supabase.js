// SG Delivery Staff — Supabase client + settings, ported from the Staff
// space (~/workspace/ts-spaces/sg-delivery-staff/server/src/supabase.ts).
// Server-side only. The Secret (service_role) key is read ONLY from the
// SUPABASE_SECRET_KEY environment variable on this Render server, so the
// delivery_* tables can stay locked behind RLS with no anon policies.
// It must never reach the client/browser, be pasted into any setup UI
// (isSupabasePublishableKey refuses it there), be stored in the local
// store (any stored one is deleted on sight), or be logged/hinted.
// Fallback: SUPABASE_PUBLISHABLE_KEY env, then the saved setup key.
// Keys go in the `apikey` header; `Authorization: Bearer` is added only
// for legacy JWT keys (sb_secret_/sb_publishable_ are not bearer tokens).
// Settings (HitPay key+salt, AI toggle) live in ./localstore.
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
var supabase_exports = {};
__export(supabase_exports, {
  NOT_CONNECTED_MESSAGE: () => NOT_CONNECTED_MESSAGE,
  SUPABASE_URL: () => SUPABASE_URL,
  SupabaseClient: () => SupabaseClient,
  deleteAppSetting: () => deleteAppSetting,
  getAppSetting: () => getAppSetting,
  getStoredHitPayCredentials: () => getStoredHitPayCredentials,
  getStoredSupabaseKey: () => getStoredSupabaseKey,
  isSupabasePublishableKey: () => isSupabasePublishableKey,
  supabaseKeyHint: () => supabaseKeyHint,
  removeHitPayCredentials: () => removeHitPayCredentials,
  requireSupabase: () => requireSupabase,
  setAppSetting: () => setAppSetting,
  storeHitPayCredentials: () => storeHitPayCredentials,
  storeSupabaseKey: () => storeSupabaseKey
});
module.exports = __toCommonJS(supabase_exports);
var localstore = require("./localstore");
const SUPABASE_URL = "https://odoayumfghogyxpruvzy.supabase.co";
const SETTINGS_KEY = "supabase_publishable_key";
const SECRET_SETTINGS_KEY = "supabase_secret_key";
const NOT_CONNECTED_MESSAGE = "Supabase is not connected yet. The admin needs to paste the Supabase Publishable key into the setup screen first \u2014 until then the app has nowhere to save or load its data.";
async function getStoredSupabaseKey(ctx) {
  // Server-only Secret key (Render env) first, then Publishable env,
  // then the key saved on the setup screen.
  const secretKey = (process.env.SUPABASE_SECRET_KEY ?? "").trim();
  if (secretKey) return secretKey;
  const envKey = (process.env.SUPABASE_PUBLISHABLE_KEY ?? "").trim();
  if (envKey) return envKey;
  localstore.deleteSetting(SECRET_SETTINGS_KEY);
  const value = (localstore.getSetting(SETTINGS_KEY) ?? "").trim();
  return value ? value : null;
}
async function storeSupabaseKey(ctx, key) {
  localstore.setSetting(SETTINGS_KEY, key);
}
function isSupabasePublishableKey(key) {
  const k = key.trim();
  if (k.startsWith("sb_publishable_")) return true;
  if (k.startsWith("sb_secret_")) return false;
  const parts = k.split(".");
  if (parts.length === 3) {
    try {
      const payload = JSON.parse(
        Buffer.from(parts[1] ?? "", "base64url").toString("utf8")
      );
      return payload.role === "anon";
    } catch {
      return false;
    }
  }
  return false;
}
function isSecretKey(key) {
  if (!key || typeof key !== "string") return false;
  const k = key.trim();
  if (k.startsWith("sb_secret_")) return true;
  const parts = k.split(".");
  if (parts.length === 3) {
    try {
      return JSON.parse(Buffer.from(parts[1] ?? "", "base64url").toString("utf8")).role === "service_role";
    } catch { return false; }
  }
  return false;
}
// Never expose even a hint of the Secret key in UI responses or logs.
function supabaseKeyHint(key) {
  return key && !isSecretKey(key) ? key.slice(-4) : "";
}
async function getAppSetting(ctx, key) {
  const value = localstore.getSetting(key) ?? "";
  return value ? value : null;
}
async function setAppSetting(ctx, key, value) {
  localstore.setSetting(key, value);
}
async function deleteAppSetting(ctx, key) {
  localstore.deleteSetting(key);
}
const HITPAY_API_KEY_SETTING = "hitpay_api_key";
const HITPAY_SALT_SETTING = "hitpay_salt";
async function getStoredHitPayCredentials(ctx) {
  const apiKey = (await getAppSetting(ctx, HITPAY_API_KEY_SETTING))?.trim() ?? "";
  const salt = (await getAppSetting(ctx, HITPAY_SALT_SETTING))?.trim() ?? "";
  if (!apiKey || !salt) return null;
  return { apiKey, salt };
}
async function storeHitPayCredentials(ctx, apiKey, salt) {
  await setAppSetting(ctx, HITPAY_API_KEY_SETTING, apiKey);
  await setAppSetting(ctx, HITPAY_SALT_SETTING, salt);
}
async function removeHitPayCredentials(ctx) {
  await deleteAppSetting(ctx, HITPAY_API_KEY_SETTING);
  await deleteAppSetting(ctx, HITPAY_SALT_SETTING);
}
// --- Proof-photo URLs: signed, short-lived, server-side only -------------
// The proof-photos bucket is going private. Clients must never receive a
// permanent public URL: this server (which holds the Secret key in its
// Render environment) asks Supabase Storage to sign each photo path for
// 1 hour and hands the client only that expiring URL. The cache is
// module-level, so it is shared across the per-request SupabaseClient
// instances: signing is cached per path until 5 minutes before expiry,
// identical in-flight requests share one sign call, and at most 10 sign
// calls run at once, so an overview list does not become a storm of
// Storage requests. If signing fails for any reason (no key yet,
// Storage unreachable, old publishable key after the bucket flip) we
// fall back to the old public URL for 60 seconds at a time — while the
// bucket is still public nothing breaks, and once it is private a
// working Secret key signs normally.
const SIGNED_PHOTO_TTL_SECONDS = 3600;
const SIGNED_PHOTO_REFRESH_BEFORE_MS = 5 * 60 * 1e3;
const SIGNED_PHOTO_FALLBACK_CACHE_MS = 60 * 1e3;
const SIGNED_PHOTO_MAX_CONCURRENT = 10;
const signedPhotoCache = /* @__PURE__ */ new Map();
const signedPhotoInFlight = /* @__PURE__ */ new Map();
let signedPhotoActive = 0;
const signedPhotoWaiters = [];
function acquireSignSlot() {
  if (signedPhotoActive < SIGNED_PHOTO_MAX_CONCURRENT) {
    signedPhotoActive += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => signedPhotoWaiters.push(resolve));
}
function releaseSignSlot() {
  const next = signedPhotoWaiters.shift();
  if (next) next();
  else signedPhotoActive -= 1;
}
// Stored values are normally bare paths ("pickup-photo/order-12.jpg"),
// but legacy rows may hold a full public/signed/authenticated URL for
// the same bucket — pull the path back out so it can be re-signed.
function proofPhotoPath(value) {
  if (!value) return null;
  const s = String(value).trim();
  if (!s) return null;
  const m = s.match(/\/storage\/v1\/object\/(?:public|sign|authenticated)\/proof-photos\/([^?#]+)/);
  if (m) {
    try { return decodeURIComponent(m[1]); } catch { return m[1]; }
  }
  if (/^https?:\/\//i.test(s)) return null;
  return s.replace(/^\/+/, "");
}
function encodePhotoPath(path) {
  return path.split("/").map(encodeURIComponent).join("/");
}
async function requestSignedPhotoUrl(key, path) {
  if (!key) throw new Error("No Supabase key is configured on this server.");
  await acquireSignSlot();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 5e3);
  try {
    const res = await fetch(
      `${SUPABASE_URL}/storage/v1/object/sign/proof-photos/${encodePhotoPath(path)}`,
      {
        method: "POST",
        headers: {
          apikey: key,
          ...key.split(".").length === 3 ? { Authorization: `Bearer ${key}` } : {},
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ expiresIn: SIGNED_PHOTO_TTL_SECONDS }),
        signal: ctl.signal
      }
    );
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!res.ok) throw new Error(`Storage sign failed (${res.status})`);
    const signed = data && (data.signedURL || data.signedUrl || data.signed_url);
    if (!signed || typeof signed !== "string") throw new Error("Storage sign returned no URL.");
    if (/^https?:\/\//i.test(signed)) return signed;
    return `${SUPABASE_URL}/storage/v1${signed.startsWith("/") ? "" : "/"}${signed}`;
  } finally {
    clearTimeout(timer);
    releaseSignSlot();
  }
}
class SupabaseClient {
  key;
  constructor(key) {
    this.key = key;
  }
  async request(method, path, options = {}) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), options.timeoutMs ?? 15e3);
    try {
      const res = await fetch(`${SUPABASE_URL}${path}`, {
        method,
        headers: {
          apikey: this.key,
          ...this.key.split(".").length === 3 ? { Authorization: `Bearer ${this.key}` } : {},
          "Content-Type": "application/json",
          ...options.prefer ? { Prefer: options.prefer } : {}
        },
        body: options.body !== void 0 ? JSON.stringify(options.body) : void 0,
        signal: ctl.signal
      });
      const text = await res.text();
      let data = null;
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = text;
        }
      }
      return { status: res.status, data };
    } catch {
      throw new Error(
        "Could not reach Supabase. Check the connection and try again in a moment."
      );
    } finally {
      clearTimeout(timer);
    }
  }
  static errorMessage(status, data) {
    if (status === 401 || status === 403) {
      return "Supabase refused the saved Publishable key. The admin can paste the current Publishable key on the setup screen.";
    }
    if (typeof data === "object" && data !== null) {
      const rec = data;
      if (typeof rec.message === "string" && rec.message) return `Supabase: ${rec.message}`;
    }
    return `Supabase answered with an error (HTTP ${status}). Please try again.`;
  }
  // GET rows from a table. `query` is a PostgREST query string without
  // the leading "?" (filters, order, limit, select).
  async select(table, query) {
    const { status, data } = await this.request(
      "GET",
      `/rest/v1/${table}${query ? `?${query}` : ""}`
    );
    if (status < 200 || status >= 300) {
      throw new Error(SupabaseClient.errorMessage(status, data));
    }
    return Array.isArray(data) ? data : [];
  }
  // INSERT one row and return it as stored (with its generated id and
  // timestamps filled in by Supabase).
  async insert(table, values) {
    const { status, data } = await this.request("POST", `/rest/v1/${table}`, {
      body: values,
      prefer: "return=representation"
    });
    if (status < 200 || status >= 300) {
      throw new Error(SupabaseClient.errorMessage(status, data));
    }
    const row = Array.isArray(data) ? data[0] : void 0;
    if (!row) throw new Error("Supabase did not save that. Please try again.");
    return row;
  }
  // PATCH rows matching a PostgREST filter string (e.g. "id=eq.5") and
  // return the updated rows.
  async update(table, filter, values) {
    const { status, data } = await this.request("PATCH", `/rest/v1/${table}?${filter}`, {
      body: values,
      prefer: "return=representation"
    });
    if (status < 200 || status >= 300) {
      throw new Error(SupabaseClient.errorMessage(status, data));
    }
    return Array.isArray(data) ? data : [];
  }
  // DELETE rows matching a PostgREST filter string.
  async remove(table, filter) {
    const { status, data } = await this.request("DELETE", `/rest/v1/${table}?${filter}`);
    if (status < 200 || status >= 300) {
      throw new Error(SupabaseClient.errorMessage(status, data));
    }
  }
  // Uploads (or replaces) a photo in the proof-photos bucket. Only the
  // returned path is stored on the order — the photo bytes live in
  // Supabase Storage, never in the app's own store.
  async uploadPhoto(path, bytes, contentType) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 3e4);
    let res;
    try {
      res = await fetch(`${SUPABASE_URL}/storage/v1/object/proof-photos/${path}`, {
        method: "POST",
        headers: {
          apikey: this.key,
          ...this.key.split(".").length === 3 ? { Authorization: `Bearer ${this.key}` } : {},
          "Content-Type": contentType,
          "x-upsert": "true"
        },
        body: bytes,
        signal: ctl.signal
      });
    } catch {
      throw new Error("Could not reach Supabase to upload the photo. Please try again.");
    } finally {
      clearTimeout(timer);
    }
    if (res.status < 200 || res.status >= 300) {
      const text = await res.text().catch(() => "");
      if (/row-level security/i.test(text)) {
        throw new Error(
          "Supabase refused the photo upload: the proof-photos bucket needs a storage policy that lets the app upload photos. The admin can add it in the Supabase SQL Editor (see the setup notes)."
        );
      }
      throw new Error("The photo could not be uploaded to Supabase. Please try again.");
    }
  }
  // Uploads (or replaces) an object in a PRIVATE bucket (driver
  // documents), server-side only with this client's key. No public URL
  // is ever produced for these objects; reads go through
  // signedObjectUrl() after the caller's own session check.
  async uploadObject(bucket, path, bytes, contentType) {
    if (!bucket || !path) throw new Error("No document file was received.");
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 3e4);
    let res;
    try {
      res = await fetch(
        `${SUPABASE_URL}/storage/v1/object/${bucket}/${encodePhotoPath(String(path).replace(/^\/+/, ""))}`,
        {
          method: "POST",
          headers: {
            apikey: this.key,
            ...this.key.split(".").length === 3 ? { Authorization: `Bearer ${this.key}` } : {},
            "Content-Type": contentType,
            "x-upsert": "true"
          },
          body: bytes,
          signal: ctl.signal
        }
      );
    } catch {
      throw new Error("Could not reach Supabase to upload the document. Please try again.");
    } finally {
      clearTimeout(timer);
    }
    if (res.status < 200 || res.status >= 300) {
      const text = await res.text().catch(() => "");
      if (/bucket not found/i.test(text)) {
        throw new Error("driver-documents bucket not found");
      }
      throw new Error("The document could not be uploaded to Supabase. Please try again.");
    }
  }
  // The old public URL for a stored photo path. Kept only as the
  // fallback while the bucket is still public — clients should get
  // signedPhotoUrl() below.
  photoUrl(path) {
    if (!path) return null;
    const p = proofPhotoPath(path);
    if (!p) return String(path);
    return `${SUPABASE_URL}/storage/v1/object/public/proof-photos/${encodePhotoPath(p)}`;
  }
  // Signed, short-lived (1 hour) URL a stored photo path is read back
  // from, minted server-side with this client's key. See the cache /
  // fallback notes above requestSignedPhotoUrl.
  async signedPhotoUrl(path) {
    if (!path) return null;
    const p = proofPhotoPath(path);
    if (!p) return String(path);
    const cached = signedPhotoCache.get(p);
    if (cached && cached.usableUntil > Date.now()) return cached.url;
    const inFlight = signedPhotoInFlight.get(p);
    if (inFlight) return inFlight;
    const key = this.key;
    const promise = (async () => {
      try {
        const url = await requestSignedPhotoUrl(key, p);
        signedPhotoCache.set(p, {
          url,
          usableUntil: Date.now() + SIGNED_PHOTO_TTL_SECONDS * 1e3 - SIGNED_PHOTO_REFRESH_BEFORE_MS
        });
        return url;
      } catch {
        const url = this.photoUrl(p);
        signedPhotoCache.set(p, { url, usableUntil: Date.now() + SIGNED_PHOTO_FALLBACK_CACHE_MS });
        return url;
      } finally {
        signedPhotoInFlight.delete(p);
        if (signedPhotoCache.size > 1e3) {
          for (const k of signedPhotoCache.keys()) {
            if (signedPhotoCache.size <= 1e3) break;
            signedPhotoCache.delete(k);
          }
        }
      }
    })();
    signedPhotoInFlight.set(p, promise);
    return promise;
  }
  // Signed, short-lived URL for a PRIVATE bucket object (driver
  // documents). Unlike signedPhotoUrl there is NO public fallback:
  // if signing fails this throws, so a document is never exposed
  // through a permanent public link. Default 10 minutes.
  async signedObjectUrl(bucket, path, expiresInSeconds = 600) {
    if (!bucket || !path) throw new Error("No document file is recorded.");
    const res = await fetch(
      `${SUPABASE_URL}/storage/v1/object/sign/${bucket}/${encodePhotoPath(String(path).replace(/^\/+/, ""))}`,
      {
        method: "POST",
        headers: {
          apikey: this.key,
          ...this.key.split(".").length === 3 ? { Authorization: `Bearer ${this.key}` } : {},
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ expiresIn: expiresInSeconds })
      }
    );
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!res.ok) throw new Error(`Storage sign failed (${res.status})`);
    const signed = data && (data.signedURL || data.signedUrl || data.signed_url);
    if (!signed || typeof signed !== "string") throw new Error("Storage sign returned no URL.");
    if (/^https?:\/\//i.test(signed)) return signed;
    return `${SUPABASE_URL}/storage/v1${signed.startsWith("/") ? "" : "/"}${signed}`;
  }
  // A one-shot connectivity probe used by the settings screens: true
  // only when Supabase actually answers a read with this key.
  async probe() {
    try {
      const { status } = await this.request(
        "GET",
        "/rest/v1/delivery_admins?select=id&limit=1",
        { timeoutMs: 8e3 }
      );
      return status >= 200 && status < 300;
    } catch {
      return false;
    }
  }
}
async function requireSupabase(ctx) {
  const key = await getStoredSupabaseKey(ctx);
  if (!key) throw new Error(NOT_CONNECTED_MESSAGE);
  return new SupabaseClient(key);
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  NOT_CONNECTED_MESSAGE,
  SUPABASE_URL,
  SupabaseClient,
  deleteAppSetting,
  getAppSetting,
  getStoredHitPayCredentials,
  getStoredSupabaseKey,
  isSupabasePublishableKey,
  removeHitPayCredentials,
  requireSupabase,
  setAppSetting,
  supabaseKeyHint,
  storeHitPayCredentials,
  storeSupabaseKey
});
