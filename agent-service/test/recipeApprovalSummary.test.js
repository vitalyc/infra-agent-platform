const assert = require("node:assert/strict");
const path = require("node:path");
const {
  formatStepLabel,
  buildRecipeApprovalSummary,
  isDownloadOnlyStep,
} = require(path.join(__dirname, "..", "src", "injectoRecipeJobRunner"));

const downloadVersion = {
  id: "d1",
  op: "package_command",
  enabled: true,
  command_ref: "Batcher/download",
  package: {
    package_key: "Batcher",
    artifact: { kind: "s3_tree", source: "installator_version", name: "Batcher" },
  },
  entry: { relative_path: ".", run: false },
};

const downloadCustom = {
  id: "d2",
  op: "package_command",
  enabled: true,
  command_ref: "script-upload/abc/download",
  package: {
    package_key: "script-upload:abc",
    artifact: { kind: "zip", source: "script_upload", name: "probe.bat", sha256: "ab".repeat(32) },
  },
  entry: { relative_path: "probe.bat", run: false },
};

const downloadPkg = {
  id: "d3",
  op: "package_command",
  enabled: true,
  command_ref: "helpers/download",
  package: {
    package_key: "injecto-helpers",
    artifact: { kind: "zip", sha256: "cd".repeat(32) },
  },
  entry: { relative_path: ".", run: false },
};

const runFile = {
  id: "r1",
  op: "package_command",
  enabled: true,
  command_ref: "Batcher/dumper",
  package: {
    package_key: "Batcher",
    artifact: { kind: "s3_tree", source: "installator_version", name: "Batcher" },
  },
  entry: { relative_path: "dumper.bat", run: true },
};

const registry = {
  id: "reg1",
  op: "registry_set",
  enabled: true,
  hive: "hkcu_injecto",
  values: { EnableAIKeying: 0 },
};

assert.equal(isDownloadOnlyStep(downloadVersion), true);
assert.equal(isDownloadOnlyStep(runFile), false);
assert.equal(isDownloadOnlyStep(registry), false);

assert.equal(formatStepLabel(downloadVersion), "Download version: Batcher");
assert.equal(formatStepLabel(downloadCustom), "Download file: probe.bat");
assert.equal(formatStepLabel(downloadPkg), "Download package: injecto-helpers");
assert.match(formatStepLabel(runFile), /^Run dumper\.bat/);
assert.match(formatStepLabel(registry), /^Registry set/);

const summary = buildRecipeApprovalSummary(
  {
    recipe_name: "Weekend patch",
    steps: [downloadVersion, downloadCustom, runFile, registry],
  },
  { prepared: false },
);

assert.equal(summary.can_prepare, true);
assert.equal(summary.counts.downloads, 2);
assert.equal(summary.counts.runs, 1);
assert.equal(summary.counts.registry, 1);
assert.ok(summary.description.includes("1. Download version: Batcher"));
assert.ok(summary.description.includes("2. Download file: probe.bat"));
assert.ok(summary.description.includes("3. Run dumper.bat"));

const prepared = buildRecipeApprovalSummary(
  {
    recipe_name: "Weekend patch",
    steps: [downloadVersion, runFile],
  },
  { prepared: true },
);
assert.equal(prepared.can_prepare, false);
assert.match(prepared.title, /^Prepared:/);
assert.ok(prepared.description.includes("Prepared — downloads done"));

console.log("recipeApprovalSummary.test.js ok");
