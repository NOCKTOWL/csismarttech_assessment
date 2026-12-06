-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "Junction" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'AUTOMATIC',
    "desiredPhase" TEXT NOT NULL DEFAULT 'ALL_RED',
    "actualPhase" TEXT NOT NULL DEFAULT 'ALL_RED',
    "transitionStage" TEXT NOT NULL DEFAULT 'IDLE',
    "transitionTargetPhase" TEXT,
    "transitionDueAt" TIMESTAMP(3),
    "controllerStatus" TEXT NOT NULL DEFAULT 'ONLINE',
    "activeCommandId" TEXT,
    "manualTargetPhase" TEXT,
    "manualExpiresAt" TIMESTAMP(3),
    "northSouthLastServedAt" TIMESTAMP(3),
    "eastWestLastServedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Junction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QueuedVehicle" (
    "id" TEXT NOT NULL,
    "junctionId" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "vehicleType" TEXT NOT NULL,
    "arrivedAt" TIMESTAMP(3) NOT NULL,
    "lastSequenceNo" INTEGER NOT NULL,

    CONSTRAINT "QueuedVehicle_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VehicleSequenceCursor" (
    "junctionId" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "lastSequenceNo" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VehicleSequenceCursor_pkey" PRIMARY KEY ("junctionId","vehicleId")
);

-- CreateTable
CREATE TABLE "TelemetryEvent" (
    "eventId" TEXT NOT NULL,
    "junctionId" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "vehicleType" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "sequenceNo" INTEGER NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "disposition" TEXT NOT NULL,

    CONSTRAINT "TelemetryEvent_pkey" PRIMARY KEY ("eventId")
);

-- CreateTable
CREATE TABLE "ControllerCommand" (
    "commandId" TEXT NOT NULL,
    "junctionId" TEXT NOT NULL,
    "targetPhase" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "isFailSafe" BOOLEAN NOT NULL DEFAULT false,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "timeoutAt" TIMESTAMP(3) NOT NULL,
    "ackDueAt" TIMESTAMP(3),
    "acknowledgedAt" TIMESTAMP(3),
    "failureReason" TEXT,

    CONSTRAINT "ControllerCommand_pkey" PRIMARY KEY ("commandId")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" TEXT NOT NULL,
    "junctionId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "direction" TEXT,
    "mode" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "details" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "QueuedVehicle_junctionId_direction_idx" ON "QueuedVehicle"("junctionId", "direction");

-- CreateIndex
CREATE UNIQUE INDEX "QueuedVehicle_junctionId_vehicleId_key" ON "QueuedVehicle"("junctionId", "vehicleId");

-- CreateIndex
CREATE INDEX "TelemetryEvent_junctionId_vehicleId_sequenceNo_idx" ON "TelemetryEvent"("junctionId", "vehicleId", "sequenceNo");

-- CreateIndex
CREATE INDEX "ControllerCommand_junctionId_status_idx" ON "ControllerCommand"("junctionId", "status");

-- CreateIndex
CREATE INDEX "AuditLog_junctionId_createdAt_idx" ON "AuditLog"("junctionId", "createdAt");

-- AddForeignKey
ALTER TABLE "QueuedVehicle" ADD CONSTRAINT "QueuedVehicle_junctionId_fkey" FOREIGN KEY ("junctionId") REFERENCES "Junction"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VehicleSequenceCursor" ADD CONSTRAINT "VehicleSequenceCursor_junctionId_fkey" FOREIGN KEY ("junctionId") REFERENCES "Junction"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TelemetryEvent" ADD CONSTRAINT "TelemetryEvent_junctionId_fkey" FOREIGN KEY ("junctionId") REFERENCES "Junction"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ControllerCommand" ADD CONSTRAINT "ControllerCommand_junctionId_fkey" FOREIGN KEY ("junctionId") REFERENCES "Junction"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_junctionId_fkey" FOREIGN KEY ("junctionId") REFERENCES "Junction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
