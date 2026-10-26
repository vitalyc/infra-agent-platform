export type PortalUser = {
  id: string;
  display_name: string;
  email?: string | null;
  groups?: string[];
};

export type PortalScope = {
  environments: string[];
  products: string[];
};

export type AuthSession = {
  ok: boolean;
  plane_version?: string | null;
  user: PortalUser;
  scope: PortalScope;
};

export type HostType = "injecto" | "general";

export type HostListItem = {
  agent_id: string;
  display_hostname: string | null;
  /** EC2 instance id from host_facts.network.ec2 when available (e.g. i-0518…). */
  ec2_instance_id?: string | null;
  /** Canonical MACs from heartbeat (`aa:bb:…`). Empty until the host agent reports them. */
  macs?: string[];
  /** RFC1918 IPv4 derived from host NICs / EC2 private IP. */
  internal_ip?: string | null;
  /** Public IPv4 from EC2 IMDS, a public NIC, or the heartbeat source address. */
  public_ip?: string | null;
  agent_status: string;
  os_family: string | null;
  commands_platform: string | null;
  tags?: Record<string, unknown>;
  products?: string[];
  environments?: string[];
  /** Derived workload class from injecto facts (not a product). */
  host_type?: HostType;
  metrics: {
    cpu_percent: number | null;
    cpu_peak_percent?: number | null;
    cpu_peak_at?: string | null;
    cpu_peak_top?: MetricTopService[];
    memory?: { used_bytes?: number; total_bytes?: number } | null;
    memory_peak_percent?: number | null;
    memory_peak_at?: string | null;
    memory_peak_top?: MetricTopService[];
    disk?: { mount?: string; used_bytes?: number; total_bytes?: number }[];
    collected_at?: string | null;
  } | null;
  gpu: { count: number; labels: string[] } | null;
  injecto?: {
    present: boolean;
    injecto_version: string | null;
    medialook_version: string | null;
    medialook_plugin: string | null;
    bluefish_mode: string | null;
    bluefish_version: string | null;
    nvidia_gpu_count: number;
    collected_at: string | null;
  } | null;
  service_counts: { live: number; missing: number; dead: number };
  alert_counts?: { open: number; last_24h: number };
  last_seen_at: string | null;
  agent_version: string | null;
  /** Set while a sleep window is scheduled or active. Inventory is stale during `sleeping`. */
  sleep?: HostSleep | null;
};

export type HostSleep = {
  window_id: string;
  batch_id: string | null;
  status: "scheduled" | "sleeping" | string;
  starts_at: string;
  until: string;
  timezone?: string | null;
  deferred_reason?: "in_flight_job" | null;
};

export type SleepWindow = HostSleep & {
  agent_id: string;
  last_sleep_check_at?: string | null;
  entered_at?: string | null;
  created_at?: string;
  updated_at?: string;
};

export type HostDetail = HostListItem & {
  host_facts?: Record<string, unknown>;
  host_status?: Record<string, unknown>;
  log_upload_status?: Record<string, unknown> | null;
};

export type MetricTopService = {
  service_type: string;
  instance_key: string;
  pid?: number | null;
  cpu_percent?: number | null;
  memory_mb?: number | null;
  counters?: Record<string, unknown> | null;
};

export type MetricAlertThresholds = {
  cpu_percent: number;
  memory_percent: number;
};

export type MetricAlertEvent = {
  id: string;
  kind: "cpu" | "memory" | string;
  max_value: number;
  started_at: string;
  ended_at: string | null;
  top_services: MetricTopService[];
  service_counts?: { live: number; fail: number; missing: number };
  agent_id: string;
  display_hostname: string | null;
  environments?: string[];
  products?: string[];
  tags?: Record<string, unknown>;
};

export type ServiceLink = {
  label?: string;
  url: string;
};

export type ServiceListItem = {
  host: string;
  display_hostname: string | null;
  host_tags: Record<string, unknown>;
  service: string;
  instance_key: string;
  version: string | null;
  pid: number | null;
  tags: Record<string, unknown>;
  group: Record<string, unknown>;
  links: ServiceLink[];
  environment: string | null;
  install_root: string | null;
  config_roots: string[];
  config_files: string[];
  log_targets: unknown[];
  safe_config: Record<string, unknown>;
  cognito_pools?: unknown[] | null;
  cognito_pools_error?: string | null;
  discovery?: {
    source?: string | null;
    method?: string | null;
    by?: string | null;
    pm2_name?: string | null;
    pm_id?: number | null;
    executable?: string | null;
    cwd?: string | null;
    discovered_process_name?: string | null;
    observed_at?: string | null;
    agent_id?: string | null;
  } | null;
  shared_pid?: boolean;
  status: string;
  heartbeat: string | null;
  missing_since_at: string | null;
  last_started_at: string | null;
  process_metrics: {
    cpu_percent?: number | null;
    memory_bytes?: number | null;
    uptime_seconds?: number | null;
  } | null;
  health: Record<string, unknown> | null;
  counters: Record<string, unknown> | null;
};

export type HostsView = {
  id: string;
  title: string;
  ownerUserId: string;
  pageType: "hosts";
  filters: Record<string, unknown>;
  columns: string[];
  sorting?: { id: string; desc: boolean }[];
  expandedRow?: { defaultTab?: "services" | "jobs" };
  readOnly?: boolean;
};

export type ServicesView = {
  id: string;
  title: string;
  ownerUserId: string;
  pageType: "services";
  filters: Record<string, unknown>;
  columns: string[];
  sorting?: { id: string; desc: boolean }[];
  readOnly?: boolean;
};

export type ProductRegistryEntry = {
  id: string;
  label: string;
  route: string;
  element: string;
  bundle: string;
  devBundle?: string;
};

export type PackageListItem = {
  package_key: string;
  kind: string;
  platform?: string | null;
  catalog_scope?: string | null;
  package_version?: string | null;
  install_entries?: string[];
  display_name?: string | null;
  description?: string | null;
  tags?: string[];
  filename?: string | null;
};

export type PackagesResponse = {
  commands_root?: string;
  commands_dir?: string;
  platform?: string | null;
  platforms?: string[];
  agent_id?: string | null;
  audience?: string | null;
  tag?: string | null;
  packages: PackageListItem[];
  server_time?: string;
};

export type PackageCommand = {
  command_ref: string;
  entry_relative_path: string;
  display_name?: string;
  approval_title?: string | null;
  approval_description?: string | null;
  disruptive?: boolean;
};

export type PackageCommandsResponse = {
  package_key: string;
  platform?: string | null;
  catalog_scope?: string | null;
  kind?: string;
  package_version?: string | null;
  display_name?: string | null;
  description?: string | null;
  tags?: string[];
  commands: PackageCommand[];
};

export type PackageArtifactMeta = {
  package_key: string;
  platform?: string | null;
  catalog_scope?: string | null;
  kind?: string;
  package_version?: string | null;
  sha256?: string;
  size_bytes?: number | null;
  artifact_path_suffix_template?: string;
};

/**
 * Live transfer/execution progress. Overwritten in place by the agent every few seconds,
 * so it is a current snapshot rather than a timeline.
 */
export type JobProgress = {
  at?: string | null;
  phase?: string | null;
  done?: boolean;
  step_id?: string | null;
  step_index?: number | null;
  steps_total?: number | null;
  files_done?: number | null;
  files_total?: number | null;
  bytes_done?: number | null;
  bytes_total?: number | null;
  percent?: number | null;
  current_file?: string | null;
  current_file_bytes?: number | null;
  current_file_total?: number | null;
  rate_bytes_per_sec?: number | null;
  eta_seconds?: number | null;
  /** OS process id of the spawned entry, once running — lets an operator find it in Task Manager. */
  pid?: number | null;
};

export type JobApprovalWait = {
  started_at: string;
  deadline_at: string;
  timeout_seconds: number;
  auto_accept: boolean;
  remaining_seconds: number;
  elapsed: boolean;
};

export type JobSnapshot = {
  job_id: string;
  type?: string;
  status: string;
  progress?: JobProgress | null;
  /**
   * Set the moment an operator clicks Cancel (POST .../cancel), whether or not the job has
   * actually stopped yet. A still-`queued` job jumps straight to `status: "cancelled"`; anything
   * already in flight keeps its current `status` until the agent confirms — use this field to
   * render "cancelling…" in that gap.
   */
  cancel_requested_at?: string | null;
  cancelled?: boolean;
  reason?: string | null;
  /**
   * Set while a deferred job is waiting to be re-offered to its agent — status is "queued" in
   * the meantime, not a distinct "deferred" status (see control-plane's Store.deferJob). Null
   * once elapsed or cleared via runJobNow.
   */
  retry_after?: string | null;
  /** How many times this job has been deferred; not capped, since repeated defers are expected. */
  defer_count?: number;
  command_ref?: string | null;
  package_key?: string | null;
  package_version?: string | null;
  target_agent_ids?: string[];
  batch_id?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  last_log_at?: string | null;
  stale?: boolean;
  stale_reason?: string | null;
  log_text?: string;
  log_event_count?: number;
  timeout_seconds?: number | null;
  disruptive?: boolean;
  /** Present while status is awaiting_user — used for the portal auto-accept countdown. */
  approval_wait?: JobApprovalWait | null;
  policy?: {
    require_user_approval?: boolean;
    user_approval_timeout_seconds?: number;
    user_approval_auto_accept_on_timeout?: boolean;
  };
  state_events?: Array<{ at?: string; state?: string; detail?: { reason?: string } }>;
  entry?: { relative_path?: string; kind?: string };
  package?: { package_key?: string; package_version?: string };
};

let refreshInFlight: Promise<boolean> | null = null;

async function tryRefreshSession(): Promise<boolean> {
  if (!refreshInFlight) {
    refreshInFlight = fetch("/auth/refresh", { method: "POST", credentials: "include" })
      .then((r) => r.ok)
      .catch(() => false)
      .finally(() => {
        refreshInFlight = null;
      });
  }
  return refreshInFlight;
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  let resp = await fetch(path, { credentials: "include", ...init });
  if (resp.status === 401) {
    const refreshed = await tryRefreshSession();
    if (refreshed) {
      resp = await fetch(path, { credentials: "include", ...init });
    }
  }
  if (resp.status === 401) {
    window.location.href = "/login";
    throw new Error("unauthorized");
  }
  if (!resp.ok) {
    const body = await resp.json().catch(() => ({}));
    throw new Error(body.error || `http_${resp.status}`);
  }
  return resp.json() as Promise<T>;
}

export function fetchAuthMe() {
  return apiFetch<AuthSession>("/auth/me");
}

export function fetchHosts() {
  return apiFetch<{ hosts: HostListItem[] }>("/api/v1/hosts");
}

export function fetchSleepWindows() {
  return apiFetch<{ windows: SleepWindow[]; server_time: string }>("/api/v1/sleep-windows");
}

export function createSleepWindows(body: {
  agent_ids: string[];
  starts_at: string;
  until: string;
  timezone?: string | null;
}) {
  return apiFetch<{ batch_id: string; windows: SleepWindow[] }>("/api/v1/sleep-windows", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function wakeSleepWindows(body: { window_ids?: string[]; batch_id?: string }) {
  return apiFetch<{ windows: SleepWindow[] }>("/api/v1/sleep-windows/wake", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function extendSleepWindows(body: { window_ids?: string[]; batch_id?: string; until: string }) {
  return apiFetch<{ windows: SleepWindow[] }>("/api/v1/sleep-windows/extend", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export type SleepSchedule = {
  schedule_id: string;
  name: string;
  days: number[];
  sleep_at: string;
  wake_at: string;
  enabled: boolean;
  agent_ids: string[];
  machine_count: number;
  created_at?: string;
  updated_at?: string;
};

export type SleepBoardHost = HostListItem & {
  schedule_id: string | null;
  schedule_name: string | null;
  next_event: { kind: "sleep" | "wake"; at: string } | null;
};

export type SleepBoard = {
  stats: {
    awake: number;
    sleeping: number;
    offline: number;
    active_schedules: number;
    unscheduled: number;
  };
  schedules: SleepSchedule[];
  hosts: SleepBoardHost[];
  server_time: string;
};

export function fetchSleepBoard() {
  return apiFetch<SleepBoard>("/api/v1/sleep-board");
}

export function createSleepSchedule(body: {
  name: string;
  days: number[];
  sleep_at: string;
  wake_at: string;
  agent_ids?: string[];
}) {
  return apiFetch<SleepSchedule>("/api/v1/sleep-schedules", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function updateSleepSchedule(
  scheduleId: string,
  body: Partial<Pick<SleepSchedule, "name" | "days" | "sleep_at" | "wake_at" | "enabled">>,
) {
  return apiFetch<SleepSchedule>(`/api/v1/sleep-schedules/${encodeURIComponent(scheduleId)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function deleteSleepSchedule(scheduleId: string) {
  return apiFetch<{ schedule_id: string; deleted: boolean }>(
    `/api/v1/sleep-schedules/${encodeURIComponent(scheduleId)}/delete`,
    { method: "POST" },
  );
}

export function setSleepScheduleAgents(scheduleId: string, body: { op: "add" | "remove"; agent_ids: string[] }) {
  return apiFetch<SleepSchedule>(`/api/v1/sleep-schedules/${encodeURIComponent(scheduleId)}/agents`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function createSleepNow(body: { agent_ids: string[]; preset: "30m" | "1h" | "4h" | "tomorrow" }) {
  return apiFetch<{ batch_id: string; windows: SleepWindow[] }>("/api/v1/sleep-now", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function wakeAgents(agentIds: string[]) {
  return apiFetch<{ agent_ids: string[]; woken_at: string }>("/api/v1/sleep-wake", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ agent_ids: agentIds }),
  });
}

export function fetchHostDetail(agentId: string) {
  return apiFetch<{ host: HostDetail }>(`/api/v1/hosts/${encodeURIComponent(agentId)}`).then((body) => body.host);
}

export function fetchAlerts(params?: {
  kind?: string;
  environment?: string;
  product?: string;
  agent_id?: string;
  host?: string;
  since?: string;
}) {
  const q = new URLSearchParams();
  if (params?.kind) q.set("kind", params.kind);
  if (params?.environment) q.set("environment", params.environment);
  if (params?.product) q.set("product", params.product);
  if (params?.agent_id) q.set("agent_id", params.agent_id);
  if (params?.host) q.set("host", params.host);
  if (params?.since) q.set("since", params.since);
  const qs = q.toString();
  return apiFetch<{
    alerts: MetricAlertEvent[];
    thresholds?: MetricAlertThresholds;
    server_time?: string;
  }>(`/api/v1/alerts${qs ? `?${qs}` : ""}`);
}

export function fetchHostServices(agentId: string) {
  return apiFetch<{ services: ServiceListItem[] }>(`/api/v1/hosts/${encodeURIComponent(agentId)}/services`);
}

export function fetchHostJobs(agentId: string, limit = 50) {
  return apiFetch<{ jobs: JobSnapshot[] }>(
    `/api/v1/ui/agents/${encodeURIComponent(agentId)}/jobs?limit=${limit}`,
  );
}

export function fetchHostsViews() {
  return apiFetch<{ views: HostsView[] }>("/api/v1/ui/views?type=hosts");
}

export function fetchServicesViews() {
  return apiFetch<{ views: ServicesView[] }>("/api/v1/ui/views?type=services");
}

export function fetchServices() {
  return apiFetch<{ services: ServiceListItem[] }>("/api/v1/services/list");
}

export function fetchProducts() {
  return apiFetch<{ products: ProductRegistryEntry[] }>("/api/v1/portal/products");
}

export function fetchJobs(limit = 100) {
  return apiFetch<{ jobs: JobSnapshot[] }>(`/api/v1/ui/jobs?limit=${limit}`);
}

export function fetchJob(jobId: string) {
  return apiFetch<{ job: JobSnapshot }>(`/api/v1/ui/jobs/${encodeURIComponent(jobId)}`);
}

export type CancelJobResponse = {
  ok: boolean;
  status: string;
  pending_agent_confirmation: boolean;
  already_requested?: boolean;
};

export function cancelJob(jobId: string) {
  return apiFetch<CancelJobResponse>(`/api/v1/jobs/${encodeURIComponent(jobId)}/cancel`, {
    method: "POST",
  });
}

export type RunJobNowResponse = {
  ok: boolean;
  status: string;
  already_due: boolean;
};

/** Clears retry_after immediately so a deferred job is re-offered on the next assignment poll. */
export function runJobNow(jobId: string) {
  return apiFetch<RunJobNowResponse>(`/api/v1/jobs/${encodeURIComponent(jobId)}/run-now`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
}

export function fetchPackages(agentId?: string) {
  const q = agentId ? `?agent_id=${encodeURIComponent(agentId)}` : "";
  return apiFetch<PackagesResponse>(`/api/v1/packages${q}`);
}

function packageMetaQuery(platform: string | null | undefined, agentId?: string) {
  const params = new URLSearchParams();
  if (platform) params.set("platform", platform);
  if (agentId) params.set("agent_id", agentId);
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

export function fetchPackageCommands(packageKey: string, platform?: string | null, agentId?: string) {
  return apiFetch<PackageCommandsResponse>(
    `/api/v1/packages/${encodeURIComponent(packageKey)}/commands${packageMetaQuery(platform, agentId)}`,
  );
}

export function fetchPackageArtifactMeta(packageKey: string, platform?: string | null, agentId?: string) {
  return apiFetch<PackageArtifactMeta>(
    `/api/v1/packages/${encodeURIComponent(packageKey)}/artifact-meta${packageMetaQuery(platform, agentId)}`,
  );
}

export type InstallatorVersionsResponse = {
  versions: string[];
  source?: string;
  server_time?: string;
};

export type InstallatorVersionFilesResponse = {
  version: string;
  files: string[];
  source?: string;
  server_time?: string;
};

export type InstallatorModelsResponse = {
  models: string[];
  source?: string;
  server_time?: string;
};

export function fetchInstallatorVersions() {
  return apiFetch<InstallatorVersionsResponse>("/api/v1/installator/versions");
}

export function fetchInstallatorVersionFiles(version: string) {
  return apiFetch<InstallatorVersionFilesResponse>(
    `/api/v1/installator/versions/${encodeURIComponent(version)}/files`,
  );
}

export function fetchInstallatorModels() {
  return apiFetch<InstallatorModelsResponse>("/api/v1/installator/models");
}

export type S3FilesRoot = {
  id: string;
  label: string;
  s3_uri?: string;
};

export type S3FilePrefix = {
  name: string;
  prefix: string;
};

export type S3FileEntry = {
  key: string;
  name: string;
  size?: number;
};

export type S3FilesListing = {
  root: string;
  prefix: string;
  prefixes: S3FilePrefix[];
  objects: S3FileEntry[];
  truncated?: boolean;
  continuation_token?: string | null;
};

export function fetchS3FileRoots() {
  return apiFetch<{ roots: S3FilesRoot[]; default_root?: string }>("/api/v1/files/roots");
}

export function fetchS3Files(root: string, prefix: string, continuationToken?: string | null) {
  const q = new URLSearchParams();
  q.set("root", root);
  if (prefix) q.set("prefix", prefix);
  if (continuationToken) q.set("continuation_token", continuationToken);
  return apiFetch<S3FilesListing>(`/api/v1/files?${q.toString()}`);
}

export type CreateJobResponse = {
  job_id: string;
  job_ids?: string[];
  batch_id?: string | null;
  per_target?: Array<{ agent_id: string; job_id?: string; status: string }>;
};

export function createPackageJob(body: Record<string, unknown>) {
  return apiFetch<CreateJobResponse>("/api/v1/jobs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function createInjectoRecipeJob(body: Record<string, unknown>) {
  return createPackageJob({ ...body, type: "injecto_recipe" });
}

export type ScriptUploadEntry = {
  entry_relative_path: string;
  display_name?: string;
};

export type ScriptUploadMeta = {
  upload_id: string;
  filename: string;
  original_filename?: string;
  size_bytes: number;
  sha256: string;
  created_at: string;
  entries: ScriptUploadEntry[];
  published_package_key?: string | null;
};

export type ScriptUploadsListResponse = {
  mode: string;
  root: string;
  uploads: ScriptUploadMeta[];
  server_time?: string;
};

export type ScriptUploadPublishResponse = {
  package_key: string;
  platform: string;
  catalog_scope?: string;
  package_version?: string;
  sha256: string;
  size_bytes: number;
  entries: ScriptUploadEntry[];
  disruptive?: boolean;
  artifact_path_suffix_template?: string;
  server_time?: string;
};

export function fetchScriptUploads() {
  return apiFetch<ScriptUploadsListResponse>("/api/v1/script-uploads");
}

export function fetchScriptUpload(uploadId: string) {
  return apiFetch<ScriptUploadMeta>(`/api/v1/script-uploads/${encodeURIComponent(uploadId)}`);
}

export function uploadScriptFile(file: File) {
  const q = new URLSearchParams({ filename: file.name });
  return apiFetch<ScriptUploadMeta>(`/api/v1/script-uploads?${q}`, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: file,
  });
}

export function publishScriptUpload(
  uploadId: string,
  body: {
    package_key?: string;
    overwrite?: boolean;
    /** win | AL2023 | cross (root catalog). */
    platform?: string;
    package_version?: string;
    disruptive?: boolean;
  },
) {
  return apiFetch<ScriptUploadPublishResponse>(`/api/v1/script-uploads/${encodeURIComponent(uploadId)}/publish`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function createPm2ServiceActionJob(opts: {
  agentId: string;
  serviceType: string;
  instanceKey: string;
  action: "restart" | "stop";
}) {
  return createPackageJob({
    type: "pm2_service_action",
    action: opts.action,
    targets: { agent_ids: [opts.agentId] },
    scope: {
      service_type: opts.serviceType,
      instance_key: opts.instanceKey,
    },
  });
}

export function saveHostsView(payload: Partial<HostsView>) {
  return apiFetch<{ view: HostsView }>("/api/v1/ui/views", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...payload, pageType: "hosts" }),
  });
}

export function saveServicesView(payload: Partial<ServicesView>) {
  return apiFetch<{ view: ServicesView }>("/api/v1/ui/views", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...payload, pageType: "services" }),
  });
}

export function updateHostsView(viewId: string, payload: Partial<HostsView>) {
  return apiFetch<{ view: HostsView }>(`/api/v1/ui/views/${encodeURIComponent(viewId)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...payload, pageType: "hosts" }),
  });
}

export function updateServicesView(viewId: string, payload: Partial<ServicesView>) {
  return apiFetch<{ view: ServicesView }>(`/api/v1/ui/views/${encodeURIComponent(viewId)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...payload, pageType: "services" }),
  });
}

export function deleteHostsView(viewId: string) {
  return apiFetch<{ id: string; deleted: boolean }>(
    `/api/v1/ui/views/${encodeURIComponent(viewId)}?type=hosts`,
    { method: "DELETE" },
  );
}

export function deleteServicesView(viewId: string) {
  return apiFetch<{ id: string; deleted: boolean }>(
    `/api/v1/ui/views/${encodeURIComponent(viewId)}?type=services`,
    { method: "DELETE" },
  );
}

export function updateServiceConfig(
  agentId: string,
  payload: {
    service_type: string;
    instance_key: string;
    environment?: string;
    product?: string;
    client?: string;
    log_targets?: { kind: string; value: string }[];
    links?: ServiceLink[];
  },
) {
  return apiFetch<{ job_id: string }>(`/api/v1/agents/${encodeURIComponent(agentId)}/services/config`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export function updateServiceMetadata(
  agentId: string,
  payload: {
    service_type: string;
    instance_key: string;
    group: { product?: string; client?: string };
    links: ServiceLink[];
  },
) {
  return apiFetch<unknown>(`/api/v1/agents/${encodeURIComponent(agentId)}/services/metadata`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export function deleteServiceInstance(agentId: string, serviceType: string, instanceKey: string) {
  const q = new URLSearchParams({
    service_type: serviceType,
    instance_key: instanceKey,
  });
  return apiFetch<unknown>(`/api/v1/agents/${encodeURIComponent(agentId)}/services?${q}`, {
    method: "DELETE",
  });
}

export function deleteAgent(agentId: string) {
  return apiFetch<{ agent_id: string; deleted: boolean; deleted_at: string }>(
    `/api/v1/agents/${encodeURIComponent(agentId)}`,
    { method: "DELETE" },
  );
}

export type LogFileEntry = {
  basename: string;
  rel_path?: string;
  key: string;
  size: number;
  last_modified: string | null;
};

export type LogFilesResponse = {
  files: LogFileEntry[];
  prefix: string;
  bucket: string;
  logs_prefix: string;
  agent_id: string;
  instance_key_hash: string;
  resolved_instance_key: string;
  empty_hint: string | null;
  server_time: string;
};

export type LogContentResponse = {
  agent_id: string;
  service_type: string;
  instance_key: string;
  file: string;
  mode: string;
  s3_key: string;
  lines: number;
  content_length?: number;
  window_bytes?: number;
  content: string;
};

export function fetchLogFiles(agentId: string, serviceType: string, instanceKey: string) {
  const q = new URLSearchParams({
    service_type: serviceType,
    instance_key: instanceKey,
    _ts: String(Date.now()),
  });
  return apiFetch<LogFilesResponse>(
    `/api/v1/agents/${encodeURIComponent(agentId)}/services/log-files?${q}`,
  );
}

export function fetchLogContent(
  agentId: string,
  serviceType: string,
  instanceKey: string,
  file: string,
  opts: { mode?: "tail" | "full"; lines?: number; maxBytes?: number } = {},
) {
  const q = new URLSearchParams({
    service_type: serviceType,
    instance_key: instanceKey,
    file,
    mode: opts.mode || "tail",
    lines: String(opts.lines ?? 200),
    format: "json",
    max_bytes: String(opts.maxBytes ?? 1048576),
    _ts: String(Date.now()),
  });
  return apiFetch<LogContentResponse>(
    `/api/v1/agents/${encodeURIComponent(agentId)}/services/logs?${q}`,
  );
}

export type HostLogType = "host_events" | "file_upload" | "server";

export type HostLogTextResponse = {
  type: string;
  agent_id: string | null;
  mode: string;
  lines: number;
  content: string;
  server_time: string;
};

export function fetchHostLogText(
  agentId: string,
  opts: { type?: HostLogType; mode?: "tail" | "full"; lines?: number } = {},
) {
  const q = new URLSearchParams({
    type: opts.type || "host_events",
    mode: opts.mode || "tail",
    lines: String(opts.lines ?? 200),
    format: "json",
    agent_id: agentId,
  });
  return apiFetch<HostLogTextResponse>(`/api/v1/log-text?${q}`);
}
