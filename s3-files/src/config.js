const path = require("node:path");
const loadDotenv = require("@tgitech/config/dotenv");
const { loadConfig, t } = require("@tgitech/config");

const dotenvInfo = loadDotenv({
  paths: [
    process.env.ENV_FILE,
    path.join(process.cwd(), ".env"),
    path.join(__dirname, "..", "env.default"),
    path.join(__dirname, "..", "..", "control-plane", ".env"),
  ],
});

module.exports = loadConfig(
  process.env,
  {
    S3_FILES_BIND: t.string().default("127.0.0.1"),
    S3_FILES_PORT: t.int().default(8091),
    /** Optional extra root. Primary roots are the CONTROL_PLANE_* buckets below. */
    S3_FILES_BUCKET: t.string().optional(),
    S3_FILES_PREFIX: t.string().default(""),
    S3_FILES_REGION: t.string().optional(),
    S3_FILES_MAX_UPLOAD_BYTES: t.int().default(100 * 1024 * 1024),
    S3_FILES_LIST_MAX_KEYS: t.int().default(200),
    /**
     * Comma-separated auth-service roles that may upload/delete.
     * Anyone else with a valid session may list and download.
     */
    S3_FILES_ADMIN_ROLES: t.string().default("admin,infra-admin"),
    /** Local/dev bearer fallback when AUTH_SERVICE_BASE_URL is unset. Treated as admin. */
    S3_FILES_UI_TOKEN: t.string().optional().secret(),
    S3_FILES_AUTH_VERBOSE: t.bool().default(false),
    AWS_REGION: t.string().default("us-east-1"),
    COGNITO_COOKIE_SECURE: t.bool().default(false),
    AUTH_SERVICE_BASE_URL: t.string().optional(),
    AUTH_SERVICE_PRODUCT_ID: t.string().default("s3-files"),
    AUTH_SERVICE_ISSUER: t.string().optional(),
    AUTH_SERVICE_AUDIENCE: t.string().default("platform-services"),

    CONTROL_PLANE_COMMANDS_S3_BUCKET: t.string().optional(),
    CONTROL_PLANE_COMMANDS_S3_PREFIX: t.string().default("commands"),
    CONTROL_PLANE_COMMANDS_S3_REGION: t.string().optional(),
    CONTROL_PLANE_INSTALLATOR_DATA_S3_BUCKET: t.string().default("installator-data"),
    CONTROL_PLANE_INSTALLATOR_DATA_S3_PREFIX: t.string().default("versions"),
    CONTROL_PLANE_INSTALLATOR_DATA_S3_REGION: t.string().optional(),
    CONTROL_PLANE_MODELS_S3_BUCKET: t.string().default("tgi-prod-models"),
    CONTROL_PLANE_MODELS_S3_PREFIX: t.string().default("models"),
    CONTROL_PLANE_MODELS_S3_REGION: t.string().optional(),
    CONTROL_PLANE_LOGS_S3_BUCKET: t.string().optional(),
    CONTROL_PLANE_LOGS_S3_PREFIX: t.string().default("infra-agent-logs"),
    CONTROL_PLANE_LOGS_S3_REGION: t.string().optional(),
    /**
     * Versioned Windows infra-agent-installer zips.
     * Layout: s3://{bucket}/{prefix}/infra-agent-installer_<version>.zip
     */
    INFRA_AGENT_INSTALLER_S3_BUCKET: t.string().default("infra-agent-platform-packages"),
    INFRA_AGENT_INSTALLER_S3_PREFIX: t.string().default("infra-agent"),
    INFRA_AGENT_INSTALLER_S3_REGION: t.string().optional(),
  },
  {
    trimStrings: true,
    sources: dotenvInfo.sources,
    trace: true,
  },
);
