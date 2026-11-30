import fs from "node:fs";
import path from "node:path";

const sqliteSchemaPath = path.resolve("prisma/schema.prisma");
const pgSchemaPath = path.resolve("prisma/schema.postgresql.prisma");

const content = fs.readFileSync(sqliteSchemaPath, "utf8");
const pgContent = content
  .replace(/provider\s*=\s*"sqlite"/, 'provider = "postgresql"')
  .replace(/url\s*=\s*env\("DATABASE_URL"\)/, 'url      = env("POSTGRES_URL")');

fs.writeFileSync(pgSchemaPath, pgContent, "utf8");
console.log("Generated prisma/schema.postgresql.prisma from prisma/schema.prisma");
