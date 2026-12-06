import { Router, type NextFunction, type Response } from "express";
import { z } from "zod";
import { DIRECTIONS, OPERATING_MODES } from "../domain/types.js";
import {
  JunctionConflictError,
  JunctionNotFoundError,
} from "../application/errors.js";
import { JunctionService } from "../application/junction.service.js";

const directionSchema = z.enum(DIRECTIONS);
const modeSchema = z.enum(OPERATING_MODES);
const createJunctionSchema = z
  .object({
    id: z.string().trim().min(1).max(128).optional(),
    name: z.string().trim().min(1).max(128),
  })
  .strict();
const commandSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("MANUAL_GREEN_REQUEST"),
      direction: directionSchema,
    })
    .strict(),
  z.object({ type: z.literal("RETURN_TO_AUTOMATIC") }).strict(),
  z.object({ type: z.literal("RECOVER_CONTROLLER") }).strict(),
]);
const historySchema = z
  .object({
    event_type: z.string().trim().min(1).optional(),
    direction: directionSchema.optional(),
    mode: modeSchema.optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    before: z.iso.datetime().optional(),
    cursor: z.iso.datetime().optional(),
  })
  .strict();

export function createJunctionRouter(service: JunctionService): Router {
  const router = Router();

  router.get("/", async (_request, response, next) => {
    try {
      return response.json(await service.list());
    } catch (error) {
      return next(error);
    }
  });

  router.post("/", async (request, response, next) => {
    const parsed = createJunctionSchema.safeParse(request.body);
    if (!parsed.success) {
      return response.status(400).json({
        error: {
          code: "INVALID_JUNCTION",
          message: parsed.error.issues.map((issue) => issue.message).join("; "),
        },
      });
    }
    try {
      return response.status(201).json(await service.create(parsed.data));
    } catch (error) {
      return sendKnownError(error, response, next);
    }
  });

  router.delete("/:id", async (request, response, next) => {
    try {
      await service.archive(request.params.id);
      return response.sendStatus(204);
    } catch (error) {
      return sendKnownError(error, response, next);
    }
  });

  router.get("/:id/state", async (request, response, next) => {
    try {
      return response.json(await service.getSharedState(request.params.id));
    } catch (error) {
      return sendKnownError(error, response, next);
    }
  });

  router.post("/:id/commands", async (request, response, next) => {
    const parsed = commandSchema.safeParse(request.body);
    if (!parsed.success) {
      return response.status(400).json({
        error: {
          code: "INVALID_COMMAND",
          message: parsed.error.issues.map((issue) => issue.message).join("; "),
        },
      });
    }
    try {
      const result = await service.command(request.params.id, parsed.data);
      return response
        .status(result.transition_status === "PENDING" ? 202 : 200)
        .json(result);
    } catch (error) {
      return sendKnownError(error, response, next);
    }
  });

  router.get("/:id/history", async (request, response, next) => {
    const parsed = historySchema.safeParse(request.query);
    if (!parsed.success) {
      return response.status(400).json({
        error: {
          code: "INVALID_QUERY",
          message: parsed.error.issues.map((issue) => issue.message).join("; "),
        },
      });
    }
    try {
      const query = parsed.data;
      const cursor = query.cursor ?? query.before;
      return response.json(
        await service.history(request.params.id, {
          eventType: query.event_type,
          direction: query.direction,
          mode: query.mode,
          limit: query.limit,
          before: cursor ? new Date(cursor) : undefined,
        }),
      );
    } catch (error) {
      return sendKnownError(error, response, next);
    }
  });

  return router;
}

function sendKnownError(
  error: unknown,
  response: Response,
  next: NextFunction,
) {
  if (error instanceof JunctionNotFoundError) {
    return response.status(404).json({
      error: { code: "JUNCTION_NOT_FOUND", message: "Unknown junction" },
    });
  }
  if (error instanceof JunctionConflictError) {
    return response.status(409).json({
      error: { code: "JUNCTION_CONFLICT", message: error.message },
    });
  }
  return next(error);
}
