module.exports = {
  apps: [
    {
      name: "infra-control-plane",
      cwd: "/opt/control-plane/current/control-plane",
      script: "src/server.js",
      autorestart: true,
      watch: false,
      time: true,
      out_file: "/opt/control-plane/shared/logs/out.log",
      error_file: "/opt/control-plane/shared/logs/err.log",
      merge_logs: true,
    },
  ],
};
