// AI replies to ALL Message Admin chats (Jayson 2027-01-03: "reply all").
// admin_present=true (admin stepped in before) must NOT pause auto-reply,
// holding reply, photo reply or profile-change reply. The
// ai_admin_replies_enabled off switch must still gate replies.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const src = fs.readFileSync(path.join(__dirname, 'actions.js'), 'utf8');

test('no admin_present gate skips auto-reply', () => {
  assert.doesNotMatch(src, /!conv\.admin_present\s*&&/);
  assert.doesNotMatch(src, /conv\.admin_present\s*\|\|/);
  assert.doesNotMatch(src, /if \(conversation\.admin_present\) return;/);
});

test('ai_admin_replies_enabled off switch still gates replies', () => {
  assert.match(src, /ai_admin_replies_enabled|aiRepliesEnabled/);
});

test('Staff Inbox text says AI replies all chats, no paused wording', () => {
  const ui = fs.readFileSync(path.join(__dirname, '..', 'client', 'src', 'App.tsx'), 'utf8');
  assert.doesNotMatch(ui, /assistant paused|staying quiet|stay quiet here until you leave/);
  assert.match(ui, /AI still replies|replies to all chats/);
});
