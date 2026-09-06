const path = require("node:path");

const root = __dirname;
const logsDir = path.join(root, "logs");

module.exports = {
  apps: [
    {
      name: "infra-s3-files",
      cwd: root,
      script: "src/server.js",
      autorestart: true,
      watch: false,
      time: true,
      out_file: path.join(logsDir, "out.log"),
      error_file: path.join(logsDir, "err.log"),
      merge_logs: true,
    },
  ],
};
