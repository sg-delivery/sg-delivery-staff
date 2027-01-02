const test = require('node:test');
const assert = require('node:assert');
const mod = require('./inference');
const cfg = { apiKey: 'test-key', baseUrl: 'https://openrouter.ai/api/v1', model: 'openrouter/free' };
const ok = (content) => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content } }] }) });
const fail = (status) => ({ ok: false, status, json: async () => ({}) });

test('fallback: first model 429, second succeeds, headers sent', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => {
    calls.push({ url, headers: opts.headers, body: JSON.parse(opts.body) });
    return calls.length === 1 ? fail(429) : ok('Hello from fallback');
  };
  const text = await mod.chatCompletion(cfg, [{ role: 'user', content: 'hi' }], {}, fetchFn);
  assert.equal(text, 'Hello from fallback');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].body.model, 'openrouter/free');
  assert.equal(calls[1].body.model, mod.OPENROUTER_FALLBACK_MODELS[0]);
  assert.equal(calls[0].headers['X-Title'], 'SG Delivery');
  assert.ok(calls[0].headers['HTTP-Referer']);
});

test('content array of parts is extracted', async () => {
  const fetchFn = async () => ok([{ type: 'text', text: 'Part one ' }, 'part two']);
  assert.equal(await mod.chatCompletion(cfg, [], {}, fetchFn), 'Part one part two');
  assert.equal(mod.extractText({ choices: [{ message: { content: ' plain ' } }] }), 'plain');
  assert.equal(mod.extractText(null), '');
});

test('empty reply falls through; 401 stops chain', async () => {
  let n = 0;
  const fetchFn = async () => (++n === 1 ? ok('') : ok('second'));
  assert.equal(await mod.chatCompletion(cfg, [], {}, fetchFn), 'second');
  let m = 0;
  const fetch401 = async () => { m++; return fail(401); };
  await assert.rejects(() => mod.chatCompletion(cfg, [], {}, fetch401), /401/);
  assert.equal(m, 1);
});

test('non-OpenRouter keeps single model', () => {
  assert.deepEqual(mod.modelChain({ baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' }), ['gpt-4o-mini']);
  assert.equal(mod.modelChain(cfg)[0], 'openrouter/free');
  assert.ok(mod.modelChain(cfg).length >= 3);
});
