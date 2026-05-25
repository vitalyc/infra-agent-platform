# Vendored @tgitech/config

Copy of `tgitech-backend-kit/packages/config` (v0.3.1) for CI/deploy builds.

The deploy workflow does not checkout `tgitech-backend-kit` (private cross-repo access).

When `@tgitech/config` changes upstream, refresh:

```powershell
Copy-Item -Recurse -Force ..\..\tgitech-backend-kit\packages\config\* .\vendor\@tgitech\config\
```
