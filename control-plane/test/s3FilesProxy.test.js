const assert = require("node:assert/strict");
const { isS3FilesApiPath } = require("../src/s3FilesProxy");

assert.equal(isS3FilesApiPath("/api/v1/files/roots"), true);
assert.equal(isS3FilesApiPath("/api/v1/files"), true);
assert.equal(isS3FilesApiPath("/api/v1/files/object"), true);
assert.equal(isS3FilesApiPath("/api/v1/files/prefix"), true);
assert.equal(isS3FilesApiPath("/api/v1/files-something"), false);
assert.equal(isS3FilesApiPath("/api/v1/hosts"), false);
assert.equal(isS3FilesApiPath("/api/v1/files/object/extra"), false);

console.log("s3FilesProxy.test.js: ok");
