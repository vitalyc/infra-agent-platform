# Deploy topology

Production path is GitHub Actions OIDC → S3 → SSM Run Command → PM2. Not the optional systemd/NSSM scripts under `deploy/linux` and `deploy/windows`.

```mermaid
flowchart TB
  subgraph ci [GitHub_Actions]
    agentWf[deploy.yml]
    cpWf[deploy-control-plane.yml]
    s3Wf[deploy-s3-files.yml]
  end

  s3["S3 deployment-storage us-east-1"]

  subgraph edge [Public_HTTPS]
    alb["ALB infra-virtualott-alb"]
    dns["infra.virtualott.com"]
  end

  subgraph linuxHosts [Linux_EC2]
    agentL["/opt/infra-agent PM2 infra-agent-service"]
    subgraph planeHost [Control_plane_EC2]
      cpHost["/opt/control-plane :3000 PM2 infra-control-plane"]
      s3Host["/opt/s3-files PM2 infra-s3-files"]
    end
  end

  subgraph winHosts [Windows_EC2]
    agentW["C:\\infra-agent PM2 infra-agent-service"]
    pm2svc["C:\\pm2 Windows Service"]
  end

  agentWf --> s3
  cpWf --> s3
  s3Wf --> s3
  dns --> alb
  alb -->|"HTTP :3000 /health"| cpHost
  s3 -->|"SSM AWS-RunShellScript"| agentL
  s3 -->|"SSM AWS-RunShellScript"| cpHost
  s3 -->|"SSM AWS-RunShellScript"| s3Host
  s3 -->|"SSM AWS-RunPowerShellScript"| agentW
  pm2svc --> agentW
```

- Agent workflow: push `deploy-*` or `workflow_dispatch`. Targets: `EC2_INSTANCE_ID` → `EC2_NAME_TAG` → `tag:app` + `tag:environment` (`vars.EC2_APP_TAG`, not a hardcoded name). Split Linux vs Windows via `PlatformDetails`.
- Control-plane workflow: manual. Single instance `vars.PLANE_INSTANCE_ID`. Health URL uses `vars.CONTROL_PLANE_PORT` (prod **3000**; workflow default **80** if unset). Public HTTPS: `https://infra.virtualott.com` ([ADR-016](../decisions/ADR-016-prod-alb-https.md)).
- s3-files workflow: manual. Same `vars.PLANE_INSTANCE_ID`, install root `/opt/s3-files`. Health `http://127.0.0.1:8091/health`.
- Agent release tarball is `agent-service/` only. `agent-ui` is not in that tarball.

Host layouts, IAM, and SSM troubleshooting: [`deploy/README.md`](../../deploy/README.md).
