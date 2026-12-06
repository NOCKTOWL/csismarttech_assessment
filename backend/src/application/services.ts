import type { PrismaClient } from "../generated/prisma/client.js";
import { JunctionService } from "./junction.service.js";
import { TelemetryService } from "./telemetry.service.js";
import { JunctionSerialQueue } from "../infrastructure/concurrency/junction-serial-queue.js";
import { PrismaTelemetryRepository } from "../infrastructure/repositories/prisma-telemetry.repository.js";

export function createApplicationServices(prisma: PrismaClient) {
  const queue = new JunctionSerialQueue();
  return {
    telemetry: new TelemetryService(
      new PrismaTelemetryRepository(prisma),
      queue,
    ),
    junctions: new JunctionService(
      prisma,
      queue,
      () => new Date(),
      process.env.NODE_ENV !== "test",
    ),
  };
}

export type ApplicationServices = ReturnType<typeof createApplicationServices>;
