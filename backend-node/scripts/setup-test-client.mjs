import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const prismaCli = path.resolve(path.dirname(require.resolve("prisma/package.json")), "build/index.js");

const sqliteSchemaPath = path.resolve("prisma/schema.prisma");
const tempSchemaPath = path.resolve("node_modules/.test-sqlite.prisma");
const outDir = path.resolve("node_modules/.prisma-test-client");
const testDbPath = path.resolve("prisma/test.db").replace(/\\/g, "/");

const content = fs.readFileSync(sqliteSchemaPath, "utf8");
const testContent = content.replace(
  /provider\s*=\s*"prisma-client-js"/,
  `provider = "prisma-client-js"\n  output   = "${outDir.replace(/\\/g, "/")}"`
);

fs.mkdirSync(path.dirname(tempSchemaPath), { recursive: true });
fs.writeFileSync(tempSchemaPath, testContent, "utf8");

try {
  execFileSync(process.execPath, [prismaCli, "generate", "--schema", tempSchemaPath], {
    stdio: "inherit",
  });
  execFileSync(
    process.execPath,
    [prismaCli, "db", "push", "--schema", sqliteSchemaPath, "--skip-generate"],
    {
      stdio: "inherit",
      env: { ...process.env, DATABASE_URL: `file:${testDbPath}` },
    }
  );
} finally {
  if (fs.existsSync(tempSchemaPath)) fs.unlinkSync(tempSchemaPath);
}
