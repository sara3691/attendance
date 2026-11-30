import "../config/env.js";
import { ensureDatabaseIndexes, prisma } from "../db/prisma.js";
import { createUserWithRole } from "../modules/accounts/auth.service.js";
import { RoleChoices } from "../modules/accounts/permissions.js";

async function main() {
  await ensureDatabaseIndexes();
  const username = process.env.ADMIN_USERNAME || "admin";
  const email = process.env.ADMIN_EMAIL || "admin@unipulse.edu";
  const fullName = process.env.ADMIN_FULL_NAME || "Super Admin";
  const password = process.env.ADMIN_PASSWORD || "StrongAdminPass!123";

  const existing = await prisma.user.findFirst({ where: { username } });
  if (existing) {
    console.log(`Superuser '${username}' already exists.`);
    return;
  }

  const user = await createUserWithRole({
    username,
    email,
    full_name: fullName,
    password,
    role: RoleChoices.SUPER_ADMIN,
  });
  console.log(`Created SUPER_ADMIN '${user.username}' (${user.email}).`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
