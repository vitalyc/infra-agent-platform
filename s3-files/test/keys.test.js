const test = require("node:test");
const assert = require("node:assert/strict");
const {
  isSafeRelativeKey,
  toS3Key,
  toS3Prefix,
  toRelativeKey,
  parentPrefix,
  basename,
  isAdminFromRoles,
  capabilitiesFor,
  parseAdminRoles,
} = require("../src/keys");

test("isSafeRelativeKey allows nested objects and folder prefixes", () => {
  assert.equal(isSafeRelativeKey(""), true);
  assert.equal(isSafeRelativeKey("a.txt"), true);
  assert.equal(isSafeRelativeKey("dir/file.bin"), true);
  assert.equal(isSafeRelativeKey("dir/"), true);
  assert.equal(isSafeRelativeKey("reports/2024/a.pdf"), true);
});

test("isSafeRelativeKey rejects traversal and absolute paths", () => {
  assert.equal(isSafeRelativeKey("../secret"), false);
  assert.equal(isSafeRelativeKey("foo/../bar"), false);
  assert.equal(isSafeRelativeKey("/abs"), false);
  assert.equal(isSafeRelativeKey("foo//bar"), false);
  assert.equal(isSafeRelativeKey("foo\\bar"), true);
  assert.equal(isSafeRelativeKey("foo\\..\\secret"), false);
  assert.equal(isSafeRelativeKey("."), false);
  assert.equal(isSafeRelativeKey("foo/./bar"), false);
});

test("toS3Key joins the configured root prefix", () => {
  assert.equal(toS3Key("shared/docs", "a.pdf"), "shared/docs/a.pdf");
  assert.equal(toS3Key("shared/docs", "reports/a.pdf"), "shared/docs/reports/a.pdf");
  assert.equal(toS3Key("", "a.pdf"), "a.pdf");
  assert.throws(() => toS3Key("shared", "../x"), /invalid_key/);
});

test("toS3Prefix keeps a trailing slash for listings", () => {
  assert.equal(toS3Prefix("shared/docs", ""), "shared/docs/");
  assert.equal(toS3Prefix("shared/docs", "reports"), "shared/docs/reports/");
  assert.equal(toS3Prefix("", ""), "");
  assert.equal(toS3Prefix("", "reports/"), "reports/");
});

test("toRelativeKey strips the root prefix and rejects escapes", () => {
  assert.equal(toRelativeKey("shared/docs", "shared/docs/a.pdf"), "a.pdf");
  assert.equal(toRelativeKey("shared/docs", "shared/docs/reports/a.pdf"), "reports/a.pdf");
  assert.equal(toRelativeKey("shared/docs", "other/a.pdf"), null);
  assert.equal(toRelativeKey("", "a.pdf"), "a.pdf");
});

test("parentPrefix and basename", () => {
  assert.equal(parentPrefix("reports/2024/"), "reports/");
  assert.equal(parentPrefix("reports/"), "");
  assert.equal(parentPrefix(""), "");
  assert.equal(basename("reports/a.pdf"), "a.pdf");
  assert.equal(basename("reports/2024/"), "2024");
});

test("admin roles: infra-admin and admin can mutate; others are read-only", () => {
  assert.equal(isAdminFromRoles(["infra-admin"], "admin,infra-admin"), true);
  assert.equal(isAdminFromRoles(["ADMIN"], "admin"), true);
  assert.equal(isAdminFromRoles(["viewer"], "admin,infra-admin"), false);
  assert.equal(isAdminFromRoles([], "admin"), false);
  assert.deepEqual(parseAdminRoles("admin, infra-admin"), ["admin", "infra-admin"]);
  assert.deepEqual(capabilitiesFor(false), { list: true, download: true, upload: false, delete: false });
  assert.deepEqual(capabilitiesFor(true), { list: true, download: true, upload: true, delete: true });
});
