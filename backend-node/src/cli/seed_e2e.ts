import "../config/env.js";
import { ensureDatabaseIndexes, prisma } from "../db/prisma.js";
import { createUserWithRole, hashPassword } from "../modules/accounts/auth.service.js";
import { RoleChoices } from "../modules/accounts/permissions.js";

async function main() {
  await ensureDatabaseIndexes();

  // Ensure University & Dept exist for E2E
  let univ = await prisma.university.findFirst({ where: { code: "E2EU", is_deleted: false } });
  if (!univ) {
    univ = await prisma.university.create({
      data: { name: "E2E Tech University", code: "E2EU" },
    });
  }
  let dept = await prisma.department.findFirst({
    where: { university_id: univ.id, code: "CSE", is_deleted: false },
  });
  if (!dept) {
    dept = await prisma.department.create({
      data: { university_id: univ.id, name: "Computer Science", code: "CSE" },
    });
  }

  const existingAdmin = await prisma.user.findUnique({ where: { username: "e2eadmin" } });
  if (!existingAdmin) {
    await createUserWithRole({
      username: "e2eadmin",
      email: "e2eadmin@e2eu.edu",
      full_name: "E2E Admin",
      password: "StrongPassword!123",
      role: RoleChoices.UNIVERSITY_ADMIN,
      university_id: univ.id,
    });
  }

  const existingStaff = await prisma.user.findUnique({ where: { username: "e2estaff" } });
  if (!existingStaff) {
    const pw = await hashPassword("StrongPassword!123");
    const user = await prisma.user.create({
      data: {
        username: "e2estaff",
        email: "e2estaff@e2eu.edu",
        full_name: "E2E Teaching Staff",
        password: pw,
        role_assignments: {
          create: {
            role: RoleChoices.TEACHING_STAFF,
            university_id: univ.id,
            department_id: dept.id,
            is_active: true,
          },
        },
      },
    });
    await prisma.staffProfile.create({
      data: {
        user_id: user.id,
        university_id: univ.id,
        department_id: dept.id,
        employee_code: "E2EST1",
      },
    });
  }

  console.log("Seeded E2E users: e2eadmin, e2estaff");
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
