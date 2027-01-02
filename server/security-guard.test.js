"use strict";
const { test } = require("node:test");
const assert = require("node:assert");
const {
  createSecurityGuard,
  maskIp,
  maskAccount,
  scanForSuspicious,
  MAX_FAILURES,
  BLOCK_MS,
} = require("./security-guard");

function fakeRes() {
  return {
    statusCode: 200,
    body: null,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
  };
}

test("blocks IP after threshold failed logins, unblocks after expiry", () => {
  let t = 1_000_000;
  const g = createSecurityGuard({ now: () => t });
  for (let i = 0; i < MAX_FAILURES; i++) g.recordFailure("1.2.3.4", "boss@example.com", "loginAdmin");
  assert.ok(g.blockedUntil("1.2.3.4") > t);
  t += BLOCK_MS + 1;
  assert.strictEqual(g.blockedUntil("1.2.3.4"), 0);
});

test("middleware returns 429 plain message when blocked", () => {
  const g = createSecurityGuard();
  for (let i = 0; i < MAX_FAILURES; i++) g.recordFailure("5.6.7.8", "", "loginDriver");
  const res = fakeRes();
  let nexted = false;
  g.middleware({ ip: "5.6.7.8", path: "/api/loginDriver", method: "POST", body: {}, originalUrl: "/api/loginDriver" }, res, () => { nexted = true; });
  assert.strictEqual(nexted, false);
  assert.strictEqual(res.statusCode, 429);
  assert.match(res.body.error, /Too many tries/);
});

test("normal polling/location actions are never counted or delayed", () => {
  const g = createSecurityGuard();
  for (let i = 0; i < 200; i++) {
    const res = fakeRes();
    let nexted = false;
    g.middleware(
      { ip: "9.9.9.9", path: "/api/listAvailableJobs", method: "POST", body: { token: "x" }, originalUrl: "/api/listAvailableJobs" },
      res,
      () => { nexted = true; },
    );
    assert.strictEqual(nexted, true);
  }
  assert.strictEqual(g.summary().events.length, 0);
  assert.strictEqual(g.delayMsFor("9.9.9.9", ""), 0);
});

test("failed sensitive action via middleware counts; success clears account", () => {
  const g = createSecurityGuard();
  const run = (ok) => {
    const res = fakeRes();
    g.middleware(
      { ip: "2.2.2.2", path: "/api/loginAdmin", method: "POST", body: { loginId: "Boss@Example.com" }, originalUrl: "/api/loginAdmin" },
      res,
      () => res.json({ ok }),
    );
  };
  run(false); run(false); run(false);
  assert.strictEqual(g.summary().failedLoginsLastHour, 3);
  assert.ok(g.delayMsFor("2.2.2.2", "boss@example.com") === 0); // under delay threshold
  run(true);
  // account cleared, IP history kept
  for (let i = 0; i < 4; i++) g.recordFailure("3.3.3.3", "boss@example.com", "loginAdmin");
  assert.strictEqual(g.delayMsFor("3.3.3.3", "boss@example.com"), 0);
});

test("suspicious patterns detected, normal text and photos skipped", () => {
  assert.strictEqual(scanForSuspicious({ q: "1 UNION SELECT password" }), true);
  assert.strictEqual(scanForSuspicious({ path: "../../etc/passwd" }), true);
  assert.strictEqual(scanForSuspicious({ msg: "<script>alert(1)</script>" }), true);
  assert.strictEqual(scanForSuspicious({ address: "Blk 123 Jurong West St 91 #05-123" }), false);
  assert.strictEqual(scanForSuspicious({ msg: "Please deliver to union office, select gate 2" }), false);
  assert.strictEqual(scanForSuspicious({ photo: "x".repeat(5000) + "<script>" }), false);
});

test("repeat probes block the IP", () => {
  const g = createSecurityGuard();
  for (let i = 0; i < 5; i++) g.recordSuspicious("4.4.4.4", "wp-admin", "probe");
  assert.ok(g.blockedUntil("4.4.4.4") > 0);
  assert.strictEqual(g.summary().blockedCount, 1);
});

test("masking hides IP last octet and account", () => {
  assert.strictEqual(maskIp("203.116.45.67"), "203.116.45.•••");
  assert.strictEqual(maskAccount("jayson@example.com"), "ja•••@example.com");
  assert.strictEqual(maskAccount("+65 8549 9327"), "•••27");
  const g = createSecurityGuard();
  g.recordFailure("203.116.45.67", "jayson@example.com", "loginAdmin");
  const ev = g.summary().events[0];
  assert.ok(!JSON.stringify(ev).includes("203.116.45.67"));
  assert.ok(!JSON.stringify(ev).includes("jayson@"));
});
