# Factory Traffic & Bay Interlock System

Simulated traffic control for factory junctions. Vehicles report arrivals and clearances, a backend scheduler picks a safe phase, a simulated controller acknowledges commands, and an operator console shows the live state.

**Stack:** Node.js, TypeScript, Express, Prisma + PostgreSQL (Supabase), Zod, Vitest, Next.js.

## Run

```powershell
npm install
npm --prefix backend install
npm --prefix frontend install
Copy-Item backend\.env.example backend\.env
Copy-Item frontend\.env.example frontend\.env.local
npm --prefix backend run db:deploy
npm --prefix backend run db:seed
npm run dev
```

Set `DATABASE_URL` and `DIRECT_URL` in `backend/.env`. The backend runs on `:4000` and the console on `:3000`. Tests: `npm --prefix backend test` (stop the dev backend first, they share the database).

## Architecture & Concurrency Strategy

```text
Next.js console -> REST + WebSocket -> Express routes -> application service
                                        -> framework-free domain (state machine, safety, scheduler)
                                        -> Prisma -> PostgreSQL
Background worker (50 ms): transition deadlines, ACK timeouts, delayed ACKs
```

The domain engine imports no Express, Prisma, or browser code. Every mutation for a junction (telemetry, operator command, controller ACK, worker tick) goes through a per-junction serial queue and a single Prisma transaction, so events arriving milliseconds apart cannot corrupt state. Clients send intents only; signals change only when the controller ACKs. The console receives live state over `ws://<api>/ws` and falls back to polling when the socket is down.

Limitation: the queue is in memory, so it is safe for one backend process only. Multiple replicas would need database locks or a distributed queue.

## Scheduling & State Machine

Each phase group (NORTH_SOUTH, EAST_WEST) gets a score:

```
score = 10 x queued_vehicles
      + highest_priority     (TRUCK 100, FORKLIFT 30, EMPLOYEE_VEHICLE 10)
      + 0.5 x oldest_wait_s  (capped at 300)
      + 2 x starvation_s     (seconds since last green, capped at 300; 0 while green)
```

The higher score wins; ties go to the group served least recently. A queued EMERGENCY vehicle bypasses scoring. In AUTOMATIC mode a green holds at least 10 s.

**Transitions.** Switching groups is always GREEN -> YELLOW (5 s) -> ALL_RED (2 s) -> GREEN. Each step is a controller command and its timer starts only when the controller ACKs. `desired` and `actual` signals are tracked separately; `actual` changes only on ACK. The two groups are never green together. Timers run in the background worker, so HTTP handlers never sleep.

**Fail-safe.** A NACK, OFFLINE, 3 s timeout, or mismatched ACK moves the junction to `FAIL_SAFE`. It commands ALL_RED at once (no yellow). After that ACK it is `DEGRADED` and holds ALL_RED for 2 s. The operator recovers with `RECOVER_CONTROLLER`, then `RETURN_TO_AUTOMATIC`.

**Operator policy.**
- Conflicting manual requests: the last one wins.
- Manual expiry: a 60 s lease starting at the ACK of the manual green, then back to AUTOMATIC. `RETURN_TO_AUTOMATIC` ends it immediately.
- Emergency during manual: the emergency preempts; manual resumes afterwards only if its lease has not expired.
- Manual requests are rejected (409) while an emergency is queued or the junction is `DEGRADED`/`FAIL_SAFE`.

**Telemetry.** `sequence_no` is ordered per vehicle per junction; an event at or below the last accepted number is logged `STALE` and ignored. Duplicate `event_id`s return `DUPLICATE`. Clearing a vehicle that is not queued is logged `NOT_QUEUED`. Queue counts are row counts and never go below 0.

## Crash Recovery Protocol

Mode, desired/actual phase, queues, the active command, transition stage and deadline, the manual lease, and the audit log are all persisted. At startup, any junction with an active command or unfinished transition is treated as being in an unknown physical state: its pending command is marked `OBSOLETE`, the junction enters `FAIL_SAFE`, and an ALL_RED command is sent. Normal operation resumes only after that ACK (`DEGRADED`, then the operator issues `RETURN_TO_AUTOMATIC`). A junction that was idle on a confirmed phase resumes as it was.

## Assumptions / Questions / Requirement Issues

- The brief gives no junction or direction field on telemetry events, yet requires per-direction queues and multiple junctions. Each event therefore carries `junction_id` and `direction`.
- NORTH+SOUTH is treated as one compatible group and EAST+WEST as the other.
- The controller is a simulator inside the backend. By default it ACKs about 150 ms after a command; auto-confirm can be switched off per junction to send ACK, NACK, OFFLINE, or delayed ACK by hand (the 3 s timeout still applies).
- Authentication is out of scope.

More detail: [`docs/07-ASSUMPTIONS-DECISIONS.md`](docs/07-ASSUMPTIONS-DECISIONS.md). API contract: [`docs/03-API-CONTRACT.md`](docs/03-API-CONTRACT.md). Example requests: [`docs/API-REQUESTS.md`](docs/API-REQUESTS.md).

## Implementation Status & Next Steps

Done: domain engine and unit tests, telemetry ingestion, scheduler, state machine, controller simulation, persistence and restart recovery, junction create/remove, audit history with filters, operator console (live view, simulation panel, stress test, audit filters, junction management).

Next: multi-instance locking, authentication for operator commands, MQTT transport, a real controller adapter.

## AI / Tool Usage

I used an AI coding assistant to speed up typing and to look things up. The design and decisions are mine: the architecture, domain logic, safety rules, concurrency strategy, scheduling formula, and crash recovery approach. I reviewed all the code and tested the behaviour myself.
