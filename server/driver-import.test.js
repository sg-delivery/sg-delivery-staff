"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizePhoneSG, canonicalVehicle, validateImportRows, buildDriverInsertRow } = require("./driver-import");

test("phone normalisation", () => {
  assert.equal(normalizePhoneSG("9123 4567"), "+6591234567");
  assert.equal(normalizePhoneSG("+65 8123-4567"), "+6581234567");
  assert.equal(normalizePhoneSG("6591234567"), "+6591234567");
  assert.equal(normalizePhoneSG("61234567"), "+6561234567");
  assert.equal(normalizePhoneSG("12345"), null);
  assert.equal(normalizePhoneSG("+60123456789"), null);
  assert.equal(normalizePhoneSG(""), null);
});

test("vehicle aliases", () => {
  assert.equal(canonicalVehicle("motorcycle"), "Courier");
  assert.equal(canonicalVehicle("Van 1.7m"), "Van 1.7m");
  assert.equal(canonicalVehicle("lorry14"), "Lorry 14ft");
  assert.equal(canonicalVehicle(""), "");
  assert.equal(canonicalVehicle("helicopter"), null);
});

test("validate: valid, duplicate existing, duplicate in file, invalid", () => {
  const rows = [
    { full_name: "Tan Ah Kow", phone: "91234567", email: "tan@example.com", plate_number: "gbe1234a", mode_of_transport: "Car" },
    { full_name: "Existing", phone: "+65 9876 5432", email: "", plate_number: "SXX1A", mode_of_transport: "MPV" },
    { full_name: "Dup In File", phone: "+6591234567", email: "", plate_number: "SXX2A", mode_of_transport: "Car" },
    { full_name: "", phone: "123", email: "not-an-email", plate_number: "", mode_of_transport: "rocket" },
    { full_name: "No Email", phone: "80001111", email: "", plate_number: "GBE 9 Z", mode_of_transport: "motorbike" },
  ];
  const out = validateImportRows(rows, ["98765432"]);
  assert.equal(out[0].status, "valid");
  assert.equal(out[0].row.phone, "+6591234567");
  assert.equal(out[0].row.plate_number, "GBE1234A");
  assert.equal(out[1].status, "duplicate");
  assert.equal(out[2].status, "duplicate");
  assert.equal(out[3].status, "invalid");
  assert.match(out[3].reason, /name is empty/);
  assert.match(out[3].reason, /not a valid Singapore number/);
  assert.equal(out[4].status, "valid");
  assert.equal(out[4].row.mode_of_transport, "Courier");
  assert.match(out[4].reason, /no email/);
});

test("forbidden columns rejected", () => {
  const out = validateImportRows(
    [{ full_name: "X", phone: "91234567", email: "", plate_number: "A1", mode_of_transport: "Car", nric: "S1234567A" }],
    [],
  );
  assert.equal(out[0].status, "invalid");
  assert.match(out[0].reason, /not accepted/);
});

test("name + phone only is valid (plate/vehicle/email optional)", () => {
  const out = validateImportRows(
    [{ full_name: "Name Only", phone: "91234567" },
     { full_name: "Blank Optionals", phone: "81234567", email: "", plate_number: "", mode_of_transport: "" }],
    [],
  );
  assert.equal(out[0].status, "valid");
  assert.equal(out[0].row.plate_number, "");
  assert.equal(out[0].row.mode_of_transport, "");
  assert.equal(out[1].status, "valid");
});

test("reg_ic / full_address fields rejected", () => {
  for (const extra of [{ reg_ic: "S1234567A" }, { full_address: "1 Test Road" }]) {
    const out = validateImportRows([{ full_name: "X", phone: "91234567", ...extra }], []);
    assert.equal(out[0].status, "invalid");
    assert.match(out[0].reason, /not accepted/);
  }
});

test("insert row: name+phone only, empty optionals are null (date column)", () => {
  const row = buildDriverInsertRow(
    { full_name: "Name Only", phone: "+6591234567", email: "", plate_number: "", mode_of_transport: "" },
    "name12345", "hash");
  assert.equal(row.date_of_birth, null); // "" breaks Postgres date column
  assert.equal(row.email, null);
  assert.equal(row.plate_number, null);
  assert.equal(row.mode_of_transport, null);
  assert.equal(row.nric_id, null);
  assert.equal(row.approved, false);
  assert.equal(row.phone, "+6591234567");
  assert.ok(!Object.values(row).includes(""));
});

test("insert row: filled optionals kept", () => {
  const row = buildDriverInsertRow(
    { full_name: "Tan", phone: "+6591234567", email: "t@example.com", plate_number: "GBE1A", mode_of_transport: "Car" },
    "tan12345", "hash");
  assert.equal(row.email, "t@example.com");
  assert.equal(row.plate_number, "GBE1A");
  assert.equal(row.mode_of_transport, "Car");
});
