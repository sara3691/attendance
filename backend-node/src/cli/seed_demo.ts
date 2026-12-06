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

const DEMO_USERNAMES = [
  "pu_cs_admin",
  "hod_cs",
  "karthik.cs",
  "priya.cs",
  "arjun.cs",
  "kavitha.cs",
];

const STUDENTS_DATA: Array<{
  section: "BSCCS-A" | "BSCCS-B" | "MSCCS-A" | "MCA-A";
  regNo: string;
  roll: string;
  name: string;
  dob: string;
  phone: string;
  guardian: string;
  bloodGroup: string;
  busRoute: string;
  lowAttendance?: boolean;
}> = [
  // B.Sc. CS - A (12 students)
  { section: "BSCCS-A", regNo: "24PUCS001", roll: "01", name: "Aadhav Subramanian", dob: "2006-03-14", phone: "+91-9842210101", guardian: "Subramanian V", bloodGroup: "O+", busRoute: "Salem Bus Route 2" },
  { section: "BSCCS-A", regNo: "24PUCS002", roll: "02", name: "Abhinaya Murugesan", dob: "2006-05-22", phone: "+91-9842210102", guardian: "Murugesan K", bloodGroup: "A+", busRoute: "University Hostel" },
  { section: "BSCCS-A", regNo: "24PUCS003", roll: "03", name: "Akash Rajendran", dob: "2005-11-08", phone: "+91-9842210103", guardian: "Rajendran S", bloodGroup: "B+", busRoute: "University Hostel" },
  { section: "BSCCS-A", regNo: "24PUCS004", roll: "04", name: "Ananya Krishnamurthy", dob: "2006-01-19", phone: "+91-9842210104", guardian: "Krishnamurthy R", bloodGroup: "O+", busRoute: "Salem Route 5" },
  { section: "BSCCS-A", regNo: "24PUCS005", roll: "05", name: "Bharath Kumar S", dob: "2006-07-03", phone: "+91-9842210105", guardian: "Selvakumar P", bloodGroup: "AB+", busRoute: "University Hostel" },
  { section: "BSCCS-A", regNo: "24PUCS006", roll: "06", name: "Deepika Chandrasekar", dob: "2006-02-27", phone: "+91-9842210106", guardian: "Chandrasekar M", bloodGroup: "A+", busRoute: "University Hostel" },
  { section: "BSCCS-A", regNo: "24PUCS007", roll: "07", name: "Dinesh Karthick V", dob: "2005-12-15", phone: "+91-9842210107", guardian: "Venkatesh T", bloodGroup: "O-", busRoute: "Day Scholar", lowAttendance: true },
  { section: "BSCCS-A", regNo: "24PUCS008", roll: "08", name: "Harini Balasubramanian", dob: "2006-04-11", phone: "+91-9842210108", guardian: "Balasubramanian N", bloodGroup: "B+", busRoute: "Attur Bus Route 1" },
  { section: "BSCCS-A", regNo: "24PUCS009", roll: "09", name: "Harish Natarajan", dob: "2006-08-29", phone: "+91-9842210109", guardian: "Natarajan G", bloodGroup: "O+", busRoute: "University Hostel" },
  { section: "BSCCS-A", regNo: "24PUCS010", roll: "10", name: "Janani Shanmugam", dob: "2006-06-17", phone: "+91-9842210110", guardian: "Shanmugam D", bloodGroup: "A-", busRoute: "University Hostel" },
  { section: "BSCCS-A", regNo: "24PUCS011", roll: "11", name: "Kavin Arumugam", dob: "2006-09-04", phone: "+91-9842210111", guardian: "Arumugam C", bloodGroup: "B+", busRoute: "Day Scholar" },
  { section: "BSCCS-A", regNo: "24PUCS012", roll: "12", name: "Madhan Kumar R", dob: "2005-10-25", phone: "+91-9842210112", guardian: "Ramesh B", bloodGroup: "O+", busRoute: "University Hostel", lowAttendance: true },

  // B.Sc. CS - B (10 students)
  { section: "BSCCS-B", regNo: "24PUCS013", roll: "01", name: "Ragul Vignesh M", dob: "2006-04-06", phone: "+91-9842210201", guardian: "Manickam S", bloodGroup: "B+", busRoute: "University Hostel" },
  { section: "BSCCS-B", regNo: "24PUCS014", roll: "02", name: "Rakshana Gopalan", dob: "2006-07-21", phone: "+91-9842210202", guardian: "Gopalan R", bloodGroup: "O+", busRoute: "Day Scholar" },
  { section: "BSCCS-B", regNo: "24PUCS015", roll: "03", name: "Rohan Senthilkumar", dob: "2006-02-14", phone: "+91-9842210203", guardian: "Senthilkumar M", bloodGroup: "A+", busRoute: "Salem Bus Route 3" },
  { section: "BSCCS-B", regNo: "24PUCS016", roll: "04", name: "Sanjana Devi K", dob: "2006-08-03", phone: "+91-9842210204", guardian: "Kannan V", bloodGroup: "B+", busRoute: "University Hostel" },
  { section: "BSCCS-B", regNo: "24PUCS017", roll: "05", name: "Saravana Kumar P", dob: "2005-11-18", phone: "+91-9842210205", guardian: "Prabhu K", bloodGroup: "AB+", busRoute: "University Hostel", lowAttendance: true },
  { section: "BSCCS-B", regNo: "24PUCS018", roll: "06", name: "Shruti Venkataraman", dob: "2006-01-25", phone: "+91-9842210206", guardian: "Venkataraman J", bloodGroup: "O+", busRoute: "Day Scholar" },
  { section: "BSCCS-B", regNo: "24PUCS019", roll: "07", name: "Siddharth Mohan", dob: "2006-06-10", phone: "+91-9842210207", guardian: "Mohanraj S", bloodGroup: "A+", busRoute: "University Hostel" },
  { section: "BSCCS-B", regNo: "24PUCS020", roll: "08", name: "Sneha Thangaraj", dob: "2006-03-28", phone: "+91-9842210208", guardian: "Thangaraj P", bloodGroup: "B-", busRoute: "University Hostel" },
  { section: "BSCCS-B", regNo: "24PUCS021", roll: "09", name: "Tarun Viswanathan", dob: "2006-09-12", phone: "+91-9842210209", guardian: "Viswanathan G", bloodGroup: "O+", busRoute: "Day Scholar" },
  { section: "BSCCS-B", regNo: "24PUCS022", roll: "10", name: "Vaishnavi Durairaj", dob: "2006-05-05", phone: "+91-9842210210", guardian: "Durairaj M", bloodGroup: "A+", busRoute: "University Hostel" },

  // M.Sc. CS - A (9 students)
  { section: "MSCCS-A", regNo: "25PUMCS001", roll: "01", name: "Aishwarya Ramasamy", dob: "2004-03-04", phone: "+91-9842210301", guardian: "Ramasamy P", bloodGroup: "O+", busRoute: "PG Women Hostel" },
  { section: "MSCCS-A", regNo: "25PUMCS002", roll: "02", name: "Ashwin Karuppasamy", dob: "2004-06-19", phone: "+91-9842210302", guardian: "Karuppasamy R", bloodGroup: "B+", busRoute: "PG Men Hostel" },
  { section: "MSCCS-A", regNo: "25PUMCS003", roll: "03", name: "Bhavana Thirumalai", dob: "2004-01-11", phone: "+91-9842210303", guardian: "Thirumalai S", bloodGroup: "A+", busRoute: "Salem Bus Route 1" },
  { section: "MSCCS-A", regNo: "25PUMCS004", roll: "04", name: "Gokulakrishnan M", dob: "2003-12-07", phone: "+91-9842210304", guardian: "Muthukumar V", bloodGroup: "O+", busRoute: "PG Men Hostel", lowAttendance: true },
  { section: "MSCCS-A", regNo: "25PUMCS005", roll: "05", name: "Lavanya Jagadeesan", dob: "2004-04-23", phone: "+91-9842210305", guardian: "Jagadeesan K", bloodGroup: "AB+", busRoute: "PG Women Hostel" },
  { section: "MSCCS-A", regNo: "25PUMCS006", roll: "06", name: "Manoj Prabhakar S", dob: "2004-08-15", phone: "+91-9842210306", guardian: "Prabhakar N", bloodGroup: "B+", busRoute: "Day Scholar" },
  { section: "MSCCS-A", regNo: "25PUMCS007", roll: "07", name: "Pavithra Perumal", dob: "2004-02-09", phone: "+91-9842210307", guardian: "Perumal C", bloodGroup: "A+", busRoute: "PG Women Hostel" },
  { section: "MSCCS-A", regNo: "25PUMCS008", roll: "08", name: "Rithik Pandian", dob: "2004-05-30", phone: "+91-9842210308", guardian: "Pandian G", bloodGroup: "O-", busRoute: "PG Men Hostel" },
  { section: "MSCCS-A", regNo: "25PUMCS009", roll: "09", name: "Swetha Kathiravan", dob: "2004-07-08", phone: "+91-9842210309", guardian: "Kathiravan B", bloodGroup: "B+", busRoute: "Day Scholar" },

  // MCA - A (9 students)
  { section: "MCA-A", regNo: "25PUMCA001", roll: "01", name: "Aditya Logeshwaran", dob: "2004-03-21", phone: "+91-9842210401", guardian: "Logeshwaran S", bloodGroup: "O+", busRoute: "Day Scholar" },
  { section: "MCA-A", regNo: "25PUMCA002", roll: "02", name: "Dhanya Sakthivel", dob: "2004-06-02", phone: "+91-9842210402", guardian: "Sakthivel P", bloodGroup: "A+", busRoute: "PG Women Hostel" },
  { section: "MCA-A", regNo: "25PUMCA003", roll: "03", name: "Gowtham Sivakumar", dob: "2003-11-26", phone: "+91-9842210403", guardian: "Sivakumar R", bloodGroup: "B+", busRoute: "PG Men Hostel" },
  { section: "MCA-A", regNo: "25PUMCA004", roll: "04", name: "Ishwarya Marimuthu", dob: "2004-02-17", phone: "+91-9842210404", guardian: "Marimuthu K", bloodGroup: "O+", busRoute: "PG Women Hostel" },
  { section: "MCA-A", regNo: "25PUMCA005", roll: "05", name: "Kishore Anand B", dob: "2004-04-08", phone: "+91-9842210405", guardian: "Anand M", bloodGroup: "AB+", busRoute: "Day Scholar", lowAttendance: true },
  { section: "MCA-A", regNo: "25PUMCA006", roll: "06", name: "Monisha Saravanan", dob: "2004-08-11", phone: "+91-9842210406", guardian: "Saravanan V", bloodGroup: "B+", busRoute: "Day Scholar" },
  { section: "MCA-A", regNo: "25PUMCA007", roll: "07", name: "Nithish Kumar T", dob: "2004-01-06", phone: "+91-9842210407", guardian: "Tamilselvan N", bloodGroup: "O+", busRoute: "PG Men Hostel" },
  { section: "MCA-A", regNo: "25PUMCA008", roll: "08", name: "Priyadharshini U", dob: "2004-05-14", phone: "+91-9842210408", guardian: "Udayakumar C", bloodGroup: "A+", busRoute: "PG Women Hostel" },
  { section: "MCA-A", regNo: "25PUMCA009", roll: "09", name: "Surya Narayanan K", dob: "2004-09-10", phone: "+91-9842210409", guardian: "Narayanan R", bloodGroup: "B+", busRoute: "Day Scholar" },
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

async function resetAllAcademicData(adminUserId: string) {
  console.log("Resetting database to clean Periyar University CS Department state (preserving superuser)...");

  await prisma.auditLog.deleteMany({});
  await prisma.notification.deleteMany({});
  await prisma.excelImportJob.deleteMany({});
  await prisma.finalizedResult.deleteMany({});
  await prisma.markCorrectionLog.deleteMany({});
  await prisma.studentTestMark.deleteMany({});
  await prisma.assessmentTest.deleteMany({});
  await prisma.internalAssessmentCycle.deleteMany({});
  await prisma.attendanceCorrectionLog.deleteMany({});
  await prisma.studentAttendance.deleteMany({});
  await prisma.attendanceSession.deleteMany({});
  await prisma.substituteApproval.deleteMany({});
  await prisma.substituteRequest.deleteMany({});
  await prisma.leaveRequest.deleteMany({});
  await prisma.studentEnrollmentRequest.deleteMany({});
  await prisma.saturdayOverride.deleteMany({});
  await prisma.holiday.deleteMany({});
  await prisma.timetableSession.deleteMany({});
  await prisma.timetableVersion.deleteMany({});
  await prisma.periodTemplate.deleteMany({});
  await prisma.timetableConfiguration.deleteMany({});
  await prisma.ruleAssignment.deleteMany({});
  await prisma.ruleVersion.deleteMany({});
  await prisma.academicRule.deleteMany({});
  await prisma.staffSubjectAssignment.deleteMany({});
  await prisma.studentFieldDefinition.deleteMany({});
  await prisma.studentEnrollment.deleteMany({});
  await prisma.student.deleteMany({});
  await prisma.subject.deleteMany({});
  await prisma.classSection.deleteMany({});
  await prisma.course.deleteMany({});
  await prisma.semester.deleteMany({});
  await prisma.academicYear.deleteMany({});
  await prisma.staffProfile.deleteMany({});
  await prisma.department.deleteMany({});
  await prisma.university.deleteMany({});

  await prisma.user.deleteMany({
    where: {
      id: { not: adminUserId },
      is_superuser: false,
      OR: [
        { username: { in: DEMO_USERNAMES } },
        { username: { in: ["registrar_bit", "hod_cse", "hod_ece", "karthik.cse", "priya.cse", "arjun.cse", "divya.ece", "suresh.ece", "kavitha.it", "ramesh.it"] } },
      ],
    },
  });
}

async function main() {
  await ensureDatabaseIndexes();

  const shouldReset = process.argv.includes("--reset");
  const today = getUniversityToday("Asia/Kolkata");

  const adminUser = await prisma.user.findFirst({
    where: { is_superuser: true, is_active: true },
    include: { role_assignments: true },
    orderBy: { created_at: "asc" },
  });
  if (!adminUser) {
    throw new Error("No active superuser found. Run `npm run seed:superuser` first.");
  }

  if (shouldReset) {
    await resetAllAcademicData(adminUser.id);
  }

  const existingUniv = await prisma.university.findFirst({
    where: { code: "PU", is_deleted: false },
  });
  if (existingUniv) {
    console.log(
      `Periyar University ('PU') already exists. Run with '--reset' to re-seed cleanly.`
    );
    return;
  }

  const sharedPwHash = await hashPassword(DEMO_PASSWORD);

  // 1. Single University: Periyar University
  const univ = await prisma.university.create({
    data: {
      name: "Periyar University",
      code: "PU",
      timezone: "Asia/Kolkata",
      address: "Periyar Palkalai Nagar, Salem, Tamil Nadu 636011",
      contact_email: "registrar@periyaruniversity.ac.in",
      is_active: true,
    },
  });

  // 2. Single Department: Computer Science Department
  const csDept = await prisma.department.create({
    data: {
      university_id: univ.id,
      name: "Computer Science",
      code: "CS",
    },
  });

  // 3. CS Programmes / Courses (multi-course single-dept model)
  const [bscCourse, mscCourse, mcaCourse] = await Promise.all([
    prisma.course.create({
      data: {
        department_id: csDept.id,
        name: "B.Sc. Computer Science",
        code: "BSCCS",
        duration_years: 3,
      },
    }),
    prisma.course.create({
      data: {
        department_id: csDept.id,
        name: "M.Sc. Computer Science",
        code: "MSCCS",
        duration_years: 2,
      },
    }),
    prisma.course.create({
      data: {
        department_id: csDept.id,
        name: "Master of Computer Applications",
        code: "MCA",
        duration_years: 2,
      },
    }),
  ]);

  // 4. Academic Year & Semesters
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
        name: "Odd Semester (2026)",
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
        name: "Even Semester (2027)",
        number: 4,
        start_date: sem4Start,
        end_date: sem4End,
        is_current: false,
        is_active: true,
      },
    }),
  ]);

  // 5. Class Sections across B.Sc CS, M.Sc CS, and MCA
  const [secBscA, secBscB, secMscA, secMcaA] = await Promise.all([
    prisma.classSection.create({
      data: { course_id: bscCourse.id, semester_id: sem3.id, name: "A", room_code: "CS-101" },
    }),
    prisma.classSection.create({
      data: { course_id: bscCourse.id, semester_id: sem3.id, name: "B", room_code: "CS-102" },
    }),
    prisma.classSection.create({
      data: { course_id: mscCourse.id, semester_id: sem3.id, name: "A", room_code: "CS-201" },
    }),
    prisma.classSection.create({
      data: { course_id: mcaCourse.id, semester_id: sem3.id, name: "A", room_code: "CS-202" },
    }),
  ]);
  const sectionMap = {
    "BSCCS-A": { cls: secBscA, course: bscCourse },
    "BSCCS-B": { cls: secBscB, course: bscCourse },
    "MSCCS-A": { cls: secMscA, course: mscCourse },
    "MCA-A": { cls: secMcaA, course: mcaCourse },
  } as const;

  // 6. Staff & Admin Accounts (All Computer Science Dept, multi-course/multi-subject)
  const puAdminUser = await upsertUserWithRole({
    username: "pu_cs_admin",
    email: "office.cs@periyaruniversity.ac.in",
    fullName: "Dr. R. Subramanian",
    passwordHash: sharedPwHash,
    role: RoleChoices.UNIVERSITY_ADMIN,
    universityId: univ.id,
  });

  const staffSpecs = [
    { key: "hod_cs", username: "hod_cs", email: "hod.cs@periyaruniversity.ac.in", fullName: "Dr. K. Thangavel", role: RoleChoices.DEPARTMENT_ADMIN, code: "PU-CS-001", designation: "Professor & HOD", phone: "+91-9842200101" },
    { key: "karthik", username: "karthik.cs", email: "karthik@periyaruniversity.ac.in", fullName: "Prof. Karthik Narayanan", role: RoleChoices.TEACHING_STAFF, code: "PU-CS-002", designation: "Assistant Professor", phone: "+91-9842200102" },
    { key: "priya", username: "priya.cs", email: "priya@periyaruniversity.ac.in", fullName: "Prof. Priya Dharshini", role: RoleChoices.TEACHING_STAFF, code: "PU-CS-003", designation: "Associate Professor", phone: "+91-9842200103" },
    { key: "arjun", username: "arjun.cs", email: "arjun@periyaruniversity.ac.in", fullName: "Prof. Arjun Venkatesh", role: RoleChoices.TEACHING_STAFF, code: "PU-CS-004", designation: "Assistant Professor", phone: "+91-9842200104" },
    { key: "kavitha", username: "kavitha.cs", email: "kavitha@periyaruniversity.ac.in", fullName: "Prof. Kavitha Selvam", role: RoleChoices.TEACHING_STAFF, code: "PU-CS-005", designation: "Associate Professor", phone: "+91-9842200105" },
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
      departmentId: csDept.id,
    });
    const profile = await prisma.staffProfile.create({
      data: {
        user_id: user.id,
        university_id: univ.id,
        department_id: csDept.id,
        employee_code: s.code,
        designation: s.designation,
        phone: s.phone,
        is_active: true,
      },
    });
    staffByKey.set(s.key, { user, profile });
  }

  // 7. CS Department Subjects across B.Sc CS, M.Sc CS, and MCA
  const subjectDefs = [
    { key: "CS2301", course: bscCourse, code: "CS2301", name: "Data Structures & Algorithms", type: "THEORY" },
    { key: "CS2302", course: bscCourse, code: "CS2302", name: "Database Management Systems", type: "THEORY" },
    { key: "CS2303", course: bscCourse, code: "CS2303", name: "Java & Object Oriented Programming", type: "THEORY" },
    { key: "CS2304", course: bscCourse, code: "CS2304", name: "Data Structures & SQL Lab", type: "LAB" },
    { key: "MCS101", course: mscCourse, code: "MCS101", name: "Advanced Algorithms & Complexity", type: "THEORY" },
    { key: "MCS102", course: mscCourse, code: "MCS102", name: "Distributed Cloud Systems", type: "THEORY" },
    { key: "MCS103", course: mscCourse, code: "MCS103", name: "Machine Learning Foundations", type: "THEORY" },
    { key: "MCS104", course: mscCourse, code: "MCS104", name: "Python & ML Laboratory", type: "LAB" },
    { key: "MCA101", course: mcaCourse, code: "MCA101", name: "Full-Stack Web Engineering", type: "THEORY" },
    { key: "MCA102", course: mcaCourse, code: "MCA102", name: "Operating Systems & Linux", type: "THEORY" },
    { key: "MCA103", course: mcaCourse, code: "MCA103", name: "Software Architecture & Agile", type: "THEORY" },
  ] as const;

  const subjectByCode = new Map<string, Awaited<ReturnType<typeof prisma.subject.create>>>();
  for (const sub of subjectDefs) {
    const created = await prisma.subject.create({
      data: {
        department_id: csDept.id,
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

  // 8. StaffSubjectAssignments (single staff teaching multiple subjects & courses!)
  const assignmentPairs: Array<{ section: keyof typeof sectionMap; subject: string; staffKey: string }> = [
    // BSCCS-A
    { section: "BSCCS-A", subject: "CS2301", staffKey: "karthik" },
    { section: "BSCCS-A", subject: "CS2302", staffKey: "priya" },
    { section: "BSCCS-A", subject: "CS2303", staffKey: "arjun" },
    { section: "BSCCS-A", subject: "CS2304", staffKey: "karthik" },
    // BSCCS-B
    { section: "BSCCS-B", subject: "CS2301", staffKey: "karthik" },
    { section: "BSCCS-B", subject: "CS2302", staffKey: "priya" },
    { section: "BSCCS-B", subject: "CS2303", staffKey: "arjun" },
    { section: "BSCCS-B", subject: "CS2304", staffKey: "priya" },
    // MSCCS-A
    { section: "MSCCS-A", subject: "MCS101", staffKey: "hod_cs" },
    { section: "MSCCS-A", subject: "MCS102", staffKey: "priya" },
    { section: "MSCCS-A", subject: "MCS103", staffKey: "kavitha" },
    { section: "MSCCS-A", subject: "MCS104", staffKey: "hod_cs" },
    // MCA-A (karthik, arjun & kavitha also handle MCA courses!)
    { section: "MCA-A", subject: "MCA101", staffKey: "karthik" },
    { section: "MCA-A", subject: "MCA102", staffKey: "arjun" },
    { section: "MCA-A", subject: "MCA103", staffKey: "kavitha" },
  ];

  await prisma.staffSubjectAssignment.createMany({
    data: assignmentPairs.map((a) => ({
      staff_id: staffByKey.get(a.staffKey)!.profile.id,
      class_section_id: sectionMap[a.section].cls.id,
      subject_id: subjectByCode.get(a.subject)!.id,
      is_primary: true,
      is_active: true,
      assigned_by_id: puAdminUser.id,
    })),
  });

  // 9. TimetableConfiguration & 6 PeriodTemplates
  await prisma.timetableConfiguration.create({
    data: {
      university_id: univ.id,
      regular_weekdays: [0, 1, 2, 3, 4],
    },
  });

  const periods = [
    { num: 1, name: "Hour 1", start: "09:00:00", end: "09:50:00" },
    { num: 2, name: "Hour 2", start: "09:50:00", end: "10:40:00" },
    { num: 3, name: "Hour 3", start: "10:55:00", end: "11:45:00" },
    { num: 4, name: "Hour 4", start: "11:45:00", end: "12:35:00" },
    { num: 5, name: "Hour 5", start: "13:30:00", end: "14:20:00" },
    { num: 6, name: "Hour 6", start: "14:20:00", end: "15:10:00" },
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

  // 10. Published Clash-Free 6-Hour Timetable Grid (with intentional empty Friday P6 free/library slots!)
  const scheduleGrid: Record<
    keyof typeof sectionMap,
    Record<number, Array<{ period: number; subject: string; staffKey: string }>>
  > = {
    "BSCCS-A": {
      0: [
        { period: 1, subject: "CS2301", staffKey: "karthik" },
        { period: 2, subject: "CS2302", staffKey: "priya" },
        { period: 3, subject: "CS2303", staffKey: "arjun" },
        { period: 4, subject: "CS2304", staffKey: "karthik" },
        { period: 5, subject: "CS2302", staffKey: "priya" },
        { period: 6, subject: "CS2303", staffKey: "arjun" },
      ],
      1: [
        { period: 1, subject: "CS2302", staffKey: "priya" },
        { period: 2, subject: "CS2303", staffKey: "arjun" },
        { period: 3, subject: "CS2301", staffKey: "karthik" },
        { period: 4, subject: "CS2304", staffKey: "karthik" },
        { period: 5, subject: "CS2303", staffKey: "arjun" },
        { period: 6, subject: "CS2302", staffKey: "priya" },
      ],
      2: [
        { period: 1, subject: "CS2303", staffKey: "arjun" },
        { period: 2, subject: "CS2301", staffKey: "karthik" },
        { period: 3, subject: "CS2302", staffKey: "priya" },
        { period: 4, subject: "CS2304", staffKey: "karthik" },
        { period: 5, subject: "CS2301", staffKey: "karthik" },
        { period: 6, subject: "CS2303", staffKey: "arjun" },
      ],
      3: [
        { period: 1, subject: "CS2301", staffKey: "karthik" },
        { period: 2, subject: "CS2303", staffKey: "arjun" },
        { period: 3, subject: "CS2302", staffKey: "priya" },
        { period: 4, subject: "CS2304", staffKey: "karthik" },
        { period: 5, subject: "CS2303", staffKey: "arjun" },
        { period: 6, subject: "CS2301", staffKey: "karthik" },
      ],
      4: [
        { period: 1, subject: "CS2303", staffKey: "arjun" },
        { period: 2, subject: "CS2302", staffKey: "priya" },
        { period: 3, subject: "CS2301", staffKey: "karthik" },
        { period: 4, subject: "CS2302", staffKey: "priya" },
        { period: 5, subject: "CS2304", staffKey: "karthik" },
        // P6 intentionally left empty as Free/Library slot!
      ],
    },
    "BSCCS-B": {
      0: [
        { period: 1, subject: "CS2302", staffKey: "priya" },
        { period: 2, subject: "CS2301", staffKey: "karthik" },
        { period: 3, subject: "CS2304", staffKey: "priya" },
        { period: 4, subject: "CS2303", staffKey: "arjun" },
        { period: 5, subject: "CS2301", staffKey: "karthik" },
        { period: 6, subject: "CS2304", staffKey: "priya" },
      ],
      1: [
        { period: 1, subject: "CS2301", staffKey: "karthik" },
        { period: 2, subject: "CS2302", staffKey: "priya" },
        { period: 3, subject: "CS2303", staffKey: "arjun" },
        { period: 4, subject: "CS2304", staffKey: "priya" },
        { period: 5, subject: "CS2301", staffKey: "karthik" },
        { period: 6, subject: "CS2303", staffKey: "arjun" },
      ],
      2: [
        { period: 1, subject: "CS2302", staffKey: "priya" },
        { period: 2, subject: "CS2303", staffKey: "arjun" },
        { period: 3, subject: "CS2301", staffKey: "karthik" },
        { period: 4, subject: "CS2304", staffKey: "priya" },
        { period: 5, subject: "CS2303", staffKey: "arjun" },
        { period: 6, subject: "CS2301", staffKey: "karthik" },
      ],
      3: [
        { period: 1, subject: "CS2302", staffKey: "priya" },
        { period: 2, subject: "CS2301", staffKey: "karthik" },
        { period: 3, subject: "CS2303", staffKey: "arjun" },
        { period: 4, subject: "CS2304", staffKey: "priya" },
        { period: 5, subject: "CS2302", staffKey: "priya" },
        { period: 6, subject: "CS2303", staffKey: "arjun" },
      ],
      4: [
        { period: 1, subject: "CS2302", staffKey: "priya" },
        { period: 2, subject: "CS2303", staffKey: "arjun" },
        { period: 3, subject: "CS2304", staffKey: "priya" },
        { period: 4, subject: "CS2301", staffKey: "karthik" },
        { period: 5, subject: "CS2303", staffKey: "arjun" },
        // P6 empty
      ],
    },
    "MSCCS-A": {
      0: [
        { period: 1, subject: "MCS101", staffKey: "hod_cs" },
        { period: 2, subject: "MCS103", staffKey: "kavitha" },
        { period: 3, subject: "MCS104", staffKey: "hod_cs" },
        { period: 4, subject: "MCS102", staffKey: "priya" },
        { period: 5, subject: "MCS103", staffKey: "kavitha" },
        { period: 6, subject: "MCS101", staffKey: "hod_cs" },
      ],
      1: [
        { period: 1, subject: "MCS103", staffKey: "kavitha" },
        { period: 2, subject: "MCS101", staffKey: "hod_cs" },
        { period: 3, subject: "MCS102", staffKey: "priya" },
        { period: 4, subject: "MCS104", staffKey: "hod_cs" },
        { period: 5, subject: "MCS102", staffKey: "priya" },
        { period: 6, subject: "MCS101", staffKey: "hod_cs" },
      ],
      2: [
        { period: 1, subject: "MCS101", staffKey: "hod_cs" },
        { period: 2, subject: "MCS102", staffKey: "priya" },
        { period: 3, subject: "MCS103", staffKey: "kavitha" },
        { period: 4, subject: "MCS104", staffKey: "hod_cs" },
        { period: 5, subject: "MCS102", staffKey: "priya" },
        { period: 6, subject: "MCS103", staffKey: "kavitha" },
      ],
      3: [
        { period: 1, subject: "MCS101", staffKey: "hod_cs" },
        { period: 2, subject: "MCS102", staffKey: "priya" },
        { period: 3, subject: "MCS104", staffKey: "hod_cs" },
        { period: 4, subject: "MCS103", staffKey: "kavitha" },
        { period: 5, subject: "MCS101", staffKey: "hod_cs" },
        { period: 6, subject: "MCS102", staffKey: "priya" },
      ],
      4: [
        { period: 1, subject: "MCS101", staffKey: "hod_cs" },
        { period: 2, subject: "MCS103", staffKey: "kavitha" },
        { period: 3, subject: "MCS103", staffKey: "kavitha" },
        { period: 4, subject: "MCS104", staffKey: "hod_cs" },
        { period: 5, subject: "MCS102", staffKey: "priya" },
        { period: 6, subject: "MCS101", staffKey: "hod_cs" },
      ],
    },
    "MCA-A": {
      0: [
        { period: 1, subject: "MCA102", staffKey: "arjun" },
        { period: 2, subject: "MCA102", staffKey: "arjun" },
        { period: 3, subject: "MCA101", staffKey: "karthik" },
        { period: 4, subject: "MCA103", staffKey: "kavitha" },
        { period: 5, subject: "MCA102", staffKey: "arjun" },
        { period: 6, subject: "MCA103", staffKey: "kavitha" },
      ],
      1: [
        { period: 1, subject: "MCA102", staffKey: "arjun" },
        { period: 2, subject: "MCA103", staffKey: "kavitha" },
        { period: 3, subject: "MCA103", staffKey: "kavitha" },
        { period: 4, subject: "MCA102", staffKey: "arjun" },
        { period: 5, subject: "MCA103", staffKey: "kavitha" },
        { period: 6, subject: "MCA101", staffKey: "karthik" },
      ],
      2: [
        { period: 1, subject: "MCA103", staffKey: "kavitha" },
        { period: 2, subject: "MCA103", staffKey: "kavitha" },
        { period: 3, subject: "MCA102", staffKey: "arjun" },
        { period: 4, subject: "MCA102", staffKey: "arjun" },
        { period: 5, subject: "MCA103", staffKey: "kavitha" },
      ],
      3: [
        { period: 1, subject: "MCA103", staffKey: "kavitha" },
        { period: 2, subject: "MCA103", staffKey: "kavitha" },
        { period: 3, subject: "MCA101", staffKey: "karthik" },
        { period: 4, subject: "MCA102", staffKey: "arjun" },
        { period: 5, subject: "MCA101", staffKey: "karthik" },
        { period: 6, subject: "MCA103", staffKey: "kavitha" },
      ],
      4: [
        { period: 1, subject: "MCA103", staffKey: "kavitha" },
        { period: 2, subject: "MCA101", staffKey: "karthik" },
        { period: 3, subject: "MCA102", staffKey: "arjun" },
        { period: 4, subject: "MCA102", staffKey: "arjun" },
        { period: 5, subject: "MCA103", staffKey: "kavitha" },
        { period: 6, subject: "MCA101", staffKey: "karthik" },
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
        published_by_id: puAdminUser.id,
        published_at: new Date(),
        notes: "Periyar University CS Department published weekly timetable",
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

  // 11. Custom Student Field Definitions + Students with unique QR Tokens
  await prisma.studentFieldDefinition.createMany({
    data: [
      {
        university_id: univ.id,
        department_id: csDept.id,
        field_key: "blood_group",
        label: "Blood Group",
        field_type: "SELECT",
        options: ["O+", "O-", "A+", "A-", "B+", "B-", "AB+", "AB-"],
        placeholder: "",
        is_required: true,
        sort_order: 1,
        is_active: true,
        created_by_id: adminUser.id,
      },
      {
        university_id: univ.id,
        department_id: csDept.id,
        field_key: "bus_route_hostel",
        label: "Hostel / Bus Route",
        field_type: "TEXT",
        options: [],
        placeholder: "e.g. Day Scholar / Salem Route 2",
        is_required: false,
        sort_order: 2,
        is_active: true,
        created_by_id: adminUser.id,
      },
    ],
  });

  const enrollmentsBySection: Record<
    keyof typeof sectionMap,
    Array<{ enrollmentId: string; studentId: string; regNo: string; fullName: string; lowAttendance: boolean }>
  > = {
    "BSCCS-A": [],
    "BSCCS-B": [],
    "MSCCS-A": [],
    "MCA-A": [],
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
      department_id: csDept.id,
      registration_number: st.regNo,
      full_name: st.name,
      date_of_birth: st.dob,
      email: `${st.regNo.toLowerCase()}@periyaruniversity.ac.in`,
      phone: st.phone,
      guardian_name: st.guardian,
      metadata: { blood_group: st.bloodGroup, bus_route_hostel: st.busRoute },
      qr_token: randomUUID(),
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

  // 12. Academic Rule, RuleVersion & Assignment
  const academicRule = await prisma.academicRule.create({
    data: {
      university_id: univ.id,
      name: "Periyar University CS R2026 — Best of Two + Model Internal",
      rule_type: "COMBINED",
      is_active: true,
    },
  });

  const ruleVersion = await createRuleVersion({
    academicRuleId: academicRule.id,
    universityId: univ.id,
    ruleName: academicRule.name,
    effectiveFrom: sem3Start,
    actorId: puAdminUser.id,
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
  const pastRainHolidayDate = findNearestPastWeekday(today, 2);
  const earlierFestivalDate = addDays(today, -24);
  const nextFriday = findNearestFutureWeekday(today, 4);
  const lastSaturday = findNearestPastWeekday(today, 5);
  const nextSaturday = findNearestFutureWeekday(today, 5);
  const gandhiDate = sem3Start <= "2026-10-02" && "2026-10-02" <= today ? "2026-10-02" : addDays(today, -45);

  const holidayDefs: Array<{ date: string; type: string; title: string; desc: string }> = [
    {
      date: gandhiDate,
      type: "FULL_DAY",
      title: "Gandhi Jayanthi",
      desc: "National public holiday",
    },
    {
      date: earlierFestivalDate,
      type: "FULL_DAY",
      title: "Institutional Festival Holiday",
      desc: "Declared holiday",
    },
    {
      date: pastRainHolidayDate,
      type: "FULL_DAY",
      title: "Salem Heavy Rain Holiday",
      desc: "Unexpected weather leave — excluded from attendance conducted totals",
    },
    {
      date: nextFriday,
      type: "HALF_DAY_AFTERNOON",
      title: "CS Symposium Inaugural (Afternoon)",
      desc: "Afternoon hours suspended for Department Technical Symposium",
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
        created_by_id: puAdminUser.id,
      },
    });
  }

  await prisma.saturdayOverride.createMany({
    data: [
      {
        university_id: univ.id,
        academic_date: lastSaturday,
        mode: "FOLLOW_WEEKDAY",
        follow_weekday: 0,
        reason: "Compensatory Working Saturday (Follows Monday Timetable)",
        created_by_id: puAdminUser.id,
      },
      {
        university_id: univ.id,
        academic_date: nextSaturday,
        mode: "FOLLOW_WEEKDAY",
        follow_weekday: 4,
        reason: "Placement Prep Working Saturday (Follows Friday Timetable)",
        created_by_id: puAdminUser.id,
      },
    ],
  });

  // 14. Leave Requests
  const pastLeaveDate = findNearestPastWeekday(today, 1);
  const priyaProfile = staffByKey.get("priya")!.profile;
  const arjunProfile = staffByKey.get("arjun")!.profile;
  const kavithaProfile = staffByKey.get("kavitha")!.profile;
  const hodUser = staffByKey.get("hod_cs")!.user;

  await prisma.leaveRequest.createMany({
    data: [
      {
        staff_id: priyaProfile.id,
        start_date: pastLeaveDate,
        end_date: pastLeaveDate,
        leave_type: "CASUAL",
        reason: "Attended family medical checkup in Salem",
        status: "APPROVED",
        reviewed_by_id: hodUser.id,
        reviewed_at: new Date(),
        review_remarks: "Approved with department coverage.",
      },
      {
        staff_id: arjunProfile.id,
        start_date: addDays(today, 5),
        end_date: addDays(today, 5),
        leave_type: "ON_DUTY",
        reason: "Attending Periyar University AI FDP Workshop",
        status: "PENDING",
      },
      {
        staff_id: kavithaProfile.id,
        start_date: addDays(today, 6),
        end_date: addDays(today, 7),
        leave_type: "EARNED",
        reason: "Personal family ceremony",
        status: "PENDING",
      },
    ],
  });

  // 15. Attendance Sessions & Records (21 days history; leave most recent active day P3 PENDING for live QR scan demo!)
  const attSessionsInput: Prisma.AttendanceSessionCreateManyInput[] = [];
  const studentAttInput: Prisma.StudentAttendanceCreateManyInput[] = [];
  const latestWeekday = getCalendarWeekday(today) <= 4 ? today : findNearestPastWeekday(today, 4);

  for (let offset = -21; offset <= 0; offset++) {
    const dateStr = addDays(today, offset);
    if (dateStr < sem3Start) continue;
    const calDay = getCalendarWeekday(dateStr);

    let effWeekday: number | null = null;
    if (dateStr === lastSaturday) {
      effWeekday = 0;
    } else if (calDay >= 0 && calDay <= 4) {
      effWeekday = calDay;
    } else {
      continue;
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
        const isPriyaLeaveSlot = dateStr === pastLeaveDate && tt.staffKey === "priya";

        if (isRainHoliday) {
          if (secKey === "BSCCS-A" && tt.period_number <= 2) {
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
              cancellation_reason: "Declared unexpected holiday: Salem Heavy Rain Holiday (FULL_DAY)",
            });
          }
          continue;
        }

        const isLatestActiveDay = dateStr === latestWeekday;
        if (isLatestActiveDay && tt.period_number >= 4) continue;

        const sessionStatus = isLatestActiveDay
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
              ? staffByKey.get("hod_cs")!.profile.id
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

          const seed = Math.abs(offset * 31 + idx * 17 + tt.period_number * 13);
          let status: "PRESENT" | "ABSENT" | "OD" | "EXEMPTED" = "PRESENT";
          let remarks = "";

          if (stu.lowAttendance) {
            if (seed % 10 < 3) status = "ABSENT";
            else if (seed % 23 === 0) {
              status = "OD";
              remarks = "NSS Parade Duty";
            }
          } else {
            if (seed % 17 === 0) status = "ABSENT";
            else if (seed % 29 === 0) {
              status = "OD";
              remarks = "Inter-College Symposium OD";
            } else if (seed % 47 === 0) {
              status = "EXEMPTED";
              remarks = "Medical Exemption Approved";
            }
          }

          studentAttInput.push({
            id: saId,
            attendance_session_id: sessionId,
            student_enrollment_id: stu.enrollmentId,
            status,
            remarks,
            marked_by_id: isPriyaLeaveSlot ? hodUser.id : staffByKey.get(tt.staffKey)!.user.id,
            marked_at: sessionTs,
          });
        });
      }
    }
  }

  for (const chunk of chunkArray(attSessionsInput, 200)) {
    await prisma.attendanceSession.createMany({ data: chunk });
  }
  for (const chunk of chunkArray(studentAttInput, 500)) {
    await prisma.studentAttendance.createMany({ data: chunk });
  }

  // 16. Substitute Requests (clash-free)
  const fridayP1Arjun = allTtSessions.find(
    (s) => s.sectionKey === "BSCCS-A" && s.day_of_week === 4 && s.period_number === 1
  );
  const nextMonday = findNearestFutureWeekday(today, 0);
  const mondayP1Priya = allTtSessions.find(
    (s) => s.sectionKey === "BSCCS-B" && s.day_of_week === 0 && s.period_number === 1
  );

  if (fridayP1Arjun) {
    await prisma.substituteRequest.create({
      data: {
        requesting_staff_id: arjunProfile.id,
        proposed_substitute_id: staffByKey.get("karthik")!.profile.id,
        timetable_session_id: fridayP1Arjun.id,
        academic_date: nextFriday,
        reason: "CS Department Coding Club Seminar Hall coordination",
        status: "PENDING",
      },
    });
  }

  if (mondayP1Priya) {
    const subApproved = await prisma.substituteRequest.create({
      data: {
        requesting_staff_id: priyaProfile.id,
        proposed_substitute_id: kavithaProfile.id,
        timetable_session_id: mondayP1Priya.id,
        academic_date: nextMonday,
        reason: "External Practical Examiner duty",
        status: "APPROVED",
      },
    });
    await prisma.substituteApproval.create({
      data: {
        substitute_request_id: subApproved.id,
        approved_substitute_id: kavithaProfile.id,
        approved_by_id: hodUser.id,
        timetable_session_id: mondayP1Priya.id,
        valid_date: nextMonday,
        period_number: mondayP1Priya.period_number,
        expires_at: new Date(`${nextMonday}T23:59:59+05:30`),
      },
    });
  }

  // 17. Student Enrollment Requests
  await prisma.studentEnrollmentRequest.createMany({
    data: [
      {
        university_id: univ.id,
        department_id: csDept.id,
        class_section_id: secBscA.id,
        requested_by_user_id: staffByKey.get("karthik")!.user.id,
        requested_by_staff_id: staffByKey.get("karthik")!.profile.id,
        registration_number: "24PUCS099L",
        full_name: "Santhosh Kumar M",
        roll_number: "99",
        email: "24pucs099l@periyaruniversity.ac.in",
        phone: "+91-9842210999",
        date_of_birth: "2005-08-19",
        guardian_name: "Murugan S",
        reason: "Lateral entry admission approved by Periyar University COE",
        status: "PENDING",
      },
    ],
  });

  // 18. Internal Assessment Cycles (CS2301 FINALIZED + CS2302 OPEN + MCA101 OPEN)
  const cs2301CycleId = await createAssessmentCycle({
    classSectionId: secBscA.id,
    subjectId: subjectByCode.get("CS2301")!.id,
    ruleVersionId: ruleVersion.id,
    name: "Odd Sem Internal — CS2301 (B.Sc. CS A)",
    includeModelExam: true,
    actorId: hodUser.id,
  });
  const cs2301Cycle = await prisma.internalAssessmentCycle.findUniqueOrThrow({
    where: { id: cs2301CycleId },
    include: { tests: { orderBy: { test_number: "asc" } } },
  });
  const [t1Cs1, t2Cs1, modelCs1] = cs2301Cycle.tests;
  const cs2301Marks = enrollmentsBySection["BSCCS-A"].flatMap((stu, i) => [
    {
      assessment_test: t1Cs1!.id,
      student_enrollment: stu.enrollmentId,
      status: i === 2 ? "EXEMPTED" : i === 6 ? "ABSENT" : "SCORED",
      ...(i === 2 || i === 6 ? {} : { obtained_marks: Math.min(50, 34 + ((i * 3) % 15)) }),
    },
    {
      assessment_test: t2Cs1!.id,
      student_enrollment: stu.enrollmentId,
      status: "SCORED",
      obtained_marks: Math.min(50, stu.lowAttendance ? 28 + (i % 6) : 37 + ((i * 5) % 13)),
    },
    {
      assessment_test: modelCs1!.id,
      student_enrollment: stu.enrollmentId,
      status: "SCORED",
      obtained_marks: Math.min(100, stu.lowAttendance ? 54 + (i % 8) : 72 + ((i * 7) % 26)),
    },
  ]);
  await saveTestMarks({
    cycleId: cs2301CycleId,
    entries: cs2301Marks,
    user: staffByKey.get("karthik")!.user,
  });
  await finalizeAssessmentCycle({ cycleId: cs2301CycleId, actorId: hodUser.id });

  const mca101CycleId = await createAssessmentCycle({
    classSectionId: secMcaA.id,
    subjectId: subjectByCode.get("MCA101")!.id,
    ruleVersionId: ruleVersion.id,
    name: "Odd Sem Internal — MCA101 (MCA A)",
    includeModelExam: true,
    actorId: hodUser.id,
  });
  const mca101Cycle = await prisma.internalAssessmentCycle.findUniqueOrThrow({
    where: { id: mca101CycleId },
    include: { tests: { orderBy: { test_number: "asc" } } },
  });
  await saveTestMarks({
    cycleId: mca101CycleId,
    entries: enrollmentsBySection["MCA-A"].flatMap((stu, i) => [
      { assessment_test: mca101Cycle.tests[0]!.id, student_enrollment: stu.enrollmentId, status: "SCORED", obtained_marks: 34 + ((i * 3) % 14) },
      { assessment_test: mca101Cycle.tests[1]!.id, student_enrollment: stu.enrollmentId, status: "SCORED", obtained_marks: 38 + ((i * 4) % 11) },
    ]),
    user: staffByKey.get("karthik")!.user,
  });

  // 19. ExcelImportJob, Notifications, AuditLog
  await prisma.excelImportJob.create({
    data: {
      uploaded_by_id: hodUser.id,
      university_id: univ.id,
      department_id: csDept.id,
      academic_year_id: ay.id,
      semester_id: sem3.id,
      course_id: bscCourse.id,
      class_section_id: secBscA.id,
      original_filename: "PU_BSc_CS_A_Nominal_Roll_2026.xlsx",
      stored_path: "imports/pu_bsc_cs_a_2026.xlsx",
      file_size_bytes: 21504,
      file_sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      available_sheets: ["Students"],
      selected_sheet: "Students",
      detected_headers: ["Registration No", "Student Name", "Roll No", "Email", "Phone"],
      column_mapping: {
        registration_number: "Registration No",
        full_name: "Student Name",
        roll_number: "Roll No",
        email: "Email",
        phone: "Phone",
      },
      duplicate_policy: "FAIL_ON_DUPLICATE",
      status: "COMPLETED",
      total_rows: 12,
      inserted_rows: 12,
      skipped_rows: 0,
      duplicate_rows: 0,
      failed_rows: 0,
      row_errors: [],
      completed_at: new Date(),
    },
  });

  await prisma.notification.createMany({
    data: [
      {
        recipient_id: adminUser.id,
        title: "2 Staff Leave Requests Pending",
        message: "Prof. Arjun Venkatesh and Prof. Kavitha Selvam submitted upcoming leave requests.",
        category: "LEAVE",
        is_read: false,
        link: "/leaves",
      },
      {
        recipient_id: adminUser.id,
        title: "1 Student Enrollment Request Pending",
        message: "Lateral entry request for 24PUCS099L awaits CS Department approval.",
        category: "ENROLLMENT",
        is_read: false,
        link: "/students",
      },
      {
        recipient_id: staffByKey.get("karthik")!.user.id,
        title: "QR Attendance Ready",
        message: "Student QR IDs generated for B.Sc. CS & MCA courses.",
        category: "SYSTEM",
        is_read: false,
        link: "/attendance",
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
        after_state: { code: "PU", name: "Periyar University", department: "Computer Science" },
        reason: "Periyar University CS Department workspace initialized",
      },
      {
        actor_id: puAdminUser.id,
        university_id: univ.id,
        action: AuditAction.CREATE,
        entity_type: "TimetableVersion",
        entity_id: versionBySection.get("BSCCS-A")!,
        after_state: { status: "PUBLISHED", section: "BSCCS A", periods_per_day: 6 },
        reason: "Published 6-hour CS timetable",
      },
    ],
  });

  console.log("=== Seeded Periyar University — Computer Science Department ===");
  console.log(
    JSON.stringify(
      {
        university: `${univ.name} (${univ.code})`,
        department: `${csDept.name} (${csDept.code})`,
        courses: ["BSCCS (B.Sc. CS)", "MSCCS (M.Sc. CS)", "MCA"],
        classSections: ["BSCCS A (12)", "BSCCS B (10)", "MSCCS A (9)", "MCA A (9)"],
        customFields: ["Blood Group (SELECT, required)", "Hostel / Bus Route (TEXT)"],
        totalStudentsWithQR: studentInserts.length,
        totalStaffProfiles: staffSpecs.length,
        subjects: subjectDefs.length,
        attendanceSessionsCreated: attSessionsInput.length,
        studentAttendanceRowsCreated: studentAttInput.length,
        latestActiveWeekdaySample: latestWeekday,
        demoLoginPassword: DEMO_PASSWORD,
        sampleUsernames: [
          "admin (existing SUPER_ADMIN preserved)",
          "pu_cs_admin (UNIVERSITY_ADMIN)",
          "hod_cs (DEPARTMENT_ADMIN)",
          "karthik.cs (TEACHING_STAFF — teaches BSCCS & MCA)",
          "priya.cs (TEACHING_STAFF — teaches BSCCS & MSCCS)",
          "arjun.cs (TEACHING_STAFF — teaches BSCCS & MCA)",
          "kavitha.cs (TEACHING_STAFF — teaches MSCCS & MCA)",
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
