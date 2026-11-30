import { Decimal } from "decimal.js";
import type { FastifyRequest } from "fastify";
import type { AssessmentTest, Prisma, RuleVersion, StudentTestMark } from "@prisma/client";
import { PermissionDeniedError, ValidationError } from "../../common/errors.js";
import { prisma } from "../../db/prisma.js";
import {
  getScopedDepartmentIds,
  getScopedUniversityIds,
  getUserRoles,
  RoleChoices,
  type AuthenticatedUser,
} from "../accounts/permissions.js";
import { AuditAction, recordAuditLog } from "../audit/audit.service.js";
import {
  applyRounding,
  calculateBulkAttendanceMetrics,
  defaultRuleConfig,
} from "../rules_engine/rules.service.js";

export async function authorizeAssessmentMarker(opts: {
  user: AuthenticatedUser;
  cycle: {
    class_section_id: string;
    subject_id: string;
    class_section: { course: { department_id: string; department: { university_id: string } } };
  };
}) {
  const roles = getUserRoles(opts.user);
  const dept = opts.cycle.class_section.course.department;
  if (roles.has(RoleChoices.SUPER_ADMIN) || roles.has(RoleChoices.UNIVERSITY_ADMIN)) {
    const univIds = getScopedUniversityIds(opts.user);
    if (univIds !== null && !univIds.has(dept.university_id)) {
      throw new PermissionDeniedError(
        "Cannot manage internal assessment marks for another university."
      );
    }
    return;
  }
  if (roles.has(RoleChoices.DEPARTMENT_ADMIN)) {
    const deptIds = getScopedDepartmentIds(opts.user);
    if (deptIds === null || deptIds.has(opts.cycle.class_section.course.department_id)) {
      return;
    }
  }
  const assigned = await prisma.staffSubjectAssignment.findFirst({
    where: {
      staff: { user_id: opts.user.id },
      class_section_id: opts.cycle.class_section_id,
      subject_id: opts.cycle.subject_id,
      is_active: true,
      is_deleted: false,
    },
  });
  if (assigned) return;
  throw new PermissionDeniedError(
    "You are not assigned to manage internal assessment marks for this class and subject."
  );
}

export async function createAssessmentCycle(opts: {
  classSectionId: string;
  subjectId: string;
  ruleVersionId: string;
  name: string;
  test1Name?: string;
  test1MaxMarks?: string | number;
  test2Name?: string;
  test2MaxMarks?: string | number;
  actorId: string;
  request?: FastifyRequest;
}) {
  const [cls, subject, rv] = await Promise.all([
    prisma.classSection.findFirst({
      where: { id: opts.classSectionId, is_deleted: false },
      include: { semester: true },
    }),
    prisma.subject.findFirst({ where: { id: opts.subjectId, is_deleted: false } }),
    prisma.ruleVersion.findUnique({ where: { id: opts.ruleVersionId } }),
  ]);
  if (!cls || !subject || !rv) {
    throw new ValidationError("Class section, subject, or rule version not found.");
  }
  if (subject.course_id !== cls.course_id || subject.semester_id !== cls.semester_id) {
    throw new ValidationError({
      subject: "Subject must match the class section's course and semester.",
    });
  }

  const rawCfg =
    rv.config && typeof rv.config === "object" ? (rv.config as Record<string, unknown>) : {};
  const cfg = { ...defaultRuleConfig(), ...rawCfg };
  const t1Name = opts.test1Name || String(cfg.test1_name ?? "Internal Test 1");
  const t1Max = new Decimal(String(opts.test1MaxMarks ?? cfg.test1_max_marks ?? "50.00"));
  const t2Name = opts.test2Name || String(cfg.test2_name ?? "Internal Test 2");
  const t2Max = new Decimal(String(opts.test2MaxMarks ?? cfg.test2_max_marks ?? "50.00"));

  return prisma.$transaction(async (tx) => {
    const cycle = await tx.internalAssessmentCycle.create({
      data: {
        academic_year_id: cls.semester.academic_year_id,
        semester_id: cls.semester_id,
        class_section_id: cls.id,
        subject_id: subject.id,
        rule_version_id: rv.id,
        name: opts.name.trim(),
        status: "OPEN",
      },
    });
    const test1 = await tx.assessmentTest.create({
      data: {
        cycle_id: cycle.id,
        test_number: 1,
        name: t1Name,
        max_marks: t1Max.toFixed(2),
      },
    });
    const test2 = await tx.assessmentTest.create({
      data: {
        cycle_id: cycle.id,
        test_number: 2,
        name: t2Name,
        max_marks: t2Max.toFixed(2),
      },
    });

    const enrollments = await tx.studentEnrollment.findMany({
      where: { class_section_id: cls.id, status: "ACTIVE", is_deleted: false },
      select: { id: true },
    });
    if (enrollments.length) {
      await tx.studentTestMark.createMany({
        data: enrollments.flatMap((enr) => [
          { assessment_test_id: test1.id, student_enrollment_id: enr.id, status: "MISSING" },
          { assessment_test_id: test2.id, student_enrollment_id: enr.id, status: "MISSING" },
        ]),
      });
    }

    await recordAuditLog({
      actorId: opts.actorId,
      action: AuditAction.CREATE,
      entityType: "InternalAssessmentCycle",
      entityId: cycle.id,
      afterState: { name: cycle.name, rule_version_id: rv.id },
      request: opts.request,
      tx,
    });
    return cycle.id;
  });
}

export async function saveTestMarks(opts: {
  cycleId: string;
  entries: Array<{
    assessment_test: string;
    student_enrollment: string;
    status: string;
    obtained_marks?: string | number | null;
  }>;
  user: AuthenticatedUser;
}) {
  return prisma.$transaction(async (tx) => {
    const cycle = await tx.internalAssessmentCycle.findUnique({
      where: { id: opts.cycleId },
      include: {
        tests: true,
        class_section: { include: { course: { include: { department: true } } } },
      },
    });
    if (!cycle) throw new ValidationError("Assessment cycle not found.");
    if (cycle.status === "FINALIZED") {
      throw new ValidationError(
        "Cannot edit marks directly on a FINALIZED assessment cycle. Use audited mark correction."
      );
    }
    await authorizeAssessmentMarker({ user: opts.user, cycle });

    const testsById = new Map(cycle.tests.map((t) => [t.id, t]));
    for (const item of opts.entries) {
      const test = testsById.get(item.assessment_test);
      if (!test) {
        throw new ValidationError(`AssessmentTest ${item.assessment_test} does not belong to this cycle.`);
      }

      let obtainedStr: string | null = null;
      if (item.status === "SCORED") {
        if (item.obtained_marks === null || item.obtained_marks === undefined || item.obtained_marks === "") {
          throw new ValidationError("obtained_marks is required when status is SCORED.");
        }
        const dec = new Decimal(String(item.obtained_marks));
        const maxDec = new Decimal(test.max_marks.toString());
        if (dec.lt(0) || dec.gt(maxDec)) {
          throw new ValidationError(
            `obtained_marks (${dec.toString()}) must be between 0 and ${maxDec.toFixed(2)} for ${test.name}.`
          );
        }
        obtainedStr = dec.toFixed(2);
      }

      await tx.studentTestMark.upsert({
        where: {
          assessment_test_id_student_enrollment_id: {
            assessment_test_id: test.id,
            student_enrollment_id: item.student_enrollment,
          },
        },
        update: {
          status: item.status,
          obtained_marks: obtainedStr,
          entered_by_id: opts.user.id,
        },
        create: {
          assessment_test_id: test.id,
          student_enrollment_id: item.student_enrollment,
          status: item.status,
          obtained_marks: obtainedStr,
          entered_by_id: opts.user.id,
        },
      });
    }
  });
}

export async function correctTestMark(opts: {
  cycleId: string;
  assessmentTestId: string;
  studentEnrollmentId: string;
  newStatus: string;
  newMarks?: string | number | null;
  reason: string;
  actor: AuthenticatedUser;
  request?: FastifyRequest;
}) {
  const cleanReason = opts.reason.trim();
  if (!cleanReason) {
    throw new ValidationError({ reason: "Mandatory reason is required for mark correction." });
  }

  return prisma.$transaction(async (tx) => {
    const test = await tx.assessmentTest.findFirst({
      where: { id: opts.assessmentTestId, cycle_id: opts.cycleId },
    });
    if (!test) throw new ValidationError("AssessmentTest does not belong to this cycle.");

    const mark = await tx.studentTestMark.findUnique({
      where: {
        assessment_test_id_student_enrollment_id: {
          assessment_test_id: test.id,
          student_enrollment_id: opts.studentEnrollmentId,
        },
      },
    });
    if (!mark) throw new ValidationError("StudentTestMark record not found.");

    let newMarksStr: string | null = null;
    if (opts.newStatus === "SCORED") {
      if (opts.newMarks === null || opts.newMarks === undefined || opts.newMarks === "") {
        throw new ValidationError(`new_marks must be between 0 and ${test.max_marks.toFixed(2)}.`);
      }
      const dec = new Decimal(String(opts.newMarks));
      const maxDec = new Decimal(test.max_marks.toString());
      if (dec.lt(0) || dec.gt(maxDec)) {
        throw new ValidationError(`new_marks must be between 0 and ${maxDec.toFixed(2)}.`);
      }
      newMarksStr = dec.toFixed(2);
    }

    await tx.markCorrectionLog.create({
      data: {
        student_test_mark_id: mark.id,
        previous_status: mark.status,
        previous_marks: mark.obtained_marks,
        new_status: opts.newStatus,
        new_marks: newMarksStr,
        reason: cleanReason,
        corrected_by_id: opts.actor.id,
      },
    });

    const updated = await tx.studentTestMark.update({
      where: { id: mark.id },
      data: { status: opts.newStatus, obtained_marks: newMarksStr },
      include: { student_enrollment: { include: { student: true } } },
    });

    await recordAuditLog({
      actorId: opts.actor.id,
      action: AuditAction.UPDATE,
      entityType: "StudentTestMark",
      entityId: mark.id,
      afterState: { status: opts.newStatus, marks: newMarksStr },
      reason: cleanReason,
      request: opts.request,
      tx,
    });
    return updated;
  });
}

function evaluateSingleTestPercentage(
  mark: StudentTestMark | undefined,
  test: AssessmentTest,
  cfg: Record<string, unknown>
): { pct: Decimal | null; err: string | null } {
  if (!mark || mark.status === "MISSING" || mark.status === "PENDING") {
    return {
      pct: null,
      err: `Test ${test.test_number} (${test.name}) is ${mark ? mark.status : "MISSING"}.`,
    };
  }
  if (mark.status === "SCORED") {
    if (mark.obtained_marks === null) {
      return { pct: null, err: `Test ${test.test_number} has SCORED status without marks.` };
    }
    const obtained = new Decimal(mark.obtained_marks.toString());
    const maxMarks = new Decimal(test.max_marks.toString());
    return { pct: obtained.div(maxMarks).mul(100), err: null };
  }
  if (mark.status === "ABSENT") {
    const absentPolicy = String(cfg.absent_policy ?? "TREAT_AS_ZERO");
    if (absentPolicy === "TREAT_AS_ZERO") return { pct: new Decimal(0), err: null };
    return { pct: null, err: null };
  }
  if (mark.status === "EXEMPTED") {
    return { pct: null, err: null };
  }
  return { pct: null, err: `Unsupported mark status ${mark.status}` };
}

export async function computeBestOfTwoPreview(opts: {
  cycleId: string;
  ruleVersionOverride?: RuleVersion | null;
}) {
  const cycle = await prisma.internalAssessmentCycle.findUnique({
    where: { id: opts.cycleId },
    include: {
      rule_version: true,
      class_section: { include: { course: { include: { department: true } } } },
      tests: { include: { marks: true }, orderBy: { test_number: "asc" } },
    },
  });
  if (!cycle) throw new ValidationError("Assessment cycle not found.");

  const rv = opts.ruleVersionOverride || cycle.rule_version;
  const rawCfg =
    rv.config && typeof rv.config === "object" ? (rv.config as Record<string, unknown>) : {};
  const cfg = { ...defaultRuleConfig(), ...rawCfg };
  const roundingMode = String(cfg.rounding_mode ?? "HALF_UP");
  const precision = Number(cfg.rounding_precision ?? 2);
  const assessmentMax = new Decimal(String(cfg.assessment_internal_max ?? "5.00"));

  const t1 = cycle.tests.find((t) => t.test_number === 1);
  const t2 = cycle.tests.find((t) => t.test_number === 2);
  if (!t1 || !t2) {
    throw new ValidationError("Internal assessment cycle must have exactly 2 tests (Test 1 and Test 2).");
  }

  const enrollments = await prisma.studentEnrollment.findMany({
    where: { class_section_id: cycle.class_section_id, status: "ACTIVE", is_deleted: false },
    include: { student: true },
    orderBy: [{ roll_number: "asc" }, { student: { registration_number: "asc" } }],
  });

  const t1Map = new Map(t1.marks.map((m) => [m.student_enrollment_id, m]));
  const t2Map = new Map(t2.marks.map((m) => [m.student_enrollment_id, m]));

  const bulkAtt = await calculateBulkAttendanceMetrics({
    enrollmentIds: enrollments.map((e) => e.id),
    classSectionId: cycle.class_section_id,
    universityId: cycle.class_section.course.department.university_id,
    departmentId: cycle.class_section.course.department_id,
    subjectId: cycle.subject_id,
    ruleVersion: rv,
  });

  const rows: Array<Record<string, unknown>> = [];
  const blockingIssues: string[] = [];

  for (const enr of enrollments) {
    const m1 = t1Map.get(enr.id);
    const m2 = t2Map.get(enr.id);

    const e1 = evaluateSingleTestPercentage(m1, t1, cfg);
    const e2 = evaluateSingleTestPercentage(m2, t2, cfg);
    if (e1.err) blockingIssues.push(`${enr.student.registration_number}: ${e1.err}`);
    if (e2.err) blockingIssues.push(`${enr.student.registration_number}: ${e2.err}`);

    const p1 = e1.pct ? applyRounding(e1.pct, roundingMode, precision) : null;
    const p2 = e2.pct ? applyRounding(e2.pct, roundingMode, precision) : null;

    const candidates: Array<{ testNum: number; rawPct: Decimal }> = [];
    if (e1.pct !== null) candidates.push({ testNum: 1, rawPct: e1.pct });
    if (e2.pct !== null) candidates.push({ testNum: 2, rawPct: e2.pct });

    let bestTestNum: number | null = null;
    let bestPct: Decimal | null = null;
    let assessmentMarks = new Decimal(0);

    if (candidates.length) {
      candidates.sort((a, b) => (b.rawPct.gt(a.rawPct) ? 1 : b.rawPct.lt(a.rawPct) ? -1 : 0));
      const winner = candidates[0]!;
      bestTestNum = winner.testNum;
      bestPct = applyRounding(winner.rawPct, roundingMode, precision);
      const rawAssessment = winner.rawPct.div(100).mul(assessmentMax);
      assessmentMarks = applyRounding(rawAssessment, roundingMode, precision);
    }

    const attMetrics = bulkAtt[enr.id]!;
    const attMarks = new Decimal(attMetrics.attendance_internal_marks);
    const totalMarks = applyRounding(attMarks.add(assessmentMarks), roundingMode, precision);

    rows.push({
      student_enrollment: enr.id,
      registration_number: enr.student.registration_number,
      full_name: enr.student.full_name,
      test1_status: m1?.status ?? "MISSING",
      test1_obtained: m1?.obtained_marks != null ? new Decimal(m1.obtained_marks.toString()).toFixed(2) : null,
      test1_max: new Decimal(t1.max_marks.toString()).toFixed(2),
      test1_percentage: p1 ? p1.toFixed(precision) : null,
      test2_status: m2?.status ?? "MISSING",
      test2_obtained: m2?.obtained_marks != null ? new Decimal(m2.obtained_marks.toString()).toFixed(2) : null,
      test2_max: new Decimal(t2.max_marks.toString()).toFixed(2),
      test2_percentage: p2 ? p2.toFixed(precision) : null,
      selected_test_number: bestTestNum,
      best_of_two_percentage: bestPct ? bestPct.toFixed(precision) : null,
      assessment_internal_marks: assessmentMarks.toFixed(precision),
      attendance_percentage: attMetrics.attendance_percentage,
      attendance_internal_marks: attMetrics.attendance_internal_marks,
      attendance_is_eligible: attMetrics.is_eligible,
      attendance_details: attMetrics,
      total_internal_marks: totalMarks.toFixed(precision),
    });
  }

  return {
    cycle_id: cycle.id,
    rule_version_id: rv.id,
    blocking_issues: blockingIssues,
    rows,
  };
}

export async function finalizeAssessmentCycle(opts: {
  cycleId: string;
  actorId: string;
  request?: FastifyRequest;
}) {
  const existing = await prisma.internalAssessmentCycle.findUnique({ where: { id: opts.cycleId } });
  if (!existing) throw new ValidationError("Assessment cycle not found.");
  if (existing.status === "FINALIZED") {
    throw new ValidationError("Assessment cycle is already FINALIZED.");
  }

  const preview = await computeBestOfTwoPreview({ cycleId: existing.id });
  if (preview.blocking_issues.length) {
    throw new ValidationError({
      blocking_issues: preview.blocking_issues.slice(0, 10),
      detail: "Cannot finalize cycle while students have MISSING or PENDING test marks.",
    });
  }

  const now = new Date();
  return prisma.$transaction(async (tx) => {
    const saved = [];
    for (const row of preview.rows) {
      const enrId = String(row.student_enrollment);
      const res = await tx.finalizedResult.upsert({
        where: {
          cycle_id_student_enrollment_id: {
            cycle_id: existing.id,
            student_enrollment_id: enrId,
          },
        },
        update: {
          rule_version_id: existing.rule_version_id,
          attendance_percentage: row.attendance_percentage as string | null,
          attendance_internal_marks: String(row.attendance_internal_marks),
          test1_percentage: row.test1_percentage as string | null,
          test2_percentage: row.test2_percentage as string | null,
          best_of_two_percentage: row.best_of_two_percentage as string | null,
          selected_test_number: row.selected_test_number as number | null,
          assessment_internal_marks: String(row.assessment_internal_marks),
          total_internal_marks: String(row.total_internal_marks),
          calculation_snapshot: row as Prisma.InputJsonValue,
          finalized_by_id: opts.actorId,
          finalized_at: now,
        },
        create: {
          cycle_id: existing.id,
          student_enrollment_id: enrId,
          rule_version_id: existing.rule_version_id,
          attendance_percentage: row.attendance_percentage as string | null,
          attendance_internal_marks: String(row.attendance_internal_marks),
          test1_percentage: row.test1_percentage as string | null,
          test2_percentage: row.test2_percentage as string | null,
          best_of_two_percentage: row.best_of_two_percentage as string | null,
          selected_test_number: row.selected_test_number as number | null,
          assessment_internal_marks: String(row.assessment_internal_marks),
          total_internal_marks: String(row.total_internal_marks),
          calculation_snapshot: row as Prisma.InputJsonValue,
          finalized_by_id: opts.actorId,
          finalized_at: now,
        },
        include: { student_enrollment: { include: { student: true } } },
      });
      saved.push(res);
    }

    await tx.internalAssessmentCycle.update({
      where: { id: existing.id },
      data: { status: "FINALIZED" },
    });

    await recordAuditLog({
      actorId: opts.actorId,
      action: AuditAction.FINALIZE,
      entityType: "InternalAssessmentCycle",
      entityId: existing.id,
      afterState: { finalized_count: saved.length, rule_version_id: existing.rule_version_id },
      request: opts.request,
      tx,
    });
    return saved;
  });
}

export async function recalculateFinalizedCycle(opts: {
  cycleId: string;
  targetRuleVersionId: string;
  reason: string;
  actorId: string;
  request?: FastifyRequest;
}) {
  const cleanReason = opts.reason.trim();
  if (!cleanReason) {
    throw new ValidationError({ reason: "Mandatory reason is required for authorized recalculation." });
  }
  const [existing, targetRv] = await Promise.all([
    prisma.internalAssessmentCycle.findUnique({ where: { id: opts.cycleId } }),
    prisma.ruleVersion.findUnique({ where: { id: opts.targetRuleVersionId } }),
  ]);
  if (!existing || !targetRv) throw new ValidationError("Cycle or RuleVersion not found.");
  const prevRuleId = existing.rule_version_id;

  const preview = await computeBestOfTwoPreview({
    cycleId: existing.id,
    ruleVersionOverride: targetRv,
  });
  const now = new Date();

  return prisma.$transaction(async (tx) => {
    await tx.internalAssessmentCycle.update({
      where: { id: existing.id },
      data: { rule_version_id: targetRv.id },
    });

    const updated = [];
    for (const row of preview.rows) {
      const enrId = String(row.student_enrollment);
      const res = await tx.finalizedResult.upsert({
        where: {
          cycle_id_student_enrollment_id: {
            cycle_id: existing.id,
            student_enrollment_id: enrId,
          },
        },
        update: {
          rule_version_id: targetRv.id,
          attendance_percentage: row.attendance_percentage as string | null,
          attendance_internal_marks: String(row.attendance_internal_marks),
          test1_percentage: row.test1_percentage as string | null,
          test2_percentage: row.test2_percentage as string | null,
          best_of_two_percentage: row.best_of_two_percentage as string | null,
          selected_test_number: row.selected_test_number as number | null,
          assessment_internal_marks: String(row.assessment_internal_marks),
          total_internal_marks: String(row.total_internal_marks),
          calculation_snapshot: row as Prisma.InputJsonValue,
          finalized_by_id: opts.actorId,
          finalized_at: now,
        },
        create: {
          cycle_id: existing.id,
          student_enrollment_id: enrId,
          rule_version_id: targetRv.id,
          attendance_percentage: row.attendance_percentage as string | null,
          attendance_internal_marks: String(row.attendance_internal_marks),
          test1_percentage: row.test1_percentage as string | null,
          test2_percentage: row.test2_percentage as string | null,
          best_of_two_percentage: row.best_of_two_percentage as string | null,
          selected_test_number: row.selected_test_number as number | null,
          assessment_internal_marks: String(row.assessment_internal_marks),
          total_internal_marks: String(row.total_internal_marks),
          calculation_snapshot: row as Prisma.InputJsonValue,
          finalized_by_id: opts.actorId,
          finalized_at: now,
        },
        include: { student_enrollment: { include: { student: true } } },
      });
      updated.push(res);
    }

    await recordAuditLog({
      actorId: opts.actorId,
      action: AuditAction.RECALCULATE,
      entityType: "InternalAssessmentCycle",
      entityId: existing.id,
      beforeState: { rule_version_id: prevRuleId },
      afterState: { rule_version_id: targetRv.id, recalculated_count: updated.length },
      reason: cleanReason,
      request: opts.request,
      tx,
    });
    return updated;
  });
}
