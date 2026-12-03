import "../config/env.js";
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { getCalendarWeekday, getUniversityToday } from "../common/timezone.js";
import { ensureDatabaseIndexes, prisma } from "../db/prisma.js";
import { hashPassword } from "../modules/accounts/auth.service.js";
import { RoleChoices, type AuthenticatedUser } from "../modules/accounts/permissions.js";
import { AuditAction } from "../modules/audit/audit.service.js";
import {
  createAssessmentCycle,
  finalizeAssessmentCycle,
  saveTestMarks,
} from "../modules/internal_assessment/assessment.service.js";
import { createRuleVersion, defaultRuleConfig } from "../modules/rules_engine/rules.service.js";

function addDays(dateStr: string, delta: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d! + delta));
  return dt.toISOString().slice(0, 10);
}

function findNearestPastWeekday(fromDate: string, targetWeekday: number): string {
  for (let i = 1; i <= 14; i++) {
    const candidate = addDays(fromDate, -i);
    if (getCalendarWeekday(candidate) === targetWeekday) return candidate;
  }
  return addDays(fromDate, -7);
}

function findNearestFutureWeekday(fromDate: string, targetWeekday: number): string {
  for (let i = 1; i <= 14; i++) {
    const candidate = addDays(fromDate, i);
    if (getCalendarWeekday(candidate) === targetWeekday) return candidate;
  }
  return addDays(fromDate, 7);
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

const DEMO_PASSWORD = process.env.DEMO_PASSWORD || "CampusDemo#2026!";

const STUDENTS_DATA: Array<{
  section: "CSE-A" | "CSE-B" | "ECE-A" | "IT-A";
  regNo: string;
  roll: string;
  name: string;
  dob: string;
  phone: string;
  guardian: string;
  hostel: string;
  lowAttendance?: boolean;
}> = [
  // CSE-A (15 students)
  { section: "CSE-A", regNo: "24BCS001", roll: "01", name: "Aadhav Subramanian", dob: "2006-03-14", phone: "+91-9842210101", guardian: "Subramanian V", hostel: "Day Scholar" },
  { section: "CSE-A", regNo: "24BCS002", roll: "02", name: "Abhinaya Murugesan", dob: "2006-05-22", phone: "+91-9842210102", guardian: "Murugesan K", hostel: "Women's Hostel" },
  { section: "CSE-A", regNo: "24BCS003", roll: "03", name: "Akash Rajendran", dob: "2005-11-08", phone: "+91-9842210103", guardian: "Rajendran S", hostel: "Men's Hostel" },
  { section: "CSE-A", regNo: "24BCS004", roll: "04", name: "Ananya Krishnamurthy", dob: "2006-01-19", phone: "+91-9842210104", guardian: "Krishnamurthy R", hostel: "Day Scholar" },
  { section: "CSE-A", regNo: "24BCS005", roll: "05", name: "Bharath Kumar S", dob: "2006-07-03", phone: "+91-9842210105", guardian: "Selvakumar P", hostel: "Men's Hostel" },
  { section: "CSE-A", regNo: "24BCS006", roll: "06", name: "Deepika Chandrasekar", dob: "2006-02-27", phone: "+91-9842210106", guardian: "Chandrasekar M", hostel: "Women's Hostel" },
  { section: "CSE-A", regNo: "24BCS007", roll: "07", name: "Dinesh Karthick V", dob: "2005-12-15", phone: "+91-9842210107", guardian: "Venkatesh T", hostel: "Day Scholar", lowAttendance: true },
  { section: "CSE-A", regNo: "24BCS008", roll: "08", name: "Harini Balasubramanian", dob: "2006-04-11", phone: "+91-9842210108", guardian: "Balasubramanian N", hostel: "Day Scholar" },
  { section: "CSE-A", regNo: "24BCS009", roll: "09", name: "Harish Natarajan", dob: "2006-08-29", phone: "+91-9842210109", guardian: "Natarajan G", hostel: "Men's Hostel" },
  { section: "CSE-A", regNo: "24BCS010", roll: "10", name: "Janani Shanmugam", dob: "2006-06-17", phone: "+91-9842210110", guardian: "Shanmugam D", hostel: "Women's Hostel" },
  { section: "CSE-A", regNo: "24BCS011", roll: "11", name: "Kavin Arumugam", dob: "2006-09-04", phone: "+91-9842210111", guardian: "Arumugam C", hostel: "Day Scholar" },
  { section: "CSE-A", regNo: "24BCS012", roll: "12", name: "Keerthana Palanisamy", dob: "2006-01-30", phone: "+91-9842210112", guardian: "Palanisamy K", hostel: "Women's Hostel" },
  { section: "CSE-A", regNo: "24BCS013", roll: "13", name: "Madhan Kumar R", dob: "2005-10-25", phone: "+91-9842210113", guardian: "Ramesh B", hostel: "Men's Hostel", lowAttendance: true },
  { section: "CSE-A", regNo: "24BCS014", roll: "14", name: "Nivedha Parthasarathy", dob: "2006-03-09", phone: "+91-9842210114", guardian: "Parthasarathy L", hostel: "Day Scholar" },
  { section: "CSE-A", regNo: "24BCS015", roll: "15", name: "Pranav Sundararajan", dob: "2006-05-12", phone: "+91-9842210115", guardian: "Sundararajan S", hostel: "Day Scholar" },

  // CSE-B (12 students)
  { section: "CSE-B", regNo: "24BCS016", roll: "01", name: "Ragul Vignesh M", dob: "2006-04-06", phone: "+91-9842210201", guardian: "Manickam S", hostel: "Men's Hostel" },
  { section: "CSE-B", regNo: "24BCS017", roll: "02", name: "Rakshana Gopalan", dob: "2006-07-21", phone: "+91-9842210202", guardian: "Gopalan R", hostel: "Day Scholar" },
  { section: "CSE-B", regNo: "24BCS018", roll: "03", name: "Rohan Senthilkumar", dob: "2006-02-14", phone: "+91-9842210203", guardian: "Senthilkumar M", hostel: "Day Scholar" },
  { section: "CSE-B", regNo: "24BCS019", roll: "04", name: "Sanjana Devi K", dob: "2006-08-03", phone: "+91-9842210204", guardian: "Kannan V", hostel: "Women's Hostel" },
  { section: "CSE-B", regNo: "24BCS020", roll: "05", name: "Saravana Kumar P", dob: "2005-11-18", phone: "+91-9842210205", guardian: "Prabhu K", hostel: "Men's Hostel", lowAttendance: true },
  { section: "CSE-B", regNo: "24BCS021", roll: "06", name: "Shruti Venkataraman", dob: "2006-01-25", phone: "+91-9842210206", guardian: "Venkataraman J", hostel: "Day Scholar" },
  { section: "CSE-B", regNo: "24BCS022", roll: "07", name: "Siddharth Mohan", dob: "2006-06-10", phone: "+91-9842210207", guardian: "Mohanraj S", hostel: "Men's Hostel" },
  { section: "CSE-B", regNo: "24BCS023", roll: "08", name: "Sneha Thangaraj", dob: "2006-03-28", phone: "+91-9842210208", guardian: "Thangaraj P", hostel: "Women's Hostel" },
  { section: "CSE-B", regNo: "24BCS024", roll: "09", name: "Tarun Viswanathan", dob: "2006-09-12", phone: "+91-9842210209", guardian: "Viswanathan G", hostel: "Day Scholar" },
  { section: "CSE-B", regNo: "24BCS025", roll: "10", name: "Vaishnavi Durairaj", dob: "2006-05-05", phone: "+91-9842210210", guardian: "Durairaj M", hostel: "Women's Hostel" },
  { section: "CSE-B", regNo: "24BCS026", roll: "11", name: "Vikramaditya R", dob: "2006-02-02", phone: "+91-9842210211", guardian: "Raghavan T", hostel: "Day Scholar" },
  { section: "CSE-B", regNo: "24BCS027", roll: "12", name: "Yuvashree Elango", dob: "2006-07-16", phone: "+91-9842210212", guardian: "Elango N", hostel: "Women's Hostel" },

  // ECE-A (10 students)
  { section: "ECE-A", regNo: "24BEC001", roll: "01", name: "Aishwarya Ramasamy", dob: "2006-03-04", phone: "+91-9842210301", guardian: "Ramasamy P", hostel: "Women's Hostel" },
  { section: "ECE-A", regNo: "24BEC002", roll: "02", name: "Ashwin Karuppasamy", dob: "2006-06-19", phone: "+91-9842210302", guardian: "Karuppasamy R", hostel: "Men's Hostel" },
  { section: "ECE-A", regNo: "24BEC003", roll: "03", name: "Bhavana Thirumalai", dob: "2006-01-11", phone: "+91-9842210303", guardian: "Thirumalai S", hostel: "Day Scholar" },
  { section: "ECE-A", regNo: "24BEC004", roll: "04", name: "Gokulakrishnan M", dob: "2005-12-07", phone: "+91-9842210304", guardian: "Muthukumar V", hostel: "Men's Hostel", lowAttendance: true },
  { section: "ECE-A", regNo: "24BEC005", roll: "05", name: "Lavanya Jagadeesan", dob: "2006-04-23", phone: "+91-9842210305", guardian: "Jagadeesan K", hostel: "Women's Hostel" },
  { section: "ECE-A", regNo: "24BEC006", roll: "06", name: "Manoj Prabhakar S", dob: "2006-08-15", phone: "+91-9842210306", guardian: "Prabhakar N", hostel: "Day Scholar" },
  { section: "ECE-A", regNo: "24BEC007", roll: "07", name: "Pavithra Perumal", dob: "2006-02-09", phone: "+91-9842210307", guardian: "Perumal C", hostel: "Women's Hostel" },
  { section: "ECE-A", regNo: "24BEC008", roll: "08", name: "Rithik Pandian", dob: "2006-05-30", phone: "+91-9842210308", guardian: "Pandian G", hostel: "Men's Hostel" },
  { section: "ECE-A", regNo: "24BEC009", roll: "09", name: "Swetha Kathiravan", dob: "2006-07-08", phone: "+91-9842210309", guardian: "Kathiravan B", hostel: "Day Scholar" },
  { section: "ECE-A", regNo: "24BEC010", roll: "10", name: "Varun Velayutham", dob: "2006-09-20", phone: "+91-9842210310", guardian: "Velayutham D", hostel: "Day Scholar" },

  // IT-A (8 students)
  { section: "IT-A", regNo: "24BIT001", roll: "01", name: "Aditya Logeshwaran", dob: "2006-03-21", phone: "+91-9842210401", guardian: "Logeshwaran S", hostel: "Day Scholar" },
  { section: "IT-A", regNo: "24BIT002", roll: "02", name: "Dhanya Sakthivel", dob: "2006-06-02", phone: "+91-9842210402", guardian: "Sakthivel P", hostel: "Women's Hostel" },
  { section: "IT-A", regNo: "24BIT003", roll: "03", name: "Gowtham Sivakumar", dob: "2005-11-26", phone: "+91-9842210403", guardian: "Sivakumar R", hostel: "Men's Hostel" },
  { section: "IT-A", regNo: "24BIT004", roll: "04", name: "Ishwarya Marimuthu", dob: "2006-02-17", phone: "+91-9842210404", guardian: "Marimuthu K", hostel: "Women's Hostel" },
  { section: "IT-A", regNo: "24BIT005", roll: "05", name: "Kishore Anand B", dob: "2006-04-08", phone: "+91-9842210405", guardian: "Anand M", hostel: "Day Scholar", lowAttendance: true },
  { section: "IT-A", regNo: "24BIT006", roll: "06", name: "Monisha Saravanan", dob: "2006-08-11", phone: "+91-9842210406", guardian: "Saravanan V", hostel: "Day Scholar" },
  { section: "IT-A", regNo: "24BIT007", roll: "07", name: "Nithish Kumar T", dob: "2006-01-06", phone: "+91-9842210407", guardian: "Tamilselvan N", hostel: "Men's Hostel" },
  { section: "IT-A", regNo: "24BIT008", roll: "08", name: "Priyadharshini U", dob: "2006-05-14", phone: "+91-9842210408", guardian: "Udayakumar C", hostel: "Women's Hostel" },
];

async function upsertUserWithRole(opts: {
  username: string;
  email: string;
  fullName: string;
  passwordHash: string;
  role: string;
  universityId: string;
  departmentId?: string | null;
}): Promise<AuthenticatedUser> {
  let user = await prisma.user.findUnique({
    where: { username: opts.username },
    include: { role_assignments: true },
  });
  if (!user) {
    user = await prisma.user.create({
      data: {
        username: opts.username,
        email: opts.email,
        full_name: opts.fullName,
        password: opts.passwordHash,
        is_active: true,
        is_staff: opts.role !== RoleChoices.TEACHING_STAFF,
        role_assignments: {
          create: {
            role: opts.role,
            university_id: opts.universityId,
            department_id: opts.departmentId ?? null,
            is_active: true,
          },
        },
      },
      include: { role_assignments: true },
    });
  }
  return user;
}

async function resetDemoUniversity(demoUsernames: string[], adminUserId: string) {
  const existingUniv = await prisma.university.findFirst({
    where: { code: "BIT" },
    select: { id: true, name: true },
  });

  await prisma.notification.deleteMany({
    where: {
      recipient_id: adminUserId,
      title: {
        in: [
          "2 Staff Leave Requests Pending",
          "2 Student Enrollment Requests Pending",
        ],
      },
    },
  });

  if (existingUniv) {
    const univId = existingUniv.id;
    console.log(`Resetting existing demo university '${existingUniv.name}' (${univId})...`);

    const demoUsers = await prisma.user.findMany({
      where: { username: { in: demoUsernames }, is_superuser: false },
      select: { id: true },
    });
    const demoUserIds = demoUsers.map((u) => u.id);

    await prisma.auditLog.deleteMany({ where: { university_id: univId } });
    if (demoUserIds.length) {
      await prisma.notification.deleteMany({ where: { recipient_id: { in: demoUserIds } } });
    }
    await prisma.excelImportJob.deleteMany({ where: { university_id: univId } });

    await prisma.finalizedResult.deleteMany({
      where: { cycle: { academic_year: { university_id: univId } } },
    });
    await prisma.internalAssessmentCycle.deleteMany({
      where: { academic_year: { university_id: univId } },
    });

    await prisma.attendanceSession.deleteMany({
      where: { class_section: { course: { department: { university_id: univId } } } },
    });
    await prisma.substituteRequest.deleteMany({
      where: { requesting_staff: { university_id: univId } },
    });
    await prisma.leaveRequest.deleteMany({
      where: { staff: { university_id: univId } },
    });
    await prisma.studentEnrollmentRequest.deleteMany({ where: { university_id: univId } });

    await prisma.saturdayOverride.deleteMany({ where: { university_id: univId } });
    await prisma.holiday.deleteMany({ where: { university_id: univId } });

    await prisma.timetableVersion.deleteMany({
      where: { class_section: { course: { department: { university_id: univId } } } },
    });
    await prisma.periodTemplate.deleteMany({ where: { university_id: univId } });
    await prisma.timetableConfiguration.deleteMany({ where: { university_id: univId } });

    await prisma.ruleAssignment.deleteMany({
      where: { academic_year: { university_id: univId } },
    });
    await prisma.ruleVersion.deleteMany({
      where: { academic_rule: { university_id: univId } },
    });
    await prisma.academicRule.deleteMany({ where: { university_id: univId } });

    await prisma.staffSubjectAssignment.deleteMany({
      where: { staff: { university_id: univId } },
    });
    await prisma.studentEnrollment.deleteMany({
      where: { student: { university_id: univId } },
    });
    await prisma.student.deleteMany({ where: { university_id: univId } });

    await prisma.subject.deleteMany({
      where: { department: { university_id: univId } },
    });
    await prisma.classSection.deleteMany({
      where: { course: { department: { university_id: univId } } },
    });
    await prisma.course.deleteMany({
      where: { department: { university_id: univId } },
    });
    await prisma.semester.deleteMany({
      where: { academic_year: { university_id: univId } },
    });
    await prisma.academicYear.deleteMany({ where: { university_id: univId } });
    await prisma.staffProfile.deleteMany({ where: { university_id: univId } });
    await prisma.department.deleteMany({ where: { university_id: univId } });
    await prisma.university.delete({ where: { id: univId } });
  }

  // Remove stale demo non-superuser accounts so clean fresh usernames/roles recreate
  await prisma.user.deleteMany({
    where: { username: { in: demoUsernames }, is_superuser: false },
  });
}

async function main() {
  await ensureDatabaseIndexes();

  const shouldReset = process.argv.includes("--reset");
  const demoUsernames = [
    "registrar_bit",
    "hod_cse",
    "hod_ece",
    "karthik.cse",
    "priya.cse",
    "arjun.cse",
    "divya.ece",
    "suresh.ece",
    "kavitha.it",
    "ramesh.it",
  ];

  const today = getUniversityToday("Asia/Kolkata");
  const todayCalWeekday = getCalendarWeekday(today);
  const demoDateAnchor = today;

  // Preserve or find existing Super Admin to act as creator/approver
  const adminUser = await prisma.user.findFirst({
    where: { is_superuser: true, is_active: true },
    include: { role_assignments: true },
    orderBy: { created_at: "asc" },
  });
  if (!adminUser) {
    throw new Error("No active superuser found. Run `npm run seed:superuser` first.");
  }

  if (shouldReset) {
    await resetDemoUniversity(demoUsernames, adminUser.id);
  }

  // Idempotency check for flagship demo university
  const existingUniv = await prisma.university.findFirst({
    where: { code: "BIT", is_deleted: false },
  });
  if (existingUniv) {
    console.log(
      `Demo university 'BIT' (${existingUniv.name}) already exists. Run with '--reset' to re-seed cleanly.`
    );
    return;
  }

  const sharedPwHash = await hashPassword(DEMO_PASSWORD);

  // 1. University
  const univ = await prisma.university.create({
    data: {
      name: "Bharathiar Institute of Technology",
      code: "BIT",
      timezone: "Asia/Kolkata",
      address: "Avinashi Road, Coimbatore, Tamil Nadu 641014",
      contact_email: "registrar@bit-coimbatore.edu.in",
      is_active: true,
    },
  });

  // 2. Departments
  const [cseDept, eceDept, itDept] = await Promise.all([
    prisma.department.create({
      data: { university_id: univ.id, name: "Computer Science & Engineering", code: "CSE" },
    }),
    prisma.department.create({
      data: { university_id: univ.id, name: "Electronics & Communication Engineering", code: "ECE" },
    }),
    prisma.department.create({
      data: { university_id: univ.id, name: "Information Technology", code: "IT" },
    }),
  ]);

  // 3. Courses
  const [csCourse, ecCourse, itCourse] = await Promise.all([
    prisma.course.create({
      data: {
        department_id: cseDept.id,
        name: "B.E. Computer Science & Engineering",
        code: "BECS",
        duration_years: 4,
      },
    }),
    prisma.course.create({
      data: {
        department_id: eceDept.id,
        name: "B.E. Electronics & Communication",
        code: "BEEC",
        duration_years: 4,
      },
    }),
    prisma.course.create({
      data: {
        department_id: itDept.id,
        name: "B.Tech Information Technology",
        code: "BTIT",
        duration_years: 4,
      },
    }),
  ]);

  // 4. Academic Year & Semesters (aligned around `today`)
  const ayStart = today.slice(0, 4) === "2026" ? "2026-07-01" : addDays(today, -150);
  const ayEnd = today.slice(0, 4) === "2026" ? "2027-05-31" : addDays(today, 180);
  const sem3Start = today.slice(0, 4) === "2026" && today <= "2026-12-24" ? "2026-08-03" : addDays(today, -110);
  const sem3End = today.slice(0, 4) === "2026" && today <= "2026-12-24" ? "2026-12-24" : addDays(today, 30);
  const sem4Start = addDays(sem3End, 10);
  const sem4End = ayEnd;

  const ay = await prisma.academicYear.create({
    data: {
      university_id: univ.id,
      name: `${ayStart.slice(0, 4)}-${ayEnd.slice(0, 4)}`,
      start_date: ayStart,
      end_date: ayEnd,
      is_current: true,
      is_active: true,
    },
  });

  const [sem3, sem4] = await Promise.all([
    prisma.semester.create({
      data: {
        academic_year_id: ay.id,
        name: "Semester III (Odd)",
        number: 3,
        start_date: sem3Start,
        end_date: sem3End,
        is_current: true,
        is_active: true,
      },
    }),
    prisma.semester.create({
      data: {
        academic_year_id: ay.id,
        name: "Semester IV (Even)",
        number: 4,
        start_date: sem4Start,
        end_date: sem4End,
        is_current: false,
        is_active: true,
      },
    }),
  ]);

  // 5. Class Sections (4 active sections in Sem III)
  const [secCseA, secCseB, secEceA, secItA] = await Promise.all([
    prisma.classSection.create({
      data: { course_id: csCourse.id, semester_id: sem3.id, name: "A", room_code: "CS-201" },
    }),
    prisma.classSection.create({
      data: { course_id: csCourse.id, semester_id: sem3.id, name: "B", room_code: "CS-202" },
    }),
    prisma.classSection.create({
      data: { course_id: ecCourse.id, semester_id: sem3.id, name: "A", room_code: "EC-105" },
    }),
    prisma.classSection.create({
      data: { course_id: itCourse.id, semester_id: sem3.id, name: "A", room_code: "IT-301" },
    }),
  ]);
  const sectionMap = {
    "CSE-A": { cls: secCseA, course: csCourse, dept: cseDept },
    "CSE-B": { cls: secCseB, course: csCourse, dept: cseDept },
    "ECE-A": { cls: secEceA, course: ecCourse, dept: eceDept },
    "IT-A": { cls: secItA, course: itCourse, dept: itDept },
  } as const;

  // 6. Admin & Faculty Accounts + StaffProfiles
  const registrarUser = await upsertUserWithRole({
    username: "registrar_bit",
    email: "registrar@bit-coimbatore.edu.in",
    fullName: "Dr. R. Subramanian",
    passwordHash: sharedPwHash,
    role: RoleChoices.UNIVERSITY_ADMIN,
    universityId: univ.id,
  });

  const staffSpecs = [
    { key: "hod_cse", username: "hod_cse", email: "hod.cse@bit-coimbatore.edu.in", fullName: "Dr. K. Meenakshi", role: RoleChoices.DEPARTMENT_ADMIN, dept: cseDept, code: "BIT-CSE-001", designation: "Professor & HOD", phone: "+91-9842200101" },
    { key: "hod_ece", username: "hod_ece", email: "hod.ece@bit-coimbatore.edu.in", fullName: "Dr. V. Balasundaram", role: RoleChoices.DEPARTMENT_ADMIN, dept: eceDept, code: "BIT-ECE-001", designation: "Professor & HOD", phone: "+91-9842200201" },
    { key: "karthik", username: "karthik.cse", email: "karthik@bit-coimbatore.edu.in", fullName: "Prof. Karthik Narayanan", role: RoleChoices.TEACHING_STAFF, dept: cseDept, code: "BIT-CSE-002", designation: "Assistant Professor", phone: "+91-9842200102" },
    { key: "priya", username: "priya.cse", email: "priya@bit-coimbatore.edu.in", fullName: "Prof. Priya Dharshini", role: RoleChoices.TEACHING_STAFF, dept: cseDept, code: "BIT-CSE-003", designation: "Associate Professor", phone: "+91-9842200103" },
    { key: "arjun", username: "arjun.cse", email: "arjun@bit-coimbatore.edu.in", fullName: "Prof. Arjun Venkatesh", role: RoleChoices.TEACHING_STAFF, dept: cseDept, code: "BIT-CSE-004", designation: "Assistant Professor", phone: "+91-9842200104" },
    { key: "divya", username: "divya.ece", email: "divya@bit-coimbatore.edu.in", fullName: "Prof. Divya Bharathi", role: RoleChoices.TEACHING_STAFF, dept: eceDept, code: "BIT-ECE-002", designation: "Assistant Professor", phone: "+91-9842200202" },
    { key: "suresh", username: "suresh.ece", email: "suresh@bit-coimbatore.edu.in", fullName: "Prof. Suresh Babu", role: RoleChoices.TEACHING_STAFF, dept: eceDept, code: "BIT-ECE-003", designation: "Associate Professor", phone: "+91-9842200203" },
    { key: "kavitha", username: "kavitha.it", email: "kavitha@bit-coimbatore.edu.in", fullName: "Prof. Kavitha Selvam", role: RoleChoices.TEACHING_STAFF, dept: itDept, code: "BIT-IT-001", designation: "Associate Professor", phone: "+91-9842200301" },
    { key: "ramesh", username: "ramesh.it", email: "ramesh@bit-coimbatore.edu.in", fullName: "Prof. Ramesh Kannan", role: RoleChoices.TEACHING_STAFF, dept: itDept, code: "BIT-IT-002", designation: "Assistant Professor", phone: "+91-9842200302" },
  ] as const;

  const staffByKey = new Map<
    string,
    { user: AuthenticatedUser; profile: Awaited<ReturnType<typeof prisma.staffProfile.create>> }
  >();

  for (const s of staffSpecs) {
    const user = await upsertUserWithRole({
      username: s.username,
      email: s.email,
      fullName: s.fullName,
      passwordHash: sharedPwHash,
      role: s.role,
      universityId: univ.id,
      departmentId: s.dept.id,
    });
    const profile = await prisma.staffProfile.create({
      data: {
        user_id: user.id,
        university_id: univ.id,
        department_id: s.dept.id,
        employee_code: s.code,
        designation: s.designation,
        phone: s.phone,
        is_active: true,
      },
    });
    staffByKey.set(s.key, { user, profile });
  }

  // 7. Subjects (Sem III)
  const subjectDefs = [
    { key: "CS3301", dept: cseDept, course: csCourse, code: "CS3301", name: "Data Structures & Algorithms", type: "THEORY" },
    { key: "CS3302", dept: cseDept, course: csCourse, code: "CS3302", name: "Database Management Systems", type: "THEORY" },
    { key: "CS3303", dept: cseDept, course: csCourse, code: "CS3303", name: "Object Oriented Programming", type: "THEORY" },
    { key: "CS3304", dept: cseDept, course: csCourse, code: "CS3304", name: "Computer Organization & Architecture", type: "THEORY" },
    { key: "CS3311", dept: cseDept, course: csCourse, code: "CS3311", name: "Data Structures Laboratory", type: "LAB" },
    { key: "EC3301", dept: eceDept, course: ecCourse, code: "EC3301", name: "Signals & Systems", type: "THEORY" },
    { key: "EC3302", dept: eceDept, course: ecCourse, code: "EC3302", name: "Digital Electronics", type: "THEORY" },
    { key: "EC3303", dept: eceDept, course: ecCourse, code: "EC3303", name: "Electronic Devices & Circuits", type: "THEORY" },
    { key: "EC3311", dept: eceDept, course: ecCourse, code: "EC3311", name: "Digital Systems Laboratory", type: "LAB" },
    { key: "IT3301", dept: itDept, course: itCourse, code: "IT3301", name: "Discrete Mathematics", type: "THEORY" },
    { key: "IT3302", dept: itDept, course: itCourse, code: "IT3302", name: "Software Engineering", type: "THEORY" },
    { key: "IT3303", dept: itDept, course: itCourse, code: "IT3303", name: "Operating Systems", type: "THEORY" },
  ] as const;

  const subjectByCode = new Map<string, Awaited<ReturnType<typeof prisma.subject.create>>>();
  for (const sub of subjectDefs) {
    const created = await prisma.subject.create({
      data: {
        department_id: sub.dept.id,
        course_id: sub.course.id,
        academic_year_id: ay.id,
        semester_id: sem3.id,
        code: sub.code,
        name: sub.name,
        subject_type: sub.type,
        max_internal_marks: "25.00",
        is_active: true,
      },
    });
    subjectByCode.set(sub.key, created);
  }

  // 8. StaffSubjectAssignments
  const assignmentPairs: Array<{ section: keyof typeof sectionMap; subject: string; staffKey: string }> = [
    // CSE-A
    { section: "CSE-A", subject: "CS3301", staffKey: "karthik" },
    { section: "CSE-A", subject: "CS3302", staffKey: "priya" },
    { section: "CSE-A", subject: "CS3303", staffKey: "arjun" },
    { section: "CSE-A", subject: "CS3304", staffKey: "hod_cse" },
    { section: "CSE-A", subject: "CS3311", staffKey: "karthik" },
    // CSE-B
    { section: "CSE-B", subject: "CS3301", staffKey: "karthik" },
    { section: "CSE-B", subject: "CS3302", staffKey: "priya" },
    { section: "CSE-B", subject: "CS3303", staffKey: "arjun" },
    { section: "CSE-B", subject: "CS3304", staffKey: "hod_cse" },
    { section: "CSE-B", subject: "CS3311", staffKey: "priya" },
    // ECE-A
    { section: "ECE-A", subject: "EC3301", staffKey: "divya" },
    { section: "ECE-A", subject: "EC3302", staffKey: "suresh" },
    { section: "ECE-A", subject: "EC3303", staffKey: "hod_ece" },
    { section: "ECE-A", subject: "EC3311", staffKey: "divya" },
    // IT-A
    { section: "IT-A", subject: "IT3301", staffKey: "kavitha" },
    { section: "IT-A", subject: "IT3302", staffKey: "ramesh" },
    { section: "IT-A", subject: "IT3303", staffKey: "kavitha" },
  ];

  await prisma.staffSubjectAssignment.createMany({
    data: assignmentPairs.map((a) => ({
      staff_id: staffByKey.get(a.staffKey)!.profile.id,
      class_section_id: sectionMap[a.section].cls.id,
      subject_id: subjectByCode.get(a.subject)!.id,
      is_primary: true,
      is_active: true,
      assigned_by_id: registrarUser.id,
    })),
  });

  // 9. TimetableConfiguration & PeriodTemplates
  await prisma.timetableConfiguration.create({
    data: {
      university_id: univ.id,
      regular_weekdays: [0, 1, 2, 3, 4],
    },
  });

  const periods = [
    { num: 1, name: "Period 1", start: "09:00:00", end: "09:50:00" },
    { num: 2, name: "Period 2", start: "09:50:00", end: "10:40:00" },
    { num: 3, name: "Period 3", start: "10:55:00", end: "11:45:00" },
    { num: 4, name: "Period 4", start: "11:45:00", end: "12:35:00" },
    { num: 5, name: "Period 5", start: "13:30:00", end: "14:20:00" },
    { num: 6, name: "Period 6", start: "14:20:00", end: "15:10:00" },
  ] as const;

  await prisma.periodTemplate.createMany({
    data: periods.map((p) => ({
      university_id: univ.id,
      name: p.name,
      period_number: p.num,
      start_time: p.start,
      end_time: p.end,
      is_break: false,
      is_active: true,
    })),
  });
  const periodMap = new Map<number, (typeof periods)[number]>(periods.map((p) => [p.num, p]));

  // 10. Published Timetable Versions & Clash-Free Mon-Fri Sessions
  const scheduleGrid: Record<
    keyof typeof sectionMap,
    Record<number, Array<{ period: number; subject: string; staffKey: string }>>
  > = {
    "CSE-A": {
      0: [
        { period: 1, subject: "CS3301", staffKey: "karthik" },
        { period: 2, subject: "CS3302", staffKey: "priya" },
        { period: 3, subject: "CS3303", staffKey: "arjun" },
        { period: 4, subject: "CS3304", staffKey: "hod_cse" },
        { period: 5, subject: "CS3311", staffKey: "karthik" },
        { period: 6, subject: "CS3302", staffKey: "priya" },
      ],
      1: [
        { period: 1, subject: "CS3302", staffKey: "priya" },
        { period: 2, subject: "CS3303", staffKey: "arjun" },
        { period: 3, subject: "CS3301", staffKey: "karthik" },
        { period: 4, subject: "CS3311", staffKey: "karthik" },
        { period: 5, subject: "CS3303", staffKey: "arjun" },
        { period: 6, subject: "CS3304", staffKey: "hod_cse" },
      ],
      2: [
        { period: 1, subject: "CS3304", staffKey: "hod_cse" },
        { period: 2, subject: "CS3301", staffKey: "karthik" },
        { period: 3, subject: "CS3302", staffKey: "priya" },
        { period: 4, subject: "CS3303", staffKey: "arjun" },
        { period: 5, subject: "CS3301", staffKey: "karthik" },
        { period: 6, subject: "CS3302", staffKey: "priya" },
      ],
      3: [
        { period: 1, subject: "CS3301", staffKey: "karthik" },
        { period: 2, subject: "CS3303", staffKey: "arjun" },
        { period: 3, subject: "CS3302", staffKey: "priya" },
        { period: 4, subject: "CS3311", staffKey: "karthik" },
        { period: 5, subject: "CS3303", staffKey: "arjun" },
        { period: 6, subject: "CS3304", staffKey: "hod_cse" },
      ],
      4: [
        { period: 1, subject: "CS3303", staffKey: "arjun" },
        { period: 2, subject: "CS3304", staffKey: "hod_cse" },
        { period: 3, subject: "CS3301", staffKey: "karthik" },
        { period: 4, subject: "CS3302", staffKey: "priya" },
        { period: 5, subject: "CS3311", staffKey: "karthik" },
        { period: 6, subject: "CS3303", staffKey: "arjun" },
      ],
    },
    "CSE-B": {
      0: [
        { period: 1, subject: "CS3302", staffKey: "priya" },
        { period: 2, subject: "CS3301", staffKey: "karthik" },
        { period: 3, subject: "CS3304", staffKey: "hod_cse" },
        { period: 4, subject: "CS3303", staffKey: "arjun" },
        { period: 5, subject: "CS3303", staffKey: "arjun" },
        { period: 6, subject: "CS3304", staffKey: "hod_cse" },
      ],
      1: [
        { period: 1, subject: "CS3301", staffKey: "karthik" },
        { period: 2, subject: "CS3302", staffKey: "priya" },
        { period: 3, subject: "CS3303", staffKey: "arjun" },
        { period: 4, subject: "CS3304", staffKey: "hod_cse" },
        { period: 5, subject: "CS3311", staffKey: "priya" },
        { period: 6, subject: "CS3301", staffKey: "karthik" },
      ],
      2: [
        { period: 1, subject: "CS3303", staffKey: "arjun" },
        { period: 2, subject: "CS3302", staffKey: "priya" },
        { period: 3, subject: "CS3301", staffKey: "karthik" },
        { period: 4, subject: "CS3311", staffKey: "priya" },
        { period: 5, subject: "CS3304", staffKey: "hod_cse" },
        { period: 6, subject: "CS3303", staffKey: "arjun" },
      ],
      3: [
        { period: 1, subject: "CS3302", staffKey: "priya" },
        { period: 2, subject: "CS3301", staffKey: "karthik" },
        { period: 3, subject: "CS3303", staffKey: "arjun" },
        { period: 4, subject: "CS3304", staffKey: "hod_cse" },
        { period: 5, subject: "CS3302", staffKey: "priya" },
        { period: 6, subject: "CS3301", staffKey: "karthik" },
      ],
      4: [
        { period: 1, subject: "CS3302", staffKey: "priya" },
        { period: 2, subject: "CS3303", staffKey: "arjun" },
        { period: 3, subject: "CS3304", staffKey: "hod_cse" },
        { period: 4, subject: "CS3301", staffKey: "karthik" },
        { period: 5, subject: "CS3304", staffKey: "hod_cse" },
        { period: 6, subject: "CS3311", staffKey: "priya" },
      ],
    },
    "ECE-A": {
      0: [
        { period: 1, subject: "EC3301", staffKey: "divya" },
        { period: 2, subject: "EC3302", staffKey: "suresh" },
        { period: 3, subject: "EC3303", staffKey: "hod_ece" },
        { period: 4, subject: "EC3311", staffKey: "divya" },
        { period: 5, subject: "EC3301", staffKey: "divya" },
        { period: 6, subject: "EC3302", staffKey: "suresh" },
      ],
      1: [
        { period: 1, subject: "EC3302", staffKey: "suresh" },
        { period: 2, subject: "EC3301", staffKey: "divya" },
        { period: 3, subject: "EC3303", staffKey: "hod_ece" },
        { period: 4, subject: "EC3302", staffKey: "suresh" },
        { period: 5, subject: "EC3311", staffKey: "divya" },
        { period: 6, subject: "EC3303", staffKey: "hod_ece" },
      ],
      2: [
        { period: 1, subject: "EC3303", staffKey: "hod_ece" },
        { period: 2, subject: "EC3301", staffKey: "divya" },
        { period: 3, subject: "EC3311", staffKey: "divya" },
        { period: 4, subject: "EC3302", staffKey: "suresh" },
        { period: 5, subject: "EC3302", staffKey: "suresh" },
        { period: 6, subject: "EC3301", staffKey: "divya" },
      ],
      3: [
        { period: 1, subject: "EC3301", staffKey: "divya" },
        { period: 2, subject: "EC3303", staffKey: "hod_ece" },
        { period: 3, subject: "EC3302", staffKey: "suresh" },
        { period: 4, subject: "EC3311", staffKey: "divya" },
        { period: 5, subject: "EC3303", staffKey: "hod_ece" },
        { period: 6, subject: "EC3302", staffKey: "suresh" },
      ],
      4: [
        { period: 1, subject: "EC3302", staffKey: "suresh" },
        { period: 2, subject: "EC3301", staffKey: "divya" },
        { period: 3, subject: "EC3303", staffKey: "hod_ece" },
        { period: 4, subject: "EC3301", staffKey: "divya" },
        { period: 5, subject: "EC3311", staffKey: "divya" },
        { period: 6, subject: "EC3303", staffKey: "hod_ece" },
      ],
    },
    "IT-A": {
      0: [
        { period: 1, subject: "IT3301", staffKey: "kavitha" },
        { period: 2, subject: "IT3302", staffKey: "ramesh" },
        { period: 3, subject: "IT3303", staffKey: "kavitha" },
        { period: 4, subject: "IT3302", staffKey: "ramesh" },
        { period: 5, subject: "IT3303", staffKey: "kavitha" },
        { period: 6, subject: "IT3301", staffKey: "kavitha" },
      ],
      1: [
        { period: 1, subject: "IT3302", staffKey: "ramesh" },
        { period: 2, subject: "IT3301", staffKey: "kavitha" },
        { period: 3, subject: "IT3302", staffKey: "ramesh" },
        { period: 4, subject: "IT3303", staffKey: "kavitha" },
        { period: 5, subject: "IT3302", staffKey: "ramesh" },
        { period: 6, subject: "IT3301", staffKey: "kavitha" },
      ],
      2: [
        { period: 1, subject: "IT3303", staffKey: "kavitha" },
        { period: 2, subject: "IT3302", staffKey: "ramesh" },
        { period: 3, subject: "IT3301", staffKey: "kavitha" },
        { period: 4, subject: "IT3302", staffKey: "ramesh" },
        { period: 5, subject: "IT3303", staffKey: "kavitha" },
        { period: 6, subject: "IT3302", staffKey: "ramesh" },
      ],
      3: [
        { period: 1, subject: "IT3301", staffKey: "kavitha" },
        { period: 2, subject: "IT3302", staffKey: "ramesh" },
        { period: 3, subject: "IT3303", staffKey: "kavitha" },
        { period: 4, subject: "IT3301", staffKey: "kavitha" },
        { period: 5, subject: "IT3302", staffKey: "ramesh" },
        { period: 6, subject: "IT3303", staffKey: "kavitha" },
      ],
      4: [
        { period: 1, subject: "IT3302", staffKey: "ramesh" },
        { period: 2, subject: "IT3303", staffKey: "kavitha" },
        { period: 3, subject: "IT3301", staffKey: "kavitha" },
        { period: 4, subject: "IT3302", staffKey: "ramesh" },
        { period: 5, subject: "IT3301", staffKey: "kavitha" },
        { period: 6, subject: "IT3303", staffKey: "kavitha" },
      ],
    },
  };

  type CreatedTtSession = {
    id: string;
    sectionKey: keyof typeof sectionMap;
    timetable_version_id: string;
    class_section_id: string;
    day_of_week: number;
    period_number: number;
    start_time: string;
    end_time: string;
    subject_id: string;
    subject_code: string;
    staff_id: string;
    staffKey: string;
  };

  const versionBySection = new Map<keyof typeof sectionMap, string>();
  const allTtSessions: CreatedTtSession[] = [];

  for (const secKey of Object.keys(sectionMap) as Array<keyof typeof sectionMap>) {
    const { cls } = sectionMap[secKey];
    const tv = await prisma.timetableVersion.create({
      data: {
        class_section_id: cls.id,
        version_number: 1,
        status: "PUBLISHED",
        is_saturday_custom: false,
        effective_from: sem3Start,
        published_by_id: registrarUser.id,
        published_at: new Date(),
        notes: `Odd Semester ${ayStart.slice(0, 4)}-${ayEnd.slice(0, 4)} published regular timetable`,
      },
    });
    versionBySection.set(secKey, tv.id);

    const rowsToInsert: Prisma.TimetableSessionCreateManyInput[] = [];
    for (const [dayStr, slots] of Object.entries(scheduleGrid[secKey])) {
      const day = Number(dayStr);
      for (const slot of slots) {
        const p = periodMap.get(slot.period)!;
        const sid = randomUUID();
        const subjectId = subjectByCode.get(slot.subject)!.id;
        const staffId = staffByKey.get(slot.staffKey)!.profile.id;
        rowsToInsert.push({
          id: sid,
          timetable_version_id: tv.id,
          day_of_week: day,
          period_number: slot.period,
          start_time: p.start,
          end_time: p.end,
          subject_id: subjectId,
          staff_id: staffId,
          room_code: cls.room_code,
          is_break: false,
        });
        allTtSessions.push({
          id: sid,
          sectionKey: secKey,
          timetable_version_id: tv.id,
          class_section_id: cls.id,
          day_of_week: day,
          period_number: slot.period,
          start_time: p.start,
          end_time: p.end,
          subject_id: subjectId,
          subject_code: slot.subject,
          staff_id: staffId,
          staffKey: slot.staffKey,
        });
      }
    }
    await prisma.timetableSession.createMany({ data: rowsToInsert });
  }

  // 11. Students & Active Enrollments
  const enrollmentsBySection: Record<
    keyof typeof sectionMap,
    Array<{ enrollmentId: string; studentId: string; regNo: string; fullName: string; lowAttendance: boolean }>
  > = {
    "CSE-A": [],
    "CSE-B": [],
    "ECE-A": [],
    "IT-A": [],
  };

  const studentInserts: Prisma.StudentCreateManyInput[] = [];
  const enrollmentInserts: Prisma.StudentEnrollmentCreateManyInput[] = [];

  for (const st of STUDENTS_DATA) {
    const info = sectionMap[st.section];
    const studentId = randomUUID();
    const enrollmentId = randomUUID();
    studentInserts.push({
      id: studentId,
      university_id: univ.id,
      department_id: info.dept.id,
      registration_number: st.regNo,
      full_name: st.name,
      date_of_birth: st.dob,
      email: `${st.regNo.toLowerCase()}@bit-coimbatore.edu.in`,
      phone: st.phone,
      guardian_name: st.guardian,
      metadata: { batch: "2024-2028", hostel: st.hostel },
      is_active: true,
    });
    enrollmentInserts.push({
      id: enrollmentId,
      student_id: studentId,
      academic_year_id: ay.id,
      semester_id: sem3.id,
      course_id: info.course.id,
      class_section_id: info.cls.id,
      roll_number: st.roll,
      status: "ACTIVE",
    });
    enrollmentsBySection[st.section].push({
      enrollmentId,
      studentId,
      regNo: st.regNo,
      fullName: st.name,
      lowAttendance: Boolean(st.lowAttendance),
    });
  }

  await prisma.student.createMany({ data: studentInserts });
  await prisma.studentEnrollment.createMany({ data: enrollmentInserts });

  // 12. Academic Rule, RuleVersion & RuleAssignment (2 tests best-of-one + separate model exam)
  const academicRule = await prisma.academicRule.create({
    data: {
      university_id: univ.id,
      name: "BIT Regulation R2024 — Best of Two + Model Internal Policy",
      rule_type: "COMBINED",
      is_active: true,
    },
  });

  const ruleVersion = await createRuleVersion({
    academicRuleId: academicRule.id,
    universityId: univ.id,
    ruleName: academicRule.name,
    effectiveFrom: sem3Start,
    actorId: registrarUser.id,
    config: {
      ...defaultRuleConfig(),
      min_required_percentage: "75.00",
      periods_per_day: 6,
      period_duration_minutes: 50,
      od_counts_as_present: true,
      exempted_treatment: "EXCLUDE_FROM_DENOMINATOR",
      attendance_internal_max: "5.00",
      test1_name: "Internal Assessment Test 1",
      test1_max_marks: "50.00",
      test2_name: "Internal Assessment Test 2",
      test2_max_marks: "50.00",
      assessment_internal_max: "10.00",
      model_exam_name: "Model Examination",
      model_exam_max_marks: "100.00",
      model_internal_max: "10.00",
      absent_policy: "TREAT_AS_ZERO",
      exempted_policy: "USE_OTHER_VALID_TEST",
      rounding_mode: "HALF_UP",
      rounding_precision: 2,
    },
  });

  await prisma.ruleAssignment.create({
    data: {
      rule_version_id: ruleVersion.id,
      academic_year_id: ay.id,
      semester_id: sem3.id,
      is_active: true,
    },
  });

  // 13. Holidays & Saturday Overrides
  const pastRainHolidayDate = findNearestPastWeekday(today, 2); // recent Wednesday (e.g. Nov 18 / Nov 25)
  const earlierFestivalDate = addDays(today, -24);
  const nextFriday = findNearestFutureWeekday(today, 4);
  const lastSaturday = findNearestPastWeekday(today, 5);
  const nextSaturday = findNearestFutureWeekday(today, 5);

  const gandhiDate = sem3Start <= "2026-10-02" && "2026-10-02" <= today ? "2026-10-02" : addDays(today, -45);

  // Guard holiday uniqueness on distinct dates
  const holidayDefs: Array<{ date: string; type: string; title: string; desc: string }> = [
    {
      date: gandhiDate,
      type: "FULL_DAY",
      title: "Gandhi Jayanthi",
      desc: "National public holiday across all departments",
    },
    {
      date: earlierFestivalDate,
      type: "FULL_DAY",
      title: "Festival Observed Holiday",
      desc: "Declared institutional holiday",
    },
    {
      date: pastRainHolidayDate,
      type: "FULL_DAY",
      title: "Coimbatore Heavy Rain Holiday",
      desc: "Unexpected district collector holiday — excluded from attendance conducted totals",
    },
    {
      date: nextFriday,
      type: "HALF_DAY_AFTERNOON",
      title: "Annual Cultural Day (Afternoon)",
      desc: "Afternoon classes suspended for cultural inauguration",
    },
  ];

  const usedHolidayDates = new Set<string>();
  for (const h of holidayDefs) {
    if (h.date === today || usedHolidayDates.has(h.date)) continue;
    usedHolidayDates.add(h.date);
    await prisma.holiday.create({
      data: {
        university_id: univ.id,
        date: h.date,
        holiday_type: h.type,
        title: h.title,
        description: h.desc,
        created_by_id: registrarUser.id,
      },
    });
  }

  await prisma.saturdayOverride.createMany({
    data: [
      {
        university_id: univ.id,
        academic_date: lastSaturday,
        mode: "FOLLOW_WEEKDAY",
        follow_weekday: 0, // Followed Monday timetable
        reason: "Compensatory Working Saturday (Follows Monday Timetable)",
        created_by_id: registrarUser.id,
      },
      {
        university_id: univ.id,
        academic_date: nextSaturday,
        mode: "FOLLOW_WEEKDAY",
        follow_weekday: 4, // Follows Friday timetable
        reason: "Placement Readiness Working Saturday (Follows Friday Timetable)",
        created_by_id: registrarUser.id,
      },
    ],
  });

  // 14. Historical Approved Leave (past) & Upcoming Leave Requests (2 PENDING)
  const pastLeaveDate = findNearestPastWeekday(today, 1); // recent Tuesday
  const priyaProfile = staffByKey.get("priya")!.profile;
  const arjunProfile = staffByKey.get("arjun")!.profile;
  const divyaProfile = staffByKey.get("divya")!.profile;
  const hodCseUser = staffByKey.get("hod_cse")!.user;
  const hodEceUser = staffByKey.get("hod_ece")!.user;

  await prisma.leaveRequest.createMany({
    data: [
      {
        staff_id: priyaProfile.id,
        start_date: pastLeaveDate,
        end_date: pastLeaveDate,
        leave_type: "CASUAL",
        reason: "Attended family medical checkup in Chennai",
        status: "APPROVED",
        reviewed_by_id: hodCseUser.id,
        reviewed_at: new Date(),
        review_remarks: "Approved. Class covered by departmental adjustment.",
      },
      {
        staff_id: arjunProfile.id,
        start_date: addDays(today, 5),
        end_date: addDays(today, 5),
        leave_type: "ON_DUTY",
        reason: "Attending Anna University FDP Workshop on Cloud Security",
        status: "PENDING",
      },
      {
        staff_id: divyaProfile.id,
        start_date: addDays(today, 6),
        end_date: addDays(today, 7),
        leave_type: "EARNED",
        reason: "Personal family ceremony out of station",
        status: "PENDING",
      },
    ],
  });

  // 15. Attendance Sessions & Student Attendance Records (last 21 days through today!)
  const attSessionsInput: Prisma.AttendanceSessionCreateManyInput[] = [];
  const studentAttInput: Prisma.StudentAttendanceCreateManyInput[] = [];
  const correctionCandidates: Array<{
    studentAttendanceId: string;
    academicDate: string;
    studentName: string;
  }> = [];

  const historyDays = 21;
  for (let offset = -historyDays; offset <= 0; offset++) {
    const dateStr = addDays(today, offset);
    if (dateStr < sem3Start) continue;
    const calDay = getCalendarWeekday(dateStr);

    // Determine effective timetable day
    let effWeekday: number | null = null;
    if (dateStr === lastSaturday) {
      effWeekday = 0; // Saturday override following Monday
    } else if (calDay >= 0 && calDay <= 4) {
      effWeekday = calDay;
    } else {
      continue; // regular Saturday or Sunday
    }

    const isRainHoliday = dateStr === pastRainHolidayDate;
    const isOtherHoliday = usedHolidayDates.has(dateStr) && !isRainHoliday;
    if (isOtherHoliday) continue;

    for (const secKey of Object.keys(sectionMap) as Array<keyof typeof sectionMap>) {
      const students = enrollmentsBySection[secKey];
      const daySlots = allTtSessions.filter(
        (s) => s.sectionKey === secKey && s.day_of_week === effWeekday
      );

      for (const tt of daySlots) {
        // Skip Priya's own marking on her past approved leave date (or let hod_cse mark as coverage)
        const isPriyaLeaveSlot = dateStr === pastLeaveDate && tt.staffKey === "priya";

        // On unexpected rain holiday, seed 1 CANCELLED session per CSE-A to reflect auto-cancel
        if (isRainHoliday) {
          if (secKey === "CSE-A" && tt.period_number <= 2) {
            attSessionsInput.push({
              id: randomUUID(),
              timetable_session_id: tt.id,
              timetable_version_id: tt.timetable_version_id,
              class_section_id: tt.class_section_id,
              subject_id: tt.subject_id,
              scheduled_staff_id: tt.staff_id,
              marked_by_staff_id: null,
              academic_date: dateStr,
              period_number: tt.period_number,
              start_time: tt.start_time,
              end_time: tt.end_time,
              status: "CANCELLED",
              cancellation_reason: "Declared unexpected holiday: Coimbatore Heavy Rain Holiday (FULL_DAY)",
            });
          }
          continue;
        }

        const isToday = dateStr === today;
        // Today: Periods 1 & 2 SUBMITTED, Period 3 PENDING, Periods 4-6 not opened yet
        if (isToday && tt.period_number >= 4) continue;

        const sessionStatus = isToday
          ? tt.period_number <= 2
            ? "SUBMITTED"
            : "PENDING"
          : offset <= -7
            ? "LOCKED"
            : "SUBMITTED";

        const markerStaffId =
          sessionStatus === "PENDING"
            ? null
            : isPriyaLeaveSlot
              ? staffByKey.get("hod_cse")!.profile.id
              : tt.staff_id;

        const sessionTs = new Date(`${dateStr}T${tt.end_time}+05:30`);
        const sessionId = randomUUID();

        attSessionsInput.push({
          id: sessionId,
          timetable_session_id: tt.id,
          timetable_version_id: tt.timetable_version_id,
          class_section_id: tt.class_section_id,
          subject_id: tt.subject_id,
          scheduled_staff_id: tt.staff_id,
          marked_by_staff_id: markerStaffId,
          academic_date: dateStr,
          period_number: tt.period_number,
          start_time: tt.start_time,
          end_time: tt.end_time,
          status: sessionStatus,
          submitted_at: sessionStatus === "PENDING" ? null : sessionTs,
          locked_at: sessionStatus === "LOCKED" ? new Date(sessionTs.getTime() + 86400_000) : null,
        });

        students.forEach((stu, idx) => {
          const saId = randomUUID();
          if (sessionStatus === "PENDING") {
            studentAttInput.push({
              id: saId,
              attendance_session_id: sessionId,
              student_enrollment_id: stu.enrollmentId,
              status: "PENDING",
              remarks: "",
            });
            return;
          }

          // Deterministic realistic status distribution
          const seed = Math.abs(offset * 31 + idx * 17 + tt.period_number * 13);
          let status: "PRESENT" | "ABSENT" | "OD" | "EXEMPTED" = "PRESENT";
          let remarks = "";

          if (stu.lowAttendance) {
            // ~65-70% present so defaulters/eligibility report picks them up cleanly
            if (seed % 10 < 3) {
              status = "ABSENT";
            } else if (seed % 23 === 0) {
              status = "OD";
              remarks = "NCC Parade Duty";
            }
          } else {
            if (seed % 17 === 0) {
              status = "ABSENT";
            } else if (seed % 29 === 0) {
              status = "OD";
              remarks = seed % 2 === 0 ? "Inter-college Hackathon OD" : "NSS Camp Duty";
            } else if (seed % 47 === 0) {
              status = "EXEMPTED";
              remarks = "Approved Medical Exemption";
            }
          }

          if (!isToday && offset === -2 && idx === 0 && secKey === "CSE-A" && tt.period_number === 1) {
            status = "OD";
            remarks = "Symposium Coordinator OD (corrected from ABSENT)";
            correctionCandidates.push({
              studentAttendanceId: saId,
              academicDate: dateStr,
              studentName: stu.fullName,
            });
          }

          studentAttInput.push({
            id: saId,
            attendance_session_id: sessionId,
            student_enrollment_id: stu.enrollmentId,
            status,
            remarks,
            marked_by_id: isPriyaLeaveSlot ? hodCseUser.id : tt.staff_id ? staffByKey.get(tt.staffKey)!.user.id : registrarUser.id,
            marked_at: sessionTs,
          });
        });
      }
    }
  }

  // Fallback extra session on today if today happened to be Sunday (keeps live dashboard populated anytime)
  if (todayCalWeekday === 6) {
    const fridayDate = findNearestPastWeekday(today, 4);
    console.log(`Today (${today}) is Sunday; latest marked sessions reflect Friday (${fridayDate}).`);
  }

  for (const chunk of chunkArray(attSessionsInput, 200)) {
    await prisma.attendanceSession.createMany({ data: chunk });
  }
  for (const chunk of chunkArray(studentAttInput, 500)) {
    await prisma.studentAttendance.createMany({ data: chunk });
  }

  if (correctionCandidates.length > 0) {
    await prisma.attendanceCorrectionLog.createMany({
      data: correctionCandidates.map((c) => ({
        student_attendance_id: c.studentAttendanceId,
        previous_status: "ABSENT",
        new_status: "OD",
        reason: `Late OD approval memo submitted for ${c.studentName}`,
        corrected_by_id: hodCseUser.id,
      })),
    });
  }

  // 16. Substitute Requests (1 PENDING tomorrow Friday P1 for Arjun -> Karthik, 1 APPROVED next Monday P1 for Priya -> Arjun)
  const fridayP1Arjun = allTtSessions.find(
    (s) => s.sectionKey === "CSE-A" && s.day_of_week === 4 && s.period_number === 1
  );
  const mondayP1Priya = allTtSessions.find(
    (s) => s.sectionKey === "CSE-B" && s.day_of_week === 0 && s.period_number === 1
  );
  const nextMonday = findNearestFutureWeekday(today, 0);

  if (fridayP1Arjun) {
    await prisma.substituteRequest.create({
      data: {
        requesting_staff_id: arjunProfile.id,
        proposed_substitute_id: staffByKey.get("karthik")!.profile.id,
        timetable_session_id: fridayP1Arjun.id,
        academic_date: nextFriday,
        reason: "Coordinating placement mock interviews in Seminar Hall",
        status: "PENDING",
      },
    });
  }

  if (mondayP1Priya) {
    const subApproved = await prisma.substituteRequest.create({
      data: {
        requesting_staff_id: priyaProfile.id,
        proposed_substitute_id: arjunProfile.id,
        timetable_session_id: mondayP1Priya.id,
        academic_date: nextMonday,
        reason: "External Practical Examiner duty at GCT",
        status: "APPROVED",
      },
    });
    await prisma.substituteApproval.create({
      data: {
        substitute_request_id: subApproved.id,
        approved_substitute_id: arjunProfile.id,
        approved_by_id: hodCseUser.id,
        timetable_session_id: mondayP1Priya.id,
        valid_date: nextMonday,
        period_number: mondayP1Priya.period_number,
        expires_at: new Date(`${nextMonday}T23:59:59+05:30`),
      },
    });
  }

  // 17. Staff Enrollment Requests (2 PENDING)
  await prisma.studentEnrollmentRequest.createMany({
    data: [
      {
        university_id: univ.id,
        department_id: cseDept.id,
        class_section_id: secCseA.id,
        requested_by_user_id: staffByKey.get("karthik")!.user.id,
        requested_by_staff_id: staffByKey.get("karthik")!.profile.id,
        registration_number: "24BCS016L",
        full_name: "Santhosh Kumar M",
        roll_number: "16",
        email: "24bcs016l@bit-coimbatore.edu.in",
        phone: "+91-9842210199",
        date_of_birth: "2005-08-19",
        guardian_name: "Murugan S",
        reason: "Lateral entry admission approved by COE; student started attending CS3301 classes",
        status: "PENDING",
      },
      {
        university_id: univ.id,
        department_id: itDept.id,
        class_section_id: secItA.id,
        requested_by_user_id: staffByKey.get("kavitha")!.user.id,
        requested_by_staff_id: staffByKey.get("kavitha")!.profile.id,
        registration_number: "24BIT009",
        full_name: "Nandhini Rajasekar",
        roll_number: "09",
        email: "24bit009@bit-coimbatore.edu.in",
        phone: "+91-9842210499",
        date_of_birth: "2006-04-29",
        guardian_name: "Rajasekar K",
        reason: "Inter-department branch transfer approved via Registrar memo BIT/ACAD/2026/42",
        status: "PENDING",
      },
    ],
  });

  // 18. Internal Assessment Cycles (1 FINALIZED with genuine snapshots + 2 OPEN cycles)
  const cs3301CycleId = await createAssessmentCycle({
    classSectionId: secCseA.id,
    subjectId: subjectByCode.get("CS3301")!.id,
    ruleVersionId: ruleVersion.id,
    name: "Sem III Internal Cycle — CS3301",
    includeModelExam: true,
    actorId: hodCseUser.id,
  });

  const cs3301Cycle = await prisma.internalAssessmentCycle.findUniqueOrThrow({
    where: { id: cs3301CycleId },
    include: { tests: { orderBy: { test_number: "asc" } } },
  });
  const [t1Cs1, t2Cs1, modelCs1] = cs3301Cycle.tests;

  const cs3301Marks: Array<{
    assessment_test: string;
    student_enrollment: string;
    status: string;
    obtained_marks?: string | number | null;
  }> = [];

  enrollmentsBySection["CSE-A"].forEach((stu, i) => {
    // Student index 3 had medical absence on Test 1 so Best-of-Two uses Test 2 cleanly!
    if (i === 3) {
      cs3301Marks.push({ assessment_test: t1Cs1!.id, student_enrollment: stu.enrollmentId, status: "EXEMPTED" });
    } else if (i === 6) {
      cs3301Marks.push({ assessment_test: t1Cs1!.id, student_enrollment: stu.enrollmentId, status: "ABSENT" });
    } else {
      const m1 = Math.min(50, 34 + ((i * 3) % 15));
      cs3301Marks.push({
        assessment_test: t1Cs1!.id,
        student_enrollment: stu.enrollmentId,
        status: "SCORED",
        obtained_marks: m1,
      });
    }

    const m2 = Math.min(50, stu.lowAttendance ? 28 + (i % 6) : 37 + ((i * 5) % 13));
    cs3301Marks.push({
      assessment_test: t2Cs1!.id,
      student_enrollment: stu.enrollmentId,
      status: "SCORED",
      obtained_marks: m2,
    });

    const mModel = Math.min(100, stu.lowAttendance ? 54 + (i % 8) : 72 + ((i * 7) % 26));
    cs3301Marks.push({
      assessment_test: modelCs1!.id,
      student_enrollment: stu.enrollmentId,
      status: "SCORED",
      obtained_marks: mModel,
    });
  });

  await saveTestMarks({
    cycleId: cs3301CycleId,
    entries: cs3301Marks,
    user: staffByKey.get("karthik")!.user,
  });

  await finalizeAssessmentCycle({
    cycleId: cs3301CycleId,
    actorId: hodCseUser.id,
  });

  // Add 1 realistic MarkCorrectionLog entry on CS3301 Test 1
  const sampleMark = await prisma.studentTestMark.findFirst({
    where: { assessment_test_id: t1Cs1!.id, status: "SCORED" },
  });
  if (sampleMark) {
    await prisma.markCorrectionLog.create({
      data: {
        student_test_mark_id: sampleMark.id,
        previous_status: "SCORED",
        previous_marks: String(Number(sampleMark.obtained_marks ?? 35) - 2),
        new_status: "SCORED",
        new_marks: sampleMark.obtained_marks,
        reason: "Question 4(b) totaling discrepancy verified on answer booklet",
        corrected_by_id: hodCseUser.id,
      },
    });
  }

  // Open cycle 2: CS3302 (partial marks entered, ready to inspect & finalize in UI)
  const cs3302CycleId = await createAssessmentCycle({
    classSectionId: secCseA.id,
    subjectId: subjectByCode.get("CS3302")!.id,
    ruleVersionId: ruleVersion.id,
    name: "Sem III Internal Cycle — CS3302",
    includeModelExam: true,
    actorId: hodCseUser.id,
  });
  const cs3302Cycle = await prisma.internalAssessmentCycle.findUniqueOrThrow({
    where: { id: cs3302CycleId },
    include: { tests: { orderBy: { test_number: "asc" } } },
  });
  const [t1Cs2, t2Cs2] = cs3302Cycle.tests;
  await saveTestMarks({
    cycleId: cs3302CycleId,
    entries: enrollmentsBySection["CSE-A"].flatMap((stu, i) => [
      {
        assessment_test: t1Cs2!.id,
        student_enrollment: stu.enrollmentId,
        status: "SCORED",
        obtained_marks: 33 + ((i * 4) % 16),
      },
      {
        assessment_test: t2Cs2!.id,
        student_enrollment: stu.enrollmentId,
        status: i === enrollmentsBySection["CSE-A"].length - 1 ? "MISSING" : "SCORED",
        ...(i === enrollmentsBySection["CSE-A"].length - 1
          ? {}
          : { obtained_marks: 36 + ((i * 3) % 14) }),
      },
    ]),
    user: staffByKey.get("priya")!.user,
  });

  // Open cycle 3: EC3301 (ECE-A)
  const ec3301CycleId = await createAssessmentCycle({
    classSectionId: secEceA.id,
    subjectId: subjectByCode.get("EC3301")!.id,
    ruleVersionId: ruleVersion.id,
    name: "Sem III Internal Cycle — EC3301",
    includeModelExam: true,
    actorId: hodEceUser.id,
  });
  const ec3301Cycle = await prisma.internalAssessmentCycle.findUniqueOrThrow({
    where: { id: ec3301CycleId },
    include: { tests: { orderBy: { test_number: "asc" } } },
  });
  const [t1Ec1, t2Ec1] = ec3301Cycle.tests;
  await saveTestMarks({
    cycleId: ec3301CycleId,
    entries: enrollmentsBySection["ECE-A"].flatMap((stu, i) => [
      {
        assessment_test: t1Ec1!.id,
        student_enrollment: stu.enrollmentId,
        status: "SCORED",
        obtained_marks: 31 + ((i * 5) % 18),
      },
      {
        assessment_test: t2Ec1!.id,
        student_enrollment: stu.enrollmentId,
        status: "SCORED",
        obtained_marks: 35 + ((i * 4) % 15),
      },
    ]),
    user: staffByKey.get("divya")!.user,
  });

  // 19. ExcelImportJob (1 COMPLETED import record for dashboard "Recent Imports")
  await prisma.excelImportJob.create({
    data: {
      uploaded_by_id: hodCseUser.id,
      university_id: univ.id,
      department_id: cseDept.id,
      academic_year_id: ay.id,
      semester_id: sem3.id,
      course_id: csCourse.id,
      class_section_id: secCseA.id,
      original_filename: "BIT_CSE_A_Sem3_Nominal_Roll_2026.xlsx",
      stored_path: "imports/bit_cse_a_sem3_2026.xlsx",
      file_size_bytes: 24576,
      file_sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      available_sheets: ["Students", "Summary"],
      selected_sheet: "Students",
      detected_headers: ["Registration No", "Student Name", "Roll No", "DOB", "Phone", "Guardian"],
      column_mapping: {
        registration_number: "Registration No",
        full_name: "Student Name",
        roll_number: "Roll No",
        date_of_birth: "DOB",
        phone: "Phone",
        guardian_name: "Guardian",
      },
      duplicate_policy: "FAIL_ON_DUPLICATE",
      status: "COMPLETED",
      total_rows: 15,
      inserted_rows: 15,
      skipped_rows: 0,
      duplicate_rows: 0,
      failed_rows: 0,
      row_errors: [],
      completed_at: new Date(),
    },
  });

  // 20. Notifications & Audit Logs
  await prisma.notification.createMany({
    data: [
      {
        recipient_id: adminUser.id,
        title: "2 Staff Leave Requests Pending",
        message: "Prof. Arjun Venkatesh and Prof. Divya Bharathi submitted upcoming leave requests for approval.",
        category: "LEAVE",
        is_read: false,
        link: "/leaves",
      },
      {
        recipient_id: adminUser.id,
        title: "2 Student Enrollment Requests Pending",
        message: "New lateral-entry and branch-transfer enrollment requests await admin review.",
        category: "ENROLLMENT",
        is_read: false,
        link: "/students",
      },
      {
        recipient_id: hodCseUser.id,
        title: "CS3301 Internal Cycle Finalized",
        message: "15 finalized student internal marks snapshots generated for CSE-A CS3301.",
        category: "ASSESSMENT",
        is_read: true,
        link: "/assessments",
      },
      {
        recipient_id: registrarUser.id,
        title: "Saturday Timetable Override Active",
        message: `${nextSaturday} configured to follow Friday timetable across BIT.`,
        category: "TIMETABLE",
        is_read: false,
        link: "/timetable",
      },
      {
        recipient_id: staffByKey.get("karthik")!.user.id,
        title: "Substitute Coverage Requested",
        message: `Prof. Arjun Venkatesh proposed you as substitute for CSE-A CS3303 on ${nextFriday}.`,
        category: "SUBSTITUTION",
        is_read: false,
        link: "/substitutions",
      },
    ],
  });

  await prisma.auditLog.createMany({
    data: [
      {
        actor_id: adminUser.id,
        university_id: univ.id,
        action: AuditAction.CREATE,
        entity_type: "University",
        entity_id: univ.id,
        after_state: { code: univ.code, name: univ.name },
        reason: "Initial university onboarding",
      },
      {
        actor_id: registrarUser.id,
        university_id: univ.id,
        action: AuditAction.CREATE,
        entity_type: "TimetableVersion",
        entity_id: versionBySection.get("CSE-A")!,
        after_state: { status: "PUBLISHED", section: "CSE-A", version: 1 },
        reason: "Published Semester III regular timetable",
      },
      {
        actor_id: registrarUser.id,
        university_id: univ.id,
        action: AuditAction.CREATE,
        entity_type: "Holiday",
        entity_id: univ.id,
        after_state: { date: pastRainHolidayDate, title: "Coimbatore Heavy Rain Holiday" },
        reason: "District collector weather circular",
      },
      {
        actor_id: registrarUser.id,
        university_id: univ.id,
        action: AuditAction.CREATE,
        entity_type: "SaturdayOverride",
        entity_id: univ.id,
        after_state: { date: lastSaturday, mode: "FOLLOW_WEEKDAY", follow_weekday: 0 },
        reason: "Compensatory working Saturday announced",
      },
      {
        actor_id: hodCseUser.id,
        university_id: univ.id,
        action: AuditAction.APPROVE,
        entity_type: "ExcelImportJob",
        entity_id: secCseA.id,
        after_state: { filename: "BIT_CSE_A_Sem3_Nominal_Roll_2026.xlsx", inserted_rows: 15 },
        reason: "Bulk nominal roll import verified",
      },
    ],
  });

  console.log("=== Seeded Realistic Demo ERP Dataset ===");
  console.log(`Date Anchor (Asia/Kolkata): ${demoDateAnchor}`);
  console.log(
    JSON.stringify(
      {
        university: `${univ.name} (${univ.code})`,
        departments: ["CSE", "ECE", "IT"],
        classSections: ["CSE-A (15)", "CSE-B (12)", "ECE-A (10)", "IT-A (8)"],
        totalStudents: studentInserts.length,
        totalStaffProfiles: staffSpecs.length,
        subjects: subjectDefs.length,
        attendanceSessionsCreated: attSessionsInput.length,
        studentAttendanceRowsCreated: studentAttInput.length,
        assessmentCycles: ["CS3301 (FINALIZED)", "CS3302 (OPEN)", "EC3301 (OPEN)"],
        demoLoginPassword: DEMO_PASSWORD,
        sampleUsernames: [
          "admin (existing SUPER_ADMIN preserved)",
          "registrar_bit (UNIVERSITY_ADMIN)",
          "hod_cse (DEPARTMENT_ADMIN)",
          "hod_ece (DEPARTMENT_ADMIN)",
          "karthik.cse (TEACHING_STAFF)",
          "priya.cse (TEACHING_STAFF)",
          "divya.ece (TEACHING_STAFF)",
          "kavitha.it (TEACHING_STAFF)",
        ],
      },
      null,
      2
    )
  );
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
