const path = require("node:path");
const loadDotenv = require("@tgitech/config/dotenv");
const { loadConfig, t } = require("@tgitech/config");

const dotenvInfo = loadDotenv({
  paths: [process.env.ENV_FILE, path.join(process.cwd(), ".env")],
});

module.exports = loadConfig(process.env, {
  CONTROL_PLANE_BIND: t.string().default("127.0.0.1"),
  CONTROL_PLANE_PORT: t.int().default(8090),
  CONTROL_PLANE_DEBUG_TOKEN: t.string().default("debug-token").secret(),
  CONTROL_PLANE_UI_TOKEN: t.string().optional().secret(),
  CONTROL_PLANE_AGENT_BOOTSTRAP_TOKEN: t.string().secret(),
  CONTROL_PLANE_CONTROL_TOKEN_TTL_SECONDS: t.int().default(900),
  CONTROL_PLANE_CONTROL_TOKEN_ROTATE_BEFORE_SECONDS: t.int().default(120),
  CONTROL_PLANE_SERVICE_DEAD_TIMEOUT_MS: t.int().default(90 * 1000),
  CONTROL_PLANE_SERVICE_CLEANUP_TIMEOUT_MS: t.int().default(10 * 60 * 1000),
  CONTROL_PLANE_STATE_FILE: t.string().default(path.join(process.cwd(), "data", "control-plane-state.json")),
  CONTROL_PLANE_STATE_FLUSH_MS: t.int().default(5000),

  /** Default: repo-root `commands/` (control-plane/src → ../.. = infra-agent-platform root). */
  CONTROL_PLANE_COMMANDS_DIR: t.string().default(path.join(__dirname, "..", "..", "commands")),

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
}, {
  trimStrings: true,
  sources: dotenvInfo.sources,
  trace: true,
});
