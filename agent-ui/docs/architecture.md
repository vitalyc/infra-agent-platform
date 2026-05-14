# agent-ui Architecture

## Purpose

`agent-ui` is a Windows-only helper that allows interactive users to respond to disruptive operations controlled by `agent-service`.

## Goals

- do not surprise active users with installs or restarts
- keep UI logic out of the system service
- make defer/cancel flows simple and visible

## Runtime Model

- started at user logon
- runs in the interactive user session
- communicates only with local `agent-service`

## Main Responsibilities

- show pending install/restart prompts
- allow `approve`, `defer`, `cancel`
- allow restart abort before forced shutdown executes
- show basic context for the pending action

## Interaction Model

Possible states:

- idle
- pending user decision
- deferred
- approved
- cancelled
- restart scheduled

## Local Communication

Transport:

- `localhost HTTP`

The UI should not communicate with the control plane directly.

Suggested local endpoints on `agent-service`:

- `GET /v1/ui/pending-actions`
- `POST /v1/ui/actions/{id}/approve`
- `POST /v1/ui/actions/{id}/defer`
- `POST /v1/ui/actions/{id}/cancel`
- `POST /v1/ui/restart/abort`

Install and update prompts for **package command** jobs should use the same approve / defer / cancel model; see [`docs/install-operations-design.md`](../../docs/install-operations-design.md).

## Security

- loopback only
- local auth token or UI-specific token
- no secrets displayed in UI

## UX Principles

- keep prompts short and clear
- always show affected service or host action
- show consequences of defer/cancel where relevant
- prefer safe default actions

## Initial MVP

- background helper at logon
- polling for pending actions
- simple prompt window
- approve/defer/cancel actions
- restart abort action
