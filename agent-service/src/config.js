const path = require("node:path");
const loadDotenv = require("@tgitech/config/dotenv");
const { loadConfig, t } = require("@tgitech/config");

const dotenvInfo = loadDotenv({
  paths: [process.env.ENV_FILE, path.join(process.cwd(), ".env")],
});

module.exports = loadConfig(process.env, {
  AGENT_LOCAL_PORT: t.int().default(42873),
  AGENT_LOCAL_BIND: t.string().default("127.0.0.1"),
  LEASE_SECONDS_DEFAULT: t.int().default(120),
  NEXT_HEARTBEAT_SECONDS_DEFAULT: t.int().default(30),
  INVENTORY_CLEANUP_MS: t.int().default(10 * 1000),
  PROCESS_DISCOVERY_ENABLED: t.bool().default(false),
  PROCESS_DISCOVERY_CONFIG: t.string().optional(),
  PROCESS_DISCOVERY_POLL_MS: t.int().default(5000),
  PROCESS_DISCOVERY_DEBUG: t.string().default("off"),

  PM2_DISCOVERY_ENABLED: t.bool().default(true),
  PM2_DISCOVERY_POLL_MS: t.int().default(10_000),
  PM2_DISCOVERY_EXCLUDE: t.string().default("infra-agent-service"),
  PM2_DISCOVERY_DEBUG: t.bool().default(false),
  SERVICE_CONFIG_DIR: t.string().optional(),

  CONTROL_PLANE_BASE_URL: t.string().optional(),
  CONTROL_PLANE_AGENT_BOOTSTRAP_TOKEN: t.string().optional().secret(),
  CONTROL_PLANE_TIMEOUT_MS: t.int().default(3000),
  CONTROL_PLANE_PUSH_MS: t.int().default(5000),
  /**
   * Windows-only: minimum interval for leftover PowerShell/WMI probes (console SID,
   * NVIDIA PnP fallback) and cached Injecto host facts. Heartbeat itself stays at
   * CONTROL_PLANE_PUSH_MS and uses Node / tasklist / fs.statfs / nvidia-smi / reg.exe.
   * WMIC is not used: it is absent or CPU-expensive on Windows Server 2025.
   */
  WINDOWS_PROBE_MIN_INTERVAL_MS: t.int().default(5 * 60 * 1000),
  /**
   * Log every Windows child spawn (tasklist, fsutil, nvidia-smi, reg). PowerShell
   * spawns, timeouts, and powershell.exe counts are always logged as `[win32]`.
   */
  WINDOWS_PROBE_DEBUG: t.bool().default(false),
  PACKAGE_COMMAND_JOB_POLL_MS: t.int().default(15_000),
  /** Directory for package_command extract/work dirs (default: <install-root>/shared/jobs). */
  PACKAGE_COMMAND_JOB_WORK_DIR: t.string().optional(),
  /**
   * Retry budget for package/recipe downloads (manifest fetch, each s3_tree object, zip
   * artifacts). Arena/on-prem hosts sit behind whatever network the venue provides — unlike the
   * control-plane side, which always talks to a well-behaved AWS link — so a flaky connection
   * dropping mid-transfer needs to recover on its own instead of failing the whole install.
   */
  PACKAGE_DOWNLOAD_MAX_ATTEMPTS: t.int().default(5),
  PACKAGE_DOWNLOAD_RETRY_BASE_MS: t.int().default(500),
  /**
   * Default requeue window when an operator defers a job in agent-ui without picking a specific
   * length. Matches control-plane's own DEFAULT_DEFER_MINUTES (server.js) so the UI's default
   * matches what the server would have used anyway if this were somehow omitted end-to-end.
   */
  PACKAGE_DEFER_DEFAULT_MINUTES: t.int().default(10),
  /**
   * How often to check control-plane for an operator cancel request while a job is in flight.
   * Deliberately a *separate*, faster timer from PACKAGE_COMMAND_JOB_POLL_MS: the normal
   * assignment poll is a no-op for the whole duration of a running job (single-in-flight-job
   * design), so this one is not gated by that flag — it's how a stuck job (e.g. blocked on
   * interactive stdin nobody will ever answer) becomes killable instead of wedging the queue.
   */
  CANCEL_POLL_MS: t.int().default(2000),
  /** If set, agent-ui must send Authorization: Bearer <token> for /v1/ui/* (except optional static). */
  AGENT_UI_BEARER_TOKEN: t.string().optional().secret(),
  AGENT_ID: t.string().optional(),

  /** Host inventory tags (prefer AGENT_TAG_* over ENVIRONMENT / EC2). */
  AGENT_TAG_ENVIRONMENT: t.string().optional(),
  AGENT_TAG_PRODUCT: t.string().optional(),
  AGENT_TAG_ROLE: t.string().optional(),
  AGENT_TAG_NAME: t.string().optional(),
  AGENT_TAG_CLIENT: t.string().optional(),
  /** General Node/runtime environment; lower priority than AGENT_TAG_ENVIRONMENT for inventory. */
  ENVIRONMENT: t.string().optional(),

  LOG_UPLOAD_S3_BUCKET: t.string().optional(),
  LOG_UPLOAD_MODE: t.string().default("s3"),
  LOG_UPLOAD_S3_REGION: t.string().default("us-east-1"),
  LOG_UPLOAD_S3_PREFIX: t.string().default("infra-agent-logs"),
  LOG_UPLOAD_INTERVAL_MS: t.int().default(60_000),
  LOG_UPLOAD_MAX_BYTES: t.int().default(15 * 1024 * 1024),
  LOG_UPLOAD_VERBOSE: t.bool().default(false),
  /** Comma-separated file globs for agent PM2 console (out/err). Empty = platform defaults. */
  AGENT_CONSOLE_LOG_GLOBS: t.string().optional(),

  CONTROL_PLANE_LOGS_S3_BUCKET: t.string().optional(),
  AWS_REGION: t.string().default("us-east-1"),
}, {
  trimStrings: true,
  sources: dotenvInfo.sources,
  trace: true,
});
