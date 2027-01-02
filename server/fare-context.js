// Fare table + quoting rules for the Message Admin assistant (2027-01-03).
// Jayson: the assistant refused a fare quote ("I don't have fare
// information...") — it must quote an estimate instead. Numbers mirror
// the pricing code exactly (customer/ride server/fare.js VEHICLES /
// SPEEDS / ADDONS, staff server/actions.js VEHICLES / SPEED_TIERS);
// fare-quote.test.js asserts they still match. Estimates only — the
// booking page fare after exact addresses is the real fare.
const FARE_TABLE = [
  // [label, baseCents, perKmCents]
  ['E-bike (small parcel only)', 800, 40],
  ['Courier', 800, 55],
  ['Car', 1300, 85],
  ['MPV', 1800, 100],
  ['Van 1.7m', 2800, 120],
  ['Van 2.4m', 3800, 150],
  ['Lorry 10ft', 4500, 170],
  ['Lorry 14ft', 6500, 210],
  ['Lorry 24ft', 9500, 260],
  ['Bike Towing', 5000, 120],
  ['Car Towing', 8000, 180],
];
const SPEED_MULTIPLIERS = { priority: 1.40, regular: 1.00, pooling: 0.775 };
// SG15: 15% off delivery fare, 1 Jan 2027 00:00 SGT to 31 Jan 2027
// 23:59 SGT (same window as fare.js PROMOS.SG15).
const SG15_START_MS = Date.UTC(2026, 11, 31, 16, 0, 0);
const SG15_END_MS = Date.UTC(2027, 0, 31, 16, 0, 0);

function dollars(cents) {
  return `S$${(cents / 100).toFixed(2)}`;
}

function fareQuoteContext(now = new Date()) {
  const t = (now instanceof Date ? now : new Date(now)).getTime();
  const lines = [
    'SG Delivery fare table (real prices, use these to quote):',
    ...FARE_TABLE.map(([label, base, perKm]) => `- ${label}: base ${dollars(base)} + ${dollars(perKm)}/km`),
    'Fare = (base + per-km rate x road distance in km + S$6.00 per extra stop + add-ons) x speed multiplier.',
    'Speeds: Priority 1.40x, Regular 1.00x, Pooling 0.775x. Default to Regular unless the customer asks for Priority or Pooling.',
    'Add-ons: Helper S$25.00, Door-to-door S$12.00, Trolley S$8.00, Wrapping S$10.00. Card payment adds 2.8% + S$0.50. ERP/tolls are not included in an estimate.',
    'Worked example: Car, 10 km, Regular = S$13.00 + (10 x S$0.85) = S$21.50.',
  ];
  if (t >= SG15_START_MS && t < SG15_END_MS) {
    lines.push('Promotion now on: code SG15 gives 15% off the delivery fare until 31 Jan 2027 — the customer must key in SG15 at booking. When you quote, you may also give the SG15 price (fare x 0.85) and remind them to key in the code.');
  }
  lines.push(
    'When anyone asks how much a delivery costs for a route, DO quote an estimate — never refuse just because the route is not in the data:',
    '- Estimate the road distance in km from your knowledge of Singapore geography, and state the distance you assumed.',
    '- Compute the estimate from the fare table above (vehicle they asked for; if they did not say a vehicle, quote Car, and mention E-bike/Courier for a small parcel).',
    '- If the distance is unsure, give a price range instead of one figure.',
    '- Always say it is an estimate only, and the final fare is shown in the booking page after entering the exact pickup and drop-off addresses. Never present an estimate as exact, confirmed or guaranteed.',
  );
  return lines.join('\n');
}

module.exports = { FARE_TABLE, SPEED_MULTIPLIERS, SG15_START_MS, SG15_END_MS, fareQuoteContext };
