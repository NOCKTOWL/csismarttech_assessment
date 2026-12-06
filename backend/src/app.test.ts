import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { createApplicationServices } from "./application/services.js";
import { prisma } from "./infrastructure/prisma/client.js";

const app = createApp(createApplicationServices(prisma));

afterAll(async () => {
  await prisma.$disconnect();
});

describe("GET /health", () => {
  it("reports that the backend process is running", async () => {
    const response = await request(app).get("/health");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: "ok" });
  });
});
