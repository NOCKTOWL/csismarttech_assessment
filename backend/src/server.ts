import { createApp } from "./app.js";
import { createApplicationServices } from "./application/services.js";
import { prisma } from "./infrastructure/prisma/client.js";
import { LiveFeed } from "./transport/live-feed.js";
import { JunctionWorker } from "./workers/junction-worker.js";

const port = Number(process.env.PORT ?? 4000);
if (!Number.isInteger(port) || port < 1 || port > 65_535) {
  throw new Error("PORT must be an integer between 1 and 65535");
}

const services = createApplicationServices(prisma);
console.log("[STARTUP] Starting junction recovery...");
await services.junctions.recover();
console.log("[STARTUP] Junction recovery completed.");
const worker = new JunctionWorker(services.junctions);
worker.start();
let feed: LiveFeed | null = null;
const app = createApp(services, {
  onMutation: () => {
    worker.kick();
    void feed?.poke();
  },
});

const server = app.listen(port, () => {
  console.log(`Factory interlock API listening on port ${port}`);
});
feed = new LiveFeed(server, services.junctions);

server.on("error", (error) => {
  console.error(error);
  worker.stop();
  void prisma.$disconnect().finally(() => {
    process.exitCode = 1;
  });
});

server.on("close", () => {
  feed?.close();
  worker.stop();
  void prisma.$disconnect();
});
