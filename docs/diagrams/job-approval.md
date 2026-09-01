# Job approval and execution

Windows disruptive jobs wait on `agent-ui`. Linux skips the UI gate. Control-plane never opens inbound connections to the host.

```mermaid
sequenceDiagram
  participant CP as control-plane
  participant AS as agent-service
  participant UI as agent-ui

  AS->>CP: GET assignments
  CP-->>AS: pending job
  alt require_user_approval and Windows
    AS->>AS: awaiting_user
    UI->>AS: GET /v1/ui/pending-actions
    AS-->>UI: action summary
    alt Approve
      UI->>AS: POST approve
      AS->>AS: materialize package
      AS->>AS: spawn command
      AS->>CP: state logs result
    else Defer
      UI->>AS: POST defer
      AS->>CP: POST /jobs/id/defer
      Note over CP: status queued plus retry_after
    else Reject
      UI->>AS: POST cancel
      AS->>CP: user_rejected
    else Timeout
      Note over AS: auto_accept_on_timeout default true
      AS->>AS: proceed as Approve
    end
  else no UI gate
    AS->>AS: materialize and spawn
    AS->>CP: state logs result
  end
```

Injecto recipes add **Prepare** (download-only prefetch, then a second Approve). See [`agent-ui/docs/architecture.md`](../../agent-ui/docs/architecture.md).

Operator cancel: `queued` / `awaiting_user` become `cancelled` immediately. `downloading` / `running` set `cancel_requested_at`; the agent must confirm.
