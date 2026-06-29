const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { resolveCognitoPools, resolveSafeConfig } = require("../src/serviceMeta");

test("resolveCognitoPools reads cognito-pools.json from safe_config path", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-meta-"));
  const poolsPath = path.join(dir, "cognito-pools.json");
  fs.writeFileSync(poolsPath, JSON.stringify([{ name: "dev", pool_id: "us-east-1_ABC" }]), "utf8");
  const registerMeta = {
    config_files: [path.join(dir, ".env")],
    meta: {
      safe_config: { COGNITO_POOLS_FILE: poolsPath },
    },
  };
  const out = resolveCognitoPools(registerMeta);
  assert.equal(out.cognito_pools_error, null);
  assert.equal(out.cognito_pools.length, 1);
  assert.equal(out.cognito_pools[0].name, "dev");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("resolveCognitoPools prefers registration meta array", () => {
  const registerMeta = {
    meta: {
      cognito_pools: [{ name: "from-meta", pool_id: "x" }],
      safe_config: { COGNITO_POOLS_FILE: "C:\\missing\\cognito-pools.json" },
    },
  };
  const out = resolveCognitoPools(registerMeta);
  assert.equal(out.cognito_pools[0].name, "from-meta");
});

test("resolveSafeConfig reads nested safe_config", () => {
  const registerMeta = { meta: { safe_config: { PORT: 3000 } } };
  assert.deepEqual(resolveSafeConfig(registerMeta), { PORT: 3000 });
});
