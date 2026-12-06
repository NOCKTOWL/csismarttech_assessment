import { randomUUID } from "node:crypto";
import { z } from "zod";
import { Prisma, type PrismaClient } from "../generated/prisma/client.js";
import { assertSafePhase } from "../domain/safety-rules.js";
import {
  greenPhaseForGroup,
  phaseGroupForDirection,
  signalsForPhase,
} from "../domain/phases.js";
import {
  effectiveLastServedAt,
  scoreBreakdown,
  selectScheduledPhase,
  type ScheduledVehicle,
} from "../domain/scheduler.js";
import {
  planTransition,
  type TransitionPlan,
  type TransitionState,
} from "../domain/state-machine.js";
import {
  CONTROLLER_STATUSES,
  DIRECTIONS,
  OPERATING_MODES,
  SIGNAL_PHASES,
  TRANSITION_STAGES,
  VEHICLE_TYPES,
  type Direction,
  type GreenPhase,
  type OperatingMode,
  type SignalPhase,
} from "../domain/types.js";
import {
  ControllerCommandNotFoundError,
  JunctionConflictError,
  JunctionNotFoundError,
} from "./errors.js";
import type { JunctionSerialQueue } from "../infrastructure/concurrency/junction-serial-queue.js";

const directionSchema = z.enum(DIRECTIONS);
const vehicleTypeSchema = z.enum(VEHICLE_TYPES);
const phaseSchema = z.enum(SIGNAL_PHASES);
const greenPhaseSchema = z.enum([
  "NORTH_SOUTH_GREEN",
  "EAST_WEST_GREEN",
]);
const modeSchema = z.enum(OPERATING_MODES);
const stageSchema = z.enum(TRANSITION_STAGES);
const controllerStatusSchema = z.enum(CONTROLLER_STATUSES);

const CONTROLLER_TIMEOUT_MS = 3_000;
const MANUAL_LEASE_MS = 60_000;
const MIN_GREEN_MS = 10_000;
const ALL_RED_HOLD_MS = 2_000;
const SIMULATED_ACK_DELAY_MS = 150;

type JunctionRecord = {
  id: string;
  name: string;
  mode: string;
  desiredPhase: string;
  actualPhase: string;
  transitionStage: string;
  transitionTargetPhase: string | null;
  transitionDueAt: Date | null;
  controllerStatus: string;
  activeCommandId: string | null;
  manualTargetPhase: string | null;
  manualExpiresAt: Date | null;
  northSouthLastServedAt: Date | null;
  eastWestLastServedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

type CommandRecord = {
  commandId: string;
  junctionId: string;
  targetPhase: string;
  status: string;
  isFailSafe: boolean;
  sentAt: Date;
  timeoutAt: Date;
  ackDueAt: Date | null;
  acknowledgedAt: Date | null;
  failureReason: string | null;
};

type ControllerReply =
  | { status: "ACK" }
  | { status: "NACK"; reason?: string }
  | { status: "OFFLINE" }
  | { status: "DELAYED_ACK"; delayMs: number };

export type JunctionIntent =
  | { type: "MANUAL_GREEN_REQUEST"; direction: Direction }
  | { type: "RETURN_TO_AUTOMATIC" }
  | { type: "RECOVER_CONTROLLER" };

export interface HistoryFilters {
  eventType?: string;
  direction?: Direction;
  mode?: OperatingMode;
  limit: number;
  before?: Date;
}

export class JunctionService {
  private readonly manualAck = new Set<string>();

  constructor(
    private readonly prisma: PrismaClient,
    private readonly queue: JunctionSerialQueue,
    private readonly now: () => Date = () => new Date(),
    private readonly defaultAutoAck = true,
  ) {}

  isAutoAck(junctionId: string): boolean {
    return this.defaultAutoAck && !this.manualAck.has(junctionId);
  }

  async setAutoAck(junctionId: string, autoAck: boolean): Promise<void> {
    const exists = await this.prisma.junction.findFirst({
      where: { id: junctionId, archivedAt: null },
      select: { id: true },
    });
    if (!exists) throw new JunctionNotFoundError(junctionId);
    if (autoAck) this.manualAck.delete(junctionId);
    else this.manualAck.add(junctionId);
  }

  async list() {
    const junctions = await this.prisma.junction.findMany({
      where: { archivedAt: null },
      orderBy: { createdAt: "asc" },
      select: { id: true, name: true, mode: true },
    });
    return {
      items: junctions.map((junction) => ({
        ...junction,
        mode: modeSchema.parse(junction.mode),
      })),
    };
  }

  async create(input: { id?: string; name: string }) {
    let id: string;
    try {
      const junction = await this.prisma.$transaction(async (transaction) => {
        const created = await transaction.junction.create({
          data: input.id
            ? { id: input.id, name: input.name }
            : { name: input.name },
        });
        await this.recordAudit(
          transaction,
          created.id,
          "JUNCTION_CREATED",
          "AUTOMATIC",
          `${created.name} created`,
          null,
          { junctionId: created.id },
        );
        return created;
      });
      id = junction.id;
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        throw new JunctionConflictError("Junction ID already exists");
      }
      throw error;
    }
    return this.getState(id);
  }

  async archive(junctionId: string) {
    return this.queue.run(junctionId, () =>
      this.prisma.$transaction(async (transaction) => {
        const junction = await this.findJunction(transaction, junctionId);
        const queued = await transaction.queuedVehicle.count({
          where: { junctionId },
        });
        if (
          queued > 0 ||
          junction.mode !== "AUTOMATIC" ||
          junction.transitionStage !== "IDLE" ||
          junction.actualPhase !== "ALL_RED" ||
          junction.activeCommandId !== null
        ) {
          throw new JunctionConflictError(
            "Only an empty, automatic, idle junction at confirmed ALL_RED can be archived",
          );
        }
        const now = this.now();
        await transaction.junction.update({
          where: { id: junctionId },
          data: { archivedAt: now },
        });
        await this.recordAudit(
          transaction,
          junctionId,
          "JUNCTION_ARCHIVED",
          junction.mode,
          `${junction.name} removed from active junctions; history retained`,
          null,
          { archivedAt: now.toISOString(), lastPhase: junction.actualPhase },
        );
        return { id: junctionId, archived: true };
      }),
    );
  }

  private readonly stateReads = new Map<string, Promise<unknown>>();

  getState(junctionId: string) {
    return this.readState(junctionId);
  }

  /** For polling reads only: concurrent callers share one database read. */
  getSharedState(junctionId: string) {
    const inFlight = this.stateReads.get(junctionId);
    if (inFlight) return inFlight as ReturnType<JunctionService["readState"]>;
    const read = this.readState(junctionId).finally(() =>
      this.stateReads.delete(junctionId),
    );
    this.stateReads.set(junctionId, read);
    return read;
  }

  private async readState(junctionId: string) {
    const [junction, pendingCommand] = await Promise.all([
      this.prisma.junction.findFirst({
        where: { id: junctionId, archivedAt: null },
        include: { queuedVehicles: { orderBy: { arrivedAt: "asc" } } },
      }),
      this.prisma.controllerCommand.findFirst({
        where: { junctionId, status: "PENDING" },
        orderBy: { sentAt: "desc" },
      }),
    ]);
    if (!junction) throw new JunctionNotFoundError(junctionId);

    const activeCommand = !junction.activeCommandId
      ? null
      : pendingCommand?.commandId === junction.activeCommandId
        ? pendingCommand
        : await this.prisma.controllerCommand.findUnique({
            where: { commandId: junction.activeCommandId },
          });
    const queueFor = (direction: Direction) => {
      const vehicles = junction.queuedVehicles
        .filter((vehicle) => vehicle.direction === direction)
        .sort(
          (a, b) =>
            Number(b.vehicleType === "EMERGENCY") -
            Number(a.vehicleType === "EMERGENCY"),
        );
      return {
        count: vehicles.length,
        vehicles: vehicles.map((vehicle) => ({
          vehicle_id: vehicle.vehicleId,
          vehicle_type: vehicleTypeSchema.parse(vehicle.vehicleType),
          direction: directionSchema.parse(vehicle.direction),
          arrived_at: vehicle.arrivedAt.toISOString(),
          last_sequence_no: vehicle.lastSequenceNo,
        })),
      };
    };
    const actualPhase = phaseSchema.parse(junction.actualPhase);
    const desiredPhase = phaseSchema.parse(junction.desiredPhase);
    const nowDate = this.now();
    const scheduled: ScheduledVehicle[] = junction.queuedVehicles.map((vehicle) => ({
      vehicleId: vehicle.vehicleId,
      direction: directionSchema.parse(vehicle.direction),
      vehicleType: vehicleTypeSchema.parse(vehicle.vehicleType),
      arrivedAt: vehicle.arrivedAt,
      sequenceNo: vehicle.lastSequenceNo,
    }));
    const served = effectiveLastServedAt(
      {
        NORTH_SOUTH: junction.northSouthLastServedAt ?? undefined,
        EAST_WEST: junction.eastWestLastServedAt ?? undefined,
      },
      actualPhase,
      nowDate,
    );
    const emergencyPending = scheduled.some((v) => v.vehicleType === "EMERGENCY");
    const scheduling = {
      emergency_override: emergencyPending,
      winner: selectScheduledPhase(scheduled, served, nowDate),
      scores: {
        NORTH_SOUTH: scoreBreakdown("NORTH_SOUTH", scheduled, served, nowDate),
        EAST_WEST: scoreBreakdown("EAST_WEST", scheduled, served, nowDate),
      },
    };

    return {
      junction: { id: junction.id, name: junction.name },
      mode: modeSchema.parse(junction.mode),
      scheduling,
      actual_phase: actualPhase,
      desired_phase: desiredPhase,
      transition_stage: stageSchema.parse(junction.transitionStage),
      desired_signals: signalsForPhase(desiredPhase),
      actual_signals: signalsForPhase(actualPhase),
      queues: {
        NORTH: queueFor("NORTH"),
        SOUTH: queueFor("SOUTH"),
        EAST: queueFor("EAST"),
        WEST: queueFor("WEST"),
      },
      controller: {
        status: controllerStatusSchema.parse(junction.controllerStatus),
        auto_ack: this.isAutoAck(junction.id),
        active_command_id: junction.activeCommandId,
        active_command: activeCommand
          ? {
              command_id: activeCommand.commandId,
              target_phase: phaseSchema.parse(activeCommand.targetPhase),
              status: activeCommand.status,
              is_fail_safe: activeCommand.isFailSafe,
              sent_at: activeCommand.sentAt.toISOString(),
              timeout_at: activeCommand.timeoutAt.toISOString(),
              ack_due_at: activeCommand.ackDueAt?.toISOString() ?? null,
            }
          : null,
      },
      manual_target_phase: junction.manualTargetPhase
        ? greenPhaseSchema.parse(junction.manualTargetPhase)
        : null,
      manual_expires_at: junction.manualExpiresAt?.toISOString() ?? null,
      transition_due_at: junction.transitionDueAt?.toISOString() ?? null,
      transition_target_phase: junction.transitionTargetPhase,
      updated_at: junction.updatedAt.toISOString(),
    };
  }

  async history(junctionId: string, filters: HistoryFilters) {
    const exists = await this.prisma.junction.findUnique({
      where: { id: junctionId },
      select: { id: true },
    });
    if (!exists) throw new JunctionNotFoundError(junctionId);

    const where: Prisma.AuditLogWhereInput = { junctionId };
    if (filters.eventType) where.eventType = filters.eventType;
    if (filters.direction) where.direction = filters.direction;
    if (filters.mode) where.mode = filters.mode;
    if (filters.before) where.createdAt = { lt: filters.before };

    const records = await this.prisma.auditLog.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: filters.limit + 1,
    });
    const hasMore = records.length > filters.limit;
    const items = records.slice(0, filters.limit);
    return {
      items: items.map((record) => ({
        id: record.id,
        event_type: record.eventType,
        direction: record.direction,
        mode: modeSchema.parse(record.mode),
        message: record.message,
        details: record.details,
        created_at: record.createdAt.toISOString(),
      })),
      next_cursor:
        hasMore && items.length > 0
          ? items[items.length - 1].createdAt.toISOString()
          : null,
    };
  }

  async command(junctionId: string, intent: JunctionIntent) {
    return this.queue.run(junctionId, () =>
      this.prisma.$transaction(async (transaction) => {
        let junction = await this.findJunction(transaction, junctionId);
        const now = this.now();

        if (intent.type === "RECOVER_CONTROLLER") {
          if (modeSchema.parse(junction.mode) !== "FAIL_SAFE") {
            throw new JunctionConflictError(
              "Recovery is only available in FAIL_SAFE mode",
            );
          }
          if (junction.activeCommandId) {
            throw new JunctionConflictError(
              "A controller command is already awaiting a response",
            );
          }
          await this.enterFailSafe(
            transaction,
            junction,
            now,
            "Operator requested controller recovery",
            junction.controllerStatus,
          );
          junction = await this.findJunction(transaction, junctionId);
          await this.recordAudit(
            transaction,
            junctionId,
            "RECOVER_CONTROLLER",
            "FAIL_SAFE",
            "Operator requested controller recovery; waiting for ALL_RED confirmation",
            null,
            { commandId: junction.activeCommandId },
          );
          return {
            status: "ACCEPTED",
            mode: "FAIL_SAFE",
            transition_status: "PENDING",
            command_id: junction.activeCommandId,
          };
        }

        if (intent.type === "RETURN_TO_AUTOMATIC") {
          const currentMode = modeSchema.parse(junction.mode);
          if (currentMode === "FAIL_SAFE") {
            throw new JunctionConflictError(
              "Junction is in FAIL_SAFE; recover the controller first",
            );
          }
          const emergencyCount = await transaction.queuedVehicle.count({
            where: { junctionId, vehicleType: "EMERGENCY" },
          });
          const mode = emergencyCount > 0 ? "EMERGENCY" : "AUTOMATIC";
          junction = await transaction.junction.update({
            where: { id: junctionId },
            data: {
              mode,
              manualTargetPhase: null,
              manualExpiresAt: null,
            },
          });
          await this.recordAudit(
            transaction,
            junctionId,
            "RETURN_TO_AUTOMATIC",
            mode,
            "Operator returned junction to automatic mode",
            null,
          );
          return {
            status: "ACCEPTED",
            mode,
            transition_status:
              junction.transitionStage === "IDLE" ? "IDLE" : "PENDING",
          };
        }

        const currentMode = modeSchema.parse(junction.mode);
        const emergencyCount = await transaction.queuedVehicle.count({
          where: { junctionId, vehicleType: "EMERGENCY" },
        });
        if (
          currentMode === "DEGRADED" ||
          currentMode === "FAIL_SAFE" ||
          emergencyCount > 0
        ) {
          throw new JunctionConflictError(
            "Manual requests are unavailable while the junction is in a safety mode",
          );
        }

        const targetPhase = greenPhaseForGroup(
          phaseGroupForDirection(intent.direction),
        );
        junction = await transaction.junction.update({
          where: { id: junctionId },
          data: {
            mode: "MANUAL",
            manualTargetPhase: targetPhase,
            manualExpiresAt: null,
          },
        });
        await this.requestPhase(transaction, junction, targetPhase, now);
        junction = await this.findJunction(transaction, junctionId);
        await this.recordAudit(
          transaction,
          junctionId,
          "MANUAL_GREEN_REQUEST",
          junction.mode,
          `Operator requested ${intent.direction} green`,
          intent.direction,
          { requestedPhase: targetPhase },
        );
        return {
          status: "ACCEPTED",
          mode: modeSchema.parse(junction.mode),
          requested_phase: targetPhase,
          transition_status:
            junction.transitionStage === "IDLE" ? "IDLE" : "PENDING",
          command_id: junction.activeCommandId,
        };
      }),
    );
  }

  async controllerResponse(commandId: string, reply: ControllerReply) {
    const initial = await this.prisma.controllerCommand.findUnique({
      where: { commandId },
      select: { junctionId: true },
    });
    if (!initial) throw new ControllerCommandNotFoundError(commandId);

    return this.queue.run(initial.junctionId, () =>
      this.prisma.$transaction(async (transaction) => {
        const junction = await this.findJunction(
          transaction,
          initial.junctionId,
        );
        const command = await transaction.controllerCommand.findUnique({
          where: { commandId },
        });
        if (!command) throw new ControllerCommandNotFoundError(commandId);
        const now = this.now();

        if (
          command.status !== "PENDING" ||
          junction.activeCommandId !== commandId
        ) {
          await this.recordAudit(
            transaction,
            junction.id,
            "CONTROLLER_RESPONSE_IGNORED",
            junction.mode,
            "Ignored response for an inactive controller command",
            null,
            { commandId, response: reply.status },
          );
          return { status: "OBSOLETE", command_id: commandId };
        }

        if (now.getTime() >= command.timeoutAt.getTime()) {
          await this.timeoutCommand(transaction, junction, command, now);
          return { status: "TIMED_OUT", command_id: commandId };
        }

        if (reply.status === "DELAYED_ACK") {
          const ackDueAt = new Date(now.getTime() + reply.delayMs);
          await transaction.controllerCommand.update({
            where: { commandId },
            data: { ackDueAt },
          });
          await this.recordAudit(
            transaction,
            junction.id,
            "CONTROLLER_DELAYED_ACK",
            junction.mode,
            "Controller ACK scheduled",
            null,
            { commandId, ackDueAt: ackDueAt.toISOString() },
          );
          return {
            status: "SCHEDULED",
            command_id: commandId,
            ack_due_at: ackDueAt.toISOString(),
          };
        }

        if (reply.status === "ACK") {
          await this.acceptAck(transaction, junction, command, now);
          return { status: "ACKED", command_id: commandId };
        }

        await transaction.controllerCommand.update({
          where: { commandId },
          data: {
            status: reply.status === "OFFLINE" ? "OFFLINE" : "NACKED",
            failureReason:
              reply.status === "NACK"
                ? (reply.reason ?? "Controller rejected command")
                : "Controller reported offline",
          },
        });
        if (command.isFailSafe) {
          await this.failSafeCommandFailed(
            transaction,
            junction,
            command,
            now,
            reply.status === "OFFLINE" ? "OFFLINE" : "ONLINE",
          );
          return {
            status: "FAIL_SAFE_FAILED",
            command_id: commandId,
          };
        }

        await this.enterFailSafe(
          transaction,
          junction,
          now,
          reply.status === "NACK"
            ? (reply.reason ?? "Controller rejected command")
            : "Controller reported offline",
          reply.status === "OFFLINE" ? "OFFLINE" : "ONLINE",
        );
        return { status: "FAIL_SAFE_REQUESTED", command_id: commandId };
      }),
    );
  }

  async tickAll(): Promise<void> {
    const junctions = await this.prisma.junction.findMany({
      where: { archivedAt: null },
      select: { id: true },
    });
    await Promise.all(
      junctions.map((junction) =>
        this.queue.run(junction.id, () =>
          this.prisma.$transaction((transaction) =>
            this.tickJunction(transaction, junction.id, this.now()),
          ),
        ),
      ),
    );
  }

  async tick(junctionId: string): Promise<void> {
    await this.queue.run(junctionId, () =>
      this.prisma.$transaction((transaction) =>
        this.tickJunction(transaction, junctionId, this.now()),
      ),
    );
  }

  async recover(junctionId?: string): Promise<void> {
    const junctions = await this.prisma.junction.findMany({
      where: {
        archivedAt: null,
        ...(junctionId ? { id: junctionId } : {}),
        OR: [
          { activeCommandId: { not: null } },
          { transitionStage: { not: "IDLE" } },
        ],
      },
      select: { id: true },
    });
    await Promise.all(
      junctions.map((junction) =>
        this.queue.run(junction.id, () =>
          this.prisma.$transaction(async (transaction) => {
            const current = await this.findJunction(transaction, junction.id);
            if (
              current.activeCommandId === null &&
              current.transitionStage === "IDLE"
            ) {
              return;
            }
            if (current.activeCommandId) {
              await transaction.controllerCommand.updateMany({
                where: {
                  commandId: current.activeCommandId,
                  status: "PENDING",
                },
                data: {
                  status: "OBSOLETE",
                  failureReason: "Backend restarted during active command",
                },
              });
            }
            await this.enterFailSafe(
              transaction,
              current,
              this.now(),
              "Backend restarted during active transition",
              "PENDING",
            );
          }),
        ),
      ),
    );
  }

  private async tickJunction(
    transaction: Prisma.TransactionClient,
    junctionId: string,
    now: Date,
  ): Promise<void> {
    const junction = await this.arbitrateJunction(
      transaction,
      junctionId,
      now,
    );

    if (junction.activeCommandId) {
      const command = await transaction.controllerCommand.findUnique({
        where: { commandId: junction.activeCommandId },
      });
      if (!command || command.status !== "PENDING") {
        if (command?.isFailSafe) {
          await transaction.junction.update({
            where: { id: junctionId },
            data: {
              activeCommandId: null,
              controllerStatus: "OFFLINE",
              mode: "FAIL_SAFE",
            },
          });
          return;
        }
        await this.enterFailSafe(
          transaction,
          junction,
          now,
          "Active command state is inconsistent",
          "OFFLINE",
        );
        return;
      }

      const ackAt = command.ackDueAt
        ? command.ackDueAt.getTime()
        : this.isAutoAck(junctionId)
          ? command.sentAt.getTime() + SIMULATED_ACK_DELAY_MS
          : null;
      if (
        ackAt !== null &&
        ackAt < command.timeoutAt.getTime() &&
        now.getTime() >= ackAt
      ) {
        await this.acceptAck(transaction, junction, command, now);
        return;
      }
      if (now.getTime() >= command.timeoutAt.getTime()) {
        await this.timeoutCommand(transaction, junction, command, now);
      }
      return;
    }

    if (junction.transitionDueAt) {
      if (now.getTime() < junction.transitionDueAt.getTime()) return;
      const transition = await this.transitionState(transaction, junction);
      const plan = planTransition(transition, { type: "TICK", now });
      if (plan.error) {
        await this.enterFailSafe(
          transaction,
          junction,
          now,
          plan.error,
          "ONLINE",
        );
        return;
      }
      await this.applyPlan(transaction, junction, plan, now);
      return;
    }
  }

  private async arbitrateJunction(
    transaction: Prisma.TransactionClient,
    junctionId: string,
    now: Date,
  ): Promise<JunctionRecord> {
    let junction = await this.findJunction(transaction, junctionId);
    const currentMode = modeSchema.parse(junction.mode);
    if (currentMode === "DEGRADED" || currentMode === "FAIL_SAFE") {
      return junction;
    }

    const queued = await transaction.queuedVehicle.findMany({
      where: { junctionId },
      orderBy: { arrivedAt: "asc" },
    });
    const scheduledVehicles: ScheduledVehicle[] = queued.map((vehicle) => ({
      vehicleId: vehicle.vehicleId,
      direction: directionSchema.parse(vehicle.direction),
      vehicleType: vehicleTypeSchema.parse(vehicle.vehicleType),
      arrivedAt: vehicle.arrivedAt,
      sequenceNo: vehicle.lastSequenceNo,
    }));
    const hasEmergency = scheduledVehicles.some(
      (vehicle) => vehicle.vehicleType === "EMERGENCY",
    );
    let mode: OperatingMode = currentMode;

    if (hasEmergency) {
      mode = "EMERGENCY";
    } else if (currentMode === "EMERGENCY") {
      mode =
        junction.manualTargetPhase &&
        junction.manualExpiresAt &&
        junction.manualExpiresAt.getTime() > now.getTime()
          ? "MANUAL"
          : "AUTOMATIC";
    } else if (
      currentMode === "MANUAL" &&
      junction.manualExpiresAt &&
      junction.manualExpiresAt.getTime() <= now.getTime()
    ) {
      mode = "AUTOMATIC";
    }

    if (mode !== currentMode) {
      junction = await transaction.junction.update({
        where: { id: junctionId },
        data: {
          mode,
          ...(mode === "AUTOMATIC"
            ? { manualTargetPhase: null, manualExpiresAt: null }
            : {}),
        },
      });
      await this.recordAudit(
        transaction,
        junctionId,
        "MODE_CHANGED",
        mode,
        `Operating mode changed to ${mode}`,
        null,
      );
    }

    let targetPhase =
      mode === "MANUAL" && junction.manualTargetPhase
        ? greenPhaseSchema.parse(junction.manualTargetPhase)
        : mode === "AUTOMATIC" || mode === "EMERGENCY"
          ? selectScheduledPhase(
              scheduledVehicles,
              effectiveLastServedAt(
                {
                  NORTH_SOUTH: junction.northSouthLastServedAt ?? undefined,
                  EAST_WEST: junction.eastWestLastServedAt ?? undefined,
                },
                phaseSchema.parse(junction.actualPhase),
                now,
              ),
              now,
            )
          : null;
    if (
      targetPhase &&
      mode === "AUTOMATIC" &&
      junction.transitionStage === "IDLE" &&
      targetPhase !== junction.actualPhase
    ) {
      const servedAt =
        junction.actualPhase === "NORTH_SOUTH_GREEN"
          ? junction.northSouthLastServedAt
          : junction.actualPhase === "EAST_WEST_GREEN"
            ? junction.eastWestLastServedAt
            : null;
      if (servedAt && now.getTime() - servedAt.getTime() < MIN_GREEN_MS) {
        targetPhase = null;
      }
    }
    if (targetPhase) {
      await this.requestPhase(transaction, junction, targetPhase, now);
    } else {
      const transition = await this.transitionState(transaction, junction);
      if (transition.stage !== "IDLE" && transition.targetPhase !== null) {
        const plan = planTransition(transition, { type: "CLEAR_TARGET" });
        await this.applyPlan(transaction, junction, plan, now);
      }
    }
    return this.findJunction(transaction, junctionId);
  }

  private async requestPhase(
    transaction: Prisma.TransactionClient,
    junction: JunctionRecord,
    targetPhase: GreenPhase,
    now: Date,
  ): Promise<string | null> {
    const transition = await this.transitionState(transaction, junction);
    const plan = planTransition(transition, {
      type: "REQUEST_PHASE",
      targetPhase,
    });
    if (plan.error) {
      throw new JunctionConflictError(plan.error);
    }
    const unchanged =
      plan.command === null &&
      plan.state.actualPhase === transition.actualPhase &&
      plan.state.desiredPhase === transition.desiredPhase &&
      plan.state.stage === transition.stage &&
      plan.state.targetPhase === transition.targetPhase &&
      plan.state.pendingCommandPhase === transition.pendingCommandPhase &&
      plan.state.dueAt?.getTime() === transition.dueAt?.getTime();
    const commandId = unchanged
      ? null
      : await this.applyPlan(transaction, junction, plan, now);

    if (
      !commandId &&
      plan.state.stage === "IDLE" &&
      plan.state.actualPhase === targetPhase &&
      junction.mode === "MANUAL" &&
      junction.manualTargetPhase === targetPhase &&
      junction.manualExpiresAt === null
    ) {
      await transaction.junction.update({
        where: { id: junction.id },
        data: {
          manualExpiresAt: new Date(now.getTime() + MANUAL_LEASE_MS),
        },
      });
    }
    return commandId;
  }

  private async applyPlan(
    transaction: Prisma.TransactionClient,
    junction: JunctionRecord,
    plan: TransitionPlan,
    now: Date,
    clearActiveCommand = false,
  ): Promise<string | null> {
    if (plan.error) throw new JunctionConflictError(plan.error);
    assertSafePhase(plan.state.desiredPhase);
    assertSafePhase(plan.state.actualPhase);
    if (plan.command) {
      const commandId = randomUUID();
      await transaction.controllerCommand.create({
        data: {
          commandId,
          junctionId: junction.id,
          targetPhase: plan.command,
          status: "PENDING",
          isFailSafe: false,
          sentAt: now,
          timeoutAt: new Date(now.getTime() + CONTROLLER_TIMEOUT_MS),
        },
      });
      await transaction.junction.update({
        where: { id: junction.id },
        data: {
          actualPhase: plan.state.actualPhase,
          desiredPhase: plan.state.desiredPhase,
          transitionStage: plan.state.stage,
          transitionTargetPhase: plan.state.targetPhase,
          transitionDueAt: plan.state.dueAt,
          activeCommandId: commandId,
          controllerStatus: "PENDING",
        },
      });
      await this.recordAudit(
        transaction,
        junction.id,
        "CONTROLLER_COMMAND_SENT",
        junction.mode,
        `Requested controller phase ${plan.command}`,
        null,
        { commandId, targetPhase: plan.command },
      );
      return commandId;
    }

    await transaction.junction.update({
      where: { id: junction.id },
      data: {
        actualPhase: plan.state.actualPhase,
        desiredPhase: plan.state.desiredPhase,
        transitionStage: plan.state.stage,
        transitionTargetPhase: plan.state.targetPhase,
        transitionDueAt: plan.state.dueAt,
        activeCommandId: clearActiveCommand
          ? null
          : junction.activeCommandId,
        controllerStatus: clearActiveCommand
          ? "ONLINE"
          : junction.controllerStatus,
      },
    });
    return null;
  }

  private async acceptAck(
    transaction: Prisma.TransactionClient,
    junction: JunctionRecord,
    command: CommandRecord,
    now: Date,
  ): Promise<void> {
    await transaction.controllerCommand.update({
      where: { commandId: command.commandId },
      data: { status: "ACKED", acknowledgedAt: now, ackDueAt: null },
    });

    if (command.isFailSafe) {
      await transaction.junction.update({
        where: { id: junction.id },
        data: {
          actualPhase: "ALL_RED",
          desiredPhase: "ALL_RED",
          transitionStage: "ALL_RED_CLEARANCE",
          transitionTargetPhase: null,
          transitionDueAt: new Date(now.getTime() + ALL_RED_HOLD_MS),
          activeCommandId: null,
          controllerStatus: "ONLINE",
          mode: "DEGRADED",
        },
      });
      await this.recordAudit(
        transaction,
        junction.id,
        "FAIL_SAFE_ACKNOWLEDGED",
        "DEGRADED",
        "Controller acknowledged fail-safe ALL_RED",
        null,
        { commandId: command.commandId },
      );
      return;
    }

    const transition = await this.transitionState(transaction, junction);
    const phase = phaseSchema.parse(command.targetPhase);
    const plan = planTransition(transition, {
      type: "COMMAND_ACK",
      phase,
      acknowledgedAt: now,
    });
    if (plan.error) {
      await this.enterFailSafe(
        transaction,
        junction,
        now,
        plan.error,
        "ONLINE",
      );
      return;
    }

    await this.applyPlan(transaction, junction, plan, now, true);
    const updates: {
      manualExpiresAt?: Date | null;
      northSouthLastServedAt?: Date;
      eastWestLastServedAt?: Date;
    } = {};
    if (plan.state.stage === "IDLE" && plan.state.actualPhase === phase) {
      if (
        junction.mode === "MANUAL" &&
        junction.manualTargetPhase === phase
      ) {
        updates.manualExpiresAt = new Date(now.getTime() + MANUAL_LEASE_MS);
      }
      if (phase === "NORTH_SOUTH_GREEN") {
        updates.northSouthLastServedAt = now;
      }
      if (phase === "EAST_WEST_GREEN") {
        updates.eastWestLastServedAt = now;
      }
    }
    if (Object.keys(updates).length > 0) {
      await transaction.junction.update({
        where: { id: junction.id },
        data: updates,
      });
    }
    await this.recordAudit(
      transaction,
      junction.id,
      "CONTROLLER_ACK",
      junction.mode,
      `Controller acknowledged ${phase}`,
      null,
      { commandId: command.commandId, phase },
    );
  }

  private async timeoutCommand(
    transaction: Prisma.TransactionClient,
    junction: JunctionRecord,
    command: CommandRecord,
    now: Date,
  ): Promise<void> {
    await transaction.controllerCommand.update({
      where: { commandId: command.commandId },
      data: {
        status: "TIMED_OUT",
        failureReason: "Controller command timed out",
      },
    });
    if (command.isFailSafe) {
      await this.failSafeCommandFailed(
        transaction,
        junction,
        command,
        now,
        "OFFLINE",
      );
      return;
    }
    await this.enterFailSafe(
      transaction,
      junction,
      now,
      "Controller command timed out",
      "OFFLINE",
    );
  }

  private async enterFailSafe(
    transaction: Prisma.TransactionClient,
    junction: JunctionRecord,
    now: Date,
    reason: string,
    previousControllerStatus: string,
  ): Promise<void> {
    const commandId = randomUUID();
    await transaction.controllerCommand.create({
      data: {
        commandId,
        junctionId: junction.id,
        targetPhase: "ALL_RED",
        status: "PENDING",
        isFailSafe: true,
        sentAt: now,
        timeoutAt: new Date(now.getTime() + CONTROLLER_TIMEOUT_MS),
        failureReason: reason,
      },
    });
    await transaction.junction.update({
      where: { id: junction.id },
      data: {
        mode: "FAIL_SAFE",
        desiredPhase: "ALL_RED",
        transitionStage: "IDLE",
        transitionTargetPhase: null,
        transitionDueAt: null,
        activeCommandId: commandId,
        controllerStatus: "PENDING",
        manualTargetPhase: null,
        manualExpiresAt: null,
      },
    });
    await this.recordAudit(
      transaction,
      junction.id,
      "FAIL_SAFE_REQUESTED",
      "FAIL_SAFE",
      `Fail-safe ALL_RED requested: ${reason}`,
      null,
      { commandId, previousControllerStatus },
    );
  }

  private async failSafeCommandFailed(
    transaction: Prisma.TransactionClient,
    junction: JunctionRecord,
    command: CommandRecord,
    now: Date,
    controllerStatus: string,
  ): Promise<void> {
    await transaction.junction.update({
      where: { id: junction.id },
      data: {
        mode: "FAIL_SAFE",
        desiredPhase: "ALL_RED",
        activeCommandId: null,
        controllerStatus,
      },
    });
    await this.recordAudit(
      transaction,
      junction.id,
      "FAIL_SAFE_COMMAND_FAILED",
      "FAIL_SAFE",
      "Controller did not acknowledge fail-safe ALL_RED",
      null,
      { commandId: command.commandId, failedAt: now.toISOString() },
    );
  }

  private async transitionState(
    transaction: Prisma.TransactionClient,
    junction: JunctionRecord,
  ): Promise<TransitionState> {
    const command = junction.activeCommandId
      ? await transaction.controllerCommand.findUnique({
          where: { commandId: junction.activeCommandId },
        })
      : null;
    return {
      actualPhase: phaseSchema.parse(junction.actualPhase),
      desiredPhase: phaseSchema.parse(junction.desiredPhase),
      stage: stageSchema.parse(junction.transitionStage),
      targetPhase: junction.transitionTargetPhase
        ? greenPhaseSchema.parse(junction.transitionTargetPhase)
        : null,
      pendingCommandPhase: command
        ? phaseSchema.parse(command.targetPhase)
        : null,
      dueAt: junction.transitionDueAt,
    };
  }

  private async findJunction(
    transaction: Prisma.TransactionClient,
    junctionId: string,
  ): Promise<JunctionRecord> {
    const junction = await transaction.junction.findFirst({
      where: { id: junctionId, archivedAt: null },
    });
    if (!junction) throw new JunctionNotFoundError(junctionId);
    return junction;
  }

  private async recordAudit(
    transaction: Prisma.TransactionClient,
    junctionId: string,
    eventType: string,
    mode: string,
    message: string,
    direction: Direction | null,
    details?: Record<string, unknown>,
  ): Promise<void> {
    await transaction.auditLog.create({
      data: {
        junctionId,
        eventType,
        mode,
        message,
        direction,
        details: details ? JSON.stringify(details) : null,
      },
    });
  }
}
