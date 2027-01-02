// Fare-quote context (2027-01-03): assistant must quote estimates from
// the real fare table instead of refusing. Numbers must match the
// VEHICLES / SPEED_TIERS pricing constants in actions.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { FARE_TABLE, SPEED_MULTIPLIERS, fareQuoteContext } = require('./fare-context');

const src = fs.readFileSync(path.join(__dirname, 'actions.js'), 'utf8');

test('fare table matches actions.js pricing constants', () => {
  const block = src.match(/const VEHICLES = \{([\s\S]*?)\n\};/)[1];
  const priced = [...block.matchAll(/baseCents: ([0-9e]+), perKmCents: (\d+)/g)]
    .map((m) => [Number(m[1]), Number(m[2])]);
  assert.deepEqual(FARE_TABLE.map(([, b, k]) => [b, k]), priced);
  assert.match(src, /priority: \{ multiplier: 1\.4 \}/);
  assert.match(src, /pooling: \{ multiplier: 0\.775 \}/);
  assert.equal(SPEED_MULTIPLIERS.priority, 1.40);
  assert.equal(SPEED_MULTIPLIERS.pooling, 0.775);
});

test('maybeAiReply prompt includes fare context, keeps never-invent rule', () => {
  assert.match(src, /fareContext\.fareQuoteContext\(\),/);
  assert.match(src, /Never invent an order, an order number, a driver, a time, a status or a payout/);
  assert.match(src, /must NEVER cancel or change an order/);
});

test('prompt quotes estimates, never exact, final fare in booking page', () => {
  const ctx = fareQuoteContext(new Date('2027-01-03T01:33:00+08:00'));
  assert.match(ctx, /DO quote an estimate/);
  assert.match(ctx, /estimate only/);
  assert.match(ctx, /final fare is shown in the booking page/);
  assert.match(ctx, /Never present an estimate as exact, confirmed or guaranteed/);
  assert.match(ctx, /price range/);
  assert.match(ctx, /E-bike \(small parcel only\): base S\$8\.00 \+ S\$0\.40\/km/);
  assert.match(ctx, /Car: base S\$13\.00 \+ S\$0\.85\/km/);
  assert.match(ctx, /Priority 1\.40x, Regular 1\.00x, Pooling 0\.775x/);
});

test('SG15 note only while valid 1-31 Jan 2027', () => {
  assert.match(fareQuoteContext(new Date('2027-01-03T01:33:00+08:00')), /code SG15 gives 15% off/);
  assert.match(fareQuoteContext(new Date('2027-01-31T23:59:00+08:00')), /SG15/);
  assert.doesNotMatch(fareQuoteContext(new Date('2027-02-01T00:01:00+08:00')), /SG15/);
  assert.doesNotMatch(fareQuoteContext(new Date('2026-12-31T23:59:00+08:00')), /SG15/);
});
