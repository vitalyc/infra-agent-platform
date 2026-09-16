const test = require("node:test");
const assert = require("node:assert/strict");
const AdmZip = require("adm-zip");
const commandsCatalog = require("../src/commandsCatalog");

function zipWithManifest(manifest) {
  const zip = new AdmZip();
  zip.addFile("commands.json", Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8"));
  zip.addFile("hello.ps1", Buffer.from("echo hi\n", "utf8"));
  return zip;
}

test("operatorMetaFromZip reads display_name description tags and keeps schema_version 1", () => {
  const zip = zipWithManifest({
    schema_version: 1,
    package_key: "augmentor-jobber",
    package_version: "1.1.0",
    display_name: "Augmentor Jobber",
    description: "SQS clip jobs.",
    tags: ["jobber", "Jobber/utils", "NOT VALID", "jobber"],
    commands: [{ command_ref: "augmentor-jobber/install", entry_relative: "hello.ps1" }],
  });
  const meta = commandsCatalog.operatorMetaFromZip(zip, "augmentor-jobber");
  assert.equal(meta.display_name, "Augmentor Jobber");
  assert.equal(meta.description, "SQS clip jobs.");
  assert.deepEqual(meta.tags, ["jobber", "jobber/utils"]);
});

test("operatorMetaFromZip falls back when tags omitted", () => {
  const zip = zipWithManifest({
    schema_version: 1,
    package_key: "injecto-helpers",
    commands: [{ command_ref: "injecto-helpers/smoke", entry_relative: "hello.ps1" }],
  });
  const meta = commandsCatalog.operatorMetaFromZip(zip, "injecto-helpers");
  assert.equal(meta.display_name, "injecto-helpers");
  assert.equal(meta.description, "");
  assert.deepEqual(meta.tags, ["injecto"]);
});

test("schema_version 2 is ignored (scan fallback, common tags)", () => {
  const zip = new AdmZip();
  zip.addFile(
    "commands.json",
    Buffer.from(
      JSON.stringify({
        schema_version: 2,
        package_key: "disk-cleanup",
        display_name: "Should not apply",
        tags: ["injecto"],
      }),
      "utf8",
    ),
  );
  zip.addFile("hello.ps1", Buffer.from("echo hi\n", "utf8"));
  const meta = commandsCatalog.operatorMetaFromZip(zip, "disk-cleanup");
  assert.equal(meta.display_name, "disk-cleanup");
  assert.deepEqual(meta.tags, ["common"]);
});
