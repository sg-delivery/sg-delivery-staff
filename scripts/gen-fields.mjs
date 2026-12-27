// Generates client/src/fields.generated.ts from the server's zod request
// schemas — the standalone replacement for the space SDK's
// `actionFields<typeof Actions>()` build-time macro.
//
// The Staff app's client spreads these props onto its form inputs
// ({...FIELDS.createOrder.pickup.unit} etc.), so the page and the server
// can't disagree about a field's limits. Run as part of `npm run build`
// in client/ (and whenever a request schema changes); the generated file
// is committed so the client builds without a server round-trip.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createRequire } from "node:module";
import { describeRequest } from "./field-props.mjs";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { Actions } = require(path.join(root, "server", "actions.js"));
// Standalone-only actions merged in server/index.js that carry a zod
// request schema the client spreads onto inputs (promotion has none).
Actions.adminSetDriverCpf = require(path.join(root, "server", "cpf.js")).adminSetDriverCpf;

const out = {};
for (const [name, def] of Object.entries(Actions)) {
  out[name] = describeRequest(def.request);
}

const content = `// GENERATED — do not edit by hand. Run \`node ../scripts/gen-fields.mjs\`
// (or \`npm run build\` in client/) to regenerate from the server's zod
// request schemas. This is the standalone replacement for the space SDK's
// \`actionFields<typeof Actions>()\` macro: the DOM props (name, type,
// required, minLength, ...) for every action's request fields, used by
// App.tsx to spread onto its form inputs.
export const FIELDS: Record<string, any> = ${JSON.stringify(out, null, 2)};
`;

writeFileSync(path.join(root, "client", "src", "fields.generated.ts"), content);
console.log(`[gen-fields] wrote client/src/fields.generated.ts (${Object.keys(out).length} actions)`);
