# Factory Traffic & Bay Interlock System

A small industrial-IoT assessment project that simulates safe traffic control at factory junctions. Vehicles report arrivals and clearances; a backend scheduler selects a safe traffic phase; a simulated controller acknowledges commands; and an operator console shows the live state.

> **Assessment constraint:** target a solid, demonstrable core within 5–6 hours. A correct backend and clear documentation are more valuable than a large or highly polished UI.

## Stack

- **Backend:** Node.js, TypeScript, Express
- **Frontend:** Next.js, React, TypeScript
- **Persistence:** Prisma + Supabase PostgreSQL
- **Validation:** Zod
- **Tests:** Vitest
- **Live view:** polling (roughly once per second)

## Core architecture

```text
Next.js Operator Console
          |
       REST API
          |
      Express
          |
  Application Services
          |
  Framework-free Domain
  - State machine
  - Safety invariants
  - Scheduler
  - Arbitration
          |
    Prisma Repository
          |
    Supabase PostgreSQL

Background worker:
- transition deadlines
- controller ACK timeouts
- delayed simulated ACKs
```

The domain engine must not import Express, Next.js, Prisma, or browser APIs. See [`docs/01-ARCHITECTURE.md`](docs/01-ARCHITECTURE.md).

## Backend quick start

Copy `.env.example` to `.env`. Set `DATABASE_URL` to Supabase's transaction-pooler URL and `DIRECT_URL` to its session-pooler URL.

```bash
cd backend
Copy-Item .env.example .env
npm install
npm run db:deploy
npm run db:seed
npm start
```

Both URLs contain the database password. Keep `.env` private and never commit it. Prisma uses `DATABASE_URL` for the backend and `DIRECT_URL` for migrations. Connections require TLS encryption. This setup does not verify the server certificate; use `sslmode=verify-full` with Supabase's root certificate for stronger server identity validation. Supabase anon/service API keys are not used.

If the database password contains reserved URL characters, URL-encode them before adding the connection string.

## Operator console

The Next.js dashboard polls live junction state every second and audit history every five seconds.
The intersection shows distinct forklift, truck, employee-car, and emergency-vehicle icons. Start traffic to animate queued vehicles through only controller-confirmed green approaches; each completed crossing posts a normal `VEHICLE_CLEARED` telemetry event. Traffic simulation starts paused and stops scheduling movement in degraded/fail-safe mode.

```powershell
cd frontend
Copy-Item .env.example .env.local
npm install
npm run dev
```

The frontend uses `NEXT_PUBLIC_API_URL` (default `http://localhost:4000`). The backend allows `http://localhost:3000` by default; set `FRONTEND_ORIGIN` when the console uses another origin.

## Run backend and frontend together

Install dependencies in the root and each app once. Configure the backend and frontend environment files, then deploy and seed the database:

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

`npm run dev` starts the backend and frontend together. Use `npm run dev:backend` or `npm run dev:frontend` to start only one app.

## Required capabilities

- Idempotent telemetry ingestion for vehicle arrivals and clearances.
- Safe queue updates, duplicate event protection, and out-of-order sequence handling.
- Deterministic scheduling using queue size, vehicle priority, wait time, and starvation protection.
- Mandatory GREEN → YELLOW (5 seconds) → ALL_RED (2 seconds) → GREEN transition sequence.
- No simultaneous green across the north/south and east/west phase groups.
- Emergency preemption and manual override arbitration.
- Separate desired and actual controller states.
- ACK, NACK, OFFLINE, and delayed-ACK simulation.
- Per-junction mutation serialization and persisted state/audit history.
- Dynamic junction creation, safe removal, and a guided operator console.

## API overview

See [`docs/03-API-CONTRACT.md`](docs/03-API-CONTRACT.md) for the request and response contract.

| Method | Endpoint | Purpose |
|---|---|---|
| `GET` | `/api/junctions` | List junctions |
| `POST` | `/api/junctions` | Create a junction |
| `DELETE` | `/api/junctions/:id` | Remove a safe junction from the active list; keep its history |
| `GET` | `/api/junctions/:id/state` | Read full live state |
| `POST` | `/api/telemetry/events` | Ingest vehicle arrival/clearance |
| `POST` | `/api/junctions/:id/commands` | Manual/automatic operator intent |
| `POST` | `/api/controller/ack` | Simulate controller response |
| `GET` | `/api/junctions/:id/history` | Read filtered audit log |

## Architecture & Concurrency Strategy

The domain engine is framework-independent. The telemetry route validates requests and calls an application service. Telemetry mutations use a per-junction serial queue and a Prisma transaction for event, cursor, queue, and audit writes. Queue counts come from persisted queue rows.

**Assessment limitation:** the in-memory actor is safe for a single backend process. Do not run multiple backend replicas with this strategy. A multi-instance deployment would need database-backed locking/leases or a distributed actor/queue.

## Scheduling & State Machine

Use the phase model and score formula in [`docs/02-DOMAIN-SPEC.md`](docs/02-DOMAIN-SPEC.md). Emergency traffic preempts normal scheduling. Manual mode takes precedence over automatic scheduling but never over emergency traffic. Every phase change observes the mandatory yellow and all-red clearance sequence.

## Crash Recovery Protocol

Persist current phase, desired/actual state, queues, active command, transition stage/deadline, override expiry, and audit history. After restart, do not assume an in-flight command succeeded. Enter `DEGRADED`, request ALL_RED through the controller adapter, and wait for an ACK before returning to normal operation. See [`docs/02-DOMAIN-SPEC.md`](docs/02-DOMAIN-SPEC.md) and [`docs/04-DATA-MODEL.md`](docs/04-DATA-MODEL.md).

## Assumptions / Questions / Requirement Issues

The assessment does not specify a telemetry direction or junction identifier even though it requires per-direction queues and multiple junctions. This implementation therefore adds `junction_id` and `direction` to each telemetry event. It also interprets NORTH+SOUTH as one compatible phase group and EAST+WEST as the other; the two groups must never be green at the same time. More detail is recorded in [`docs/07-ASSUMPTIONS-DECISIONS.md`](docs/07-ASSUMPTIONS-DECISIONS.md).

## Implementation Status & Next Steps

- [x] Domain types, signal mapping, safety checks, transition planner, scheduler, and unit tests
- [x] Supabase PostgreSQL migration, seed, and telemetry integration tests
- [x] Prisma 7.10.1 stable with the PostgreSQL driver adapter
- [x] Junction APIs, controller responses, worker deadlines, and restart recovery
- [x] Responsive operator console, polling, telemetry controls, stress test, and audit filters

Verification passed: backend `npm test` ran 33 tests across 6 files against the configured Supabase PostgreSQL database; backend typecheck and Prisma validation passed; frontend ESLint and production build passed; backend and frontend `npm audit` each reported 0 vulnerabilities.

The controller is a simulated adapter inside the backend; no PLC is connected. By default it ACKs each command about 400 ms after it is sent. Auto-ACK can be switched off per junction (`POST /api/controller/simulation`) so an operator can send ACK, NACK, OFFLINE, or delayed ACK by hand. A NACK, OFFLINE, or 3 s timeout enters `FAIL_SAFE`; once the controller confirms ALL_RED the junction is `DEGRADED`, and the operator returns it to service with `RECOVER_CONTROLLER` then `RETURN_TO_AUTOMATIC`. Authentication and multi-process locking are out of scope.

Operator policies: an emergency vehicle always preempts manual mode and is moved to the front of its lane; a manual request is rejected (409) while an emergency is queued or the junction is `DEGRADED`/`FAIL_SAFE`; the last accepted manual request wins; a manual green is held for 60 s after its ACK and then the junction returns to `AUTOMATIC`. Details: [`docs/02-DOMAIN-SPEC.md`](docs/02-DOMAIN-SPEC.md).

API requests for manual testing are in [`docs/API-REQUESTS.md`](docs/API-REQUESTS.md).

Telemetry assumptions and current limits are listed in [`docs/07-ASSUMPTIONS-DECISIONS.md`](docs/07-ASSUMPTIONS-DECISIONS.md).

## AI / Tool Usage

I used an AI coding assistant to speed up typing and to look things up while building this. The design and the decisions are mine: the architecture, the domain logic and state machine, the safety rules, the concurrency strategy, the scheduling formula and the crash recovery approach. I reviewed all of the code, ran the backend and the console, and tested the behaviour myself.

Checks run in this workspace: the Vitest domain tests, the API tests, TypeScript type checks, Prisma validation and migrations, the frontend lint and build, and dependency audits. The API tests share the same database as a running dev backend, so run them with the dev backend stopped.
