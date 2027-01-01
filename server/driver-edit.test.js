// Admin Edit Driver validation tests. Run: node --test server/driver-edit.test.js
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { buildDriverUpdate } = require("./driver-edit");

const TODAY = new Date("2027-01-02T00:00:00Z");
// Imported driver: name + phone only, everything else null.
const IMPORTED = {
  id: 99, full_name: "George Tan", phone: "+6581133443",
  surname: null, gender: null, date_of_birth: null, email: null,
  home_address: null, postal_code: null, nric_id: null,
  my_referral_code: "DRV-ABC123", referred_by: null,
  mode_of_transport: null, plate_number: null, licences: [],
  job_type: null, bank_name: null, bank_account_number: null,
};
const FORM = {
  name: "George Tan", surname: "", gender: "", dateOfBirth: "",
  email: "", phone: "+6581133443", homeAddress: "", postalCode: "",
  nric: "", referralCode: "DRV-ABC123", referredBy: "",
  vehicle: "", plate: "", licenceClasses: "", jobType: "",
  bankName: "", bankAccount: "",
};

test("imported driver (name+phone only) saves: blanks become null, never \"\"", () => {
  const { errors, columns } = buildDriverUpdate(FORM, IMPORTED, ["+6591234567"], TODAY);
  assert.deepEqual(errors, []);
  assert.equal(columns.date_of_birth, null);
  assert.equal(columns.mode_of_transport, null);
  assert.equal(columns.plate_number, null);
  assert.equal(columns.email, null);
  assert.equal(columns.nric_id, null);
  assert.equal(columns.bank_account_number, null);
  assert.ok(!Object.values(columns).includes(""), "no empty-string values");
});

test("keying in address, vehicle, plate, DOB, NRIC, bank works and normalises", () => {
  const { errors, columns } = buildDriverUpdate({
    ...FORM,
    dateOfBirth: "1990-05-17", email: " George@Example.COM ",
    homeAddress: "Blk 711 Bedok Reservoir Road #07-3100", postalCode: "470711",
    nric: "s8013116z", vehicle: "van17", plate: " gbe 1234 a ",
    licenceClasses: "3a, 4", bankName: "DBS", bankAccount: "123-456-7890",
  }, IMPORTED, [], TODAY);
  assert.deepEqual(errors, []);
  assert.equal(columns.date_of_birth, "1990-05-17");
  assert.equal(columns.email, "george@example.com");
  assert.equal(columns.mode_of_transport, "Van 1.7m");
  assert.equal(columns.plate_number, "GBE 1234 A");
  assert.equal(columns.nric_id, "S8013116Z");
  assert.deepEqual(columns.licences, ["3A", "4"]);
  assert.equal(columns.bank_account_number, "1234567890");
});

test("masked NRIC / bank account and blank fields keep stored values", () => {
  const existing = { ...IMPORTED, nric_id: "S8013116Z", bank_account_number: "1234567890", bank_name: "DBS" };
  const masked = buildDriverUpdate({ ...FORM, nric: "••••116Z", bankName: "DBS", bankAccount: "" }, existing, [], TODAY);
  assert.deepEqual(masked.errors, []);
  assert.equal(masked.columns.nric_id, "S8013116Z");
  assert.equal(masked.columns.bank_account_number, "1234567890");
  const blank = buildDriverUpdate(FORM, existing, [], TODAY);
  assert.equal(blank.columns.nric_id, "S8013116Z");
  assert.equal(blank.columns.bank_account_number, "1234567890");
});

test("phone must be valid SG and unique vs other drivers (8-digit vs +65 clash)", () => {
  assert.ok(buildDriverUpdate({ ...FORM, phone: "12345" }, IMPORTED, [], TODAY).errors.length);
  assert.ok(buildDriverUpdate({ ...FORM, phone: "91234567" }, IMPORTED, ["+6591234567"], TODAY).errors
    .some((e) => /already used/.test(e)));
  const own = buildDriverUpdate({ ...FORM, phone: "81133443" }, IMPORTED, ["+6591234567"], TODAY);
  assert.deepEqual(own.errors, []);
  assert.equal(own.columns.phone, "+6581133443");
});

test("invalid email, DOB, postal, vehicle are rejected with reasons", () => {
  const bad = buildDriverUpdate({
    ...FORM, email: "not-an-email", dateOfBirth: "2027-02-30",
    postalCode: "123", vehicle: "Helicopter",
  }, IMPORTED, [], TODAY);
  assert.equal(bad.columns, null);
  assert.equal(bad.errors.length, 4);
  assert.ok(buildDriverUpdate({ ...FORM, dateOfBirth: "2999-01-01" }, IMPORTED, [], TODAY).errors.length);
  assert.ok(buildDriverUpdate({ ...FORM, name: "  " }, IMPORTED, [], TODAY).errors.length);
});
