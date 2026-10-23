const path = require("node:path");
const loadDotenv = require("@tgitech/config/dotenv");
const { loadConfig, t } = require("@tgitech/config");

const dotenvInfo = loadDotenv({
  paths: [process.env.ENV_FILE, path.join(process.cwd(), ".env")],
});

module.exports = loadConfig(process.env, {
  CONTROL_PLANE_BIND: t.string().default("127.0.0.1"),
  CONTROL_PLANE_PORT: t.int().default(8090),
  /** When unset, /api/v1/debug/* is disabled (404). No default — an unset value must not mean "open". */
  CONTROL_PLANE_DEBUG_TOKEN: t.string().optional().secret(),
  CONTROL_PLANE_UI_TOKEN: t.string().optional().secret(),
  /**
   * Machine Bearer for Injecto control (stat) and lab API samples.
   * Accepted even when AUTH_SERVICE_BASE_URL is set. Unset → not accepted.
   * Never compare an empty configured secret to an empty request.
   */
  CONTROL_PLANE_INTEGRATION_TOKEN: t.string().optional().secret(),
  /**
   * Browser CORS allowlist. Comma-separated: full origins, `localhost` (any port),
   * `*.virtualott.com` (apex + subdomains), or `*`. Empty → no CORS headers.
   */
  CONTROL_PLANE_CORS_ORIGINS: t.string().default("localhost,*.virtualott.com"),
  CONTROL_PLANE_AGENT_BOOTSTRAP_TOKEN: t.string().secret(),
  /**
   * Base URL the agent uses to reach this plane, including a path prefix when a reverse
   * proxy sits in front (example `https://www.virtualott.com/infra`). When set, artifact
   * URLs in agent assignments are rewritten so `/api/v1/...` is requested under this base.
   * The portal may still create jobs with its own browser origin. Unset leaves those URLs unchanged.
   */
  CONTROL_PLANE_AGENT_API_BASE_URL: t.string().optional(),
  CONTROL_PLANE_CONTROL_TOKEN_TTL_SECONDS: t.int().default(900),
  CONTROL_PLANE_CONTROL_TOKEN_ROTATE_BEFORE_SECONDS: t.int().default(120),
  CONTROL_PLANE_SERVICE_DEAD_TIMEOUT_MS: t.int().default(90 * 1000),
  CONTROL_PLANE_SERVICE_CLEANUP_TIMEOUT_MS: t.int().default(10 * 60 * 1000),
  /** Host CPU % to open a metric episode (2 consecutive samples). */
  CONTROL_PLANE_METRIC_CPU_THRESHOLD: t.int().default(90),
  /** Host memory % to open a metric episode (2 consecutive samples). */
  CONTROL_PLANE_METRIC_MEM_THRESHOLD: t.int().default(95),
  CONTROL_PLANE_STATE_FILE: t.string().default(path.join(process.cwd(), "data", "control-plane-state.json")),
  CONTROL_PLANE_STATE_FLUSH_MS: t.int().default(5000),
  /**
   * Job history retention. The whole store is resident in memory and rewritten to the state file on
   * every flush, so terminal jobs have to age out or both grow without bound. Active jobs are never
   * evicted regardless of these limits. 0 disables the respective bound.
   */
  CONTROL_PLANE_JOB_RETENTION_MAX: t.int().default(500),
  CONTROL_PLANE_JOB_RETENTION_MS: t.int().default(7 * 24 * 60 * 60 * 1000),
  CONTROL_PLANE_JOB_PRUNE_INTERVAL_MS: t.int().default(60_000),
  /**
   * Per-job cap on retained console log characters. A job can stream far more than any consumer
   * reads: the portal and the run-history console record only ever render the last
   * 150 * 4000 = 600k chars, so retaining more costs memory nobody can see.
   */
  CONTROL_PLANE_JOB_LOG_MAX_CHARS: t.int().default(600_000),

  /** Default: repo-root `commands/` (control-plane/src → ../.. = infra-agent-platform root). */
  CONTROL_PLANE_COMMANDS_DIR: t.string().default(path.join(__dirname, "..", "..", "commands")),
  /** When set, package catalog and bundles are loaded from S3 instead of CONTROL_PLANE_COMMANDS_DIR. */
  CONTROL_PLANE_COMMANDS_S3_BUCKET: t.string().optional(),
  CONTROL_PLANE_COMMANDS_S3_PREFIX: t.string().default("commands"),
  CONTROL_PLANE_COMMANDS_S3_REGION: t.string().optional(),
  /** Agent installer zips. Same defaults as s3-files; Script Maker catalog download reads them here. */
  INFRA_AGENT_INSTALLER_S3_BUCKET: t.string().default("infra-agent-platform-packages"),
  INFRA_AGENT_INSTALLER_S3_PREFIX: t.string().default("infra-agent"),
  INFRA_AGENT_INSTALLER_S3_REGION: t.string().optional(),
  /** In-memory catalog index TTL (ms). Default 45s. */
  CONTROL_PLANE_COMMANDS_CACHE_MS: t.int().default(45_000),
  /**
   * Staging for Script Maker Custom User File uploads (before Publish into commands catalog).
   * S3 mode uses the commands bucket when set; otherwise local disk under CONTROL_PLANE_SCRIPT_UPLOADS_DIR.
   */
  CONTROL_PLANE_SCRIPT_UPLOADS_S3_PREFIX: t.string().default("tmp/script-uploads"),
  CONTROL_PLANE_SCRIPT_UPLOADS_DIR: t
    .string()
    .default(path.join(__dirname, "..", "..", "script-uploads-tmp")),
  CONTROL_PLANE_SCRIPT_UPLOADS_MAX_BYTES: t.int().default(20 * 1024 * 1024),

  /**
   * Live Installator version folders (Download/Install + Patch cascade).
   * Layout: s3://{bucket}/{prefix}/{versionFolder}/InjectoSetup.exe, *.exe patches, …
   */
  CONTROL_PLANE_INSTALLATOR_DATA_S3_BUCKET: t.string().default("installator-data"),
  CONTROL_PLANE_INSTALLATOR_DATA_S3_PREFIX: t.string().default("versions"),
  CONTROL_PLANE_INSTALLATOR_DATA_S3_REGION: t.string().optional(),
  /** In-memory versions list TTL (ms). Default 5m. */
  CONTROL_PLANE_INSTALLATOR_DATA_CACHE_MS: t.int().default(300_000),

  /**
   * Live model folders (Download model).
   * Layout: s3://{bucket}/{prefix}/{modelFolder}/…
   */
  CONTROL_PLANE_MODELS_S3_BUCKET: t.string().default("tgi-prod-models"),
  CONTROL_PLANE_MODELS_S3_PREFIX: t.string().default("models"),
  CONTROL_PLANE_MODELS_S3_REGION: t.string().optional(),
  CONTROL_PLANE_MODELS_CACHE_MS: t.int().default(300_000),

  CONTROL_PLANE_LOGS_S3_BUCKET: t.string().optional(),
  CONTROL_PLANE_LOGS_S3_REGION: t.string().default("us-east-1"),
  CONTROL_PLANE_LOGS_S3_PREFIX: t.string().default("infra-agent-logs"),
  CONTROL_PLANE_LOG_UPLOAD_MAX_PAYLOAD_BYTES: t.int().default(2 * 1024 * 1024),
  CONTROL_PLANE_LOG_UPLOAD_MAX_INFLIGHT: t.int().default(2),
  CONTROL_PLANE_SERVER_LOG_MAX_LINES: t.int().default(2000),
  AWS_REGION: t.string().default("us-east-1"),
  COGNITO_POOL_ID: t.string().optional(),
  COGNITO_CLIENT_ID: t.string().optional(),
  COGNITO_CLIENT_SECRET: t.string().optional().secret(),
  COGNITO_ADMIN_GROUP: t.string().default("control-plane"),
  COGNITO_COOKIE_SECURE: t.bool().default(false),
  CONTROL_PLANE_AUTH_VERBOSE: t.bool().default(false),
  /** Log /api/* and /auth/* requests with status and duration (ms). */
  CONTROL_PLANE_API_LOG: t.bool().default(true),
  /** Include agent heartbeat POSTs in API request logs (noisy when enabled). */
  CONTROL_PLANE_API_LOG_HEARTBEAT: t.bool().default(false),
  /**
   * Portal origin for auth-service (e.g. https://dev.tgi-portal.com).
   * @tgitech/auth-service-client calls {origin}/auth/login, {origin}/auth/me, etc.
   * A trailing /auth suffix is stripped automatically.
   */
  AUTH_SERVICE_BASE_URL: t.string().optional(),
  /** X-Product-Id header for auth-service /me and product RBAC (default: control-plane). */
  AUTH_SERVICE_PRODUCT_ID: t.string().default("control-plane"),
  /** Internal JWT issuer (default: {AUTH_SERVICE_BASE_URL}/auth). */
  AUTH_SERVICE_ISSUER: t.string().optional(),
  /** Internal JWT audience (auth-service default: platform-services). */
  AUTH_SERVICE_AUDIENCE: t.string().default("platform-services"),
  /**
   * Origin of the sibling s3-files process. Portal WC calls /api/v1/files* on this
   * control-plane; those routes are reverse-proxied here (same cookies as the portal).
   */
  S3_FILES_ORIGIN: t.string().default("http://127.0.0.1:8091"),
}, {
  trimStrings: true,
  sources: dotenvInfo.sources,
  trace: true,
});
