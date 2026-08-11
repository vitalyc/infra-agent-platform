const assert = require("node:assert/strict");
const authIntegration = require("../src/authIntegration");

const { getMeProductIdCandidates, normalizeAllowedProductsScope } = authIntegration;

assert.deepEqual(getMeProductIdCandidates("control-plane"), ["control-plane", "infra-admin"]);
assert.deepEqual(getMeProductIdCandidates("infra-admin"), ["infra-admin", "control-plane"]);
assert.deepEqual(getMeProductIdCandidates("other"), ["other"]);

assert.deepEqual(normalizeAllowedProductsScope({ allowed_products: ["infra-admin"] }).sort(), ["control-plane", "infra-admin"]);
assert.deepEqual(normalizeAllowedProductsScope({ allowed_products: ["control-plane"] }).sort(), ["control-plane", "infra-admin"]);
assert.deepEqual(normalizeAllowedProductsScope({ allowed_products: ["infra-admin", "control-plane"] }).sort(), ["control-plane", "infra-admin"]);

// Backward compatibility: when allowed_products is missing, don't break UI.
assert.deepEqual(normalizeAllowedProductsScope({}).sort(), ["*"]);

console.log("authIntegration.allowedProductsAlias.test.js: ok");

