// Admin Edit Driver validation (Admin Drivers tab -> Edit driver).
// Pure logic, unit-tested in driver-edit.test.js. Reuses the existing
// adminUpdateDriverProfile action; this module is what was missing for
// imported drivers (name+phone only, everything else blank):
//
// - Blank optionals are saved as null, NEVER "" — date_of_birth is a
//   Postgres `date` column and "" fails the whole update (same bug
//   that broke bulk import on 2027-01-02).
// - Vehicle / plate may stay blank (imported drivers have neither
//   yet); a filled vehicle must be one of the app vehicle types.
// - Phone must be a valid Singapore number, unique vs other drivers
//   (compared on last 8 digits, so 91234567 vs +6591234567 clash).
// - NRIC and bank account are masked everywhere in the admin overview,
//   so the edit form is replace-only for them: a masked value or a
//   blank field keeps the stored value; typing a new value replaces it.
"use strict";

const { VEHICLE_NAMES, canonicalVehicle, normalizePhoneSG, phoneKey } = require("./driver-import");

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function clean(v) {
  return String(v ?? "").trim().replace(/\s+/g, " ");
}
function orNull(v) {
  const t = clean(v);
  return t ? t : null;
}
function isMasked(v) {
  return /^•/.test(clean(v));
}

// Valid YYYY-MM-DD calendar date, not in the future. Returns the
// string, null for blank, or undefined for invalid.
function cleanDob(raw, today) {
  const t = clean(raw);
  if (!t) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (!m) return undefined;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return undefined;
  if (y < 1900) return undefined;
  const now = today ?? new Date();
  if (dt.getTime() > now.getTime()) return undefined;
  return t;
}

// args: camelCase edit-form fields (name, phone, email, dateOfBirth,
// homeAddress, postalCode, nric, plate, vehicle, licenceClasses,
// bankName, bankAccount, surname, gender, referralCode, referredBy,
// jobType). existing: current delivery_drivers row. otherPhones:
// phones of every OTHER driver. Returns { errors: [..], columns }
// where columns is the delivery_drivers update payload (nulls, never
// ""), or columns=null when errors is non-empty.
function buildDriverUpdate(args, existing, otherPhones, today) {
  const a = args ?? {};
  const row = existing ?? {};
  const errors = [];

  const name = clean(a.name);
  if (!name) errors.push("Enter the driver's full name.");
  if (name.length > 80) errors.push("Full name is too long.");

  const phone = normalizePhoneSG(a.phone);
  if (!phone) {
    errors.push("Phone number is not a valid Singapore number (8 digits starting 6, 8 or 9).");
  } else {
    const key = phoneKey(phone);
    const clash = (otherPhones ?? []).some((p) => phoneKey(p) === key);
    if (clash) errors.push("That phone number is already used by another driver account.");
  }

  const emailRaw = clean(a.email).toLowerCase();
  if (emailRaw && !EMAIL_RE.test(emailRaw)) errors.push("Email address looks wrong.");
  if (emailRaw.length > 120) errors.push("Email address is too long.");

  const dob = cleanDob(a.dateOfBirth, today);
  if (dob === undefined) errors.push("Date of birth must be a real date (or leave it blank).");

  const postal = clean(a.postalCode);
  if (postal && !/^\d{6}$/.test(postal)) errors.push("Postal code must be 6 digits (or leave it blank).");

  const plate = clean(a.plate).toUpperCase();
  if (plate.length > 20) errors.push("Plate number is too long.");

  const vehicle = canonicalVehicle(a.vehicle);
  if (vehicle === null) {
    errors.push(`Vehicle type must be one of: ${VEHICLE_NAMES.join(", ")} (or leave it blank).`);
  }

  // Replace-only secrets: masked or blank keeps the stored value.
  const nricInput = clean(a.nric).toUpperCase();
  const nric = !nricInput || isMasked(nricInput) ? (row.nric_id ?? null) : nricInput;
  if (nricInput && !isMasked(nricInput) && nricInput.length > 20) errors.push("NRIC / ID is too long.");

  const bankAccountInput = clean(a.bankAccount).replace(/[\s-]/g, "");
  const bankAccount = !bankAccountInput || isMasked(bankAccountInput)
    ? (row.bank_account_number ?? null)
    : bankAccountInput;
  if (bankAccountInput && !isMasked(bankAccountInput) && !/^\d{6,20}$/.test(bankAccountInput)) {
    errors.push("Bank account number should be digits only.");
  }

  if (errors.length) return { errors, columns: null };

  const referral = clean(a.referralCode);
  const columns = {
    full_name: name,
    surname: orNull(a.surname),
    gender: orNull(a.gender),
    date_of_birth: dob,
    email: emailRaw || null,
    phone,
    home_address: orNull(a.homeAddress),
    postal_code: postal || null,
    nric_id: nric || null,
    // Referral code is system-generated; blank keeps the existing one.
    my_referral_code: referral || (row.my_referral_code ?? null),
    referred_by: orNull(a.referredBy),
    mode_of_transport: vehicle || null,
    plate_number: plate || null,
    licences: clean(a.licenceClasses).toUpperCase().split(/[\s,]+/).filter(Boolean),
    job_type: orNull(a.jobType),
    bank_name: orNull(a.bankName),
    bank_account_number: bankAccount || null,
  };
  return { errors, columns };
}

module.exports = { buildDriverUpdate, cleanDob };
