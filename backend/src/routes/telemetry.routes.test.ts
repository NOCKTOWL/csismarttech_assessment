import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import type { Express } from "express";
import request, { type Response as TestResponse } from "supertest";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import { createApplicationServices } from "../application/services.js";
import {
  createPrismaClient,
  prisma,
} from "../infrastructure/prisma/client.js";

let app: Express;
let junctionId: string;

function event(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    event_id: randomUUID(),
    junction_id: junctionId,
    event_type: "VEHICLE_ARRIVED",
    vehicle_id: "vehicle-1",
    vehicle_type: "FORKLIFT",
    direction: "NORTH",
    sequence_no: 1,
    timestamp: "2026-12-06T12:00:00.000Z",
    ...overrides,
  };
}

async function post(body: Record<string, unknown>): Promise<TestResponse> {
  return request(app).post("/api/telemetry/events").send(body);
}

function readJson(response: TestResponse): unknown {
  return response.body;
}

async function findAvailablePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Could not allocate a test port");
  }
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  return address.port;
}

async function startBackend(
  port: number,
): Promise<ChildProcessWithoutNullStreams> {
  const child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(port) },
    stdio: "pipe",
  });

  await new Promise<void>((resolve, reject) => {
    let stderr = "";
    const timeout = setTimeout(() => {
      child.kill();
      reject(new Error(`Backend did not start: ${stderr}`));
    }, 15_000);
    child.stdout.on("data", (chunk: Buffer) => {
      if (chunk.toString().includes(`listening on port ${port}`)) {
        clearTimeout(timeout);
        resolve();
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.once("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.once("exit", (code) => {
      clearTimeout(timeout);
      reject(new Error(`Backend exited before listening: ${code}; ${stderr}`));
    });
  });

  return child;
}

async function stopBackend(
  child: ChildProcessWithoutNullStreams,
): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", () => resolve());
    if (!child.kill("SIGTERM")) resolve();
  });
}

beforeEach(async () => {
  junctionId = `test-${randomUUID()}`;
  await prisma.junction.create({
    data: { id: junctionId, name: "Test Junction" },
  });

  app = createApp(createApplicationServices(prisma));
});

afterEach(async () => {
  if (junctionId) {
    await prisma.auditLog.deleteMany({ where: { junctionId } });
    await prisma.junction.deleteMany({ where: { id: junctionId } });
  }
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("POST /api/telemetry/events", () => {
  it("keeps the seeded Junction A state available", async () => {
    const seeded = await prisma.junction.findUnique({
      where: { id: "junction-a" },
    });

    expect(seeded).toMatchObject({
      name: "Junction A",
      mode: "AUTOMATIC",
      desiredPhase: "ALL_RED",
      actualPhase: "ALL_RED",
      transitionStage: "IDLE",
    });
  });

  it("persists junction, queue, event, and audit data after backend restart", async () => {
    const initial = await prisma.junction.findUniqueOrThrow({
      where: { id: junctionId },
    });
    expect(initial).toMatchObject({
      mode: "AUTOMATIC",
      desiredPhase: "ALL_RED",
      actualPhase: "ALL_RED",
      transitionStage: "IDLE",
    });

    const body = event();
    const response = await post(body);
    expect(response.status).toBe(200);
    expect(await readJson(response)).toMatchObject({
      status: "ACCEPTED",
      queue_count: 1,
      mode: "AUTOMATIC",
    });

    const [queued, cursor, storedEvent, auditEntries] = await Promise.all([
      prisma.queuedVehicle.findMany({ where: { junctionId } }),
      prisma.vehicleSequenceCursor.findMany({ where: { junctionId } }),
      prisma.telemetryEvent.findMany({ where: { junctionId } }),
      prisma.auditLog.findMany({ where: { junctionId } }),
    ]);
    expect(queued).toHaveLength(1);
    expect(cursor).toHaveLength(1);
    expect(storedEvent).toHaveLength(1);
    expect(auditEntries).toMatchObject([
      {
        eventType: "VEHICLE_ARRIVED",
        direction: "NORTH",
        mode: "AUTOMATIC",
      },
    ]);

    const port = await findAvailablePort();
    const child = await startBackend(port);
    try {
      const restartedResponse = await request(`http://127.0.0.1:${port}`)
        .post("/api/telemetry/events")
        .send(body);
      expect(restartedResponse.status).toBe(200);
      expect(await readJson(restartedResponse)).toMatchObject({
        status: "DUPLICATE",
      });

      const reopened = createPrismaClient();
      try {
        const restored = await reopened.junction.findUniqueOrThrow({
          where: { id: junctionId },
          include: { queuedVehicles: true },
        });
        expect(restored.actualPhase).toBe("ALL_RED");
        expect(restored.queuedVehicles).toHaveLength(1);
        expect(
          await reopened.telemetryEvent.count({ where: { junctionId } }),
        ).toBe(1);
        expect(
          await reopened.auditLog.count({ where: { junctionId } }),
        ).toBeGreaterThanOrEqual(1);
        expect(
          await reopened.auditLog.findFirst({
            where: { junctionId, eventType: "VEHICLE_ARRIVED" },
          }),
        ).not.toBeNull();
      } finally {
        await reopened.$disconnect();
      }
    } finally {
      await stopBackend(child);
    }
  }, 15_000);

  it("deduplicates event IDs and ignores conflicting duplicate data", async () => {
    const original = event({ event_id: "duplicate-event" });
    const duplicate = event({
      event_id: "duplicate-event",
      vehicle_id: "different-vehicle",
      direction: "EAST",
    });

    const first = await post(original);
    const second = await post(duplicate);
    expect(await readJson(first)).toMatchObject({ status: "ACCEPTED" });
    expect(await readJson(second)).toMatchObject({ status: "DUPLICATE" });
    expect(await prisma.queuedVehicle.findMany({ where: { junctionId } })).toMatchObject([
      { vehicleId: "vehicle-1", direction: "NORTH" },
    ]);
    expect(await prisma.telemetryEvent.count({ where: { junctionId } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { junctionId } })).toBe(1);
  });

  it("serializes concurrent events for one junction", async () => {
    const responses = await Promise.all(
      Array.from({ length: 5 }, (_, index) =>
        post(
          event({
            event_id: `concurrent-${index}`,
            vehicle_id: `vehicle-${index}`,
            sequence_no: 1,
          }),
        ),
      ),
    );
    const results = await Promise.all(responses.map(readJson));

    expect(responses.every((response) => response.status === 200)).toBe(true);
    expect(results).toHaveLength(5);
    expect(await prisma.queuedVehicle.count({ where: { junctionId } })).toBe(5);
    expect(await prisma.auditLog.count({ where: { junctionId } })).toBe(5);
  }, 15_000);

  it("applies only one of concurrent requests with the same event ID", async () => {
    const body = event({ event_id: "concurrent-duplicate" });
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => post(body)),
    );
    const results = await Promise.all(responses.map(readJson));
    const statuses = results.map((result) =>
      typeof result === "object" && result !== null && "status" in result
        ? result.status
        : null,
    );

    expect(statuses.filter((status) => status === "ACCEPTED")).toHaveLength(1);
    expect(statuses.filter((status) => status === "DUPLICATE")).toHaveLength(4);
    expect(await prisma.queuedVehicle.count({ where: { junctionId } })).toBe(1);
  });

  it("rejects malformed, negative, and raw-signal payloads", async () => {
    const invalidBodies = [
      event({ sequence_no: -1 }),
      event({ sequence_no: 1.5 }),
      event({ direction: "NORTHEAST" }),
      event({ event_type: "GREEN" }),
      event({ signal: "GREEN" }),
      event({ timestamp: "not-a-date" }),
    ];

    const responses = await Promise.all(invalidBodies.map(post));
    expect(responses.map((response) => response.status)).toEqual(
      Array(invalidBodies.length).fill(400),
    );
    expect(await prisma.telemetryEvent.count({ where: { junctionId } })).toBe(0);
    expect(await prisma.queuedVehicle.count({ where: { junctionId } })).toBe(0);

    const invalidJson = await request(app)
      .post("/api/telemetry/events")
      .set("content-type", "application/json")
      .send("{invalid");
    expect(invalidJson.status).toBe(400);
  });

  it("does not apply older sequences after a newer clearance", async () => {
    const cleared = await post(
      event({
        event_id: "clear-sequence-2",
        event_type: "VEHICLE_CLEARED",
        sequence_no: 2,
      }),
    );
    expect(await readJson(cleared)).toMatchObject({
      status: "NOT_QUEUED",
      queue_count: 0,
    });

    const staleArrival = await post(
      event({ event_id: "arrival-sequence-1", sequence_no: 1 }),
    );
    expect(await readJson(staleArrival)).toMatchObject({
      status: "STALE",
      queue_count: 0,
    });

    const latestArrival = await post(
      event({ event_id: "arrival-sequence-3", sequence_no: 3 }),
    );
    expect(await readJson(latestArrival)).toMatchObject({
      status: "ACCEPTED",
      queue_count: 1,
    });

    const staleClearance = await post(
      event({
        event_id: "clear-sequence-2-again",
        event_type: "VEHICLE_CLEARED",
        sequence_no: 2,
      }),
    );
    expect(await readJson(staleClearance)).toMatchObject({
      status: "STALE",
      queue_count: 1,
    });
    expect(await prisma.queuedVehicle.count({ where: { junctionId } })).toBe(1);
  });

  it("clears queued vehicles and treats empty clearances as safe no-ops", async () => {
    const arrived = await post(event());
    expect(await readJson(arrived)).toMatchObject({ status: "ACCEPTED" });

    const cleared = await post(
      event({
        event_id: "clear-vehicle",
        event_type: "VEHICLE_CLEARED",
        sequence_no: 2,
      }),
    );
    expect(await readJson(cleared)).toMatchObject({
      status: "ACCEPTED",
      queue_count: 0,
    });

    const clearedAgain = await post(
      event({
        event_id: "clear-vehicle-again",
        event_type: "VEHICLE_CLEARED",
        sequence_no: 3,
      }),
    );
    expect(await readJson(clearedAgain)).toMatchObject({
      status: "NOT_QUEUED",
      queue_count: 0,
    });
    expect(await prisma.queuedVehicle.count({ where: { junctionId } })).toBe(0);
  });

  it("returns not found for an unknown junction", async () => {
    const response = await post(event({ junction_id: "unknown-junction" }));

    expect(response.status).toBe(404);
    expect(await readJson(response)).toMatchObject({
      error: { code: "JUNCTION_NOT_FOUND" },
    });
  });
});
