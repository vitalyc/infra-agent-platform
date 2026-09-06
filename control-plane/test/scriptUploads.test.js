const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const AdmZip = require("adm-zip");
const {
  createDiskScriptUploads,
  wrapAsZip,
  slugPackageKey,
  isSafeUploadId,
  buildCommandsManifest,
  normalizePublishTarget,
  ALLOWED_EXT,
} = require("../src/scriptUploads");

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "script-uploads-test-"));
const commandsDir = path.join(tmpRoot, "commands");
const uploadsDir = path.join(tmpRoot, "uploads");
fs.mkdirSync(commandsDir, { recursive: true });

assert.equal(isSafeUploadId("abc123"), true);
assert.equal(isSafeUploadId("../x"), false);
assert.equal(slugPackageKey("My Fix.bat").startsWith("my-fix") || slugPackageKey("My Fix.bat") === "my-fix", true);
assert.ok(ALLOWED_EXT.has(".sh"));
assert.deepEqual(normalizePublishTarget("win"), { platform: "win", catalog_scope: "platform" });
assert.deepEqual(normalizePublishTarget("cross"), { platform: "cross", catalog_scope: "cross_platform" });

{
  const { zipBuf, entries, originalFilename } = wrapAsZip("hello.bat", Buffer.from("@echo hi\r\n", "utf8"));
  assert.equal(originalFilename, "hello.bat");
  assert.ok(zipBuf.length > 0);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].entry_relative_path, "hello.bat");
}

{
  const { entries } = wrapAsZip("cleanup.sh", Buffer.from("#!/bin/bash\necho hi\n", "utf8"));
  assert.equal(entries[0].entry_relative_path, "cleanup.sh");
}

const store = createDiskScriptUploads({
  uploadsDir,
  commandsDir,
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
    () => store.publish({ uploadId: meta.upload_id, packageKey: "bad/key", overwrite: false, platform: "win" }),
    (e) => e && e.code === "invalid_package_key",
  );

  const published = await store.publish({
    uploadId: meta.upload_id,
    packageKey: "probe-tool",
    overwrite: false,
    platform: "win",
    packageVersion: "1.2.3",
    disruptive: false,
  });
  assert.equal(published.package_key, "probe-tool");
  assert.equal(published.platform, "win");
  assert.equal(published.catalog_scope, "platform");
  assert.equal(published.package_version, "1.2.3");
  assert.equal(published.disruptive, false);
  const dest = path.join(commandsDir, "win", "probe-tool.zip");
  assert.ok(fs.existsSync(dest));
  const manifestEntry = new AdmZip(dest).getEntry("commands.json");
  assert.ok(manifestEntry, "published zip must contain commands.json");
  const manifest = JSON.parse(manifestEntry.getData().toString("utf8"));
  assert.equal(manifest.package_key, "probe-tool");
  assert.equal(manifest.package_version, "1.2.3");
  assert.equal(manifest.commands[0].disruptive, false);
  assert.equal(manifest.commands[0].entry_relative, "probe.bat");

  // Staging removed after publish (move).
  assert.equal(await store.getUpload(meta.upload_id), null);

  const meta2 = await store.createUpload({
    filename: "probe.bat",
    body: Buffer.from("@echo again\r\n", "utf8"),
  });
  await assert.rejects(
    () => store.publish({ uploadId: meta2.upload_id, packageKey: "probe-tool", overwrite: false, platform: "win" }),
    (e) => e && e.code === "package_exists",
  );
  const overwritten = await store.publish({
    uploadId: meta2.upload_id,
    packageKey: "probe-tool",
    overwrite: true,
    platform: "win",
  });
  assert.equal(overwritten.package_key, "probe-tool");

  const shMeta = await store.createUpload({
    filename: "disk.sh",
    body: Buffer.from("#!/bin/bash\necho clean\n", "utf8"),
  });
  const shPub = await store.publish({
    uploadId: shMeta.upload_id,
    packageKey: "disk-sh",
    overwrite: false,
    platform: "AL2023",
    packageVersion: "0.1.0",
  });
  assert.equal(shPub.platform, "AL2023");
  assert.ok(fs.existsSync(path.join(commandsDir, "AL2023", "disk-sh.zip")));

  const crossMeta = await store.createUpload({
    filename: "both.bat",
    body: Buffer.from("@echo cross\r\n", "utf8"),
  });
  const crossPub = await store.publish({
    uploadId: crossMeta.upload_id,
    packageKey: "cross-probe",
    overwrite: false,
    platform: "cross",
  });
  assert.equal(crossPub.catalog_scope, "cross_platform");
  assert.ok(fs.existsSync(path.join(commandsDir, "cross-probe.zip")));
  assert.ok(crossPub.artifact_path_suffix_template.includes("/command-bundles/cross-probe.zip"));

  const built = buildCommandsManifest({
    packageKey: "x",
    entries: [{ entry_relative_path: "run.sh" }],
    disruptive: true,
  });
  assert.equal(built.commands[0].command_ref, "x/run");

  console.log("scriptUploads.test.js: all assertions passed");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
