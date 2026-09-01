# Injecto helper package (rename current install, smoke)

Windows-only helpers used by portal **Injecto install recipes** and standalone `package_command` jobs. S3 proxy topology: [`docs/ARCHITECTURE.md`](../../docs/ARCHITECTURE.md). Cutover: [`control-plane/docs/injecto-cutover.md`](../../control-plane/docs/injecto-cutover.md).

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
| **Models** (ONNX) | `s3://tgi-prod-models/models/` | model folders for **Download model** |
| **Other installer assets** | `s3://installator-data/` | ML plugin DLLs, Installator self-update, scripts, misc |

### Download version / model (live S3 sync)

Control-plane lists folders under the configured prefixes. Recipe **Download** steps use artifact `kind: "s3_tree"` (no zip, no sha256). At job time the agent:

1. `GET …/manifest` — file list (name, size, etag)
2. `GET …/objects/{file}` — streams each object from S3 via control plane
3. Materializes a local folder; Install/Run reuse that folder within the recipe

GHA (or other publishers) may overwrite objects in place; the agent always pulls the live tree.

Config:

- Versions: `CONTROL_PLANE_INSTALLATOR_DATA_S3_*` (default bucket `installator-data`, prefix `versions`)
- Models: `CONTROL_PLANE_MODELS_S3_*` (default bucket `tgi-prod-models`, prefix `models`)

APIs:

- `GET /api/v1/installator/versions`
- `GET /api/v1/installator/versions/{name}/files`
- `GET /api/v1/agents/{agent_id}/installator/versions/{name}/manifest`
- `GET /api/v1/agents/{agent_id}/installator/versions/{name}/objects/{file}`
- `GET /api/v1/installator/models`
- `GET /api/v1/installator/models/{name}/files`
- `GET /api/v1/agents/{agent_id}/installator/models/{name}/manifest`
- `GET /api/v1/agents/{agent_id}/installator/models/{name}/objects/{file}`

Deprecated (410): `…/artifact-meta`, `…/bundle.zip` for installator versions.

### Helper packages (rename, smoke)

Rename / smoke stay in the **commands catalog** (`commands/win/injecto-helpers.zip`) as zip + sha256 packages.

Misc assets from `s3://installator-data/` outside `versions/` (e.g. ML plugin trees `ML 1.7.0.51/`, `ML 2.7.3.5/`) become small packages such as `ml-plugin` with install scripts that copy DLLs into Medialooks paths.

Tag Injecto agents with `AGENT_TAG_PRODUCT=injecto` so the portal filters them.
