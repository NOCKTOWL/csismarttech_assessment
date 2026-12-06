# 07 — Assumptions and Lightweight Architecture Decisions

The assessment leaves some implementation details unspecified. These decisions make the prototype concrete. Keep them visible in the README and revise only if the evaluator clarifies a requirement.

## AD-01 — Express, not a heavier framework

**Decision:** Node.js + TypeScript + Express.

**Reason:** It is familiar to the developer and sufficient for the required REST API. The assessment evaluates architecture, correctness, and concurrency—not framework complexity.

## AD-02 — Supabase PostgreSQL persistence

**Decision:** Prisma + Supabase-hosted PostgreSQL.

**Reason:** The user chose Supabase for persistent data. Prisma connects directly with `DATABASE_URL`; Supabase API keys are not needed.

**TLS note:** The configured URLs require encrypted TLS but do not validate the database server certificate. Use `sslmode=verify-full` with the project root certificate when server identity verification is required.

## AD-03 — Add `junction_id` and `direction` to telemetry

**Decision:** Both are required in each telemetry request.

**Reason:** The assessment's listed telemetry fields omit these values, but it requires per-direction queues and multiple dynamically created junctions. The backend cannot reliably route an event or update a directional queue without them.

## AD-04 — Interpret opposite directions as compatible phase groups

**Decision:** NORTH+SOUTH form one green phase; EAST+WEST form the other. The two groups cannot be green simultaneously.

**Reason:** This is the most practical interpretation of the assessment's “No Conflicting Greens” rule. A directional request maps to its compatible group. Confirm with the evaluator if their intended intersection geometry differs.

## AD-05 — Single-process per-junction actor

**Decision:** Serialize every mutation for a junction with an in-memory async queue/actor; different junctions use different queues.

**Reason:** This directly addresses millisecond-apart event races and is implementable in the time limit. It assumes one Node process. Multiple replicas require database/distributed locking and are out of scope for the prototype.

## AD-06 — Timers begin after controller ACK

**Decision:** Start the 5-second yellow and 2-second all-red dwell timers only after the controller confirms each state.

**Reason:** A delayed controller must not shorten the required clearance interval.

## AD-07 — Controller timeout default is 3 seconds

**Decision:** Use a configurable 3000 ms timeout.

**Reason:** The assessment requires timeout behavior but gives no duration. A short configurable default makes the failure mode demonstrable.

## AD-08 — Manual override lease is 60 seconds

**Decision:** Manual green request is held for 60 seconds after the requested GREEN phase is ACKed.

**Reason:** The assessment requires an expiration policy but does not define a duration. Make it configurable and document it.

## AD-09 — Emergency mode pauses automatic scheduling

**Decision:** Emergency mode preempts manual/automatic operation. After all emergency vehicles clear, resume an unexpired manual request; otherwise return to automatic scheduling.

**Reason:** Clear, deterministic arbitration while keeping manual behavior predictable.

## AD-10 — Safe no-op for clearing a non-queued vehicle

**Decision:** A valid, newer CLEARED event for a vehicle not in the active queue is recorded as `NOT_QUEUED`; queue count remains unchanged.

**Reason:** Avoid negative counts while preserving an audit trail. It may indicate a missing arrival event or a vehicle that already cleared.

## AD-11 — Restart of an in-flight transition is uncertain

**Decision:** Mark the junction DEGRADED, invalidate the old pending command, send a new ALL_RED command, and wait for its ACK. Do not assume the old command succeeded.

**Reason:** Database state cannot prove what a physical controller did immediately before a crash.

## AD-12 — Polling is sufficient for the dashboard

**Decision:** Poll live junction state about once per second.

**Reason:** The assessment allows polling, SSE, or WebSocket. Polling is simplest and adequate for a small demo.

## AD-13 — Telemetry identity and payload

**Decision:** `event_id` is globally unique. Telemetry requires `junction_id` and `direction`; the endpoint rejects unknown fields, including direct signal values.

**Reason:** Event IDs protect idempotency across junctions, while the two added fields route events to the right queue. Strict validation prevents clients from bypassing domain-owned signal decisions.

## AD-14 — Stale and empty-clear dispositions

**Decision:** A stale event is recorded with `STALE` disposition and audit history but does not update the sequence cursor or queue. A newer clear for a vehicle not in the queue is recorded as `NOT_QUEUED` and advances the cursor.

**Reason:** Recording dispositions preserves the ingestion trail, while advancing only accepted sequence numbers prevents older events from reviving cleared vehicles. Queue counts are derived from active queue rows, so clearing an empty queue cannot make a count negative.

## AD-15 — Telemetry transaction and serialization

**Decision:** Each event, cursor change, queue change, and audit append runs in one Prisma transaction inside an in-memory per-junction serial queue. A database-unique `event_id` constraint handles duplicate races as a second check.

**Reason:** The queue makes same-junction ordering deterministic in this single-process assessment. It does not coordinate multiple backend processes; multi-instance deployments need database-backed locking or a distributed queue.

## AD-16 — Audit retention

**Decision:** Junction removal is a soft archive. Only empty, automatic, idle junctions with controller-confirmed ALL_RED and no active command can be archived. Archived junctions leave active lists, but telemetry and audit history remain available and audit records stay append-only.

**Reason:** This lets operators remove a junction from active controls without destroying its history or treating an unconfirmed state as safe. Administrative database edits are outside the application’s append-only guarantee.

## AD-17 — Controller simulator and recovery boundary

**Decision (revised 2026-12-07):** The backend contains a simulated controller adapter. By default it ACKs each command about 400 ms after it is sent (in-memory switch per junction, `POST /api/controller/simulation`). With auto-ACK off, responses are operator-simulated through `POST /api/controller/ack` (ACK, NACK, OFFLINE, delayed ACK). No PLC is connected. Auto-ACK is disabled when `NODE_ENV=test`. An acknowledged fail-safe leaves the junction in `DEGRADED`; no maintenance recovery workflow is included.

**Reason:** This keeps the demo honest about desired versus actual state and avoids presenting a software-only simulator as a real controller. A production system needs authenticated maintenance/recovery procedures and independent hardware interlocks.

## AD-18 — Stable Prisma and PostgreSQL adapter

**Decision:** Use Prisma 7.10.1, the latest stable Prisma release, with its PostgreSQL adapter. Do not use the Prisma 8 release candidate for this assessment.

**Reason:** Prisma 7 requires a driver adapter and Prisma config. Supabase is a hosted PostgreSQL provider; the backend needs only its database connection string, not Supabase API keys.

## AD-19 — Explicit visual traffic simulation

**Decision:** The operator starts traffic movement explicitly. Vehicles animate across the junction only when their direction's `actual_signals` are GREEN and the junction is not degraded or fail-safe. A completed crossing submits the existing `VEHICLE_CLEARED` telemetry event; the vehicle remains queued if that event fails or is stale.

**Reason:** The map demonstrates signal-following behavior without treating desired lights as confirmed or bypassing the telemetry/queue rules. Movement starts paused to avoid silently changing persisted queue data.

## Important safety disclaimer

This is an assessment simulator, not a certified industrial traffic controller. Real equipment needs independent PLC/hardware interlocks, authenticated operator access, fail-safe electrical design, and validation by qualified safety engineers. The application must never be presented as suitable for directly controlling real machinery.
