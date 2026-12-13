import { createApp } from "./app.js";
import { createApplicationServices } from "./application/services.js";
import { prisma } from "./infrastructure/prisma/client.js";
import { LiveFeed } from "./transport/live-feed.js";
import { JunctionWorker } from "./workers/junction-worker.js";

const port = Number(process.env.PORT ?? 4000);

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("Invalid PORT");
}

const services = createApplicationServices(prisma);
const worker = new JunctionWorker(services.junctions);

let feed: LiveFeed | null = null;

const app = createApp(services, {
  onMutation: () => {
    worker.kick();
    void feed?.poke();
  },
});

app.get("/health", (_req, res) => {
  res.status(200).json({ status: "ok" });
});

const server = app.listen(port, "0.0.0.0", () => {
  console.log(`API listening on port ${port}`);

  void initialize();
});

feed = new LiveFeed(server, services.junctions);

async function initialize() {
  try {
    console.log("[STARTUP] Recovery started");

    await services.junctions.recover();

    console.log("[STARTUP] Recovery completed");

    worker.start();

    console.log("[STARTUP] Worker started");
  } catch (error) {
    console.error("[STARTUP] Initialization failed:", error);

    feed?.close();
    worker.stop();

    server.close(() => {
      void prisma.$disconnect().finally(() => {
        process.exit(1);
      });
    });
  }
}

server.on("error", (error) => {
  console.error("[SERVER ERROR]", error);
  worker.stop();
  feed?.close();

  void prisma.$disconnect().finally(() => {
    process.exitCode = 1;
  });
});

server.on("close", () => {
  feed?.close();
  worker.stop();
  void prisma.$disconnect();
});