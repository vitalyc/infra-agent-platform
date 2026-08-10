/** Reserved identity for agent-service PM2 console logs in the log store / portal. */
export const AGENT_CONSOLE_SERVICE_TYPE = "infra-agent-service";
export const AGENT_CONSOLE_INSTANCE_KEY = "_console_";

export const AGENT_CONSOLE_HOST_LOG_ID = "agent_console" as const;

export function agentConsoleLogsUrl(agentId: string) {
  const q = new URLSearchParams({
    agent_id: agentId,
    scope: "host",
    type: AGENT_CONSOLE_HOST_LOG_ID,
  });
  return `/logs?${q.toString()}`;
}
