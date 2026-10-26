const assert = require("node:assert/strict");
const { isSafeCatalogKey, isSafeCatalogObjectName, isDeliveryRootId } = require("../src/catalogFilesStore");

assert.equal(isSafeCatalogKey("models/foo.bin"), true);
assert.equal(isSafeCatalogKey("6.12.3/"), true);
assert.equal(isSafeCatalogKey("win/disk-cleanup.zip"), true);
assert.equal(isSafeCatalogKey("name with spaces/file.bin"), true);
assert.equal(isSafeCatalogKey(""), false);
assert.equal(isSafeCatalogKey("/"), false);
assert.equal(isSafeCatalogKey("../etc"), false);
assert.equal(isSafeCatalogKey("a/../b"), false);
assert.equal(isSafeCatalogKey("a//b"), false);
assert.equal(isSafeCatalogKey("/abs"), false);

assert.equal(isSafeCatalogObjectName("sub/dir/file.bin"), true);
assert.equal(isSafeCatalogObjectName("file.bin"), true);
assert.equal(isSafeCatalogObjectName("dir/"), false);
assert.equal(isSafeCatalogObjectName(".."), false);

assert.equal(isDeliveryRootId("models"), true);
assert.equal(isDeliveryRootId("logs"), false);
assert.equal(isDeliveryRootId("commands"), true);

console.log("catalogFilesStore.test.js ok");
