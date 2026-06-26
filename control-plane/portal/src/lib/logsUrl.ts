export function buildPortalHostLogsUrl(agentId: string) {
  return `/portal/logs?${new URLSearchParams({ agent_id: agentId })}`;
}

export function buildPortalLogsUrl(
  agentId: string,
  serviceType: string,
  instanceKey: string,
  file?: string,
) {
  const q = new URLSearchParams({
    agent_id: agentId,
    service_type: serviceType,
    instance_key: instanceKey,
  });
  if (file) q.set("file", file);
  return `/portal/logs?${q}`;
}
