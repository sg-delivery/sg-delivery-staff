// Message Admin auto-refresh in Staff Admin (Jayson 2027-01-03:
// "Can you put auto refresh"). The open Inbox conversation and the
// inbox list poll every 5s (react-query pauses while tab hidden),
// the draft is separate state (never clobbered by a poll), and the
// message list only pins scroll to the bottom when already near it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const src = fs.readFileSync(path.join(__dirname, '..', 'client', 'src', 'App.tsx'), 'utf8');

test('open admin conversation auto-refreshes every 5s', () => {
  assert.match(
    src,
    /queryKey: \["admin-conversation", conversationId\][\s\S]{0,200}refetchInterval: 5000/,
  );
});

test('inbox list auto-refreshes every 5s', () => {
  assert.match(src, /queryKey: \["admin-inbox"\][\s\S]{0,300}refetchInterval: 5000/);
  assert.doesNotMatch(src, /queryKey: \["admin-inbox"\][\s\S]{0,300}refetchInterval: 10_000/);
});

test('message list scroll only pins when near the bottom', () => {
  assert.match(src, /nearBottomRef/);
  assert.match(src, /if \(el && nearBottomRef\.current\) el\.scrollTop = el\.scrollHeight/);
});

test('reply-all wording still present (not reverted)', () => {
  assert.match(src, /AI still replies/);
  assert.doesNotMatch(src, /assistant paused|staying quiet/);
});
