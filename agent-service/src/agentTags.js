function trimStr(value) {
  if (value == null) return null;
  const s = String(value).trim();
  return s ? s : null;
}

/**
 * Raw tag-related values from agent-service .env (and process.env).
 * Priority is applied later by control-plane (and locally for agents that need it).
 */
function readConfigTags(env = process.env) {
  return {
    AGENT_TAG_ENVIRONMENT: trimStr(env.AGENT_TAG_ENVIRONMENT),
    AGENT_TAG_PRODUCT: trimStr(env.AGENT_TAG_PRODUCT),
    AGENT_TAG_ROLE: trimStr(env.AGENT_TAG_ROLE),
    AGENT_TAG_NAME: trimStr(env.AGENT_TAG_NAME),
    AGENT_TAG_CLIENT: trimStr(env.AGENT_TAG_CLIENT),
    ENVIRONMENT: trimStr(env.ENVIRONMENT),
  };
}

/**
 * Resolve environment label with platform priority:
 * AGENT_TAG_ENVIRONMENT > ec2Tags.environment > ENVIRONMENT
 */
function resolveEnvironmentLabel({ agentTagEnvironment, ec2Environment, nodeEnvironment } = {}) {
  return (
    trimStr(agentTagEnvironment) ||
    trimStr(ec2Environment) ||
    trimStr(nodeEnvironment) ||
    null
  );
}

function agentTagHostOverrides(configTags) {
  const cfg = configTags && typeof configTags === "object" ? configTags : {};
  const out = {};
  if (cfg.AGENT_TAG_PRODUCT) out.product = cfg.AGENT_TAG_PRODUCT;
  if (cfg.AGENT_TAG_ROLE) out.role = cfg.AGENT_TAG_ROLE;
  if (cfg.AGENT_TAG_NAME) out.name = cfg.AGENT_TAG_NAME;
  if (cfg.AGENT_TAG_CLIENT) out.client = cfg.AGENT_TAG_CLIENT;
  return out;
}

module.exports = {
  trimStr,
  readConfigTags,
  resolveEnvironmentLabel,
  agentTagHostOverrides,
};
