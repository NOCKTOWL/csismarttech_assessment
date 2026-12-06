import { randomUUID } from "node:crypto";
import express, { type ErrorRequestHandler } from "express";
import { createControllerRouter } from "./routes/controller.routes.js";
import { createJunctionRouter } from "./routes/junction.routes.js";
import { createTelemetryRouter } from "./routes/telemetry.routes.js";
import type { ApplicationServices } from "./application/services.js";

export function createApp(
  services: ApplicationServices,
  options: { onMutation?: () => void } = {},
) {
  const app = express();
  const allowedOrigin = process.env.FRONTEND_ORIGIN;
  const isAllowed = (origin: string | undefined) =>
    Boolean(origin) &&
    (origin === allowedOrigin ||
      /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin as string));
  app.use((request, response, next) => {
    response.vary("Origin");
    const origin = request.headers.origin;
    if (isAllowed(origin)) {
      response.setHeader("Access-Control-Allow-Origin", origin as string);
      response.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
      response.setHeader("Access-Control-Allow-Headers", "Content-Type");
    }
    if (request.method === "OPTIONS") {
      return response.sendStatus(204);
    }
    return next();
  });
  if (options.onMutation) {
    const onMutation = options.onMutation;
    app.use((request, response, next) => {
      if (request.method !== "GET" && request.method !== "OPTIONS") {
        response.on("finish", onMutation);
      }
      next();
    });
  }
  app.use(express.json({ limit: "32kb" }));
  app.get("/health", (_request, response) => {
    response.status(200).json({ status: "ok" });
  });
  app.use("/api/junctions", createJunctionRouter(services.junctions));
  app.use("/api/telemetry", createTelemetryRouter(services.telemetry));
  app.use("/api/controller", createControllerRouter(services.junctions));

  const errorHandler: ErrorRequestHandler = (error, _request, response, _next) => {
    const errorType = getErrorType(error);
    if (errorType === "entity.parse.failed") {
      return response.status(400).json({
        error: {
          code: "INVALID_JSON",
          message: "Request body must be valid JSON",
        },
      });
    }
    if (errorType === "entity.too.large") {
      return response.status(413).json({
        error: {
          code: "REQUEST_TOO_LARGE",
          message: "Request body is too large",
        },
      });
    }
    return response.status(500).json({
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred",
      },
      request_id: randomUUID(),
    });
  };
  app.use(errorHandler);

  return app;
}

function getErrorType(error: unknown): string | null {
  if (
    typeof error === "object" &&
    error !== null &&
    "type" in error &&
    typeof error.type === "string"
  ) {
    return error.type;
  }
  return null;
}
