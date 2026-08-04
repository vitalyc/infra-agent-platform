const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  createDiskScriptUploads,
  wrapAsZip,
  slugPackageKey,
  isSafeUploadId,
} = require("../src/scriptUploads");

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "script-uploads-test-"));
const commandsDir = path.join(tmpRoot, "commands");
const uploadsDir = path.join(tmpRoot, "uploads");
fs.mkdirSync(commandsDir, { recursive: true });

assert.equal(isSafeUploadId("abc123"), true);
assert.equal(isSafeUploadId("../x"), false);
assert.equal(slugPackageKey("My Fix.bat").startsWith("my-fix") || slugPackageKey("My Fix.bat") === "my-fix", true);

{
  const { zipBuf, entries, originalFilename } = wrapAsZip("hello.bat", Buffer.from("@echo hi\r\n", "utf8"));
  assert.equal(originalFilename, "hello.bat");
  assert.ok(zipBuf.length > 0);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].entry_relative_path, "hello.bat");
}

const store = createDiskScriptUploads({
  uploadsDir,
  commandsDir,
  publishPlatform: "win",
});

(async () => {
  const meta = await store.createUpload({
    filename: "probe.bat",
    body: Buffer.from("@echo probe\r\n", "utf8"),
  });
  assert.ok(meta.upload_id);
  assert.equal(meta.filename, "probe.bat");
  assert.ok(meta.sha256);
  assert.equal(meta.entries[0].entry_relative_path, "probe.bat");

  const listed = await store.listUploads();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].upload_id, meta.upload_id);

  const got = await store.getUpload(meta.upload_id);
  assert.equal(got.sha256, meta.sha256);

  const zip = await store.readZip(meta.upload_id);
  assert.ok(zip.buffer.length > 0);
  assert.equal(zip.meta.upload_id, meta.upload_id);

  await assert.rejects(
    () => store.publish({ uploadId: meta.upload_id, packageKey: "bad/key", overwrite: false }),
    (e) => e && e.code === "invalid_package_key",
  );

  const published = await store.publish({
    uploadId: meta.upload_id,
    packageKey: "probe-tool",
    overwrite: false,
  });
  assert.equal(published.package_key, "probe-tool");
  assert.equal(published.platform, "win");
  const dest = path.join(commandsDir, "win", "probe-tool.zip");
  assert.ok(fs.existsSync(dest));

  // Staging removed after publish (move).
  assert.equal(await store.getUpload(meta.upload_id), null);

  const meta2 = await store.createUpload({
    filename: "probe.bat",
    body: Buffer.from("@echo again\r\n", "utf8"),
  });
  await assert.rejects(
    () => store.publish({ uploadId: meta2.upload_id, packageKey: "probe-tool", overwrite: false }),
    (e) => e && e.code === "package_exists",
  );
  const overwritten = await store.publish({
    uploadId: meta2.upload_id,
    packageKey: "probe-tool",
    overwrite: true,
  });
  assert.equal(overwritten.package_key, "probe-tool");

  fs.rmSync(tmpRoot, { recursive: true, force: true });
  console.log("scriptUploads.test.js ok");
})().catch((e) => {
  console.error(e);
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  } catch {
    // ignore
  }
  process.exit(1);
});
