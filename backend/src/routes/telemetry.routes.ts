import { Router } from "express";
import { z } from "zod";
import { JunctionNotFoundError } from "../application/errors.js";
import { TelemetryService } from "../application/telemetry.service.js";

const telemetryEventSchema = z
  .object({
    event_id: z.string().trim().min(1).max(128),
    junction_id: z.string().trim().min(1).max(128),
    event_type: z.enum(["VEHICLE_ARRIVED", "VEHICLE_CLEARED"]),
    vehicle_id: z.string().trim().min(1).max(128),
    vehicle_type: z.enum([
      "EMERGENCY",
      "TRUCK",
      "FORKLIFT",
      "EMPLOYEE_VEHICLE",
    ]),
    direction: z.enum(["NORTH", "SOUTH", "EAST", "WEST"]),
    sequence_no: z.number().int().nonnegative(),
    timestamp: z.iso.datetime(),
  })
  .strict();

export function createTelemetryRouter(service: TelemetryService): Router {
  const router = Router();

  router.post("/events", async (request, response, next) => {
    const parsed = telemetryEventSchema.safeParse(request.body);
    if (!parsed.success) {
      const message = parsed.error.issues
        .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
        .join("; ");
      return response.status(400).json({
        error: {
          code: "INVALID_TELEMETRY",
          message,
        },
      });
    }

    const body = parsed.data;
    try {
      const result = await service.ingest({
        eventId: body.event_id,
        junctionId: body.junction_id,
        eventType: body.event_type,
        vehicleId: body.vehicle_id,
        vehicleType: body.vehicle_type,
        direction: body.direction,
        sequenceNo: body.sequence_no,
        timestamp: new Date(body.timestamp),
      });
      return response.status(200).json({
        status: result.status,
        event_id: result.eventId,
        ...(result.queueCount === undefined
          ? {}
          : { queue_count: result.queueCount }),
        ...(result.mode === undefined ? {} : { mode: result.mode }),
      });
    } catch (error) {
      if (error instanceof JunctionNotFoundError) {
        return response.status(404).json({
          error: {
            code: "JUNCTION_NOT_FOUND",
            message: "Unknown junction",
          },
        });
      }
      return next(error);
    }
  });

  return router;
}
