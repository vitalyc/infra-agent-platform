module.exports = {
  apps: [
    {
      name: "infra-s3-files",
      cwd: "/opt/s3-files/current/s3-files",
      script: "src/server.js",
      autorestart: true,
      watch: false,
      time: true,
      out_file: "/opt/s3-files/shared/logs/out.log",
      error_file: "/opt/s3-files/shared/logs/err.log",
      merge_logs: true,
      env: {
        ENV_FILE: "/opt/s3-files/shared/.env",
      },
    },
  ],
};
