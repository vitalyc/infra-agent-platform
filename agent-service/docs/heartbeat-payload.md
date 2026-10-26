# agent-service heartbeat payload

JSON body `agent-service` sends on each inventory push. System: [`docs/ARCHITECTURE.md`](../../docs/ARCHITECTURE.md). Store: [`control-plane/docs/data-model.md`](../../control-plane/docs/data-model.md).

`POST {CONTROL_PLANE_BASE_URL}/api/v1/agents/{agent_id}/heartbeat`

Samples are stored under [`samples/`](samples/).

| File | Source |
|------|--------|
| [`heartbeat-payload.ec2.example.json`](samples/heartbeat-payload.ec2.example.json) | **Replace with a real capture** from an EC2 host (see below) |
| [`heartbeat-payload.windows-local.example.json`](samples/heartbeat-payload.windows-local.example.json) | Dev workstation (Windows) reference |

## Top-level shape

```json
{
  "agent_id": "i-0abc123def4567890",
  "host_facts": { },
  "host_status": { },
  "service_instances": [ ]
}
```

During a Windows sleep the body is `sleeping: true` plus `host_status` CPU, memory, and uptime from `os`. `host_facts` and `service_instances` are omitted so control-plane keeps the previous disk, network, facts, and service list. Optional `sleep_ack` (`window_id`, `phase: "deferred"`, `reason: "in_flight_job"`) is sent while entry is waiting on a job. Linux never sets `sleeping`. See [ADR-018](../../docs/decisions/ADR-018-agent-sleep-windows.md).

### `host_facts`

Static-ish host identity and network (refreshed each heartbeat).

| Field | Type | Description |
|-------|------|-------------|
| `commands_platform` | string | `AL2023` or `win` |
| `os_family` | string | `linux` or `windows` |
| `os` | string | `process.platform` (`linux`, `win32`, …) |
| `arch` | string | `process.arch` |
| `hostname` | string | `os.hostname()` (on EC2 often `ip-172-31-….ec2.internal`) |
| `display_hostname` | string | Human-friendly name: EC2 tag `Name`, else `local-hostname`, else `hostname` |
| `agent_version` | string | From `agent-service/package.json` |
| `config_tags` | object | From agent `.env`: `AGENT_TAG_*`, `ENVIRONMENT` (raw; CP applies priority) |
| `injecto` | object \| omitted | Windows Injecto host facts (see below); omitted on Linux |
| `anydesk` | object \| null | Windows only. AnyDesk id read on the same interval as free disk space. `id` is the service id, or a per-user id when the service file is absent. `system_id` and `user_ids` are set when those files exist. `null` when AnyDesk is not installed. Omitted on Linux. Left unchanged during sleep |
| `network.interfaces` | array | Non-internal IPv4 addresses `{ interface, address, mac }` (`mac` is canonical `aa:bb:…` or `null`) |
| `network.macs` | string[] | Unique canonical MACs (skips empty / `00:00:00:00:00:00`) |
| `network.primary_ip` | string \| null | First interface address |
| `network.ec2` | object \| null | EC2 instance metadata when running on AWS (see below) |

#### `injecto` (Windows, when collector runs)

Collected by `agent-service/src/injectoCollector.js` each heartbeat (best-effort).

| Field | Type | Description |
|-------|------|-------------|
| `present` | boolean | True when Injecto/MediaLook/Bluefish/NVIDIA signals were found |
| `injecto_version` | string \| null | `ProductVersion` of InjectoClient exe |
| `injecto_client_path` | string \| null | Path used for version probe |
| `medialook_version` | string \| null | FileVersion of Medialooks.MFormats.x64.dll |
| `medialook_plugin` | string \| null | ProductVersion of Medialooks.Device.BF.x64.dll |
| `bluefish_mode` | string | `FIFO` \| `FRAME_STORE` \| `unknown` (from HKCU Injecto `UseBFFifo`) |
| `bluefish_version` | string \| null | FileVersion of BlueToolbox.exe |
| `nvidia_gpus` | string[] | `DeviceName DriverVersion` from WMI DISPLAY drivers |
| `registry` | object | Selected Injecto HKCU values (`use_bf_fifo`, `preset`, …) |
| `console_user_sid` | string \| null | SID of interactive user (explorer owner) |
| `collected_at` | ISO string | Collection timestamp |
| `errors` | array | Soft probe failures `{ code, detail }` |

#### `network.ec2` (on AWS only)

| Field | Type | Description |
|-------|------|-------------|
| `instance_id` | string | EC2 instance id |
| `private_ipv4`, `public_ipv4` | string \| null | From instance metadata |
| `region` | string | Placement region |
| `private_dns_hostname` | string \| null | `meta-data/hostname` (internal DNS) |
| `local_hostname` | string \| null | `meta-data/local-hostname` |
| `tags` | object \| null | EC2 instance tags (`Name`, `Environment`, …) |
| `tags_available` | boolean | `false` when tag access is disabled on the instance |

**EC2 tags** are read from the [Instance Metadata Service](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/instancedata-data-retrieval.html) (`/latest/meta-data/tags/instance/…`). This requires **“Allow tags in instance metadata”** on the instance (launch template / `aws ec2 modify-instance-metadata-options --instance-metadata-tags enabled`).

The **Name** shown in the AWS EC2 console is the `Name` **tag**, not `os.hostname()`. Use `display_hostname` or `network.ec2.tags.Name` for console parity.

### `host_status`

Agent health and live system metrics.

| Field | Type | Description |
|-------|------|-------------|
| `health.status` | string | Agent self-health (`ok`) |
| `uptime_seconds` | number | **Agent process** uptime |
| `system` | object | CPU, memory, disk (see sample) |
| `log_upload` | object | Log uploader mode and last run |

`system.cpu_percent` and per-process `cpu_percent` are `null` on the first sample after agent start; normal values appear from the second heartbeat (~5s later).

### `service_instances[]`

One row per registered/discovered application instance.

| Field | Type | Description |
|-------|------|-------------|
| `service_type`, `instance_key` | string | Instance identity |
| `version`, `pid` | string \| number | App version and OS PID |
| `tags`, `group`, `links` | object/array | App metadata |
| `discovery` | object | How the instance was found / registered (see below) |
| `shared_pid` | boolean | `true` when another live inventory row on this host reports the same `pid` |
| `last_started_at` | ISO string \| null | Process start time (OS or app `started_at`) |
| `process_metrics` | object \| undefined | CPU, memory, uptime for `pid` |

#### `discovery`

| Field | Type | Description |
|-------|------|-------------|
| `source` | string | `app_register` \| `pm2` \| `process_scan` |
| `method` | string | e.g. `app_heartbeat`, `pm2_jlist`, `win32_process_scan` |
| `by` | string | `app` or `agent-service` |
| `pm2_name` | string \| null | PM2 process name when source is `pm2` |
| `pm_id` | number \| null | PM2 id |
| `executable` | string \| null | Process executable path (process scan) |
| `cwd` | string \| null | Working / install directory |
| `discovered_process_name` | string \| null | OS process name from scan |
| `observed_at` | ISO string \| null | When discovery last observed the instance |
| `agent_id` | string \| null | Reporting agent id |

> Control-plane persists `discovery` and `shared_pid` on service rows (with tags/group/links). Older notes about dropped `process_metrics` / `health` may not reflect current ingest — see CP heartbeat handler.

---

## How to capture a real payload from EC2

### Recommended: debug endpoint on the instance

After deploying the updated `agent-service`, SSH to the EC2 instance and run:

```bash
# Default local API port
curl -sS http://127.0.0.1:42873/v1/debug/heartbeat-payload | jq .
```

Save only the inner `payload` object (that is what the agent POSTs):

```bash
curl -sS http://127.0.0.1:42873/v1/debug/heartbeat-payload \
  | jq '.payload' \
  > /tmp/heartbeat-payload.ec2.json
```

Copy the file to your workstation and replace the repo sample:

```bash
scp ec2-user@<instance>:/tmp/heartbeat-payload.ec2.json \
  agent-service/docs/samples/heartbeat-payload.ec2.example.json
```

**Tips**

- Run **twice** with ~6s between calls if you need non-null `cpu_percent` values.
- Ensure at least one app is registered (or process discovery enabled) so `service_instances` is non-empty.
- The endpoint is loopback-only; you must run `curl` on the host (or use SSH port-forward).
- `agent_id` on EC2 is usually the instance id (`i-…`) unless `AGENT_ID` is set in env.

### Enable EC2 instance tags in metadata

If `network.ec2.tags` is `null` and `tags_available` is `false`, tag access is disabled. On the instance:

```bash
# Check current setting (IMDSv2)
TOKEN=$(curl -sS -X PUT "http://169.254.169.254/latest/api/token" \
  -H "X-aws-ec2-metadata-token-ttl-seconds: 21600")
curl -sS -H "X-aws-ec2-metadata-token: $TOKEN" \
  http://169.254.169.254/latest/meta-data/tags/instance/
# 404 or empty → tags not enabled
```

Enable from your workstation (instance can stay running):

```bash
aws ec2 modify-instance-metadata-options \
  --instance-id i-0a6b50f3abf56d3a3 \
  --instance-metadata-tags enabled
```

List tags manually:

```bash
curl -sS -H "X-aws-ec2-metadata-token: $TOKEN" \
  http://169.254.169.254/latest/meta-data/tags/instance/Name
```

After deploy, re-capture payload with `/v1/debug/heartbeat-payload`.

### Alternative: partial data from control-plane state

If the agent already heartbeats to control-plane, the server stores a **subset** of the payload in `data/control-plane-state.json`:

```bash
jq '.agents["i-YOUR_INSTANCE_ID"] | { host_facts, host_status }' data/control-plane-state.json
```

This does **not** include full `service_instances` with `process_metrics`. Use the debug endpoint for a complete sample.

### Alternative: control-plane hosts API

```bash
curl -sS http://<control-plane>/api/v1/hosts/list | jq '.hosts[] | select(.agent_id=="i-…") | { host_facts, log_upload_status }'
```

Same limitation: no per-service `process_metrics`.

---

## Enroll payload (first contact)

On first start, the agent also sends `host_facts` (without `host_status` / `service_instances`) to:

`POST {CONTROL_PLANE_BASE_URL}/api/v1/agents/enroll`

```json
{
  "agent_id": "i-0abc123def4567890",
  "host_facts": { },
  "public_key_fingerprint": null
}
```

Use `jq '.payload.host_facts'` from the debug endpoint for the current `host_facts` shape on a live host.
