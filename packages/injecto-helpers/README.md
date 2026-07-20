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
| **Versions** (InjectoSetup, patches) | `s3://tgi-injecto-versions/Data/` | `Cudasnyk/`, `Batcher/`, … |
| **Models** (ONNX) | `s3://tgi-prod-models/models/` | model files for **+ Model** / cook |
| **Other installer assets** | `s3://installator-data/` | ML plugin DLLs, Installator self-update, scripts, misc |

### Publishing into the platform commands catalog

For each **version** folder under `tgi-injecto-versions/Data/{name}/`:

1. Sync objects into `packages/{name}/scripts/` (or zip the folder as-is).
2. Add `commands.json` with entries for `InjectoSetup.exe` and each patch `.exe`/`.bat`.
3. `build.ps1` → `commands/win/{name}.zip` (or upload to `CONTROL_PLANE_COMMANDS_S3_BUCKET` under `commands/win/`).
4. Operators select those `command_ref`s in the Injecto recipe builder.

For **models**, either:

- Ship a package that downloads from `s3://tgi-prod-models/models/` at run time (agent IAM), or
- Bundle selected models into an `injecto-models` zip in the commands catalog.

Misc assets from `s3://installator-data/` (e.g. ML plugin trees `ML 1.7.0.51/`, `ML 2.7.3.5/`) become small packages such as `ml-plugin` with install scripts that copy DLLs into Medialooks paths.

Tag Injecto agents with `AGENT_TAG_PRODUCT=injecto` so the portal filters them.
