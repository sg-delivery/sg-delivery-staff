// Bulk driver import file parsing (Admin Drivers tab).
// CSV parsed directly; .xlsx (a zip of XML) unzipped with fflate and
// the first sheet read with DOMParser — no heavy spreadsheet library.
// Header aliases are accepted; NRIC/address/date-of-birth columns
// refuse the whole file (standing privacy rule — never bulk-import
// those). The server re-validates every row before inserting.
import { unzipSync, strFromU8 } from "fflate";

export type ImportRow = {
  full_name: string;
  phone: string;
  email: string;
  plate_number: string;
  mode_of_transport: string;
};

export const TEMPLATE_CSV =
  "full_name,phone,email,plate_number,mode_of_transport\n" +
  "Tan Ah Kow,91234567,tan@example.com,GBE1234A,Car\n" +
  "Lim Mei Ling,81234567,mei@example.com,GBE5678B,Van 1.7m\n";

const HEADER_ALIASES: Record<string, keyof ImportRow> = {
  full_name: "full_name", fullname: "full_name", name: "full_name",
  driver_name: "full_name", driver: "full_name",
  phone: "phone", phone_number: "phone", mobile: "phone",
  mobile_number: "phone", contact: "phone", contact_number: "phone", hp: "phone",
  email: "email", email_address: "email", e_mail: "email",
  plate_number: "plate_number", plate: "plate_number",
  vehicle_plate: "plate_number", vehicle_number: "plate_number",
  car_plate: "plate_number", registration: "plate_number",
  mode_of_transport: "mode_of_transport", vehicle: "mode_of_transport",
  vehicle_type: "mode_of_transport", transport: "mode_of_transport",
  type: "mode_of_transport",
};

const FORBIDDEN_HEADERS = new Set([
  "nric", "nric_id", "nricid", "fin", "ic", "ic_number", "identity",
  "home_address", "homeaddress", "address", "postal_code", "postalcode",
  "date_of_birth", "dateofbirth", "dob", "birth",
]);

function normHeader(h: string): string {
  return h.trim().toLowerCase().replace(/[\s-]+/g, "_").replace(/[^a-z0-9_]/g, "");
}

// Grid of strings -> import rows. Throws with a plain message Jayson
// can act on (missing column, forbidden column, empty file).
export function gridToRows(grid: string[][]): ImportRow[] {
  const clean = grid.filter((r) => r.some((c) => String(c ?? "").trim() !== ""));
  if (clean.length < 2) throw new Error("The file has no driver rows under the header.");
  const headers = clean[0].map(normHeader);
  const forbidden = headers.filter((h) => FORBIDDEN_HEADERS.has(h));
  if (forbidden.length) {
    throw new Error(
      `Remove the ${forbidden.join(", ")} column first — NRIC, home address and date of birth are never uploaded in bulk. Then upload again.`,
    );
  }
  const colFor = (field: keyof ImportRow) => headers.findIndex((h) => HEADER_ALIASES[h] === field);
  const cols = {
    full_name: colFor("full_name"),
    phone: colFor("phone"),
    email: colFor("email"),
    plate_number: colFor("plate_number"),
    mode_of_transport: colFor("mode_of_transport"),
  };
  const missing = (["full_name", "phone", "plate_number", "mode_of_transport"] as const)
    .filter((f) => cols[f] < 0);
  if (missing.length) {
    throw new Error(
      `Missing column(s): ${missing.join(", ")}. Use the template — columns are full_name, phone, email, plate_number, mode_of_transport.`,
    );
  }
  const cell = (row: string[], i: number) => (i < 0 ? "" : String(row[i] ?? "").trim());
  return clean.slice(1).map((row) => ({
    full_name: cell(row, cols.full_name),
    phone: cell(row, cols.phone),
    email: cell(row, cols.email),
    plate_number: cell(row, cols.plate_number),
    mode_of_transport: cell(row, cols.mode_of_transport),
  }));
}

// Minimal RFC-4180 CSV: quoted fields, embedded commas/newlines, CRLF.
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field); field = "";
      rows.push(row); row = [];
    } else field += c;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows;
}

function colIndex(ref: string): number {
  const letters = ref.replace(/[^A-Z]/gi, "").toUpperCase();
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

// First worksheet of an .xlsx file -> grid of strings.
export function parseXlsx(bytes: Uint8Array): string[][] {
  const files = unzipSync(bytes);
  const shared: string[] = [];
  if (files["xl/sharedStrings.xml"]) {
    const doc = new DOMParser().parseFromString(strFromU8(files["xl/sharedStrings.xml"]), "text/xml");
    for (const si of Array.from(doc.getElementsByTagName("si"))) {
      shared.push(Array.from(si.getElementsByTagName("t")).map((t) => t.textContent ?? "").join(""));
    }
  }
  const sheetName = Object.keys(files).find((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n));
  if (!sheetName) throw new Error("Could not read that Excel file — save it as .xlsx or CSV and try again.");
  const doc = new DOMParser().parseFromString(strFromU8(files[sheetName]), "text/xml");
  const grid: string[][] = [];
  for (const rowEl of Array.from(doc.getElementsByTagName("row"))) {
    const row: string[] = [];
    for (const c of Array.from(rowEl.getElementsByTagName("c"))) {
      const idx = colIndex(c.getAttribute("r") ?? "");
      const type = c.getAttribute("t");
      let value = "";
      if (type === "inlineStr") {
        value = Array.from(c.getElementsByTagName("t")).map((t) => t.textContent ?? "").join("");
      } else {
        const v = c.getElementsByTagName("v")[0]?.textContent ?? "";
        value = type === "s" ? (shared[Number(v)] ?? "") : v;
      }
      // Phone numbers typed as numbers lose "+" but keep digits — fine.
      row[idx < 0 ? row.length : idx] = value;
    }
    grid.push(row.map((v) => v ?? ""));
  }
  return grid;
}

export async function parseImportFile(file: File): Promise<ImportRow[]> {
  const name = file.name.toLowerCase();
  if (name.endsWith(".csv") || name.endsWith(".txt")) {
    return gridToRows(parseCsv(await file.text()));
  }
  if (name.endsWith(".xlsx")) {
    return gridToRows(parseXlsx(new Uint8Array(await file.arrayBuffer())));
  }
  throw new Error("Upload an Excel .xlsx file or a CSV file.");
}

// Preview validation, mirroring server/driver-import.js (server is
// authoritative and re-checks on import).
export type PreviewRow = ImportRow & {
  status: "valid" | "duplicate" | "invalid";
  reason: string;
};

const VEHICLES_OK = new Set([
  "e-bike", "ebike", "e bike", "courier", "motorcycle", "motorbike", "bike",
  "car", "mpv", "van 1.7m", "van17", "van 1.7", "small van",
  "van 2.4m", "van24", "van 2.4", "big van", "van",
  "lorry 10ft", "lorry10", "10ft lorry", "lorry 10",
  "lorry 14ft", "lorry14", "14ft lorry", "lorry 14",
  "lorry 24ft", "lorry24", "24ft lorry", "lorry 24",
  "bike towing", "car towing", "tow truck",
]);

function phoneKey(raw: string): string {
  const digits = raw.replace(/[^\d]/g, "");
  return digits.length >= 8 ? digits.slice(-8) : digits;
}

function validSgPhone(raw: string): boolean {
  let digits = raw.replace(/[^\d]/g, "");
  if (digits.startsWith("65") && digits.length === 10) digits = digits.slice(2);
  return /^[689]\d{7}$/.test(digits);
}

export function previewRows(rows: ImportRow[], existingPhones: string[]): PreviewRow[] {
  const existing = new Set(existingPhones.map(phoneKey).filter(Boolean));
  const seen = new Set<string>();
  return rows.map((r) => {
    const problems: string[] = [];
    if (!r.full_name.trim()) problems.push("name is empty");
    if (!validSgPhone(r.phone)) problems.push("phone is not a valid Singapore number");
    if (r.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.email.trim())) problems.push("email looks wrong");
    if (!r.plate_number.trim()) problems.push("plate number is empty");
    const veh = r.mode_of_transport.trim().toLowerCase().replace(/\s+/g, " ");
    if (!veh) problems.push("vehicle type is empty");
    else if (!VEHICLES_OK.has(veh)) problems.push(`vehicle "${r.mode_of_transport.trim()}" not recognised`);
    if (problems.length) return { ...r, status: "invalid" as const, reason: problems.join("; ") };
    const key = phoneKey(r.phone);
    if (existing.has(key)) return { ...r, status: "duplicate" as const, reason: "phone already registered — skip" };
    if (seen.has(key)) return { ...r, status: "duplicate" as const, reason: "same phone earlier in file — skip" };
    seen.add(key);
    return {
      ...r,
      status: "valid" as const,
      reason: r.email.trim() ? "" : "no email — needs admin help for password",
    };
  });
}
