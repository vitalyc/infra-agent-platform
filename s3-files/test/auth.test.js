const test = require("node:test");
const assert = require("node:assert/strict");
const { getMeProductIdCandidates, buildSession } = require("../src/auth");

test("product /me falls back to control-plane and infra-admin", () => {
  assert.deepEqual(getMeProductIdCandidates("s3-files"), ["s3-files", "control-plane", "infra-admin"]);
});

test("buildSession marks infra-admin as admin", () => {
  const session = buildSession(
    { user_id: "u1", email: "ops@example.com", roles: ["infra-admin"] },
    "admin,infra-admin",
  );
  assert.equal(session.is_admin, true);
  assert.equal(session.capabilities.upload, true);
  assert.equal(session.capabilities.delete, true);
  assert.equal(session.user.email, "ops@example.com");
});

test("buildSession marks a non-admin as list/download only", () => {
  const session = buildSession(
    { user_id: "u2", email: "reader@example.com", roles: ["viewer"] },
    "admin,infra-admin",
  );
  assert.equal(session.is_admin, false);
  assert.deepEqual(session.capabilities, {
    list: true,
    download: true,
    upload: false,
    delete: false,
  });
});
