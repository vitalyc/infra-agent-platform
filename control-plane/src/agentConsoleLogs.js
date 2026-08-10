/** Reserved identity for agent-service PM2 console logs (not an inventory row). */
const AGENT_CONSOLE_SERVICE_TYPE = "infra-agent-service";
const AGENT_CONSOLE_INSTANCE_KEY = "_console_";

function isAgentConsoleLogIdentity(serviceType, instanceKey) {
  return (
    String(serviceType || "").trim() === AGENT_CONSOLE_SERVICE_TYPE &&
    String(instanceKey || "").trim() === AGENT_CONSOLE_INSTANCE_KEY
  );
}

/**
 * Resolve service_type / instance_key for log list/content APIs.
 * Reserved Agent console identity is allowed without an inventory service row.
 * @returns {{ canonType: string, canonKey: string } | null}
 */
function resolveLogViewIdentity(store, agentId, serviceType, instanceKey) {
  const svc = store.getServiceInstance(agentId, serviceType, instanceKey);
  if (svc) {
    return {
      canonType: svc.service_type || serviceType,
      canonKey: svc.instance_key != null ? svc.instance_key : instanceKey,
    };
  }
  if (store.agents.has(agentId) && isAgentConsoleLogIdentity(serviceType, instanceKey)) {
    return {
      canonType: AGENT_CONSOLE_SERVICE_TYPE,
      canonKey: AGENT_CONSOLE_INSTANCE_KEY,
    };
  }
  return null;
}

module.exports = {
  AGENT_CONSOLE_SERVICE_TYPE,
  AGENT_CONSOLE_INSTANCE_KEY,
  isAgentConsoleLogIdentity,
  resolveLogViewIdentity,
};
