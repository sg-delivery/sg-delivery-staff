// Run: node --test server/holding-reply.test.js
// The same holding-reply.js is copied into the customer, driver and
// ride-customer services (identical file); this test covers all four.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { HOLDING_REPLY, shouldSendHoldingReply } = require('./holding-reply');

test('first failure in a burst sends one holding reply', () => {
  assert.equal(shouldSendHoldingReply([]), true);
  assert.equal(shouldSendHoldingReply([{ sender: 'participant', body: 'hi' }]), true);
  assert.equal(shouldSendHoldingReply([{ sender: 'driver', body: 'hi' }]), true);
});

test('repeat messages in same burst do not spam holding replies', () => {
  const msgs = [
    { sender: 'participant', body: 'hi' },
    { sender: 'assistant', body: HOLDING_REPLY },
    { sender: 'participant', body: 'hello??' },
    { sender: 'participant', body: 'anyone there' },
  ];
  assert.equal(shouldSendHoldingReply(msgs), false);
});

test('admin or real AI reply resets the burst', () => {
  assert.equal(shouldSendHoldingReply([
    { sender: 'assistant', body: HOLDING_REPLY },
    { sender: 'admin', body: 'I am checking now' },
    { sender: 'customer', body: 'thanks, and another thing' },
  ]), true);
  assert.equal(shouldSendHoldingReply([
    { sender: 'ai', body: HOLDING_REPLY },
    { sender: 'ai', body: 'Your order SG-00001 is picked up.' },
    { sender: 'driver', body: 'ok' },
  ]), true);
});

test('holding text invents nothing and carries no AI label', () => {
  assert.ok(!/SG-\d|S\$|\bAI\b|assistant/i.test(HOLDING_REPLY));
});
