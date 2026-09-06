const test = require("node:test");
const assert = require("node:assert/strict");
const { resolveRoots, isSafeRootId, pickDefaultRootId } = require("../src/roots");

test("isSafeRootId", () => {
  assert.equal(isSafeRootId("commands"), true);
  assert.equal(isSafeRootId("installator"), true);
  assert.equal(isSafeRootId("infra-agent"), true);
  assert.equal(isSafeRootId("../x"), false);
  assert.equal(isSafeRootId(""), false);
});

test("resolveRoots uses the same CONTROL_PLANE buckets and prefixes", () => {
  const roots = resolveRoots({
    CONTROL_PLANE_COMMANDS_S3_BUCKET: "deployment-storage-988025273188-us-east-1-an",
    CONTROL_PLANE_COMMANDS_S3_PREFIX: "commands",
    CONTROL_PLANE_INSTALLATOR_DATA_S3_BUCKET: "installator-data",
    CONTROL_PLANE_INSTALLATOR_DATA_S3_PREFIX: "versions",
    CONTROL_PLANE_MODELS_S3_BUCKET: "tgi-prod-models",
    CONTROL_PLANE_MODELS_S3_PREFIX: "models",
    CONTROL_PLANE_LOGS_S3_BUCKET: "my-logs",
    CONTROL_PLANE_LOGS_S3_PREFIX: "infra-agent-logs",
    AWS_REGION: "us-east-1",
  });
  assert.deepEqual(
    roots.map((r) => r.id),
    ["infra-agent", "commands", "installator", "models", "logs"],
  );
  assert.equal(roots[0].s3_uri, "s3://infra-agent-platform-packages/infra-agent");
  assert.equal(roots[0].label, "Agent installer");
  assert.equal(roots[1].s3_uri, "s3://deployment-storage-988025273188-us-east-1-an/commands");
  assert.equal(roots[2].s3_uri, "s3://installator-data/versions");
  assert.equal(roots[3].s3_uri, "s3://tgi-prod-models/models");
  assert.equal(roots[4].s3_uri, "s3://my-logs/infra-agent-logs");
  assert.equal(pickDefaultRootId(roots), "infra-agent");
});

test("resolveRoots skips optional buckets that are unset and applies CP defaults", () => {
  const roots = resolveRoots({ AWS_REGION: "us-east-1" });
  assert.deepEqual(
    roots.map((r) => r.id),
    ["infra-agent", "installator", "models"],
  );
  assert.equal(roots[0].bucket, "infra-agent-platform-packages");
  assert.equal(roots[0].prefix, "infra-agent");
  assert.equal(roots[1].bucket, "installator-data");
  assert.equal(roots[2].bucket, "tgi-prod-models");
});

test("resolveRoots adds optional S3_FILES_BUCKET as custom without duplicating a CP root", () => {
  const roots = resolveRoots({
    CONTROL_PLANE_INSTALLATOR_DATA_S3_BUCKET: "installator-data",
    CONTROL_PLANE_INSTALLATOR_DATA_S3_PREFIX: "versions",
    CONTROL_PLANE_MODELS_S3_BUCKET: "tgi-prod-models",
    CONTROL_PLANE_MODELS_S3_PREFIX: "models",
    S3_FILES_BUCKET: "installator-data",
    S3_FILES_PREFIX: "versions",
    AWS_REGION: "us-east-1",
  });
  assert.equal(roots.filter((r) => r.bucket === "installator-data").length, 1);
});

test("pickDefaultRootId prefers Agent installer when present", () => {
  assert.equal(pickDefaultRootId([{ id: "commands" }, { id: "infra-agent" }]), "infra-agent");
  assert.equal(pickDefaultRootId([{ id: "commands" }, { id: "logs" }]), "commands");
  assert.equal(pickDefaultRootId([]), "");
});
