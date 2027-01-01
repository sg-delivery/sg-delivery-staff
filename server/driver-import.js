// Bulk driver import validation (Admin Drivers tab, Excel/CSV upload).
// Pure logic, unit-tested in driver-import.test.js. The client preview
// mirrors these rules; this server copy is authoritative — rows are
// re-validated here before any insert, so a tampered client cannot
// import invalid or sensitive data.
//
// Privacy rule (standing): NRIC / home address / date of birth are
// never accepted from a bulk file. If the file carries such a column,
// the whole import is refused with a clear message (client) and any
// such field in a row payload is rejected here too.
"use strict";

const MAX_ROWS = 500;

const VEHICLE_NAMES = [
  "E-bike", "Courier", "Car", "MPV", "Van 1.7m", "Van 2.4m",
  "Lorry 10ft", "Lorry 14ft", "Lorry 24ft", "Bike Towing", "Car Towing",
];

// Common ways people write the vehicle in a spreadsheet -> app name
// (mode_of_transport stores the display name, e.g. "Van 1.7m").
const VEHICLE_ALIASES = {
  "e-bike": "E-bike", "ebike": "E-bike", "e bike": "E-bike",
  "courier": "Courier", "motorcycle": "Courier", "motorbike": "Courier", "bike": "Courier",
  "car": "Car", "mpv": "MPV",
  "van 1.7m": "Van 1.7m", "van17": "Van 1.7m", "van 1.7": "Van 1.7m", "small van": "Van 1.7m",
  "van 2.4m": "Van 2.4m", "van24": "Van 2.4m", "van 2.4": "Van 2.4m", "big van": "Van 2.4m", "van": "Van 2.4m",
  "lorry 10ft": "Lorry 10ft", "lorry10": "Lorry 10ft", "10ft lorry": "Lorry 10ft", "lorry 10": "Lorry 10ft",
  "lorry 14ft": "Lorry 14ft", "lorry14": "Lorry 14ft", "14ft lorry": "Lorry 14ft", "lorry 14": "Lorry 14ft",
  "lorry 24ft": "Lorry 24ft", "lorry24": "Lorry 24ft", "24ft lorry": "Lorry 24ft", "lorry 24": "Lorry 24ft",
  "bike towing": "Bike Towing", "car towing": "Car Towing", "tow truck": "Car Towing",
};

const FORBIDDEN_KEYS = [
  "nric", "nric_id", "nricid", "fin", "ic", "ic_number", "identity", "reg_ic",
  "home_address", "homeaddress", "full_address", "address", "postal_code", "postalcode",
  "date_of_birth", "dateofbirth", "dob", "birth",
];

function canonicalVehicle(raw) {
  const key = String(raw ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  if (!key) return "";
  return VEHICLE_ALIASES[key] ?? null; // null = unknown vehicle
}

// Singapore phone -> "+65XXXXXXXX". Accepts 8 digits, 65+8, +65+8,
// spaces/dashes/brackets. Returns null when not a valid SG number.
function normalizePhoneSG(raw) {
  let digits = String(raw ?? "").replace(/[^\d]/g, "");
  if (digits.startsWith("65") && digits.length === 10) digits = digits.slice(2);
  if (!/^[689]\d{7}$/.test(digits)) return null;
  return `+65${digits}`;
}

// Comparison key for duplicate checks: last 8 digits, so "+65 9123 4567"
// and "91234567" collide.
function phoneKey(raw) {
  const digits = String(raw ?? "").replace(/[^\d]/g, "");
  return digits.length >= 8 ? digits.slice(-8) : digits;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Validate parsed rows: [{full_name, phone, email?, plate_number?,
// mode_of_transport}] (strings). existingPhones = phones already in
// delivery_drivers. Returns one result per row:
// {index, status: "valid"|"duplicate"|"invalid", reason, row}
// where row is the cleaned values for valid rows.
function validateImportRows(rows, existingPhones) {
  const existing = new Set((existingPhones ?? []).map(phoneKey).filter(Boolean));
  const seenInFile = new Set();
  return (rows ?? []).map((raw, index) => {
    const r = raw ?? {};
    for (const k of Object.keys(r)) {
      if (FORBIDDEN_KEYS.includes(k.toLowerCase().replace(/[\s-]/g, "_"))) {
        return { index, status: "invalid", reason: "NRIC/address/date-of-birth columns are not accepted — remove that column and upload again.", row: null };
      }
    }
    const name = String(r.full_name ?? "").trim().replace(/\s+/g, " ");
    const phone = normalizePhoneSG(r.phone);
    const email = String(r.email ?? "").trim().toLowerCase();
    const plate = String(r.plate_number ?? "").trim().toUpperCase().replace(/\s+/g, " ");
    const vehicle = canonicalVehicle(r.mode_of_transport);
    const problems = [];
    if (!name) problems.push("name is empty");
    if (name.length > 80) problems.push("name is too long");
    if (!phone) problems.push("phone is not a valid Singapore number");
    if (email && !EMAIL_RE.test(email)) problems.push("email looks wrong");
    if (email.length > 120) problems.push("email is too long");
    if (plate.length > 20) problems.push("plate number is too long");
    if (vehicle === null) problems.push(`vehicle "${String(r.mode_of_transport).trim()}" is not one of: ${VEHICLE_NAMES.join(", ")}`);
    if (problems.length) {
      return { index, status: "invalid", reason: problems.join("; "), row: null };
    }
    const key = phoneKey(phone);
    if (existing.has(key)) {
      return { index, status: "duplicate", reason: "phone already registered as a driver — skipped", row: null };
    }
    if (seenInFile.has(key)) {
      return { index, status: "duplicate", reason: "same phone appears earlier in this file — skipped", row: null };
    }
    seenInFile.add(key);
    return {
      index,
      status: "valid",
      reason: email ? "" : "no email — driver needs admin help to set a password",
      row: { full_name: name, phone, email, plate_number: plate, mode_of_transport: vehicle },
    };
  });
}

// Build the delivery_drivers insert row for a validated import row.
// CRITICAL: date_of_birth is a Postgres `date` column — inserting ""
// fails every row ("invalid input syntax for type date"). Empty
// optionals go in as null, never "". (2027-01-02 live bug: preview
// 61 ready, imported 0 — recordToColumns passed dateOfBirth:"".)
function buildDriverInsertRow(row, referralCode, passwordHash) {
  return {
    full_name: row.full_name,
    surname: null,
    gender: null,
    date_of_birth: null,
    email: row.email || null,
    home_address: null,
    postal_code: null,
    nric_id: null,
    my_referral_code: referralCode,
    referred_by: null,
    mode_of_transport: row.mode_of_transport || null,
    plate_number: row.plate_number || null,
    licences: [],
    job_type: null,
    bank_name: null,
    bank_account_number: null,
    phone: row.phone,
    subagent_id: null,
    approved: false,
    email_verified_at: null,
    password_hash: passwordHash,
  };
}

module.exports = { MAX_ROWS, VEHICLE_NAMES, canonicalVehicle, normalizePhoneSG, phoneKey, validateImportRows, buildDriverInsertRow };
