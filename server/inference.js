// AI inference for the Staff app's "Message Admin" auto-replies.
//
// This replaces the space SDK's ctx.inference.complete() call used by
// maybeAiReply in the Staff app's server. It talks to an OpenAI-compatible
// chat-completions endpoint (LLM_API_KEY / LLM_BASE_URL / LLM_MODEL) and
// asks for a JSON object { reply, needsAdmin }, validated against the
// zod schema the caller passes. Without LLM_API_KEY it throws, and the
// caller (maybeAiReply) posts its honest fallback message and flags the
// conversation for the admin — exactly like the other standalone apps.
// Tolerant LLM env parsing: values pasted into Render by hand may carry
// surrounding backticks/quotes/spaces, a bare "openrouter.ai" base URL, or
// an OpenRouter key missing its "sk-or-v1-" prefix. Normalize here so the
// admin does not have to type long URLs exactly. Never log the key.
function cleanEnvValue(v) {
  return String(v || '').trim().replace(/^[`'"]+/, '').replace(/[`'"]+$/, '').trim();
}
function normalizeLlmConfig(env) {
  const rawBase = cleanEnvValue(env.LLM_BASE_URL);
  const model = cleanEnvValue(env.LLM_MODEL) || 'gpt-4o-mini';
  const baseUrl = /openrouter\.ai/i.test(rawBase)
    ? 'https://openrouter.ai/api/v1'
    : (rawBase.replace(/\/+$/, '') || 'https://api.openai.com/v1');
  let apiKey = cleanEnvValue(env.LLM_API_KEY);
  const isOpenRouter = baseUrl.includes('openrouter.ai') || /^openrouter\//i.test(model);
  if (isOpenRouter && /^[0-9a-f]{64}$/i.test(apiKey)) apiKey = 'sk-or-v1-' + apiKey;
  return { apiKey, baseUrl, model };
}

// OpenRouter free-model fallback (2027-01-03): the configured model
// (openrouter/free) can 404/429/5xx or stall, which left customers with
// only the holding reply. On OpenRouter, try the configured model first,
// then known free models, within a ~20s total budget (8s per try).
// Non-OpenRouter providers keep single-model behaviour. Logs carry the
// model + HTTP status only — never the key, never the message body.
const OPENROUTER_FALLBACK_MODELS = [
  'meta-llama/llama-3.3-70b-instruct:free',
  'google/gemini-2.0-flash-exp:free',
  'deepseek/deepseek-chat-v3-0324:free',
];
function isOpenRouterConfig(cfg) {
  return /openrouter\.ai/i.test(cfg.baseUrl || '') || /^openrouter\//i.test(cfg.model || '');
}
function modelChain(cfg) {
  if (!isOpenRouterConfig(cfg)) return [cfg.model];
  return [...new Set([cfg.model, ...OPENROUTER_FALLBACK_MODELS])];
}
// choices[0].message.content is usually a string, but some providers
// return an array of parts ({type:'text',text:'...'} or plain strings).
function extractText(data) {
  const content = data && data.choices && data.choices[0] && data.choices[0].message
    ? data.choices[0].message.content : null;
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content.map((p) => (typeof p === 'string' ? p : (p && typeof p.text === 'string' ? p.text : ''))).join('').trim();
  }
  return '';
}
async function chatCompletion(cfg, messages, opts = {}, fetchFn = fetch) {
  const chain = modelChain(cfg);
  const deadline = Date.now() + 20000;
  let lastErr = null;
  for (let i = 0; i < chain.length; i++) {
    const model = chain[i];
    const remaining = deadline - Date.now();
    if (i > 0 && remaining < 1500) break;
    const headers = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.apiKey}`,
    };
    if (isOpenRouterConfig(cfg)) {
      headers['HTTP-Referer'] = 'https://sg-delivery-staff.onrender.com';
      headers['X-Title'] = 'SG Delivery';
    }
    const body = { model, messages, temperature: opts.temperature ?? 0.2 };
    if (opts.maxTokens) body.max_tokens = opts.maxTokens;
    // response_format json_object: some free models reject it (400), so
    // only send it on the first try; fallbacks rely on the prompt.
    if (opts.responseFormat && i === 0) body.response_format = opts.responseFormat;
    let res;
    try {
      res = await fetchFn(`${cfg.baseUrl}/chat/completions`, {
        method: 'POST',
        signal: AbortSignal.timeout(Math.min(8000, Math.max(1000, remaining))),
        headers,
        body: JSON.stringify(body),
      });
    } catch (e) {
      console.warn(`[llm] model ${model} failed: ${e && e.name ? e.name : 'network error'}`);
      lastErr = e;
      continue; // timeout / network: try next model
    }
    if (!res.ok) {
      console.warn(`[llm] model ${model} failed: HTTP ${res.status}`);
      const err = new Error(`LLM request failed (${res.status})`);
      err.status = res.status;
      lastErr = err;
      if (res.status === 404 || res.status === 429 || res.status >= 500 || (res.status === 400 && opts.responseFormat)) continue;
      break; // 401/403 etc: key problem, other models will fail too
    }
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    const text = extractText(data);
    if (text) return text;
    console.warn(`[llm] model ${model} failed: empty reply`);
    lastErr = new Error('LLM returned an empty reply');
  }
  throw lastErr || new Error('LLM request failed');
}

async function completeInference(prompt, { system, schema } = {}) {
  const cfg = normalizeLlmConfig(process.env);
  if (!cfg.apiKey) throw new Error("LLM_API_KEY is not configured");
  let text;
  try {
    text = await chatCompletion(cfg, [
      {
        role: "system",
        content: `${system || ""}\n\nReply ONLY with a JSON object of the form {"reply": string, "needsAdmin": boolean}.`,
      },
      { role: "user", content: prompt },
    ], { temperature: 0.3, responseFormat: { type: "json_object" } });
  } catch (e) {
    if (e && e.status) throw new Error(`The AI service answered with an error (HTTP ${e.status}).`);
    throw new Error("Could not reach the AI service. Please try again in a moment.");
  }
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    const m = text.match(/\{[\s\S]*\}/);
    if (m) {
      try {
        parsed = JSON.parse(m[0]);
      } catch {
        parsed = null;
      }
    }
  }
  if (!parsed || typeof parsed !== "object") throw new Error("empty reply");
  if (schema) {
    const checked = schema.safeParse(parsed);
    if (checked.success) return checked.data;
    return {
      reply: typeof parsed.reply === "string" ? parsed.reply : "",
      needsAdmin: !!parsed.needsAdmin,
    };
  }
  return parsed;
}

module.exports = { completeInference, normalizeLlmConfig, cleanEnvValue, chatCompletion, extractText, modelChain, OPENROUTER_FALLBACK_MODELS };
