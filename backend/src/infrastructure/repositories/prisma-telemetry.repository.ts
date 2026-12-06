import { Prisma, type PrismaClient } from "../../generated/prisma/client.js";
import type { TelemetryEvent } from "../../domain/types.js";
import { JunctionNotFoundError } from "../../application/errors.js";
import type {
  TelemetryResult,
  TelemetryStore,
} from "../../application/telemetry.service.js";

export class PrismaTelemetryRepository implements TelemetryStore {
  constructor(private readonly prisma: PrismaClient) {}

  async ingest(event: TelemetryEvent): Promise<TelemetryResult> {
    try {
      return await this.prisma.$transaction((transaction) =>
        this.ingestTransaction(transaction, event),
      );
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        const duplicate = await this.prisma.telemetryEvent.findUnique({
          where: { eventId: event.eventId },
          select: { eventId: true },
        });
        if (duplicate) return { status: "DUPLICATE", eventId: event.eventId };
      }
      throw error;
    }
  }

  private async ingestTransaction(
    transaction: Prisma.TransactionClient,
    event: TelemetryEvent,
  ): Promise<TelemetryResult> {
    const junction = await transaction.junction.findFirst({
      where: { id: event.junctionId, archivedAt: null },
    });
    if (!junction) throw new JunctionNotFoundError(event.junctionId);

    const duplicate = await transaction.telemetryEvent.findUnique({
      where: { eventId: event.eventId },
      select: { eventId: true },
    });
    if (duplicate) return { status: "DUPLICATE", eventId: event.eventId };

    const cursor = await transaction.vehicleSequenceCursor.findUnique({
      where: {
        junctionId_vehicleId: {
          junctionId: event.junctionId,
          vehicleId: event.vehicleId,
        },
      },
    });

    if (cursor && event.sequenceNo <= cursor.lastSequenceNo) {
      await this.recordEvent(transaction, event, junction.mode, "STALE");
      return this.result(
        transaction,
        event,
        "STALE",
        junction.mode,
      );
    }

    let status: TelemetryResult["status"] = "ACCEPTED";
    if (event.eventType === "VEHICLE_ARRIVED") {
      const queued = await transaction.queuedVehicle.findUnique({
        where: {
          junctionId_vehicleId: {
            junctionId: event.junctionId,
            vehicleId: event.vehicleId,
          },
        },
      });

      if (queued) {
        await transaction.queuedVehicle.update({
          where: { id: queued.id },
          data: { lastSequenceNo: event.sequenceNo },
        });
      } else {
        await transaction.queuedVehicle.create({
          data: {
            junctionId: event.junctionId,
            vehicleId: event.vehicleId,
            direction: event.direction,
            vehicleType: event.vehicleType,
            arrivedAt: event.timestamp,
            lastSequenceNo: event.sequenceNo,
          },
        });
      }
    } else {
      const removed = await transaction.queuedVehicle.deleteMany({
        where: {
          junctionId: event.junctionId,
          vehicleId: event.vehicleId,
        },
      });
      if (removed.count === 0) status = "NOT_QUEUED";
    }

    await transaction.vehicleSequenceCursor.upsert({
      where: {
        junctionId_vehicleId: {
          junctionId: event.junctionId,
          vehicleId: event.vehicleId,
        },
      },
      create: {
        junctionId: event.junctionId,
        vehicleId: event.vehicleId,
        lastSequenceNo: event.sequenceNo,
      },
      update: { lastSequenceNo: event.sequenceNo },
    });
    await this.recordEvent(transaction, event, junction.mode, status);
    return this.result(transaction, event, status, junction.mode);
  }

  private async recordEvent(
    transaction: Prisma.TransactionClient,
    event: TelemetryEvent,
    mode: string,
    disposition: TelemetryResult["status"],
  ): Promise<void> {
    await transaction.telemetryEvent.create({
      data: {
        eventId: event.eventId,
        junctionId: event.junctionId,
        vehicleId: event.vehicleId,
        eventType: event.eventType,
        vehicleType: event.vehicleType,
        direction: event.direction,
        sequenceNo: event.sequenceNo,
        occurredAt: event.timestamp,
        disposition,
      },
    });
    await transaction.auditLog.create({
      data: {
        junctionId: event.junctionId,
        eventType: event.eventType,
        direction: event.direction,
        mode,
        message:
          event.eventType === "VEHICLE_ARRIVED"
            ? `${event.vehicleType} ${event.vehicleId} arrived`
            : `${event.vehicleType} ${event.vehicleId} cleared`,
        details: JSON.stringify({
          eventId: event.eventId,
          sequenceNo: event.sequenceNo,
          disposition,
        }),
      },
    });
  }

  private async result(
    transaction: Prisma.TransactionClient,
    event: TelemetryEvent,
    status: TelemetryResult["status"],
    mode: string,
  ): Promise<TelemetryResult> {
    const queueCount = await transaction.queuedVehicle.count({
      where: {
        junctionId: event.junctionId,
        direction: event.direction,
      },
    });
    return { status, eventId: event.eventId, queueCount, mode };
  }
}
