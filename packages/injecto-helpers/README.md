# Injecto helper package (rename current install, smoke)

Windows-only helpers used by portal **Injecto install recipes** and standalone `package_command` jobs.

## Commands

| command_ref | Entry | Notes |
|-------------|-------|--------|
| `injecto-helpers/rename-current` | `rename-current.ps1` | Ports Installator rename step |
| `injecto-helpers/smoke` | `smoke.cmd` | Connectivity check |

## Publish

```powershell
cd packages\injecto-helpers
.\build.ps1
```

Upload / sync `commands/win/injecto-helpers.zip` with the rest of the catalog (`packages\upload_all.bat` or drop into `CONTROL_PLANE_COMMANDS_DIR`).

## Legacy artifact sources (S3)

Installator today pulls from S3 (HTTP on virtualott is a façade over these):

| Kind | Bucket / prefix | Examples |
|------|-----------------|----------|
| **Versions** (InjectoSetup, patches) | `s3://installator-data/versions/` | `Cudasnyk/`, `Batcher/`, … |
| **Models** (ONNX) | `s3://tgi-prod-models/models/` | model files for **+ Model** / cook |
| **Other installer assets** | `s3://installator-data/` | ML plugin DLLs, Installator self-update, scripts, misc |

### Download / Install + Patch (live listing)

Control-plane lists version **folders** under `s3://installator-data/versions/` and file names under each folder (same cascade as legacy Installator.exe). On recipe start it builds an on-demand zip of the selected folder; the agent downloads that zip and runs `InjectoSetup.exe /SILENT /NORESTART` (and optionally a selected patch `.exe`).

Config: `CONTROL_PLANE_INSTALLATOR_DATA_S3_BUCKET` (default `installator-data`), `CONTROL_PLANE_INSTALLATOR_DATA_S3_PREFIX` (default `versions`).

APIs:

- `GET /api/v1/installator/versions`
- `GET /api/v1/installator/versions/{name}/files`
- `GET /api/v1/installator/versions/{name}/artifact-meta`
- `GET /api/v1/agents/{agent_id}/installator/versions/{name}/bundle.zip` (agent bearer)

### Helper packages (rename, smoke)

Rename / smoke stay in the **commands catalog** (`commands/win/injecto-helpers.zip`). For **models**, either:

- Ship a package that downloads from `s3://tgi-prod-models/models/` at run time (agent IAM), or
- Bundle selected models into an `injecto-models` zip in the commands catalog.

Misc assets from `s3://installator-data/` outside `versions/` (e.g. ML plugin trees `ML 1.7.0.51/`, `ML 2.7.3.5/`) become small packages such as `ml-plugin` with install scripts that copy DLLs into Medialooks paths.

Tag Injecto agents with `AGENT_TAG_PRODUCT=injecto` so the portal filters them.
