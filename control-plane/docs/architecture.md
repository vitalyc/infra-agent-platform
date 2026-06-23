# control-plane Architecture

## Purpose

`control-plane` is the central server-side system for inventory, grouping, orchestration, and observability across managed hosts.

## Core Responsibilities

- register and track hosts
- store and edit tags
- display service inventory per host
- define templates per service type
- schedule and track jobs
- ingest logs and file snapshots
- provide audit history and operator UI

## Main Domains

### Host Registry

Stores:

- `agent_id`
- host facts
- connectivity state
- tag assignments

### Service Inventory

Stores service instances reported by each host:

- `service_type`
- `instance_id`
- `instance_key`
- version
- config and log metadata
- last seen timestamps

The UI should support views like:

- `Host1 -> RenderBox, RenderBox, Syncer`

### Tags

Tags are server-managed and operator-editable.

Examples:

- `environment`
- `role`
- `name`
- `owner`

Tags are used for:

- grouping
- search
- targeting jobs
- filtering dashboards

### Templates

Templates are defined by `service_type`.

They describe:

- expected config paths
- expected log paths
- optional collection and validation policies

### Jobs

Jobs may target:

- specific hosts
- tag-selected groups
- specific service instances

Examples:

- install package
- update package
- run command
- collect file
- apply config
- restart service
- restart host

Package-based install commands (artifact layout, command index, job lifecycle) are specified in the repository design doc: [`docs/install-operations-design.md`](../../docs/install-operations-design.md).

### Ingestion

Accepts:

- host heartbeat
- service inventory updates
- logs
- file metadata and snapshots
- job logs and results

## API Model

The control plane should expose APIs for:

- agent enrollment and authentication
- heartbeat and inventory updates
- job polling
- job log upload
- job result upload
- file snapshot upload
- tag management
- template management

## Data and Audit Requirements

The system should preserve:

- who changed tags
- who scheduled jobs
- what config was applied
- which host executed the action
- stdout/stderr history
- timestamps for all important transitions

## Security

- all host communication over authenticated HTTPS
- signed or checksummed package delivery
- role-based access for operators
- audit trail for every write action

## Initial MVP

- host registry
- service inventory view
- tag CRUD
- agent heartbeat and inventory APIs
- job scheduling and result tracking
- log ingestion placeholder
