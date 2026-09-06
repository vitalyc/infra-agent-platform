# Injecto live metrics (replace InstallatorService sendState)

Local integration notes. Inventory/heartbeat shape: [`heartbeat-payload.md`](heartbeat-payload.md). Platform: [`docs/ARCHITECTURE.md`](../../docs/ARCHITECTURE.md). Example script: [`samples/injecto-app-heartbeat.example.js`](samples/injecto-app-heartbeat.example.js).

Legacy `InstallatorService` polled InjectoServer JSON (~3 min) and POSTed `injectoServerStat` / FPS to virtualott.

## Platform approach

Instrument Injecto (or a thin sidecar next to it) with **app-agent-client** against local `agent-service`:

1. `POST /v1/app/register` — `service_type: injecto`, `instance_key` stable per machine/role.
2. Periodic `POST /v1/app/heartbeat` with counters / tags, for example:

```json
{
  "service_type": "injecto",
  "instance_key": "primary",
  "version": "Cudasnyk_3.0.7.436",
  "counters": {
    "input_fps": 59.94,
    "output_fps": 59.94,
    "source_fps": 59.94,
    "board_temp_c": 39,
    "core_temp_c": 30,
    "drop_frames": 0
  },
  "tags": {
    "product": "injecto",
    "arena": "",
    "game_id": ""
  }
}
```

3. Control-plane stores these on the service instance; portal **Hosts → expand → Services** shows them (and Host metric episodes if thresholds apply).

Loopback `/v1/app/*` has **no bearer check** in current agent-service code.

## Mapping from legacy payload

| Legacy (`injectoServerStat`) | Platform |
|------------------------------|----------|
| `inputFPS` / `outputFPS` / `sourceFPS` | `counters.input_fps` etc. |
| `boardTemp` / `coreTemp` / `fanSpeed` | `counters.*` |
| `dropFrames` | `counters.drop_frames` |
| Machine hostname | agent `host_facts.hostname` |
| Descriptive name | operator tag / `AGENT_TAG_NAME` |

Static config (GPU, MediaLook, Bluefish driver) stays on **`host_facts.injecto`**, not on the app heartbeat.

## Dual-run

Until Injecto ships the client:

1. Keep InstallatorService sendState.
2. Deploy agent-service inventory collector.
3. Switch operators to portal Hosts for config; then enable app heartbeat and disable sendState.
