# Command packages (catalog root)

`CONTROL_PLANE_COMMANDS_DIR` points at this folder on the **control-plane** host.

## Cross-platform packages (`commands/*.zip`)

Zips at the **catalog root** are **cross-platform** (Node.js, Python, etc.). Each zip should include OS-specific install scripts:

| OS | Scripts (root of zip) |
|----|------------------------|
| Linux | `install.sh` (or `*.sh` in `commands.json`) |
| Windows | `install.ps1`, `install.cmd`, or `*.bat` |

The **same** `reports.zip` is listed for **both** Linux and Windows agents. The UI shows only the install command that matches the host OS (`install.sh` on Linux, `install.ps1` on Windows).

Recommended: `commands.json` with separate entries:

```json
{
  "schema_version": 1,
  "package_key": "myapp",
  "commands": [
    { "command_ref": "myapp/install-linux", "entry_relative": "install.sh" },
    { "command_ref": "myapp/install-windows", "entry_relative": "install.ps1" }
  ]
}
```

Without a manifest, the catalog scans root-level `install.sh` / `install.ps1` / etc.

## OS-only packages (optional)

| Subfolder | Use |
|-----------|-----|
| `AL2023/` | Linux-only tools (no Windows script in zip) |
| `win/` | Windows-only tools |

## Build `reports.zip`

```powershell
.\commands\build-reports-package.ps1
```

→ `commands/reports.zip` (cross-platform: `install.sh` + `install.ps1`)

## Agent / server

Agents send `host_facts.commands_platform` (`AL2023` or `win`). The control-plane filters **commands** per host, not duplicate zips.
