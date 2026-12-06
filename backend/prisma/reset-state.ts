import { prisma } from "../src/infrastructure/prisma/client.js";

try {
  const vehicles = await prisma.queuedVehicle.deleteMany({});
  await prisma.controllerCommand.updateMany({
    where: { status: "PENDING" },
    data: { status: "OBSOLETE", failureReason: "State reset" },
  });
  const junctions = await prisma.junction.updateMany({
    data: {
      mode: "AUTOMATIC",
      desiredPhase: "ALL_RED",
      actualPhase: "ALL_RED",
      transitionStage: "IDLE",
      transitionTargetPhase: null,
      transitionDueAt: null,
      controllerStatus: "ONLINE",
      activeCommandId: null,
      manualTargetPhase: null,
      manualExpiresAt: null,
    },
  });
  console.log(`Cleared ${vehicles.count} queued vehicles, reset ${junctions.count} junctions`);
} finally {
  await prisma.$disconnect();
}
