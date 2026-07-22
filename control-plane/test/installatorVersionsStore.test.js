const assert = require("node:assert/strict");
const { isSafeVersionName, isPatchExeCandidate } = require("../src/installatorVersionsStore");

assert.equal(isSafeVersionName("Cudasnyk"), true);
assert.equal(isSafeVersionName("Batcher v2"), true);
assert.equal(isSafeVersionName("../etc"), false);
assert.equal(isSafeVersionName("a/b"), false);
assert.equal(isSafeVersionName(""), false);

assert.equal(isPatchExeCandidate("Hotfix.exe"), true);
assert.equal(isPatchExeCandidate("InjectoSetup.exe"), false);
assert.equal(isPatchExeCandidate("InjectoSetup-1.exe"), false);
assert.equal(isPatchExeCandidate("readme.txt"), false);
assert.equal(isPatchExeCandidate("notes.txt.exe"), false); // contains .txt
assert.equal(isPatchExeCandidate("patch.bat"), false);

console.log("installatorVersionsStore.test.js ok");
