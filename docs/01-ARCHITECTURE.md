# 01 — Architecture

## Design objective

Separate HTTP, business orchestration, safety/domain rules, persistence, and simulated controller I/O. Keep the project small enough to implement and explain in a 5–6 hour assessment.

## Proposed repository layout

```text
factory-interlock/
├── AGENTS.md
├── CLAUDE.md
├── README.md
├── backend/
│   ├── prisma/
│   │   └── schema.prisma
│   └── src/
│       ├── app.ts
│       ├── server.ts
│       ├── config/
│       ├── routes/
│       ├── middleware/
│       ├── application/
│       │   ├── telemetry.service.ts
│       │   ├── junction.service.ts
│       │   ├── command.service.ts
│       │   └── controller-ack.service.ts
│       ├── domain/
│       │   ├── types.ts
│       │   ├── phases.ts
│       │   ├── safety-rules.ts
│       │   ├── state-machine.ts
│       │   ├── scheduler.ts
│       │   └── arbitration.ts
│       ├── infrastructure/
│       │   ├── prisma/
│       │   ├── repositories/
│       │   ├── controller-simulator/
│       │   └── concurrency/
│       ├── workers/
│       │   └── junction-worker.ts
│       └── tests/
├── frontend/
│   ├── app/
│   ├── components/
│   └── lib/
└── docs/
```

Names can be adjusted to fit a generated project. Preserve the boundaries, not the exact filenames.

## Layers and responsibilities

### 1. Transport layer — Express

- Defines REST routes and request/response schemas.
- Validates input with Zod.
- Calls application services.
- Maps domain/application errors to HTTP status codes.
- Must not contain queue updates, scheduling formulas, or signal-transition decisions.

### 2. Application layer

- Coordinates one use case at a time: ingest telemetry, request manual mode, return to automatic, handle controller ACK, create junction, read state/history.
- Enters the per-junction serialization boundary for every mutating operation.
- Uses repositories to persist changes transactionally.
- Emits append-only audit records.

### 3. Domain layer — framework agnostic

- Defines types, enums, phase-to-signal mapping, safety assertions, state transition rules, scheduler scoring, and mode arbitration.
- Pure functions should receive current state, input intent, and injected time; return a decision/new domain state plus effects to execute.
- Must not import Express, Prisma, Node timers, or frontend code.

### 4. Persistence layer — Prisma + Supabase PostgreSQL

- Stores junction state, waiting vehicles, sequence cursors, telemetry event IDs/dispositions, controller commands, and immutable audit records.
- Uses a database transaction for related changes.
- Queue counts should be derived from active waiting-vehicle records, not independently incremented counters that can drift.

### 5. Controller adapter — simulator

- Converts a desired signal command into a persisted controller command with a unique `command_id`.
- Does not mutate actual signals when sending.
- Only an accepted ACK changes actual state.
- Supports ACK, NACK, OFFLINE, and delayed ACK behavior.

### 6. Background worker

- Runs periodically (for example, every 250 ms).
- Checks persisted transition deadlines, pending delayed ACKs, manual override expiry, and controller command timeouts.
- Processes due work inside the same per-junction serialization boundary used by API mutations.
- Never blocks an HTTP request with a sleep.

## Key data flow: vehicle arrival

```text
POST /telemetry/events
        |
    Zod validation
        |
 resolve junction + enter its serial queue
        |
 check event_id duplicate
        |
 check vehicle sequence number
        |
 transaction: persist event, update cursor/queue, append audit
        |
 if emergency: request emergency arbitration
 else: let scheduler consider next phase
        |
 return accepted / duplicate / stale result
```

## Key data flow: signal phase change

```text
Scheduler or operator selects target phase
        |
 Domain state machine validates intent
        |
 Persist desired = YELLOW phase + pending command
        |
 Controller simulator receives command (actual unchanged)
        |
 ACK updates actual = YELLOW
        |
 Persist yellow deadline = ACK time + 5 seconds
        |
 Worker: after deadline, request ALL_RED
        |
 ACK updates actual = ALL_RED
        |
 Persist all-red deadline = ACK time + 2 seconds
        |
 Worker: after deadline, request target GREEN
        |
 ACK updates actual = target GREEN
        |
 Mark transition complete; update last-served time / mode
```

Start the 5-second and 2-second clearance timers **after the respective controller ACK**, not when the command is merely sent. This prevents a slow controller from shortening the real clearance interval.

## Concurrency strategy

For this assessment, run a **single backend process** and implement one asynchronous serial queue/actor per `junction_id`.

- Every telemetry mutation, operator command, controller ACK, and worker tick for a junction enters that junction's queue.
- Operations for one junction execute sequentially.
- Different junctions may proceed independently.
- Use Prisma transactions for the multi-record update within each operation.
- Protect against duplicate event IDs with a database unique constraint as a second line of defense.

This is intentionally simple and demonstrable. It is **not safe across multiple Node processes** because an in-memory queue is process-local. PostgreSQL transactions protect related writes but do not replace the per-junction application ordering. A multi-instance version would need a database-backed lock/lease, advisory lock, or distributed per-junction actor.

## Failure and restart behavior

- Any active command that times out, NACKs, or reports OFFLINE enters `DEGRADED`/`FAIL_SAFE`.
- Stop normal scheduling while degraded.
- Issue a new ALL_RED fail-safe command with a new command ID.
- Do not update `actual_signals` until the controller ACKs that fail-safe command.
- On process restart, inspect persisted in-flight transition/command state. Treat it as uncertain, enter `DEGRADED`, and request ALL_RED again. Never assume the pending command executed.

## Deliberate non-goals

- Real PLC, hardware, or MQTT integration.
- Multi-process or multi-region deployment.
- Authentication/role management unless time remains.
- Production-grade distributed scheduling.
- Elaborate animation or visual design.
