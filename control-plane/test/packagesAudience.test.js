const test = require("node:test");
const assert = require("node:assert/strict");
const { isInjectoPackageKey, applyPackageAudience } = require("../src/packagesAudience");

test("isInjectoPackageKey is prefix, case-insensitive", () => {
  assert.equal(isInjectoPackageKey("injecto-helpers"), true);
  assert.equal(isInjectoPackageKey("INJECTO-ml-1.7.0.51"), true);
  assert.equal(isInjectoPackageKey("restart-host"), false);
  assert.equal(isInjectoPackageKey("1.7.0.51"), false);
  assert.equal(isInjectoPackageKey("injecto"), false);
});

test("applyPackageAudience omit leaves list unchanged", () => {
  const pkgs = [{ package_key: "restart-host" }, { package_key: "injecto-helpers" }];
  const r = applyPackageAudience(pkgs, null);
  assert.equal(r.ok, true);
  assert.equal(r.audience, null);
  assert.equal(r.packages.length, 2);
});

test("applyPackageAudience injecto keeps injecto-* only", () => {
  const pkgs = [
    { package_key: "injecto-helpers" },
    { package_key: "pm2-windows" },
    { package_key: "injecto-ml-1.7.0.51" },
    { package_key: "1.7.0.51" },
  ];
  const r = applyPackageAudience(pkgs, "injecto");
  assert.equal(r.ok, true);
  assert.equal(r.audience, "injecto");
  assert.deepEqual(
    r.packages.map((p) => p.package_key),
    ["injecto-helpers", "injecto-ml-1.7.0.51"],
  );
});

test("unknown audience is an error", () => {
  const r = applyPackageAudience([], "windows");
  assert.equal(r.ok, false);
  assert.equal(r.error, "unknown_audience");
});
