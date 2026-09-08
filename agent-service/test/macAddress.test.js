const test = require("node:test");
const assert = require("node:assert/strict");
const { macKey, formatMacAddress, uniqueMacs } = require("../src/macAddress");

test("macKey strips separators and lowercases", () => {
  assert.equal(macKey("AA-BB-CC-DD-EE-FF"), "aabbccddeeff");
  assert.equal(macKey("aa:bb:cc:dd:ee:ff"), "aabbccddeeff");
  assert.equal(macKey("aabb.ccdd.eeff"), "aabbccddeeff");
});

test("macKey rejects placeholder, short, and empty", () => {
  assert.equal(macKey("00:00:00:00:00:00"), null);
  assert.equal(macKey("00-00-00-00-00-00"), null);
  assert.equal(macKey("aa:bb"), null);
  assert.equal(macKey(""), null);
  assert.equal(macKey(null), null);
});

test("formatMacAddress returns colon form", () => {
  assert.equal(formatMacAddress("AA-BB-CC-DD-EE-FF"), "aa:bb:cc:dd:ee:ff");
  assert.equal(formatMacAddress("00:00:00:00:00:00"), null);
});

test("uniqueMacs dedupes mixed formats", () => {
  assert.deepEqual(uniqueMacs(["AA-BB-CC-DD-EE-FF", "aa:bb:cc:dd:ee:ff", "00:00:00:00:00:00", "not-a-mac"]), [
    "aa:bb:cc:dd:ee:ff",
  ]);
});
