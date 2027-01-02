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

async function completeInference(prompt, { system, schema } = {}) {
  const { apiKey, baseUrl, model } = normalizeLlmConfig(process.env);
  if (!apiKey) throw new Error("LLM_API_KEY is not configured");

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 12_000); // 12s cap: caller posts one holding reply instead of stalling the chat
  let res;
  try {
    res = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          {
            role: "system",
            content: `${system || ""}\n\nReply ONLY with a JSON object of the form {"reply": string, "needsAdmin": boolean}.`,
          },
          { role: "user", content: prompt },
        ],
        response_format: { type: "json_object" },
        temperature: 0.3,
      }),
      signal: ctl.signal,
    });
  } catch {
    throw new Error("Could not reach the AI service. Please try again in a moment.");
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    throw new Error(`The AI service answered with an error (HTTP ${res.status}).`);
  }
  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content ?? "";
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    const m = text.match(/\{[\s\S]*\}/);
    if (m) {
      try {
        parsed = JSON.parse(m[1]);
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

module.exports = { completeInference, normalizeLlmConfig, cleanEnvValue };
