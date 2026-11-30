import { env } from "./config/env.js";
import { ensureDatabaseIndexes, prisma } from "./db/prisma.js";
import { buildApp } from "./app.js";

async function start() {
  await ensureDatabaseIndexes();
  const app = await buildApp();

  const shutdown = async () => {
    await app.close();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  try {
    await app.listen({ port: env.port, host: env.host });
  } catch (err) {
    app.log.error(err);
    await prisma.$disconnect();
    process.exit(1);
  }
}

start();
