module.exports = {
  apps: [
    {
      name: "infra-agent-service",
      cwd: "C:/infra-agent/current/agent-service",
      script: "src/server.js",
      autorestart: true,
      watch: false,
      time: true,
      out_file: "C:/infra-agent/shared/logs/out.log",
      error_file: "C:/infra-agent/shared/logs/err.log",
      merge_logs: true,
    },
  ],
};
