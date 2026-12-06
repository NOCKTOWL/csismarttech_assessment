import { randomUUID } from "node:crypto";
import type { Express } from "express";
import request from "supertest";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import { JunctionService } from "../application/junction.service.js";
import { createApplicationServices } from "../application/services.js";
import { TelemetryService } from "../application/telemetry.service.js";
import { JunctionSerialQueue } from "../infrastructure/concurrency/junction-serial-queue.js";
import { createPrismaClient } from "../infrastructure/prisma/client.js";
import { PrismaTelemetryRepository } from "../infrastructure/repositories/prisma-telemetry.repository.js";

const prisma = createPrismaClient();
let app: Express;
let junctionId: string;
let junctionService: JunctionService;
const extraJunctionIds: string[] = [];

beforeEach(async () => {
  extraJunctionIds.length = 0;
  junctionId = `api-${randomUUID()}`;
  await prisma.junction.create({
    data: { id: junctionId, name: "API Test Junction" },
  });
  const services = createApplicationServices(prisma);
  junctionService = services.junctions;
  app = createApp(services);
});

afterEach(async () => {
  const ids = [junctionId, ...extraJunctionIds];
  await prisma.auditLog.deleteMany({ where: { junctionId: { in: ids } } });
  await prisma.junction.deleteMany({ where: { id: { in: ids } } });
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("junction and controller APIs", () => {
  it("creates and lists junctions with persisted initial state", async () => {
    const newId = `created-${randomUUID()}`;
    extraJunctionIds.push(newId);
    const created = await request(app)
      .post("/api/junctions")
      .send({ id: newId, name: "Created Junction" });

    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      junction: { id: newId, name: "Created Junction" },
      mode: "AUTOMATIC",
      desired_phase: "ALL_RED",
      actual_phase: "ALL_RED",
      transition_stage: "IDLE",
    });

    const duplicate = await request(app)
      .post("/api/junctions")
      .send({ id: newId, name: "Duplicate Junction" });
    expect(duplicate.status).toBe(409);

    const listed = await request(app).get("/api/junctions");
    expect(listed.status).toBe(200);
    expect(listed.body.items).toContainEqual({
      id: newId,
      name: "Created Junction",
      mode: "AUTOMATIC",
    });

  });

  it("removes a safe junction from the active list and retains its audit history", async () => {
    const removed = await request(app).delete(`/api/junctions/${junctionId}`);
    expect(removed.status).toBe(204);

    const listed = await request(app).get("/api/junctions");
    expect(listed.body.items).not.toContainEqual(
      expect.objectContaining({ id: junctionId }),
    );

    const history = await request(app).get(
      `/api/junctions/${junctionId}/history`,
    );
    expect(history.body.items).toContainEqual(
      expect.objectContaining({ event_type: "JUNCTION_ARCHIVED" }),
    );

    const state = await request(app).get(
      `/api/junctions/${junctionId}/state`,
    );
    expect(state.status).toBe(404);
  });

  it("removes a junction in any mode and stops accepting commands for it", async () => {
    await prisma.junction.update({
      where: { id: junctionId },
      data: { mode: "MANUAL" },
    });
    const removed = await request(app).delete(`/api/junctions/${junctionId}`);
    expect(removed.status).toBe(204);
    const command = await request(app)
      .post(`/api/junctions/${junctionId}/commands`)
      .send({ type: "RETURN_TO_AUTOMATIC" });
    expect(command.status).toBe(404);
  });

  it("changes actual signals only after an ACK", async () => {
    const rejectedRawSignal = await request(app)
      .post(`/api/junctions/${junctionId}/commands`)
      .send({ signal: "GREEN", direction: "NORTH" });
    expect(rejectedRawSignal.status).toBe(400);

    const command = await request(app)
      .post(`/api/junctions/${junctionId}/commands`)
      .send({ type: "MANUAL_GREEN_REQUEST", direction: "NORTH" });
    expect(command.status).toBe(202);
    expect(command.body).toMatchObject({
      status: "ACCEPTED",
      mode: "MANUAL",
      transition_status: "PENDING",
    });

    const beforeAck = await request(app).get(
      `/api/junctions/${junctionId}/state`,
    );
    expect(beforeAck.body.desired_signals.NORTH).toBe("GREEN");
    expect(beforeAck.body.actual_signals.NORTH).toBe("RED");
    expect(beforeAck.body.controller.active_command_id).toBe(
      command.body.command_id,
    );

    const ack = await request(app).post("/api/controller/ack").send({
      command_id: command.body.command_id,
      status: "ACK",
    });
    expect(ack.status).toBe(200);
    expect(ack.body.status).toBe("ACKED");

    const afterAck = await request(app).get(
      `/api/junctions/${junctionId}/state`,
    );
    expect(afterAck.body.actual_signals.NORTH).toBe("GREEN");
    expect(afterAck.body.actual_signals.SOUTH).toBe("GREEN");
  });

  it("keeps actual state unchanged on NACK until fail-safe ACK", async () => {
    const first = await request(app)
      .post(`/api/junctions/${junctionId}/commands`)
      .send({ type: "MANUAL_GREEN_REQUEST", direction: "NORTH" });
    await request(app).post("/api/controller/ack").send({
      command_id: first.body.command_id,
      status: "ACK",
    });

    const second = await request(app)
      .post(`/api/junctions/${junctionId}/commands`)
      .send({ type: "MANUAL_GREEN_REQUEST", direction: "EAST" });
    const nack = await request(app).post("/api/controller/ack").send({
      command_id: second.body.command_id,
      status: "NACK",
      reason: "Rejected by test controller",
    });
    expect(nack.body.status).toBe("FAIL_SAFE_REQUESTED");

    const failSafe = await request(app).get(
      `/api/junctions/${junctionId}/state`,
    );
    expect(failSafe.body.mode).toBe("FAIL_SAFE");
    expect(failSafe.body.desired_signals.NORTH).toBe("RED");
    expect(failSafe.body.actual_signals.NORTH).toBe("GREEN");
    expect(failSafe.body.controller.active_command.is_fail_safe).toBe(true);

    await request(app).post("/api/controller/ack").send({
      command_id: failSafe.body.controller.active_command_id,
      status: "ACK",
    });
    const acknowledged = await request(app).get(
      `/api/junctions/${junctionId}/state`,
    );
    expect(acknowledged.body.mode).toBe("DEGRADED");
    expect(acknowledged.body.actual_signals).toEqual({
      NORTH: "RED",
      SOUTH: "RED",
      EAST: "RED",
      WEST: "RED",
    });
  });

  it("recovers from FAIL_SAFE only through a confirmed ALL_RED", async () => {
    const state = () => request(app).get(`/api/junctions/${junctionId}/state`);
    const command = (body: object) =>
      request(app).post(`/api/junctions/${junctionId}/commands`).send(body);
    const reply = (id: string, status: string) =>
      request(app).post("/api/controller/ack").send({ command_id: id, status });

    const manual = await command({
      type: "MANUAL_GREEN_REQUEST",
      direction: "NORTH",
    });
    await reply(manual.body.command_id, "OFFLINE");
    const failSafe = await state();
    expect(failSafe.body.mode).toBe("FAIL_SAFE");
    await reply(failSafe.body.controller.active_command_id, "OFFLINE");

    const blocked = await command({ type: "RETURN_TO_AUTOMATIC" });
    expect(blocked.status).toBe(409);

    const recover = await command({ type: "RECOVER_CONTROLLER" });
    expect(recover.status).toBe(202);
    expect((await command({ type: "RECOVER_CONTROLLER" })).status).toBe(409);
    expect((await state()).body.mode).toBe("FAIL_SAFE");

    await reply(recover.body.command_id, "ACK");
    expect((await state()).body.mode).toBe("DEGRADED");

    const resumed = await command({ type: "RETURN_TO_AUTOMATIC" });
    expect(resumed.body.mode).toBe("AUTOMATIC");
    expect((await state()).body.mode).toBe("AUTOMATIC");
    expect((await command({ type: "RECOVER_CONTROLLER" })).status).toBe(409);
  });

  it("preempts a pending manual target for queued emergency traffic", async () => {
    const queue = new JunctionSerialQueue();
    junctionService = new JunctionService(
      prisma,
      queue,
      () => new Date("2026-12-06T12:00:00.000Z"),
    );
    app = createApp({
      junctions: junctionService,
      telemetry: new TelemetryService(
        new PrismaTelemetryRepository(prisma),
        queue,
      ),
    });

    const manual = await request(app)
      .post(`/api/junctions/${junctionId}/commands`)
      .send({ type: "MANUAL_GREEN_REQUEST", direction: "NORTH" });
    const event = await request(app)
      .post("/api/telemetry/events")
      .send({
        event_id: randomUUID(),
        junction_id: junctionId,
        event_type: "VEHICLE_ARRIVED",
        vehicle_id: "emergency-vehicle",
        vehicle_type: "EMERGENCY",
        direction: "EAST",
        sequence_no: 1,
        timestamp: new Date().toISOString(),
      });
    expect(event.status).toBe(200);

    await junctionService.tick(junctionId);
    const preempted = await request(app).get(
      `/api/junctions/${junctionId}/state`,
    );
    expect(preempted.body.mode).toBe("EMERGENCY");
    expect(preempted.body.controller.active_command_id).toBe(
      manual.body.command_id,
    );

    const acknowledged = await request(app)
      .post("/api/controller/ack")
      .send({ command_id: manual.body.command_id, status: "ACK" });
    expect(acknowledged.body.status).toBe("ACKED");
    const next = await request(app).get(`/api/junctions/${junctionId}/state`);
    expect(next.body.actual_signals.NORTH).toBe("GREEN");
    expect(next.body.controller.active_command.target_phase).toBe(
      "NORTH_SOUTH_YELLOW",
    );
  }, 30_000);

  it("rejects malformed controller requests and unknown resources", async () => {
    const malformed = await request(app).post("/api/controller/ack").send({
      command_id: "cmd",
      status: "ACK",
      signal: "GREEN",
    });
    expect(malformed.status).toBe(400);

    const unknownCommand = await request(app)
      .post("/api/controller/ack")
      .send({ command_id: "missing-command", status: "ACK" });
    expect(unknownCommand.status).toBe(404);

    const unknownJunction = await request(app).get(
      "/api/junctions/missing-junction/state",
    );
    expect(unknownJunction.status).toBe(404);
  });

  it("expires manual mode from the ACK time without extending the lease", async () => {
    let currentTime = new Date("2026-12-06T12:00:00.000Z");
    const queue = new JunctionSerialQueue();
    junctionService = new JunctionService(prisma, queue, () => currentTime);
    app = createApp({
      junctions: junctionService,
      telemetry: new TelemetryService(
        new PrismaTelemetryRepository(prisma),
        queue,
      ),
    });

    const command = await request(app)
      .post(`/api/junctions/${junctionId}/commands`)
      .send({ type: "MANUAL_GREEN_REQUEST", direction: "NORTH" });
    await request(app).post("/api/controller/ack").send({
      command_id: command.body.command_id,
      status: "ACK",
    });

    const afterAck = await request(app).get(
      `/api/junctions/${junctionId}/state`,
    );
    const expiry = afterAck.body.manual_expires_at;
    currentTime = new Date(currentTime.getTime() + 30_000);
    await junctionService.tick(junctionId);
    const beforeExpiry = await request(app).get(
      `/api/junctions/${junctionId}/state`,
    );
    expect(beforeExpiry.body.manual_expires_at).toBe(expiry);
    expect(beforeExpiry.body.mode).toBe("MANUAL");

    currentTime = new Date(currentTime.getTime() + 30_000);
    await junctionService.tick(junctionId);
    const afterExpiry = await request(app).get(
      `/api/junctions/${junctionId}/state`,
    );
    expect(afterExpiry.body.mode).toBe("AUTOMATIC");
    expect(afterExpiry.body.manual_target_phase).toBeNull();
  }, 30_000);

  it("allows the configured frontend origin through CORS", async () => {
    const response = await request(app)
      .options("/api/junctions")
      .set("Origin", "http://localhost:3000")
      .set("Access-Control-Request-Method", "GET");

    expect(response.status).toBe(204);
    expect(response.headers["access-control-allow-origin"]).toBe(
      "http://localhost:3000",
    );
  });

  it("returns appended audit history", async () => {
    const response = await request(app)
      .get(`/api/junctions/${junctionId}/history`)
      .query({ event_type: "JUNCTION_CREATED" });

    expect(response.status).toBe(200);
    expect(response.body.items).toHaveLength(0);

    await request(app)
      .post(`/api/junctions/${junctionId}/commands`)
      .send({ type: "MANUAL_GREEN_REQUEST", direction: "NORTH" });
    const history = await request(app)
      .get(`/api/junctions/${junctionId}/history`)
      .query({ event_type: "MANUAL_GREEN_REQUEST" });
    expect(history.body.items).toHaveLength(1);
    expect(history.body.items[0]).toMatchObject({
      event_type: "MANUAL_GREEN_REQUEST",
      direction: "NORTH",
      mode: "MANUAL",
    });
  });

  it("runs delayed ACKs and clearance deadlines without blocking", async () => {
    let currentTime = new Date("2026-12-06T12:00:00.000Z");
    const queue = new JunctionSerialQueue();
    const junctions = new JunctionService(prisma, queue, () => currentTime);
    junctionService = junctions;
    app = createApp({
      junctions,
      telemetry: new TelemetryService(
        new PrismaTelemetryRepository(prisma),
        queue,
      ),
    });

    const first = await request(app)
      .post(`/api/junctions/${junctionId}/commands`)
      .send({ type: "MANUAL_GREEN_REQUEST", direction: "NORTH" });
    const scheduled = await request(app).post("/api/controller/ack").send({
      command_id: first.body.command_id,
      status: "DELAYED_ACK",
      delay_ms: 100,
    });
    expect(scheduled.body.status).toBe("SCHEDULED");
    expect(
      (await request(app).get(`/api/junctions/${junctionId}/state`)).body
        .actual_signals.NORTH,
    ).toBe("RED");

    currentTime = new Date(currentTime.getTime() + 100);
    await junctions.tick(junctionId);
    const afterDelayedAck = await request(app).get(
      `/api/junctions/${junctionId}/state`,
    );
    expect(afterDelayedAck.body.actual_signals.NORTH).toBe("GREEN");

    const switchRequest = await request(app)
      .post(`/api/junctions/${junctionId}/commands`)
      .send({ type: "MANUAL_GREEN_REQUEST", direction: "EAST" });
    const yellowAck = await request(app).post("/api/controller/ack").send({
      command_id: switchRequest.body.command_id,
      status: "ACK",
    });
    expect(yellowAck.body.status).toBe("ACKED");

    currentTime = new Date(currentTime.getTime() + 4_999);
    await junctions.tick(junctionId);
    let state = await request(app).get(`/api/junctions/${junctionId}/state`);
    expect(state.body.transition_stage).toBe("YELLOW_CLEARANCE");

    currentTime = new Date(currentTime.getTime() + 1);
    await junctions.tick(junctionId);
    state = await request(app).get(`/api/junctions/${junctionId}/state`);
    expect(state.body.actual_signals.NORTH).toBe("YELLOW");
    expect(state.body.controller.active_command.target_phase).toBe("ALL_RED");

    await request(app).post("/api/controller/ack").send({
      command_id: state.body.controller.active_command_id,
      status: "ACK",
    });
    currentTime = new Date(currentTime.getTime() + 2_000);
    await junctions.tick(junctionId);
    state = await request(app).get(`/api/junctions/${junctionId}/state`);
    expect(state.body.actual_signals).toEqual({
      NORTH: "RED",
      SOUTH: "RED",
      EAST: "RED",
      WEST: "RED",
    });
    expect(state.body.controller.active_command.target_phase).toBe(
      "EAST_WEST_GREEN",
    );

    await request(app).post("/api/controller/ack").send({
      command_id: state.body.controller.active_command_id,
      status: "ACK",
    });
    state = await request(app).get(`/api/junctions/${junctionId}/state`);
    expect(state.body.actual_signals.EAST).toBe("GREEN");
  }, 30_000);

  it("times out commands and invalidates pending commands during recovery", async () => {
    let currentTime = new Date("2026-12-06T12:00:00.000Z");
    const queue = new JunctionSerialQueue();
    const junctions = new JunctionService(prisma, queue, () => currentTime);
    junctionService = junctions;
    app = createApp({
      junctions,
      telemetry: new TelemetryService(
        new PrismaTelemetryRepository(prisma),
        queue,
      ),
    });

    const requestGreen = async () =>
      request(app)
        .post(`/api/junctions/${junctionId}/commands`)
        .send({ type: "MANUAL_GREEN_REQUEST", direction: "NORTH" });
    const pending = await requestGreen();
    currentTime = new Date(currentTime.getTime() + 3_000);
    await junctions.tick(junctionId);
    let state = await request(app).get(`/api/junctions/${junctionId}/state`);
    expect(state.body.mode).toBe("FAIL_SAFE");
    expect(state.body.actual_signals.NORTH).toBe("RED");
    expect(state.body.controller.active_command.is_fail_safe).toBe(true);

    expect(
      await prisma.controllerCommand.findUniqueOrThrow({
        where: { commandId: pending.body.command_id },
      }),
    ).toMatchObject({ status: "TIMED_OUT" });

    const recoveryJunctionId = `recovery-${randomUUID()}`;
    extraJunctionIds.push(recoveryJunctionId);
    await prisma.junction.create({
      data: { id: recoveryJunctionId, name: "Recovery Test Junction" },
    });
    const recoveryCommand = await request(app)
      .post(`/api/junctions/${recoveryJunctionId}/commands`)
      .send({ type: "MANUAL_GREEN_REQUEST", direction: "NORTH" });
    await junctions.recover(recoveryJunctionId);
    state = await request(app).get(
      `/api/junctions/${recoveryJunctionId}/state`,
    );
    expect(state.body.mode).toBe("FAIL_SAFE");
    expect(state.body.actual_signals.NORTH).toBe("RED");
    expect(state.body.controller.active_command.is_fail_safe).toBe(true);
    expect(state.body.controller.active_command_id).not.toBe(
      recoveryCommand.body.command_id,
    );
    expect(
      await prisma.controllerCommand.findUniqueOrThrow({
        where: { commandId: recoveryCommand.body.command_id },
      }),
    ).toMatchObject({ status: "OBSOLETE" });
  }, 30_000);
});
