/** Query string for portal Logs page (router-relative path is `/logs?…`). */
function hostLogsQuery(agentId: string) {
  return new URLSearchParams({ scope: "host", agent_id: agentId, type: "host_events" }).toString();
}

function serviceLogsQuery(agentId: string, serviceType: string, instanceKey: string, file?: string) {
  const q = new URLSearchParams({
    agent_id: agentId,
    service_type: serviceType,
    instance_key: instanceKey,
  });
  if (file) q.set("file", file);
  return q.toString();
}

/** Use with react-router `<Link to={…}>` (basename is `/portal`). */
export function buildPortalHostLogsUrl(agentId: string) {
  return `/logs?${hostLogsQuery(agentId)}`;
}

export function buildPortalLogsUrl(
  agentId: string,
  serviceType: string,
  instanceKey: string,
  file?: string,
) {
  return `/logs?${serviceLogsQuery(agentId, serviceType, instanceKey, file)}`;
}

/** Use with `<a href>` or `window.location` (full path from site root). */
export function buildPortalHostLogsHref(agentId: string) {
  return `/portal/logs?${hostLogsQuery(agentId)}`;
}

export function buildPortalLogsHref(
  agentId: string,
  serviceType: string,
  instanceKey: string,
  file?: string,
) {
  return `/portal/logs?${serviceLogsQuery(agentId, serviceType, instanceKey, file)}`;
}
