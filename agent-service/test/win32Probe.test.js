const test = require("node:test");
const assert = require("node:assert/strict");
const { parseVsVersionInfo, fileVersionInfo } = require("../src/win32FileVersion");
const { parseWmicList, parseRegQuery, probeMinIntervalMs, decodeChildOutput } = require("../src/win32Probe");
const { parseCsvLine, parseTasklistCsv, parseTasklistMemBytes, parseTasklistCpuSeconds } = require("../src/win32Tasklist");

function word(n) {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n);
  return b;
}

function utf16z(s) {
  return Buffer.concat([Buffer.from(s, "utf16le"), Buffer.alloc(2)]);
}

function pad4(buf) {
  const n = (4 - (buf.length % 4)) % 4;
  return n ? Buffer.concat([buf, Buffer.alloc(n)]) : buf;
}

function makeString(key, value) {
  const keyB = utf16z(key);
  const valB = utf16z(value);
  let body = Buffer.concat([word(0), word(value.length + 1), word(1), keyB]);
  body = pad4(body);
  body = Buffer.concat([body, valB]);
  body = pad4(body);
  body.writeUInt16LE(body.length, 0);
  return body;
}

test("parseVsVersionInfo reads FileVersion and ProductVersion strings", () => {
  const fileVer = makeString("FileVersion", "10.2.3.4");
  const prodVer = makeString("ProductVersion", "Cudasnyk_1.2.3");
  let table = Buffer.concat([word(0), word(0), word(1), utf16z("040904B0")]);
  table = pad4(table);
  table = Buffer.concat([table, fileVer, prodVer]);
  table.writeUInt16LE(table.length, 0);

  let stringFileInfo = Buffer.concat([word(0), word(0), word(1), utf16z("StringFileInfo")]);
  stringFileInfo = pad4(stringFileInfo);
  stringFileInfo = Buffer.concat([stringFileInfo, table]);
  stringFileInfo.writeUInt16LE(stringFileInfo.length, 0);

  const ffi = Buffer.alloc(52);
  ffi.writeUInt32LE(0xfeef04bd, 0);
  ffi.writeUInt32LE(0x00010000, 4);
  ffi.writeUInt32LE((9 << 16) | 8, 8);
  ffi.writeUInt32LE((7 << 16) | 6, 12);
  ffi.writeUInt32LE((5 << 16) | 4, 16);
  ffi.writeUInt32LE((3 << 16) | 2, 20);

  let root = Buffer.concat([word(0), word(52), word(0), utf16z("VS_VERSION_INFO")]);
  root = pad4(root);
  root = Buffer.concat([root, ffi]);
  root = pad4(root);
  root = Buffer.concat([root, stringFileInfo]);
  root.writeUInt16LE(root.length, 0);

  const info = parseVsVersionInfo(root);
  assert.ok(info);
  assert.equal(info.fileVersion, "10.2.3.4");
  assert.equal(info.productVersion, "Cudasnyk_1.2.3");
});

test("parseVsVersionInfo falls back to VS_FIXEDFILEINFO", () => {
  const ffi = Buffer.alloc(52);
  ffi.writeUInt32LE(0xfeef04bd, 0);
  ffi.writeUInt32LE(0x00010000, 4);
  ffi.writeUInt32LE((1 << 16) | 2, 8);
  ffi.writeUInt32LE((3 << 16) | 4, 12);
  ffi.writeUInt32LE((5 << 16) | 6, 16);
  ffi.writeUInt32LE((7 << 16) | 8, 20);

  let root = Buffer.concat([word(0), word(52), word(0), utf16z("VS_VERSION_INFO")]);
  root = pad4(root);
  root = Buffer.concat([root, ffi]);
  root = pad4(root);
  root.writeUInt16LE(root.length, 0);

  const info = parseVsVersionInfo(root);
  assert.equal(info.fileVersion, "1.2.3.4");
  assert.equal(info.productVersion, "5.6.7.8");
});

test("parseWmicList splits records on blank lines", () => {
  const rows = parseWmicList(
    "ProcessId=42\nName=node.exe\nExecutablePath=C:\\n.exe\nCommandLine=node server.js\n\nProcessId=7\nName=cmd.exe\n",
  );
  assert.equal(rows.length, 2);
  assert.equal(rows[0].ProcessId, "42");
  assert.equal(rows[0].CommandLine, "node server.js");
  assert.equal(rows[1].Name, "cmd.exe");
});

test("parseHkuSids keeps interactive user SIDs only", () => {
  const { parseHkuSids } = require("../src/win32Probe");
  const sids = parseHkuSids(
    [
      "HKEY_USERS\\.DEFAULT",
      "HKEY_USERS\\S-1-5-18",
      "HKEY_USERS\\S-1-5-21-111-222-333",
      "HKEY_USERS\\S-1-5-21-111-222-333_Classes",
      "HKEY_USERS\\S-1-5-21-999-888-777-1",
    ].join("\r\n"),
  );
  assert.deepEqual(sids, ["S-1-5-21-111-222-333", "S-1-5-21-999-888-777-1"]);
});

test("parseRegQuery maps DWORD and SZ values", () => {
  const parsed = parseRegQuery(
    [
      "HKEY_USERS\\S-1-5-21-1\\Software\\Injecto",
      "    UseBFFifo    REG_DWORD    0x1",
      "    Preset    REG_SZ    arena-a",
      "    EnableAIKeying    REG_DWORD    0x0",
    ].join("\r\n"),
  );
  assert.equal(parsed.UseBFFifo, 1);
  assert.equal(parsed.EnableAIKeying, 0);
  assert.equal(parsed.Preset, "arena-a");
});

test("probeMinIntervalMs defaults to 5 minutes", () => {
  const prev = process.env.WINDOWS_PROBE_MIN_INTERVAL_MS;
  try {
    delete process.env.WINDOWS_PROBE_MIN_INTERVAL_MS;
    assert.equal(probeMinIntervalMs(), 5 * 60 * 1000);
    process.env.WINDOWS_PROBE_MIN_INTERVAL_MS = "0";
    assert.equal(probeMinIntervalMs(), 0);
  } finally {
    if (prev == null) delete process.env.WINDOWS_PROBE_MIN_INTERVAL_MS;
    else process.env.WINDOWS_PROBE_MIN_INTERVAL_MS = prev;
  }
});

test("decodeChildOutput detects UTF-16LE WMIC output", () => {
  const text = "ProcessId=1\r\n";
  const buf = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]);
  assert.equal(decodeChildOutput(buf).replace(/^\uFEFF/, ""), text);
});

test("fileVersionInfo reads node.exe on Windows", () => {
  if (process.platform !== "win32") return;
  const ver = fileVersionInfo(process.execPath, "FileVersion");
  assert.ok(ver && /\d+\.\d+/.test(ver), `expected a version string, got ${ver}`);
});

test("parseTasklistCsv reads PID and memory without /V", () => {
  const csv = [
    '"Image Name","PID","Session Name","Session#","Mem Usage"',
    '"node.exe","42873","Services","0","73,312 K"',
  ].join("\r\n");
  const rows = parseTasklistCsv(csv);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].pid, 42873);
  assert.equal(rows[0].name, "node.exe");
  assert.equal(rows[0].memoryBytes, 73312 * 1024);
  assert.ok(Number.isNaN(rows[0].cpuSeconds));
});

test("parseTasklist helpers", () => {
  assert.deepEqual(parseCsvLine('"a","b,c","d"'), ["a", "b,c", "d"]);
  assert.equal(parseTasklistMemBytes("1,234 K"), 1234 * 1024);
  assert.equal(parseTasklistCpuSeconds("1:02:03"), 3723);
});
