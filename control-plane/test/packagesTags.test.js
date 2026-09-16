const test = require("node:test");
const assert = require("node:assert/strict");
const {
  isInjectoPackageKey,
  normalizeTag,
  normalizeTags,
  fallbackTags,
  effectiveTags,
  applyPackageAudience,
  applyPackageCatalogFilter,
} = require("../src/packagesTags");

test("normalizeTag accepts nested paths and lowercases", () => {
  assert.equal(normalizeTag("Jobber/Utils"), "jobber/utils");
  assert.equal(normalizeTag("injecto"), "injecto");
  assert.equal(normalizeTag("/jobber/utils/"), "jobber/utils");
});

test("normalizeTag drops invalid segments, empty, and depth over 3", () => {
  assert.equal(normalizeTag(""), null);
  assert.equal(normalizeTag("Jobber/Utils/Extra/TooDeep"), null);
  assert.equal(normalizeTag("jobber/.."), null);
  assert.equal(normalizeTag("win.folder"), null);
  assert.equal(normalizeTag("jobber/UTILS.X"), null);
});

test("normalizeTag allows underscore product names", () => {
  assert.equal(normalizeTag("render_box"), "render_box");
  assert.equal(normalizeTag("Jobber/UTILS_X"), "jobber/utils_x");
});

test("normalizeTags drops invalid entries and dedupes", () => {
  assert.deepEqual(normalizeTags(["jobber", "Jobber", "nope/../x", "injecto"]), ["jobber", "injecto"]);
});

test("fallbackTags uses injecto prefix else common", () => {
  assert.deepEqual(fallbackTags("injecto-helpers"), ["injecto"]);
  assert.deepEqual(fallbackTags("INJECTO-ml-1.7.0.51"), ["injecto"]);
  assert.deepEqual(fallbackTags("restart-host"), ["common"]);
  assert.deepEqual(fallbackTags("1.7.0.51"), ["common"]);
  assert.deepEqual(fallbackTags("injecto"), ["common"]);
});

test("effectiveTags uses manifest tags when present", () => {
  assert.deepEqual(effectiveTags({ package_key: "augmentor-jobber", tags: ["jobber", "render_box"] }), [
    "jobber",
    "render_box",
  ]);
});

test("effectiveTags falls back when tags missing, empty, or all invalid", () => {
  assert.deepEqual(effectiveTags({ package_key: "disk-cleanup" }), ["common"]);
  assert.deepEqual(effectiveTags({ package_key: "injecto-helpers", tags: [] }), ["injecto"]);
  assert.deepEqual(effectiveTags({ package_key: "injecto-helpers", tags: ["NOT VALID"] }), ["injecto"]);
});

test("tag filter is prefix: jobber matches jobber and jobber/utils, not injecto", () => {
  const pkgs = [
    { package_key: "jobber-root", tags: ["jobber"] },
    { package_key: "jobber-utils", tags: ["jobber/utils"] },
    { package_key: "helpers", tags: ["injecto"] },
    { package_key: "agent-service" },
  ];
  const r = applyPackageCatalogFilter(pkgs, { tag: "jobber" });
  assert.equal(r.ok, true);
  assert.equal(r.audience, null);
  assert.equal(r.tag, "jobber");
  assert.deepEqual(
    r.packages.map((p) => p.package_key),
    ["jobber-root", "jobber-utils"],
  );

  const exact = applyPackageCatalogFilter(pkgs, { tag: "jobber/utils" });
  assert.deepEqual(
    exact.packages.map((p) => p.package_key),
    ["jobber-utils"],
  );
});

test("audience=injecto aliases tag=injecto and keeps injecto-* key fallback", () => {
  const pkgs = [
    { package_key: "injecto-helpers" },
    { package_key: "pm2-windows" },
    { package_key: "injecto-ml-1.7.0.51" },
    { package_key: "1.7.0.51" },
    { package_key: "injecto-renamed", tags: ["common"] },
  ];
  const r = applyPackageAudience(pkgs, "injecto");
  assert.equal(r.ok, true);
  assert.equal(r.audience, "injecto");
  assert.equal(r.tag, "injecto");
  assert.deepEqual(
    r.packages.map((p) => p.package_key),
    ["injecto-helpers", "injecto-ml-1.7.0.51", "injecto-renamed"],
  );
});

test("audience=injecto also matches packages tagged injecto without injecto- key", () => {
  const r = applyPackageAudience(
    [
      { package_key: "augmentor-jobber", tags: ["jobber"] },
      { package_key: "clip-tools", tags: ["injecto/helpers"] },
    ],
    "injecto",
  );
  assert.deepEqual(
    r.packages.map((p) => p.package_key),
    ["clip-tools"],
  );
});

test("unknown audience is an error", () => {
  const r = applyPackageAudience([], "windows");
  assert.equal(r.ok, false);
  assert.equal(r.error, "unknown_audience");
});

test("invalid tag query is an error", () => {
  const r = applyPackageCatalogFilter([], { tag: "Jobber/.." });
  assert.equal(r.ok, false);
  assert.equal(r.error, "invalid_tag");
});

test("audience and tag must denote the same prefix", () => {
  const mismatch = applyPackageCatalogFilter([], { audience: "injecto", tag: "jobber" });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.error, "audience_tag_mismatch");

  const ok = applyPackageCatalogFilter([{ package_key: "injecto-helpers" }], {
    audience: "injecto",
    tag: "injecto",
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.packages.length, 1);
});

test("omit audience and tag leaves list unchanged besides operator fields", () => {
  const pkgs = [{ package_key: "restart-host" }, { package_key: "injecto-helpers" }];
  const r = applyPackageAudience(pkgs, null);
  assert.equal(r.ok, true);
  assert.equal(r.audience, null);
  assert.equal(r.packages.length, 2);
  assert.deepEqual(r.packages[0].tags, ["common"]);
  assert.deepEqual(r.packages[1].tags, ["injecto"]);
  assert.equal(r.packages[0].display_name, "restart-host");
});

test("isInjectoPackageKey is prefix, case-insensitive", () => {
  assert.equal(isInjectoPackageKey("injecto-helpers"), true);
  assert.equal(isInjectoPackageKey("INJECTO-ml-1.7.0.51"), true);
  assert.equal(isInjectoPackageKey("restart-host"), false);
  assert.equal(isInjectoPackageKey("1.7.0.51"), false);
  assert.equal(isInjectoPackageKey("injecto"), false);
});
