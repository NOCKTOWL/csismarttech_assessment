import { Router, type NextFunction, type Response } from "express";
import { z } from "zod";
import {
  ControllerCommandNotFoundError,
  JunctionNotFoundError,
} from "../application/errors.js";
import { JunctionService } from "../application/junction.service.js";

const replySchema = z.discriminatedUnion("status", [
  z.object({ command_id: z.string().trim().min(1), status: z.literal("ACK") }).strict(),
  z
    .object({
      command_id: z.string().trim().min(1),
      status: z.literal("NACK"),
      reason: z.string().trim().min(1).max(256).optional(),
    })
    .strict(),
  z
    .object({ command_id: z.string().trim().min(1), status: z.literal("OFFLINE") })
    .strict(),
  z
    .object({
      command_id: z.string().trim().min(1),
      status: z.literal("DELAYED_ACK"),
      delay_ms: z.number().int().min(1).max(30_000),
    })
    .strict(),
]);

export function createControllerRouter(service: JunctionService): Router {
  const router = Router();

  router.post("/simulation", async (request, response, next) => {
    const parsed = z
      .object({ junction_id: z.string().min(1), auto_ack: z.boolean() })
      .strict()
      .safeParse(request.body);
    if (!parsed.success) {
      return response.status(400).json({
        error: { code: "INVALID_SIMULATION", message: "junction_id and auto_ack are required" },
      });
    }
    try {
      await service.setAutoAck(parsed.data.junction_id, parsed.data.auto_ack);
      return response.json({ auto_ack: parsed.data.auto_ack });
    } catch (error) {
      if (error instanceof JunctionNotFoundError) {
        return response.status(404).json({
          error: { code: "JUNCTION_NOT_FOUND", message: "Unknown junction" },
        });
      }
      return next(error);
    }
  });

  router.post("/ack", async (request, response, next) => {
    const parsed = replySchema.safeParse(request.body);
    if (!parsed.success) {
      return response.status(400).json({
        error: {
          code: "INVALID_CONTROLLER_RESPONSE",
          message: parsed.error.issues
            .map((issue) => issue.message)
            .join("; "),
        },
      });
    }
    const body = parsed.data;
    const reply =
      body.status === "DELAYED_ACK"
        ? { status: body.status, delayMs: body.delay_ms }
        : body.status === "NACK"
          ? {
              status: body.status,
              ...(body.reason ? { reason: body.reason } : {}),
            }
          : { status: body.status };
    try {
      return response.json(
        await service.controllerResponse(body.command_id, reply),
      );
    } catch (error) {
      if (error instanceof ControllerCommandNotFoundError) {
        return response.status(404).json({
          error: {
            code: "COMMAND_NOT_FOUND",
            message: "Unknown controller command",
          },
        });
      }
      return next(error);
    }
  });

  return router;
}
