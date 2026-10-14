const test = require("node:test");
const assert = require("node:assert/strict");
const {
  parseIpv4,
  classifyHostIpv4s,
  requestClientIpv4,
  hostIpv4Candidates,
} = require("../src/ipv4");

test("parseIpv4 rejects junk", () => {
  assert.equal(parseIpv4(""), null);
  assert.equal(parseIpv4("::1"), null);
  assert.equal(parseIpv4("10.0.0.1"), "10.0.0.1");
});

test("requestClientIpv4 prefers a public X-Forwarded-For hop", () => {
  const ip = requestClientIpv4({
    headers: { "x-forwarded-for": "203.0.113.9, 10.0.0.1" },
    socket: { remoteAddress: "127.0.0.1" },
  });
  assert.equal(ip, "203.0.113.9");
});

test("requestClientIpv4 falls back to socket IPv4-mapped address", () => {
  const ip = requestClientIpv4({
    headers: {},
    socket: { remoteAddress: "::ffff:10.8.0.4" },
  });
  assert.equal(ip, "10.8.0.4");
});

test("hostIpv4Candidates includes interfaces and classified public/internal", () => {
  const ips = hostIpv4Candidates({
    interfaces: [{ address: "10.1.2.3" }, { address: "198.51.100.7" }],
    primary_ip: "10.1.2.3",
    observed_client_ip: "203.0.113.4",
  });
  assert.deepEqual(ips, ["10.1.2.3", "198.51.100.7", "203.0.113.4"]);
  assert.deepEqual(classifyHostIpv4s({
    interfaces: [{ address: "10.1.2.3" }],
    observed_client_ip: "203.0.113.4",
  }), { internal_ip: "10.1.2.3", public_ip: "203.0.113.4" });
});
