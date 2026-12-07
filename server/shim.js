// Stand-in for the two space-SDK pieces the Staff app's server used:
// `defineAction` (which registered an action with its zod request/response
// schemas) and the `z` zod export. In the standalone server an action is
// just its definition object — { description, request, response, handler }
// — and the dispatcher in index.js validates `request` with zod and calls
// `handler(ctx, args)`.
const { z } = require("zod");

function defineAction(def) {
  return def;
}

module.exports = { defineAction, z };
