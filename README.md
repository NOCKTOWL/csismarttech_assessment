# Factory Traffic & Bay Interlock System

A traffic control system for a factory floor, where forklifts, trucks, employee vehicles and emergency vehicles share narrow corridors. Vehicles report in, a scheduler picks which direction goes next, a simulated signal controller carries out the commands, and an operator console shows what is happening live.

I built it around one rule: **the system must never show conflicting greens, and it must never assume a command worked just because it was sent.** Everything else follows from that.

**Stack:** Node.js · TypeScript · Express · Prisma + PostgreSQL (Supabase) · Zod · Vitest · Next.js · React

---

## Contents

- [Getting started](#getting-started)
- [Deploying](#deploying)
- [Using the console](#using-the-console)
- [API at a glance](#api-at-a-glance)
- [Architecture & Concurrency Strategy](#architecture--concurrency-strategy)
- [Scheduling & State Machine](#scheduling--state-machine)
- [Crash Recovery Protocol](#crash-recovery-protocol)
- [Assumptions / Questions / Requirement Issues](#assumptions--questions--requirement-issues)
- [Implementation Status & Next Steps](#implementation-status--next-steps)
- [AI / Tool Usage](#ai--tool-usage)

---

## Getting started

You need Node.js and a PostgreSQL database (I used Supabase).

```powershell
npm install
npm --prefix backend install
npm --prefix frontend install

Copy-Item backend\.env.example backend\.env
Copy-Item frontend\.env.example frontend\.env.local
# set DATABASE_URL and DIRECT_URL in backend\.env
# set BACKEND_API_URL to http://localhost:4000 in frontend\.env.local

npm --prefix backend run db:deploy
npm --prefix backend run db:seed
npm run dev
```

The backend runs on `http://localhost:4000` and the console on `http://localhost:3000`. Use `npm run dev:backend` or `npm run dev:frontend` to start just one of them.

To run the tests: `npm --prefix backend test`. The API tests use the same database as the dev backend, so stop the dev backend first.

## Deploying

### Backend on Fly.io

- Render deployment could not continue because its 5 GB limit was reached. The backend is now configured on Fly.io.
- Fly app: `csismarttech-assessment`
- Fly configuration: [`backend/fly.toml`](backend/fly.toml); deploy from the `backend` directory.
- The backend listens on port `4000`; keep one backend instance because the junction queue is in memory.
- Set `DATABASE_URL`, `DIRECT_URL` and `FRONTEND_ORIGIN` as Fly secrets. `FRONTEND_ORIGIN` is your Vercel site origin.

### Frontend on Vercel

- Root Directory: `frontend`
- Live site: [https://csismarttech-assessment.vercel.app/](https://csismarttech-assessment.vercel.app/)
- Framework: Next.js; Build Command: `npm run build`
- Leave Output Directory at the default.
- Set `BACKEND_API_URL` to `https://csismarttech-assessment.fly.dev`, with no trailing slash. This is server-side only; do not use the `NEXT_PUBLIC_` prefix.
- Redeploy after changing this value; browser requests should stay on your Vercel domain and be forwarded to Fly.io.
- Enable Fluid Compute in Vercel Function settings; it is required for WebSocket connections.
- Keep database credentials in Fly.io secrets, not Vercel. The console uses a same-origin proxy, so preview deployments do not depend on browser CORS.
- This keeps the backend URL out of browser code; it does not protect the unauthenticated Fly.io API from direct access.

### UptimeRobot

Monitor `https://csismarttech-assessment.fly.dev/health` with an HTTP(s) check. It confirms the backend responds, but does not check the database.

## Using the console

- **Live view.** The junction is drawn with moving vehicles. Each lamp shows the **actual** signal; a dashed ring around a lamp means the system has **commanded** it but the controller has not confirmed it yet. Queue counts, mode and controller status update over WebSocket without reloading.
- **Simulation panel.** Add vehicles of any type to any direction, send an emergency vehicle, request a manual green, or fire the **stress test**, which sends a burst of rapid events (truck, emergency, manual override) in one click.
- **Controller simulation.** The simulated controller confirms every command after about 150 ms by default. Switch **Auto-confirm** off to answer commands yourself with ACK, NACK, Offline or Delayed ACK. Answer within 3 seconds or the junction goes to fail-safe, which is intended.
- **Audit view.** The full history, filterable by event type, direction or mode.
- **Junctions.** Switch between junctions, create new ones (for example Junction B), or remove one that is safe to remove.
- **Error handling.** Controls are disabled while a transition is in progress or the junction is locked in a safety mode, and clear banners appear when the backend is offline or a command is rejected.

## API at a glance

The full request and response contract is in [`docs/03-API-CONTRACT.md`](docs/03-API-CONTRACT.md). Import the [OpenAPI/Swagger spec](docs/openapi.yaml) into Swagger Editor or Postman; ready-made `curl` examples are in [`docs/API-REQUESTS.md`](docs/API-REQUESTS.md).

| Method | Endpoint | What it does |
|---|---|---|
| `GET` | `/health` | Liveness check for Fly.io/UptimeRobot; does not check the database |
| `POST` | `/api/telemetry/events` | Ingest `VEHICLE_ARRIVED` / `VEHICLE_CLEARED` |
| `POST` | `/api/junctions/:id/commands` | Operator intent: `MANUAL_GREEN_REQUEST`, `RETURN_TO_AUTOMATIC`, `RECOVER_CONTROLLER` |
| `POST` | `/api/controller/ack` | Simulate a controller reply: `ACK`, `NACK`, `OFFLINE`, `DELAYED_ACK` |
| `POST` | `/api/controller/simulation` | Turn auto-confirm on or off for a junction |
| `GET` | `/api/junctions/:id/history` | Filterable audit log |
| `POST` | `/api/junctions` | Create a junction |
| `GET` | `/api/junctions` · `/api/junctions/:id/state` | List junctions, read full live state |
| `DELETE` | `/api/junctions/:id` | Remove a safe junction (its history is kept) |

Clients only ever send **intents**. Nobody can write a raw signal state.

---

## Architecture & Concurrency Strategy

```text
 Next.js operator console
        │  REST + WebSocket through same-origin proxy
 Express routes  (validation with Zod)
        │
 Application service  (one use case at a time)
        │
 Domain engine  (no framework imports)
   ├─ state machine
   ├─ safety invariants
   └─ scheduler
        │
 Prisma ──► PostgreSQL

 Background worker, every 50 ms:
   transition deadlines · controller timeouts · delayed ACKs · manual lease expiry
```

I kept the layers separate on purpose:

- **Transport:** REST for commands, junction lists and history; WebSocket pushes live junction state. Next.js rewrites proxy both transports so the backend URL stays server-side. If the socket disconnects, one-second REST polling keeps state current while it reconnects.
- **Domain engine:** pure TypeScript with no Express, Prisma or browser imports, so the scheduler and state machine can be unit tested without HTTP or a database.
- **Persistence:** PostgreSQL holds the junction mode, desired and actual phase, queues, the active command and the audit log, so everything survives a restart.
- **Controller adapter:** a simulator inside the backend that stands in for a real PLC.

**Concurrency.** Every change to a junction, whether it is a telemetry event, an operator command, a controller reply or a timer tick, goes through a **per-junction serial queue** and runs inside **one database transaction**. Events arriving milliseconds apart are handled one after another, never interleaved, so they cannot corrupt the state machine. Queue counts are counted from stored rows, which means they can't drift or go below zero. Timers run in the background worker, so no HTTP handler ever sleeps.

**Limitation.** The queue lives in memory, so this is safe for a single backend process. Running several replicas would need database locks or a distributed queue, and I did not build that.

---

## Scheduling & State Machine

### Choosing the next direction

The two phase groups, **North + South** and **East + West**, each get a score:

```text
score =  10  × queued vehicles
      +  priority of the best vehicle waiting   (TRUCK 100 · FORKLIFT 30 · EMPLOYEE_VEHICLE 10)
      +  0.5 × seconds the oldest vehicle has waited      (capped at 300)
      +  2   × seconds since this group was last green    (capped at 300, 0 while it is green)
```

The higher score wins. A tie goes to the group that was served less recently. The last term is the starvation protection: a group that has been red for a long time keeps gaining points until it wins. In automatic mode a green is held for at least 10 seconds so the lights don't flicker back and forth. The overall priority order for vehicles is `EMERGENCY > TRUCK > FORKLIFT > EMPLOYEE_VEHICLE`, and any queued emergency vehicle skips scoring entirely.

### Safe transitions

Safety rules the code enforces:

1. North/South and East/West are **never green at the same time**.
2. Going from one green group to the other always follows **GREEN → YELLOW (5 s) → ALL_RED (2 s) → GREEN**.
3. Clients send commands, not signal states.
4. **Desired** and **actual** signals are tracked separately. A command that was sent is not proof that it happened.

Each step in the sequence is a command to the controller, and the 5 s and 2 s timers start only **when the controller confirms that step**, not when I send it. That way a slow controller can't shorten the real clearance time. `actual` only changes when a valid ACK arrives. If a request comes in while YELLOW is showing, it still goes through ALL_RED before any green.

### When the controller misbehaves

A **NACK**, an **OFFLINE** reply, a **3 second timeout**, or an ACK that does not match the pending command puts the junction into `FAIL_SAFE`:

1. It commands ALL_RED immediately and skips yellow, because a controller that just misbehaved shouldn't be trusted with a timed sequence.
2. After ALL_RED is confirmed, the junction is `DEGRADED` and holds all-red for 2 seconds.
3. The operator sends `RECOVER_CONTROLLER` and then `RETURN_TO_AUTOMATIC` to put it back in service.

Automatic scheduling and manual requests are blocked in both of those modes. A late reply to an old command is ignored for state and written to the audit log.

### Delayed ACK

A delayed ACK is stored with a due time and applied by the background worker, so the HTTP request returns straight away. It is still subject to the 3 second timeout. If it arrives late, it is ignored.

### Operator command policy

| Situation | What happens |
|---|---|
| **Conflicting operator commands** | The last request wins. A newer manual request replaces the target. If it arrives mid-transition, the clearance in progress still finishes and only the next green changes. |
| **Manual override expiry** | A manual green is a 60 second lease that starts when the controller confirms the green. After that the junction returns to automatic. `RETURN_TO_AUTOMATIC` ends it immediately. |
| **Emergency during manual mode** | The emergency preempts. When it clears, manual mode resumes only if the lease has not expired. If the manual green was never confirmed, the request is dropped. |
| **Manual request during an emergency** | Rejected with `409`. |
| **Emergency while degraded or in fail-safe** | Not served automatically. A safety mode outranks preemption, so the operator has to recover the controller first. |

### Telemetry handling

- Malformed payloads are rejected.
- `event_id` is used to deduplicate, so a repeated event returns `DUPLICATE`.
- `sequence_no` is ordered per vehicle per junction. An event at or below the last accepted number is logged as `STALE` and ignored.
- Clearing a vehicle that is not in the queue is logged as `NOT_QUEUED`.
- The queue count never goes below zero.

---

## Crash Recovery Protocol

The database stores the mode, desired and actual phase, queues, the active command, the transition stage and its deadline, the manual lease and the audit history. If the backend dies in the middle of a transition, I can't know what the physical lights actually did, so on startup I assume the worst:

1. Any junction with an active command or an unfinished transition has that command marked `OBSOLETE`.
2. The junction enters `FAIL_SAFE` and an ALL_RED command is sent.
3. Only after the controller confirms ALL_RED does the junction become `DEGRADED`, and then an operator issues `RETURN_TO_AUTOMATIC`.
4. A junction that was idle on a confirmed phase simply resumes as it was.

The auto-confirm toggle is held in memory, so it resets to on after a restart.

---

## Assumptions / Questions / Requirement Issues

- **Telemetry has no junction or direction field in the brief,** yet the system needs per-direction queues and several junctions. I added `junction_id` and `direction` to every telemetry event.
- **Phase groups.** I treat North + South as one compatible group and East + West as the other, and never allow both groups to be green together.
- **Queued emergencies.** I treat an emergency in the queue as preempting regardless of how long other vehicles have waited, and I move it to the front of its lane.
- **Clearing vehicles.** In the console, vehicles drive through on their own once their light is confirmed green, and each crossing sends a normal `VEHICLE_CLEARED` event.
- **No real PLC.** The controller is a simulator, so "offline" and "delayed" are things I trigger by hand.
- **No authentication,** since the brief doesn't ask for it.

The full list of decisions is in [`docs/07-ASSUMPTIONS-DECISIONS.md`](docs/07-ASSUMPTIONS-DECISIONS.md), and the domain rules are in [`docs/02-DOMAIN-SPEC.md`](docs/02-DOMAIN-SPEC.md).

---

## Implementation Status & Next Steps

**Done**

- [x] Domain engine: types, signal mapping, safety checks, transition planner, scheduler, with unit tests
- [x] Idempotent telemetry ingestion with duplicate and out-of-order handling
- [x] State machine with desired vs actual signals, fail-safe and recovery
- [x] Emergency preemption and manual override arbitration
- [x] Controller simulation with ACK, NACK, OFFLINE and delayed ACK
- [x] Per-junction serialized updates, background worker, persisted state and audit history
- [x] Crash recovery on startup
- [x] Dynamic junction creation and safe removal
- [x] Operator console: live view, simulation panel, stress test, audit filters, junction management, loading and error states

**Not done, and what I would do next**

- Multi-instance support with database locking instead of the in-memory queue
- Authentication and roles for operator commands
- MQTT as an alternative transport
- A real controller adapter instead of the simulator
- Browser-level tests for the console

---

## AI / Tool Usage

I used an AI coding assistant to speed up typing and to look things up while building this. The design and the decisions are mine: the architecture, the domain logic and state machine, the safety rules, the concurrency strategy, the scheduling formula and the crash recovery approach. I reviewed all of the code, ran the backend and the console, and tested the behaviour myself.
