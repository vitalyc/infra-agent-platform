const test = require("node:test");
const assert = require("node:assert/strict");
const { parseCorsOrigins, resolveAllowOrigin } = require("../src/cors");

test("parseCorsOrigins splits commas and whitespace", () => {
  assert.deepEqual(parseCorsOrigins(" https://stat.example ,http://localhost:5173 "), [
    "https://stat.example",
    "http://localhost:5173",
  ]);
  assert.deepEqual(parseCorsOrigins(""), []);
  assert.deepEqual(parseCorsOrigins("*"), ["*"]);
});

test("resolveAllowOrigin reflects listed origin", () => {
  assert.equal(resolveAllowOrigin("http://localhost:5173", ["http://localhost:5173"]), "http://localhost:5173");
  assert.equal(resolveAllowOrigin("https://evil.example", ["http://localhost:5173"]), null);
});

test("star reflects any origin except file:// null", () => {
  assert.equal(resolveAllowOrigin("https://stat.example", ["*"]), "https://stat.example");
  assert.equal(resolveAllowOrigin("null", ["*"]), null);
  assert.equal(resolveAllowOrigin("null", ["null"]), "null");
});

test("empty origin or empty list is a miss", () => {
  assert.equal(resolveAllowOrigin("", ["*"]), null);
  assert.equal(resolveAllowOrigin("https://stat.example", []), null);
});

test("localhost rule matches any port and 127.0.0.1", () => {
  const allow = ["localhost", "*.virtualott.com"];
  assert.equal(resolveAllowOrigin("http://localhost:5173", allow), "http://localhost:5173");
  assert.equal(resolveAllowOrigin("https://localhost", allow), "https://localhost");
  assert.equal(resolveAllowOrigin("http://127.0.0.1:3000", allow), "http://127.0.0.1:3000");
  assert.equal(resolveAllowOrigin("http://192.168.1.10:5173", allow), null);
});

test("*.virtualott.com matches apex and subdomains", () => {
  const allow = ["localhost", "*.virtualott.com"];
  assert.equal(resolveAllowOrigin("https://virtualott.com", allow), "https://virtualott.com");
  assert.equal(resolveAllowOrigin("https://stat.virtualott.com", allow), "https://stat.virtualott.com");
  assert.equal(resolveAllowOrigin("https://a.b.virtualott.com", allow), "https://a.b.virtualott.com");
  assert.equal(resolveAllowOrigin("https://virtualott.com.evil.example", allow), null);
  assert.equal(resolveAllowOrigin("https://notvirtualott.com", allow), null);
});
