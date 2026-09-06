const fs = require("node:fs");
const path = require("node:path");

const src = path.resolve(__dirname, "..", "..", "s3-files", "public", "js", "s3-files-page.js");
const destDir = path.resolve(__dirname, "..", "public", "products", "s3-files");
const dest = path.join(destDir, "index.js");

if (!fs.existsSync(src)) {
  // eslint-disable-next-line no-console
  console.error(`s3-files WC not found: ${src}`);
  process.exit(1);
}

fs.mkdirSync(destDir, { recursive: true });
fs.copyFileSync(src, dest);
// eslint-disable-next-line no-console
console.log(`copied ${src} -> ${dest}`);
