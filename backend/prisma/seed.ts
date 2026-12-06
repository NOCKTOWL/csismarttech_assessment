import { prisma } from "../src/infrastructure/prisma/client.js";

try {
  await prisma.junction.upsert({
    where: { id: "junction-a" },
    update: {},
    create: {
      id: "junction-a",
      name: "Junction A",
    },
  });
} finally {
  await prisma.$disconnect();
}
