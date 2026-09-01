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
      // Last-resort guard, not a tuning knob: the store is fully resident and the service serves
      // uploads, so a runaway should be recycled rather than left to be OOM-killed by the kernel.
      max_memory_restart: "600M",
      // Caps V8's old space well above the ~50M steady-state heap, which also makes it collect
      // instead of letting the heap drift upward whenever the machine has spare RAM.
      node_args: "--max-old-space-size=384",
      env: {
        ENV_FILE: "/opt/control-plane/shared/.env",
        // The flush path and upload handling allocate and free large buffers continuously. Left at
        // its default, glibc gives each thread its own arena and returns very little of that to the
        // OS, which shows up as RSS far above heap usage.
        MALLOC_ARENA_MAX: "2",
      },
    },
  ],
};
