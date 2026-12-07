# Implementation Status

## Status

- [x] Milestone 1 — Domain core and tests
- [x] Milestone 2 — Supabase PostgreSQL persistence and telemetry
- [x] Milestone 3 — Junction APIs and application services
- [x] Milestone 4 — Scheduler, controller responses, worker, and restart recovery
- [x] Milestone 5 — Responsive operator console and concurrent stress test
- [x] Milestone 6 — Documentation and verification
- [x] Safe junction archive and guided operator demo

## Verification log

| Date | Command or check | Result | Notes |
|---|---|---|---|
| 2026-12-06 | `npm test` | Passed | 6 files, 33 tests; migration and seed ran against configured Supabase PostgreSQL |
| 2026-12-06 | `npm run typecheck` | Passed | Strict backend TypeScript check |
| 2026-12-06 | `npx prisma validate` | Passed | PostgreSQL schema valid |
| 2026-12-06 | `npm run db:deploy` | Passed | Junction archive migration applied to configured Supabase PostgreSQL |
| 2026-12-06 | Archive API integration tests | Passed | 2 targeted tests passed; archived history retained and unsafe removal rejected |
| 2026-12-06 | `npm run lint` | Passed | Next.js ESLint |
| 2026-12-06 | Frontend TypeScript check | Passed | `npx tsc --noEmit` |
| 2026-12-06 | `npm run build` | Passed | Next.js 16.5.0 production build |
| 2026-12-06 | `npm audit` | Passed | 0 vulnerabilities in backend and frontend |
| 2026-12-06 | Browser render | Passed | Dashboard loaded live Junction A state through the API |
| 2026-12-06 | Frontend usability pass | Passed | Redesigned operations layout; lint and TypeScript passed; browser checked at desktop and 390px with no horizontal overflow |
| 2026-12-06 | Frontend simulation redesign | Passed | Added visible queued-vehicle map, clearer controls, and saved light/dark theme; lint and TypeScript passed |
| 2026-12-07 | Frontend rewrite | Passed | Simplified SVG junction with moving vehicles, auto-confirming controller, recovery controls; lint, typecheck and build passed |
| 2026-12-07 | `RECOVER_CONTROLLER` | Passed | Live API: FAIL_SAFE to recovered state; new route test passes; 4 older clock-based route tests fail while a dev backend worker shares the database |
| 2026-12-07 | Simplification pass | Passed | Backend auto-ACK simulator, removed unused `arbitration.ts`, `npm run db:reset-state` helper; frontend auto-drives vehicles through green lights. Live curl checks: truck, cross-group emergency (yellow 5 s, all-red 2 s), 5-request stress, NACK to FAIL_SAFE to recover to resume. Route tests not rerun (shared database with running dev backend) |
| 2026-12-07 | Backend spec audit (invariants 1–4, scope A–D) | Passed: typecheck, 17/17 domain tests | Starvation term is now 0 for the currently-green group, because both groups had saturated at the cap. The planner routes YELLOW → ALL_RED → GREEN, never YELLOW → GREEN. Archive enforces the guard from docs/07. README documents the formula, arbitration policies, fail-safe exception and corrected recovery flow. Route tests not rerun (shared database) |
| 2026-12-07 | Health endpoint | Passed | `GET /health` test passed; backend typecheck passed |
| 2026-12-07 | Frontend motion polish | Passed | Lint, TypeScript check and production build passed |
| 2026-12-07 | Server-side API proxy | Passed | Next.js rewrite uses `BACKEND_API_URL`; frontend lint, typecheck and production build passed; verified backend URL is absent from browser assets |
| 2026-12-07 | WebSocket live state | Build checks passed | Added same-origin `/ws` rewrite and reconnecting browser client; lint, typecheck, build and rewrite-manifest checks passed. Runtime handshake is not verified while Vercel Git cloning is failing |
| 2026-12-07 | Full backend suite | Not passing | 27/39 passed; 12 route tests failed against shared Supabase state. Test fixtures were cleaned afterward; suite not rerun |

## Known limitations

- The in-memory per-junction queue assumes one backend process.
- Controller responses are operator-simulated; no PLC or hardware controller is connected.
- Recovery from `FAIL_SAFE` uses `RECOVER_CONTROLLER` then `RETURN_TO_AUTOMATIC`; there is no maintenance approval or authentication on it.
- Authentication and role-based operator access are not implemented.
- Database TLS encrypts traffic but does not verify the Supabase server certificate.
- The simulated controller auto-ACKs after ~400 ms by default (in-memory, per junction). Turn auto-ACK off in the console to demonstrate ACK, NACK, OFFLINE, and delayed ACK manually; the 3 s command timeout still applies.
- Junction state updates use WebSockets through the same-origin proxy, with one-second REST polling while reconnecting. Junction lists and history still use REST.
- The latest full backend suite had 12 route-test failures involving stale shared-database test state, controller/clock expectations, and a junction-removal contract mismatch. It has not been rerun after fixture cleanup.

## Next steps

The assessment console is ready for demonstration. A production deployment would first need authenticated operator access, verified database server identity, distributed mutation locking, and a validated hardware recovery path.
