# Command packages (catalog root)

`CONTROL_PLANE_COMMANDS_DIR` points at this folder on the **control-plane** host.

## `reports.zip`

Built in the **reporting** repo, not here:

```powershell
cd C:\work\reporting
.\scripts\build-reports-package.ps1
.\scripts\publish-reports-package.ps1
```

→ `reporting/dist/reports.zip` copied to `infra-agent-platform/commands/reports.zip`

Linux:

```bash
cd /path/to/reporting
./scripts/build-reports-package.sh
./scripts/publish-reports-package.sh
```

Source layout: `reporting/package/` (install.sh, install.ps1, commands.json) + app/backend build output.

## Cross-platform packages (`commands/*.zip`)

Zips at the **catalog root** are **cross-platform** (Node.js, Python, etc.). Each zip should include OS-specific install scripts:

| OS | Scripts (root of zip) |
|----|------------------------|
| Linux | `install.sh` (or `*.sh` in `commands.json`) |
| Windows | `install.ps1`, `install.cmd`, or `*.bat` |

The **same** `reports.zip` is listed for **both** Linux and Windows agents. The UI shows only the install command that matches the host OS.

## OS-only packages (optional)

| Subfolder | Use |
|-----------|-----|
| `AL2023/` | Linux-only tools |
| `win/` | Windows-only tools |

## Agent / server

Agents send `host_facts.commands_platform` (`AL2023` or `win`). The control-plane filters **commands** per host.
