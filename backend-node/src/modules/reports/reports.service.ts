import type { Prisma } from "@prisma/client";
import { PermissionDeniedError, ValidationError } from "../../common/errors.js";
import { getUniversityNow } from "../../common/timezone.js";
import { prisma } from "../../db/prisma.js";
import {
  getScopedDepartmentIds,
  getScopedUniversityIds,
  getUserRoles,
  RoleChoices,
  type AuthenticatedUser,
} from "../accounts/permissions.js";
import { computeBestOfTwoPreview } from "../internal_assessment/assessment.service.js";
import { calculateBulkAttendanceMetrics, resolveRuleVersion } from "../rules_engine/rules.service.js";

export interface GeneratedReport {
  report_type: string;
  title: string;
  columns: string[];
  rows: Array<Record<string, unknown>>;
}

const REPORT_TYPES = new Set([
  "student_attendance",
  "class_attendance",
  "subject_attendance",
  "staff_attendance",
  "daily_attendance",
  "monthly_attendance",
  "semester_attendance",
  "attendance_eligibility",
  "attendance_internal_marks",
  "test_wise_marks",
  "best_of_two",
  "final_internal_assessment",
  "leaves_substitutes",
  "import_history",
]);

export async function getDashboardSummary(user: AuthenticatedUser) {
  const { dateStr: today, weekday } = getUniversityNow();
  const roles = getUserRoles(user);

  if (roles.size === 1 && roles.has(RoleChoices.TEACHING_STAFF)) {
    const staff = await prisma.staffProfile.findFirst({
      where: { user_id: user.id, is_deleted: false },
    });

    if (!staff) {
      return {
        role_view: "STAFF",
        date: today,
        assigned_classes_count: 0,
        assigned_subjects_count: 0,
        todays_timetable: [],
        attendance_tasks: [],
        my_leaves: [],
        my_substitutions: [],
      };
    }

    const [assignments, ttSessions, myLeaves, mySubs] = await Promise.all([
      prisma.staffSubjectAssignment.findMany({
        where: { staff_id: staff.id, is_active: true, is_deleted: false },
        select: { class_section_id: true, subject_id: true },
      }),
      prisma.timetableSession.findMany({
        where: {
          timetable_version: { status: "PUBLISHED" },
          staff_id: staff.id,
          day_of_week: weekday,
          is_break: false,
        },
        include: {
          subject: { select: { code: true, name: true } },
          timetable_version: {
            include: { class_section: { include: { course: { select: { code: true } } } } },
          },
        },
        orderBy: { period_number: "asc" },
      }),
      prisma.leaveRequest.findMany({
        where: { staff_id: staff.id },
        select: { id: true, start_date: true, end_date: true, status: true, reason: true },
        orderBy: { created_at: "desc" },
        take: 5,
      }),
      prisma.substituteRequest.findMany({
        where: { OR: [{ requesting_staff_id: staff.id }, { proposed_substitute_id: staff.id }] },
        select: { id: true, academic_date: true, status: true, reason: true },
        orderBy: [{ academic_date: "desc" }, { created_at: "desc" }],
        take: 5,
      }),
    ]);

    const assignedClasses = new Set(assignments.map((a) => a.class_section_id)).size;
    const assignedSubjects = new Set(assignments.map((a) => a.subject_id)).size;

    const ttIds = ttSessions.map((t) => t.id);
    const opened = ttIds.length
      ? await prisma.attendanceSession.findMany({
          where: { academic_date: today, timetable_session_id: { in: ttIds } },
          select: { timetable_session_id: true, status: true },
        })
      : [];
    const openedMap = new Map(opened.map((o) => [o.timetable_session_id, o.status]));

    const todaysTimetable = ttSessions.map((t) => ({
      timetable_session_id: t.id,
      period_number: t.period_number,
      start_time: t.start_time.slice(0, 5),
      end_time: t.end_time.slice(0, 5),
      subject_code: t.subject?.code ?? "",
      subject_name: t.subject?.name ?? "",
      class_section: `${t.timetable_version.class_section.course.code} ${t.timetable_version.class_section.name}`,
      attendance_status: openedMap.get(t.id) ?? "NOT_OPENED",
    }));

    return {
      role_view: "STAFF",
      date: today,
      assigned_classes_count: assignedClasses,
      assigned_subjects_count: assignedSubjects,
      todays_timetable: todaysTimetable,
      attendance_tasks: todaysTimetable.filter(
        (t) => t.attendance_status === "NOT_OPENED" || t.attendance_status === "PENDING"
      ),
      my_leaves: myLeaves,
      my_substitutions: mySubs,
    };
  }

  // Admin Dashboard (Super, University, or Department Admin scoped)
  const univIds = getScopedUniversityIds(user);
  const deptIds = getScopedDepartmentIds(user);
  const univArr = univIds !== null ? Array.from(univIds) : null;
  const deptArr = deptIds !== null ? Array.from(deptIds) : null;

  const studentWhere: Prisma.StudentWhereInput = {
    is_deleted: false,
    ...(univArr ? { university_id: { in: univArr } } : {}),
    ...(deptArr ? { department_id: { in: deptArr } } : {}),
  };
  const staffWhere: Prisma.StaffProfileWhereInput = {
    is_deleted: false,
    ...(univArr ? { university_id: { in: univArr } } : {}),
    ...(deptArr ? { department_id: { in: deptArr } } : {}),
  };
  const deptWhere: Prisma.DepartmentWhereInput = {
    is_deleted: false,
    ...(univArr ? { university_id: { in: univArr } } : {}),
    ...(deptArr ? { id: { in: deptArr } } : {}),
  };
  const classWhere: Prisma.ClassSectionWhereInput = {
    is_deleted: false,
    is_active: true,
    course: {
      ...(univArr ? { department: { university_id: { in: univArr } } } : {}),
      ...(deptArr ? { department_id: { in: deptArr } } : {}),
    },
  };
  const attSessionWhere: Prisma.AttendanceSessionWhereInput = {
    academic_date: today,
    class_section: {
      course: {
        ...(univArr ? { department: { university_id: { in: univArr } } } : {}),
        ...(deptArr ? { department_id: { in: deptArr } } : {}),
      },
    },
  };
  const attRecordWhere: Prisma.StudentAttendanceWhereInput = {
    attendance_session: {
      status: { not: "CANCELLED" },
      ...(univArr || deptArr
        ? {
            class_section: {
              course: {
                ...(univArr ? { department: { university_id: { in: univArr } } } : {}),
                ...(deptArr ? { department_id: { in: deptArr } } : {}),
              },
            },
          }
        : {}),
    },
  };
  const leaveWhere: Prisma.LeaveRequestWhereInput = {
    status: "PENDING",
    ...(univArr || deptArr
      ? {
          staff: {
            ...(univArr ? { university_id: { in: univArr } } : {}),
            ...(deptArr ? { department_id: { in: deptArr } } : {}),
          },
        }
      : {}),
  };
  const subWhere: Prisma.SubstituteRequestWhereInput = {
    status: "PENDING",
    ...(univArr ? { requesting_staff: { university_id: { in: univArr } } } : {}),
    ...(deptArr
      ? {
          timetable_session: {
            timetable_version: { class_section: { course: { department_id: { in: deptArr } } } },
          },
        }
      : {}),
  };
  const importWhere: Prisma.ExcelImportJobWhereInput = {
    ...(univArr ? { university_id: { in: univArr } } : {}),
    ...(deptArr ? { department_id: { in: deptArr } } : {}),
  };

  const canSeeAudit = roles.has(RoleChoices.SUPER_ADMIN) || roles.has(RoleChoices.UNIVERSITY_ADMIN);
  const auditWhere: Prisma.AuditLogWhereInput = univArr
    ? { actor: { role_assignments: { some: { university_id: { in: univArr } } } } }
    : {};

  const [
    totalStudents,
    totalStaff,
    totalDepartments,
    activeClasses,
    todaysSessions,
    attGroups,
    pendingLeaves,
    pendingSubs,
    recentImports,
    recentAudit,
  ] = await Promise.all([
    prisma.student.count({ where: studentWhere }),
    prisma.staffProfile.count({ where: staffWhere }),
    prisma.department.count({ where: deptWhere }),
    prisma.classSection.count({ where: classWhere }),
    prisma.attendanceSession.count({ where: attSessionWhere }),
    prisma.studentAttendance.groupBy({
      by: ["status"],
      where: attRecordWhere,
      _count: { id: true },
    }),
    prisma.leaveRequest.count({ where: leaveWhere }),
    prisma.substituteRequest.count({ where: subWhere }),
    prisma.excelImportJob.findMany({
      where: importWhere,
      orderBy: { created_at: "desc" },
      take: 5,
    }),
    canSeeAudit
      ? prisma.auditLog.findMany({
          where: auditWhere,
          include: { actor: { select: { username: true } } },
          orderBy: { created_at: "desc" },
          take: 8,
        })
      : Promise.resolve([]),
  ]);

  const attCounts = new Map(attGroups.map((g) => [g.status, g._count.id]));

  return {
    role_view: "ADMIN",
    date: today,
    total_students: totalStudents,
    total_staff: totalStaff,
    total_departments: totalDepartments,
    active_classes: activeClasses,
    todays_scheduled_sessions: todaysSessions,
    attendance_summary: {
      PRESENT: attCounts.get("PRESENT") ?? 0,
      ABSENT: attCounts.get("ABSENT") ?? 0,
      OD: attCounts.get("OD") ?? 0,
      EXEMPTED: attCounts.get("EXEMPTED") ?? 0,
      PENDING: attCounts.get("PENDING") ?? 0,
    },
    pending_leave_requests: pendingLeaves,
    pending_substitute_requests: pendingSubs,
    recent_imports: recentImports.map((j) => ({
      id: j.id,
      filename: j.original_filename,
      status: j.status,
      inserted_rows: j.inserted_rows,
      created_at: j.created_at.toISOString(),
    })),
    recent_audit_activity: recentAudit.map((a) => ({
      id: a.id,
      action: a.action,
      entity_type: a.entity_type,
      actor: a.actor?.username ?? "system",
      created_at: a.created_at.toISOString(),
    })),
  };
}

async function validateScopeFilters(user: AuthenticatedUser, filters: Record<string, string>) {
  const roles = getUserRoles(user);
  const univIds = getScopedUniversityIds(user);
  const deptIds = getScopedDepartmentIds(user);
  const isStaffOnly = roles.size === 1 && roles.has(RoleChoices.TEACHING_STAFF);

  if (filters.department) {
    if (isStaffOnly) {
      const staff = await prisma.staffProfile.findFirst({ where: { user_id: user.id } });
      if (!staff || staff.department_id !== filters.department) {
        throw new PermissionDeniedError("Cannot view reports for another department.");
      }
    } else if (deptIds !== null && !deptIds.has(filters.department)) {
      throw new PermissionDeniedError("Cannot view reports for another department.");
    }
  }

  if (filters.class_section) {
    const cls = await prisma.classSection.findUnique({
      where: { id: filters.class_section },
      include: { course: { include: { department: true } } },
    });
    if (cls) {
      if (univIds !== null && !univIds.has(cls.course.department.university_id)) {
        throw new PermissionDeniedError("Cannot view reports outside your university.");
      }
      if (deptIds !== null && !deptIds.has(cls.course.department_id)) {
        throw new PermissionDeniedError("Cannot view reports for another department's class.");
      }
      if (isStaffOnly) {
        const assigned = await prisma.staffSubjectAssignment.findFirst({
          where: {
            staff: { user_id: user.id },
            class_section_id: cls.id,
            is_active: true,
            is_deleted: false,
          },
        });
        if (!assigned) {
          throw new PermissionDeniedError("You are not assigned to this class section.");
        }
      }
    }
  }

  return { univIds, deptIds, isStaffOnly };
}

export async function generateReport(opts: {
  reportType: string;
  user: AuthenticatedUser;
  filters: Record<string, string>;
}): Promise<GeneratedReport> {
  const { reportType, user, filters } = opts;
  if (!REPORT_TYPES.has(reportType)) {
    throw new ValidationError({ report_type: `Unsupported report type '${reportType}'.` });
  }

  const { univIds, deptIds, isStaffOnly } = await validateScopeFilters(user, filters);
  const univArr = univIds !== null ? Array.from(univIds) : null;
  const deptArr = deptIds !== null ? Array.from(deptIds) : null;

  if (reportType === "import_history") {
    if (isStaffOnly) {
      throw new PermissionDeniedError("Teaching staff cannot access Excel import history reports.");
    }
    const jobs = await prisma.excelImportJob.findMany({
      where: {
        ...(univArr ? { university_id: { in: univArr } } : {}),
        ...(deptArr ? { department_id: { in: deptArr } } : {}),
        ...(filters.department ? { department_id: filters.department } : {}),
      },
      include: {
        uploaded_by: { select: { full_name: true } },
        department: { select: { code: true } },
        class_section: { select: { name: true } },
      },
      orderBy: { created_at: "desc" },
      take: 200,
    });
    return {
      report_type: reportType,
      title: "Excel Import History Report",
      columns: [
        "filename",
        "department",
        "class",
        "status",
        "total",
        "inserted",
        "skipped",
        "duplicates",
        "failed",
        "uploader",
        "created_at",
      ],
      rows: jobs.map((j) => ({
        filename: j.original_filename,
        department: j.department.code,
        class: j.class_section.name,
        status: j.status,
        total: j.total_rows,
        inserted: j.inserted_rows,
        skipped: j.skipped_rows,
        duplicates: j.duplicate_rows,
        failed: j.failed_rows,
        uploader: j.uploaded_by.full_name,
        created_at: j.created_at.toISOString().slice(0, 16).replace("T", " "),
      })),
    };
  }

  if (reportType === "leaves_substitutes") {
    const leaveWhere: Prisma.LeaveRequestWhereInput = isStaffOnly
      ? { staff: { user_id: user.id } }
      : {
          staff: {
            ...(univArr ? { university_id: { in: univArr } } : {}),
            ...(deptArr ? { department_id: { in: deptArr } } : {}),
          },
        };
    const subWhere: Prisma.SubstituteRequestWhereInput = isStaffOnly
      ? {
          OR: [
            { requesting_staff: { user_id: user.id } },
            { proposed_substitute: { user_id: user.id } },
          ],
        }
      : {
          requesting_staff: {
            ...(univArr ? { university_id: { in: univArr } } : {}),
            ...(deptArr ? { department_id: { in: deptArr } } : {}),
          },
        };

    const [leaves, subs] = await Promise.all([
      prisma.leaveRequest.findMany({
        where: leaveWhere,
        include: { staff: { include: { user: { select: { full_name: true } } } } },
        orderBy: { created_at: "desc" },
        take: 100,
      }),
      prisma.substituteRequest.findMany({
        where: subWhere,
        include: {
          requesting_staff: { include: { user: { select: { full_name: true } } } },
          proposed_substitute: { include: { user: { select: { full_name: true } } } },
          timetable_session: { include: { subject: { select: { code: true } } } },
        },
        orderBy: [{ academic_date: "desc" }, { created_at: "desc" }],
        take: 100,
      }),
    ]);

    return {
      report_type: reportType,
      title: "Leave & Substitute Report",
      columns: ["kind", "staff", "date_range", "detail", "status", "reason"],
      rows: [
        ...leaves.map((l) => ({
          kind: "LEAVE",
          staff: l.staff.user.full_name,
          date_range: `${l.start_date} to ${l.end_date}`,
          detail: l.leave_type,
          status: l.status,
          reason: l.reason,
        })),
        ...subs.map((s) => ({
          kind: "SUBSTITUTE",
          staff: `${s.requesting_staff.user.full_name} -> ${s.proposed_substitute.user.full_name}`,
          date_range: s.academic_date,
          detail: `P${s.timetable_session.period_number} ${s.timetable_session.subject?.code ?? ""}`,
          status: s.status,
          reason: s.reason,
        })),
      ],
    };
  }

  if (
    reportType === "test_wise_marks" ||
    reportType === "best_of_two" ||
    reportType === "final_internal_assessment"
  ) {
    let staffCycleOr: Prisma.InternalAssessmentCycleWhereInput | undefined;
    if (isStaffOnly) {
      const pairs = await prisma.staffSubjectAssignment.findMany({
        where: { staff: { user_id: user.id }, is_active: true, is_deleted: false },
        select: { class_section_id: true, subject_id: true },
      });
      staffCycleOr = pairs.length
        ? { OR: pairs.map((p) => ({ class_section_id: p.class_section_id, subject_id: p.subject_id })) }
        : { id: "__none__" };
    }

    const cycles = await prisma.internalAssessmentCycle.findMany({
      where: {
        ...(staffCycleOr ?? {}),
        ...(univArr || deptArr
          ? {
              class_section: {
                course: {
                  ...(univArr ? { department: { university_id: { in: univArr } } } : {}),
                  ...(deptArr ? { department_id: { in: deptArr } } : {}),
                },
              },
            }
          : {}),
        ...(filters.class_section ? { class_section_id: filters.class_section } : {}),
        ...(filters.subject ? { subject_id: filters.subject } : {}),
        ...(filters.semester ? { semester_id: filters.semester } : {}),
      },
      include: {
        class_section: { include: { course: { select: { code: true } } } },
        subject: { select: { code: true } },
      },
      orderBy: { created_at: "desc" },
      take: 20,
    });

    const cyclePreviews = await Promise.all(
      cycles.map(async (c) => ({
        cycle: c,
        preview: await computeBestOfTwoPreview({ cycleId: c.id }),
      }))
    );

    const rows: Array<Record<string, unknown>> = [];
    for (const { cycle: c, preview } of cyclePreviews) {
      for (const r of preview.rows) {
        rows.push({
          class: `${c.class_section.course.code} ${c.class_section.name}`,
          subject: c.subject.code,
          cycle_status: c.status,
          registration_number: r.registration_number,
          student_name: r.full_name,
          test1: r.test1_obtained
            ? `${r.test1_obtained}/${r.test1_max} (${r.test1_percentage}%)`
            : r.test1_status,
          test2: r.test2_obtained
            ? `${r.test2_obtained}/${r.test2_max} (${r.test2_percentage}%)`
            : r.test2_status,
          best_of_two_pct: r.best_of_two_percentage || "N/A",
          assessment_internal: r.assessment_internal_marks,
          attendance_internal: r.attendance_internal_marks,
          total_internal: r.total_internal_marks,
        });
      }
    }
    return {
      report_type: reportType,
      title: "Internal Assessment & Best-of-Two Report",
      columns: [
        "class",
        "subject",
        "cycle_status",
        "registration_number",
        "student_name",
        "test1",
        "test2",
        "best_of_two_pct",
        "assessment_internal",
        "attendance_internal",
        "total_internal",
      ],
      rows,
    };
  }

  if (
    reportType === "daily_attendance" ||
    reportType === "monthly_attendance" ||
    reportType === "staff_attendance"
  ) {
    let staffSessionWhere: Prisma.AttendanceSessionWhereInput | undefined;
    if (isStaffOnly) {
      const pairs = await prisma.staffSubjectAssignment.findMany({
        where: { staff: { user_id: user.id }, is_active: true, is_deleted: false },
        select: { class_section_id: true, subject_id: true },
      });
      staffSessionWhere = {
        OR: [
          { scheduled_staff: { user_id: user.id } },
          ...pairs.map((p) => ({
            class_section_id: p.class_section_id,
            subject_id: p.subject_id,
          })),
        ],
      };
    }

    const sessions = await prisma.attendanceSession.findMany({
      where: {
        status: { not: "CANCELLED" },
        ...(staffSessionWhere ?? {}),
        ...(univArr || deptArr || filters.department
          ? {
              class_section: {
                course: {
                  ...(univArr ? { department: { university_id: { in: univArr } } } : {}),
                  ...(deptArr ? { department_id: { in: deptArr } } : {}),
                  ...(filters.department ? { department_id: filters.department } : {}),
                },
              },
            }
          : {}),
        ...(filters.academic_year
          ? { class_section: { semester: { academic_year_id: filters.academic_year } } }
          : {}),
        ...(filters.semester ? { class_section: { semester_id: filters.semester } } : {}),
        ...(filters.class_section ? { class_section_id: filters.class_section } : {}),
        ...(filters.subject ? { subject_id: filters.subject } : {}),
        ...(filters.staff ? { scheduled_staff_id: filters.staff } : {}),
        ...(filters.start_date || filters.end_date
          ? {
              academic_date: {
                ...(filters.start_date ? { gte: filters.start_date } : {}),
                ...(filters.end_date ? { lte: filters.end_date } : {}),
              },
            }
          : {}),
      },
      include: {
        scheduled_staff: { include: { user: { select: { full_name: true } } } },
        records: { select: { status: true } },
      },
    });

    const grouped = new Map<
      string,
      { sessions: number; present: number; absent: number; od: number; pending: number }
    >();

    for (const sess of sessions) {
      const key =
        reportType === "daily_attendance"
          ? sess.academic_date
          : reportType === "monthly_attendance"
            ? sess.academic_date.slice(0, 7)
            : `${sess.scheduled_staff.employee_code} - ${sess.scheduled_staff.user.full_name}`;
      const bucket = grouped.get(key) ?? {
        sessions: 0,
        present: 0,
        absent: 0,
        od: 0,
        pending: 0,
      };
      bucket.sessions += 1;
      for (const rec of sess.records) {
        if (rec.status === "PRESENT") bucket.present += 1;
        else if (rec.status === "ABSENT") bucket.absent += 1;
        else if (rec.status === "OD") bucket.od += 1;
        else if (rec.status === "PENDING") bucket.pending += 1;
      }
      grouped.set(key, bucket);
    }

    const rows = Array.from(grouped.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([group, counts]) => ({ group, ...counts }));

    return {
      report_type: reportType,
      title: `${reportType.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())} Report`,
      columns: ["group", "sessions", "present", "absent", "od", "pending"],
      rows,
    };
  }

  // Student / Class / Subject / Semester / Eligibility / Attendance Internal Marks reports
  let assignedClassIds: string[] | null = null;
  if (isStaffOnly) {
    const assigns = await prisma.staffSubjectAssignment.findMany({
      where: { staff: { user_id: user.id }, is_active: true, is_deleted: false },
      select: { class_section_id: true },
    });
    assignedClassIds = assigns.map((a) => a.class_section_id);
  }

  const enrollments = await prisma.studentEnrollment.findMany({
    where: {
      status: "ACTIVE",
      is_deleted: false,
      ...(assignedClassIds ? { class_section_id: { in: assignedClassIds } } : {}),
      student: {
        ...(univArr ? { university_id: { in: univArr } } : {}),
        ...(deptArr ? { department_id: { in: deptArr } } : {}),
        ...(filters.department ? { department_id: filters.department } : {}),
      },
      ...(filters.academic_year ? { academic_year_id: filters.academic_year } : {}),
      ...(filters.semester ? { semester_id: filters.semester } : {}),
      ...(filters.class_section ? { class_section_id: filters.class_section } : {}),
      ...(filters.student ? { student_id: filters.student } : {}),
    },
    include: {
      student: true,
      course: { include: { department: true } },
      class_section: { include: { semester: true } },
    },
    orderBy: [{ roll_number: "asc" }, { student: { registration_number: "asc" } }],
    take: 200,
  });

  const byClass = new Map<string, typeof enrollments>();
  for (const enr of enrollments) {
    const arr = byClass.get(enr.class_section_id) ?? [];
    arr.push(enr);
    byClass.set(enr.class_section_id, arr);
  }

  const metricsByEnr: Record<string, Awaited<ReturnType<typeof calculateBulkAttendanceMetrics>>[string]> =
    {};

  for (const clsEnrs of byClass.values()) {
    const sample = clsEnrs[0]!;
    const rv = await resolveRuleVersion({
      classSectionId: sample.class_section_id,
      courseId: sample.course_id,
      semesterId: sample.semester_id,
      academicYearId: sample.academic_year_id,
      subjectId: filters.subject || null,
    });
    const batch = await calculateBulkAttendanceMetrics({
      enrollmentIds: clsEnrs.map((e) => e.id),
      classSectionId: sample.class_section_id,
      universityId: sample.course.department.university_id,
      departmentId: sample.course.department_id,
      subjectId: filters.subject || null,
      ruleVersion: rv,
      startDate: filters.start_date || null,
      endDate: filters.end_date || null,
    });
    Object.assign(metricsByEnr, batch);
  }

  const rows = enrollments.map((enr) => {
    const m = metricsByEnr[enr.id]!;
    return {
      registration_number: enr.student.registration_number,
      student_name: enr.student.full_name,
      class: `${enr.course.code} ${enr.class_section.name}`,
      attended: m.eligible_attended,
      conducted: m.eligible_conducted,
      pending: m.counts.pending,
      cancelled_excluded: m.counts.cancelled_excluded,
      holiday_excluded: m.counts.holiday_excluded,
      attendance_percentage: m.attendance_percentage ?? "N/A",
      eligible:
        m.is_eligible === true ? "Eligible" : m.is_eligible === false ? "Shortage" : "N/A",
      attendance_internal_marks: m.attendance_internal_marks,
    };
  });

  return {
    report_type: reportType,
    title: `${reportType.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())} Report`,
    columns: [
      "registration_number",
      "student_name",
      "class",
      "attended",
      "conducted",
      "pending",
      "cancelled_excluded",
      "holiday_excluded",
      "attendance_percentage",
      "eligible",
      "attendance_internal_marks",
    ],
    rows,
  };
}
