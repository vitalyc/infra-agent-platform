module.exports = {
  apps: [
    {
      name: "augmentor-jobber",
      cwd: "C:/jobber/current",
      script: "server.js",
      autorestart: true,
      watch: false,
      time: true,
      kill_timeout: 8000,
      out_file: "C:/jobber/shared/logs/out.log",
      error_file: "C:/jobber/shared/logs/err.log",
      merge_logs: true,
    },
  ],
};
