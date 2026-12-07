// Standalone API client — replaces the space SDK's createActionClient.
//
// Every server action is a POST to /api/<name> with the args as the JSON
// body; the server answers { ok: true, ...data } or { ok: false, error }.
// `api` is a Proxy, so every `api.<actionName>(args)` call works without a
// generated method list. The full response body is returned (not just the
// handler's fields): the server spreads the handler's return over its own
// `ok: true`, so a handler that returns { ok: false, warning } —
// decideProfileRequest — still reads as res.ok === false, exactly as the
// space client saw it. A failed call throws a plain Error carrying the
// server's message, which the app's onError handlers display.
//
// `ApiResponse` resolves to `any` on purpose: the many
// `ApiResponse<typeof api, "...">` type aliases in App.tsx describe shapes
// the client only reads, never constructs, and the server is the source of
// truth for them.
export type ApiResponse<_T, _K extends string = string> = any;

type ApiFn = (args?: Record<string, unknown>) => Promise<any>;

export const api: Record<string, ApiFn> = new Proxy({} as Record<string, ApiFn>, {
  get(_target, name: string) {
    if (name === "then") return undefined; // never treat the proxy as a promise
    return async (args: Record<string, unknown> = {}) => {
      const res = await fetch(`/api/${String(name)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(args ?? {}),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || body.ok === false) {
        throw new Error(body?.error || `Request failed (HTTP ${res.status}).`);
      }
      return body;
    };
  },
});
