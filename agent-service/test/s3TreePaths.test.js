const assert = require("node:assert/strict");
const { isSafeS3TreeObjectName, objectUrlFromManifestUrl } = require("../src/packageCommandJobRunner");

assert.equal(isSafeS3TreeObjectName("InjectoSetup.exe"), true);
assert.equal(isSafeS3TreeObjectName("bin/setup.exe"), true);
assert.equal(isSafeS3TreeObjectName("a/b/c.bin"), true);
assert.equal(isSafeS3TreeObjectName("../etc/passwd"), false);
assert.equal(isSafeS3TreeObjectName("a/../b"), false);
assert.equal(isSafeS3TreeObjectName("/abs"), false);
assert.equal(isSafeS3TreeObjectName("dir/"), false);
assert.equal(isSafeS3TreeObjectName(""), false);

const flat = objectUrlFromManifestUrl(
  "http://cp/api/v1/agents/a/installator/versions/V/manifest",
  "Hotfix.exe",
);
assert.equal(flat, "http://cp/api/v1/agents/a/installator/versions/V/objects/Hotfix.exe");

const nested = new URL(
  objectUrlFromManifestUrl(
    "http://cp/api/v1/agents/a/catalog/manifest?root=models&prefix=basketball%2F",
    "weights/model.bin",
  ),
);
assert.equal(nested.pathname, "/api/v1/agents/a/catalog/objects");
assert.equal(nested.searchParams.get("root"), "models");
assert.equal(nested.searchParams.get("prefix"), "basketball/");
assert.equal(nested.searchParams.get("name"), "weights/model.bin");

console.log("s3TreePaths.test.js ok");
