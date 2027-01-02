// Run: node --test client/src/aiOffice.test.mjs  (from sg-delivery-staff/)
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildAiOffice, suggestedDrafts } from "./aiOffice.ts";

const NOW = Date.parse("2027-01-02T13:00:00+08:00");
const iso = (minsAgo) => new Date(NOW - minsAgo * 60000).toISOString();

test("all clear when nothing urgent", () => {
  const s = buildAiOffice({
    orders: [{ id: 1, status: "delivered", createdAt: iso(120), deliveredAt: iso(60) }],
    drivers: [{ name: "A", approved: true, onDuty: true, documents: [{ uploaded: true }] }],
    conversations: [],
    stats: { ordersToday: 1, revenueTodayCents: 1500, payoutRequestCount: 0, payoutsPendingCents: 0, activeDrivers: 1 },
    aiRepliesEnabled: true,
    now: NOW,
  });
  assert.equal(s.allClear, true);
  assert.equal(s.urgent.length, 0);
  assert.equal(s.today.completedToday, 1);
  assert.ok(s.desks.every((d) => d.status !== "needs-you"));
});

test("urgent list prioritised: refund, late, no-driver, chats, payout, drivers", () => {
  const s = buildAiOffice({
    orders: [
      { id: 10, status: "cancelled", createdAt: iso(300), refundNeeded: true },
      { id: 11, status: "accepted", createdAt: iso(90), pickupWindowEnd: iso(20) },
      { id: 12, status: "searching", createdAt: iso(25) },
    ],
    drivers: [
      { name: "Pending One", approved: false, documents: [{ uploaded: true }, { uploaded: false }] },
    ],
    conversations: [{ participantName: "Cust", needsAdmin: true }],
    stats: { ordersToday: 3, payoutRequestCount: 2, payoutsPendingCents: 5000 },
    pendingProfileRequests: 1,
    now: NOW,
  });
  assert.deepEqual(
    s.urgent.map((u) => u.key),
    ["refund", "late", "no-driver", "chats", "payouts", "drivers", "profile-requests"],
  );
  const byKey = Object.fromEntries(s.desks.map((d) => [d.key, d]));
  assert.equal(byKey.support.status, "needs-you");
  assert.equal(byKey.orders.status, "needs-you");
  assert.match(byKey.orders.bubble, /SG-00011 late 20 min/);
  assert.equal(byKey.drivers.count, 2); // 1 pending + 1 profile request
  assert.match(byKey.drivers.bubble, /documents not complete/);
  assert.equal(byKey.payments.status, "needs-you");
  assert.match(byKey.payments.bubble, /refund/);
  assert.equal(s.allClear, false);
});

test("searching under 10 min is working, not needs-you", () => {
  const s = buildAiOffice({
    orders: [{ id: 5, status: "searching", createdAt: iso(3) }],
    drivers: [],
    conversations: [],
    stats: {},
    now: NOW,
  });
  const orders = s.desks.find((d) => d.key === "orders");
  assert.equal(orders.status, "working");
  assert.equal(s.urgent[0].key, "searching");
});

test("suggested drafts match conversation type, max 3, no invented facts", () => {
  const doc = suggestedDrafts({ role: "driver", lastMessage: "I upload my licence already" });
  assert.equal(doc[0].label, "Documents needed");
  const pay = suggestedDrafts({ role: "driver", lastMessage: "when payout to my bank?" });
  assert.equal(pay[0].label, "Payout pending");
  const generic = suggestedDrafts({ role: "customer", lastMessage: "hello" });
  assert.ok(generic.length >= 1 && generic.length <= 3);
  assert.ok(!/SG-\d/.test(generic.map((d) => d.text).join(" ")));
});

test("AI Security desk: blocked IP is needs-you and tops urgent list", () => {
  const s = buildAiOffice({
    orders: [], drivers: [], conversations: [], stats: {},
    security: { blockedCount: 2, failedLoginsLastHour: 14, suspiciousLastHour: 3 },
    now: NOW,
  });
  const desk = s.desks.find((d) => d.key === "security");
  assert.equal(desk.status, "needs-you");
  assert.equal(desk.count, 2);
  assert.match(desk.bubble, /Blocked 2 bad IPs/);
  assert.equal(s.urgent[0].key, "security");
  assert.equal(s.allClear, false);
});

test("AI Security desk: quiet guard is all-clear, failed logins working", () => {
  const quiet = buildAiOffice({ orders: [], drivers: [], conversations: [], stats: {}, security: {}, now: NOW });
  assert.equal(quiet.desks.find((d) => d.key === "security").status, "all-clear");
  assert.equal(quiet.allClear, true);
  const busy = buildAiOffice({
    orders: [], drivers: [], conversations: [], stats: {},
    security: { blockedCount: 0, failedLoginsLastHour: 5, suspiciousLastHour: 0 }, now: NOW,
  });
  assert.equal(busy.desks.find((d) => d.key === "security").status, "working");
});
