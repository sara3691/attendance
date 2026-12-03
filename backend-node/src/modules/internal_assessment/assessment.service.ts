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
      staff: { user_id: opts.user.id, is_active: true, is_deleted: false },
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

function parsePositiveDecimal(raw: string | number, field: string): Decimal {
  let dec: Decimal;
  try {
    dec = new Decimal(String(raw));
  } catch {
    throw new ValidationError({ [field]: `${field} must be a valid positive number.` });
  }
  if (!dec.isFinite() || dec.lte(0)) {
    throw new ValidationError({ [field]: `${field} must be greater than zero.` });
  }
  return dec;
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
  includeModelExam?: boolean;
  modelExamName?: string;
  modelExamMaxMarks?: string | number;
  actorId: string;
  request?: FastifyRequest;
}) {
  const [cls, subject, rv] = await Promise.all([
    prisma.classSection.findFirst({
      where: { id: opts.classSectionId, is_deleted: false },
      include: { semester: true, course: { include: { department: true } } },
    }),
    prisma.subject.findFirst({ where: { id: opts.subjectId, is_deleted: false } }),
    prisma.ruleVersion.findUnique({
      where: { id: opts.ruleVersionId },
      include: { academic_rule: true },
    }),
  ]);
  if (!cls || !subject || !rv) {
    throw new ValidationError("Class section, subject, or rule version not found.");
  }
  if (rv.academic_rule.university_id !== cls.course.department.university_id) {
    throw new PermissionDeniedError("Rule version does not belong to the class section's university.");
  }
  if (subject.course_id !== cls.course_id || subject.semester_id !== cls.semester_id) {
    throw new ValidationError({
      subject: "Subject must match the class section's course and semester.",
    });
  }

  const rawCfg =
    rv.config && typeof rv.config === "object" ? (rv.config as Record<string, unknown>) : {};
  const cfg = { ...defaultRuleConfig(), ...rawCfg };
  const t1Name = (opts.test1Name || String(cfg.test1_name ?? "Internal Test 1")).trim();
  const t1Max = parsePositiveDecimal(opts.test1MaxMarks ?? cfg.test1_max_marks ?? "50.00", "test1_max_marks");
  const t2Name = (opts.test2Name || String(cfg.test2_name ?? "Internal Test 2")).trim();
  const t2Max = parsePositiveDecimal(opts.test2MaxMarks ?? cfg.test2_max_marks ?? "50.00", "test2_max_marks");

  const ruleModelInternalMax = new Decimal(String(cfg.model_internal_max ?? "0.00"));
  const shouldCreateModelExam =
    Boolean(opts.includeModelExam) || opts.modelExamMaxMarks !== undefined || ruleModelInternalMax.gt(0);
  const modelName = (opts.modelExamName || String(cfg.model_exam_name ?? "Model Exam")).trim();
  const modelMax = shouldCreateModelExam
    ? parsePositiveDecimal(
        opts.modelExamMaxMarks ?? cfg.model_exam_max_marks ?? "100.00",
        "model_exam_max_marks"
      )
    : null;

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
        test_type: "INTERNAL",
        name: t1Name,
        max_marks: t1Max.toFixed(2),
      },
    });
    const test2 = await tx.assessmentTest.create({
      data: {
        cycle_id: cycle.id,
        test_number: 2,
        test_type: "INTERNAL",
        name: t2Name,
        max_marks: t2Max.toFixed(2),
      },
    });
    const test3 = modelMax
      ? await tx.assessmentTest.create({
          data: {
            cycle_id: cycle.id,
            test_number: 3,
            test_type: "MODEL",
            name: modelName,
            max_marks: modelMax.toFixed(2),
          },
        })
      : null;

    const enrollments = await tx.studentEnrollment.findMany({
      where: {
        class_section_id: cls.id,
        status: "ACTIVE",
        is_deleted: false,
        student: { is_deleted: false },
      },
      select: { id: true },
    });
    if (enrollments.length) {
      await tx.studentTestMark.createMany({
        data: enrollments.flatMap((enr) => [
          { assessment_test_id: test1.id, student_enrollment_id: enr.id, status: "MISSING" },
          { assessment_test_id: test2.id, student_enrollment_id: enr.id, status: "MISSING" },
          ...(test3
            ? [{ assessment_test_id: test3.id, student_enrollment_id: enr.id, status: "MISSING" }]
            : []),
        ]),
      });
    }

    await recordAuditLog({
      actorId: opts.actorId,
      universityId: cls.course.department.university_id,
      action: AuditAction.CREATE,
      entityType: "InternalAssessmentCycle",
      entityId: cycle.id,
      afterState: {
        name: cycle.name,
        rule_version_id: rv.id,
        has_model_exam: Boolean(test3),
      },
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
  return prisma.$transaction(
    async (tx) => {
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

      const validEnrollments = new Set(
        (
          await tx.studentEnrollment.findMany({
            where: {
              class_section_id: cycle.class_section_id,
              status: { in: ["ACTIVE", "PROMOTED"] },
              is_deleted: false,
              student: { is_deleted: false },
            },
            select: { id: true },
          })
        ).map((e) => e.id)
      );

      const testsById = new Map(cycle.tests.map((t) => [t.id, t]));
      const prepared: Array<{
        testId: string;
        enrollmentId: string;
        status: string;
        obtainedStr: string | null;
      }> = [];

      for (const item of opts.entries) {
        const test = testsById.get(item.assessment_test);
        if (!test) {
          throw new ValidationError(`AssessmentTest ${item.assessment_test} does not belong to this cycle.`);
        }
        if (!validEnrollments.has(item.student_enrollment)) {
          throw new ValidationError(
            `Student enrollment ${item.student_enrollment} does not belong to this class section.`
          );
        }

        let obtainedStr: string | null = null;
        if (item.status === "SCORED") {
          if (item.obtained_marks === null || item.obtained_marks === undefined || item.obtained_marks === "") {
            throw new ValidationError("obtained_marks is required when status is SCORED.");
          }
          let dec: Decimal;
          try {
            dec = new Decimal(String(item.obtained_marks));
          } catch {
            throw new ValidationError(`obtained_marks must be a valid number for ${test.name}.`);
          }
          const maxDec = new Decimal(test.max_marks.toString());
          if (!dec.isFinite() || dec.lt(0) || dec.gt(maxDec)) {
            throw new ValidationError(
              `obtained_marks (${String(item.obtained_marks)}) must be between 0 and ${maxDec.toFixed(2)} for ${test.name}.`
            );
          }
          obtainedStr = dec.toFixed(2);
        }

        prepared.push({
          testId: test.id,
          enrollmentId: item.student_enrollment,
          status: item.status,
          obtainedStr,
        });
      }

      if (!prepared.length) return;

      // Batch-fetch existing marks so bulk saves don't hit per-row RTT timeouts on remote DBs
      const existingMarks = await tx.studentTestMark.findMany({
        where: { assessment_test_id: { in: cycle.tests.map((t) => t.id) } },
        select: { id: true, assessment_test_id: true, student_enrollment_id: true },
      });
      const existingMap = new Map(
        existingMarks.map((m) => [`${m.assessment_test_id}:${m.student_enrollment_id}`, m.id])
      );

      const toCreate: Prisma.StudentTestMarkCreateManyInput[] = [];
      const toUpdate: Array<{ id: string; status: string; obtainedStr: string | null }> = [];
      for (const row of prepared) {
        const existingId = existingMap.get(`${row.testId}:${row.enrollmentId}`);
        if (existingId) {
          toUpdate.push({ id: existingId, status: row.status, obtainedStr: row.obtainedStr });
        } else {
          toCreate.push({
            assessment_test_id: row.testId,
            student_enrollment_id: row.enrollmentId,
            status: row.status,
            obtained_marks: row.obtainedStr,
            entered_by_id: opts.user.id,
          });
        }
      }

      if (toCreate.length) {
        await tx.studentTestMark.createMany({ data: toCreate });
      }
      for (const u of toUpdate) {
        await tx.studentTestMark.update({
          where: { id: u.id },
          data: {
            status: u.status,
            obtained_marks: u.obtainedStr,
            entered_by_id: opts.user.id,
          },
        });
      }
    },
    { maxWait: 10000, timeout: 30000 }
  );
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
      include: {
        cycle: {
          include: { class_section: { include: { course: { include: { department: true } } } } },
        },
      },
    });
    if (!test) throw new ValidationError("AssessmentTest does not belong to this cycle.");

    const enr = await tx.studentEnrollment.findFirst({
      where: {
        id: opts.studentEnrollmentId,
        class_section_id: test.cycle.class_section_id,
        is_deleted: false,
        student: { is_deleted: false },
      },
    });
    if (!enr) throw new ValidationError("Student enrollment does not belong to this cycle's class.");

    const existingMark = await tx.studentTestMark.findUnique({
      where: {
        assessment_test_id_student_enrollment_id: {
          assessment_test_id: test.id,
          student_enrollment_id: opts.studentEnrollmentId,
        },
      },
    });
    if (!existingMark) throw new ValidationError("StudentTestMark record not found.");

    let newMarksStr: string | null = null;
    if (opts.newStatus === "SCORED") {
      if (opts.newMarks === null || opts.newMarks === undefined || opts.newMarks === "") {
        throw new ValidationError(`new_marks must be between 0 and ${test.max_marks.toFixed(2)}.`);
      }
      let dec: Decimal;
      try {
        dec = new Decimal(String(opts.newMarks));
      } catch {
        throw new ValidationError("new_marks must be a valid number.");
      }
      const maxDec = new Decimal(test.max_marks.toString());
      if (!dec.isFinite() || dec.lt(0) || dec.gt(maxDec)) {
        throw new ValidationError(`new_marks must be between 0 and ${maxDec.toFixed(2)}.`);
      }
      newMarksStr = dec.toFixed(2);
    }

    await tx.markCorrectionLog.create({
      data: {
        student_test_mark_id: existingMark.id,
        previous_status: existingMark.status,
        previous_marks: existingMark.obtained_marks,
        new_status: opts.newStatus,
        new_marks: newMarksStr,
        reason: cleanReason,
        corrected_by_id: opts.actor.id,
      },
    });

    const updated = await tx.studentTestMark.update({
      where: { id: existingMark.id },
      data: { status: opts.newStatus, obtained_marks: newMarksStr },
      include: { student_enrollment: { include: { student: true } } },
    });

    if (test.cycle.status === "FINALIZED") {
      const preview = await computeBestOfTwoPreview({ cycleId: test.cycle.id, db: tx });
      if (!preview.blocking_issues.length) {
        await upsertFinalizedResultsTx({
          tx,
          cycleId: test.cycle.id,
          ruleVersionId: test.cycle.rule_version_id,
          rows: preview.rows,
          actorId: opts.actor.id,
          finalizedAt: new Date(),
        });
      }
    }

    await recordAuditLog({
      actorId: opts.actor.id,
      universityId: test.cycle.class_section.course.department.university_id,
      action: AuditAction.UPDATE,
      entityType: "StudentTestMark",
      entityId: existingMark.id,
      afterState: {
        status: opts.newStatus,
        marks: newMarksStr,
        synced_finalized: test.cycle.status === "FINALIZED",
      },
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
    if (maxMarks.lte(0)) {
      return { pct: null, err: `Test ${test.test_number} has invalid max_marks <= 0.` };
    }
    return { pct: obtained.div(maxMarks).mul(100), err: null };
  }
  if (mark.status === "ABSENT") {
    const absentPolicy = String(cfg.absent_policy ?? "TREAT_AS_ZERO");
    if (absentPolicy === "TREAT_AS_ZERO") return { pct: new Decimal(0), err: null };
    return { pct: null, err: null };
  }
  if (mark.status === "EXEMPTED") {
    const exemptedPolicy = String(cfg.exempted_policy ?? "USE_OTHER_VALID_TEST");
    if (exemptedPolicy === "TREAT_AS_ZERO") return { pct: new Decimal(0), err: null };
    return { pct: null, err: null };
  }
  return { pct: null, err: `Unsupported mark status ${mark.status}` };
}

export async function computeBestOfTwoPreview(opts: {
  cycleId: string;
  ruleVersionOverride?: RuleVersion | null;
  db?: typeof prisma | Prisma.TransactionClient;
}) {
  const db = opts.db ?? prisma;
  const cycle = await db.internalAssessmentCycle.findUnique({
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
  const precision = Math.min(4, Math.max(0, Number(cfg.rounding_precision ?? 2) || 2));
  const assessmentMax = new Decimal(String(cfg.assessment_internal_max ?? "5.00"));
  const modelInternalMax = new Decimal(String(cfg.model_internal_max ?? "0.00"));

  const t1 = cycle.tests.find((t) => t.test_number === 1);
  const t2 = cycle.tests.find((t) => t.test_number === 2);
  if (!t1 || !t2) {
    throw new ValidationError("Internal assessment cycle must have Test 1 and Test 2.");
  }
  const tModel = cycle.tests.find((t) => t.test_type === "MODEL" || t.test_number === 3) ?? null;

  const enrollments = await db.studentEnrollment.findMany({
    where: {
      class_section_id: cycle.class_section_id,
      status: { in: ["ACTIVE", "PROMOTED"] },
      is_deleted: false,
      student: { is_deleted: false },
    },
    include: { student: true },
    orderBy: [{ roll_number: "asc" }, { student: { registration_number: "asc" } }],
  });

  const t1Map = new Map(t1.marks.map((m) => [m.student_enrollment_id, m]));
  const t2Map = new Map(t2.marks.map((m) => [m.student_enrollment_id, m]));
  const tModelMap = tModel ? new Map(tModel.marks.map((m) => [m.student_enrollment_id, m])) : null;

  const bulkAtt = await calculateBulkAttendanceMetrics({
    enrollmentIds: enrollments.map((e) => e.id),
    classSectionId: cycle.class_section_id,
    universityId: cycle.class_section.course.department.university_id,
    departmentId: cycle.class_section.course.department_id,
    subjectId: cycle.subject_id,
    ruleVersion: rv,
    db,
  });

  const rows: Array<Record<string, unknown>> = [];
  const blockingIssues: string[] = [];

  for (const enr of enrollments) {
    const m1 = t1Map.get(enr.id);
    const m2 = t2Map.get(enr.id);
    const mModel = tModelMap?.get(enr.id);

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

    let pModel: Decimal | null = null;
    let modelInternalMarks = new Decimal(0);
    if (tModel) {
      const eModel = evaluateSingleTestPercentage(mModel, tModel, cfg);
      if (eModel.err) blockingIssues.push(`${enr.student.registration_number}: ${eModel.err}`);
      if (eModel.pct !== null) {
        pModel = applyRounding(eModel.pct, roundingMode, precision);
        if (modelInternalMax.gt(0)) {
          const rawModel = eModel.pct.div(100).mul(modelInternalMax);
          modelInternalMarks = applyRounding(rawModel, roundingMode, precision);
        }
      }
    }

    const attMetrics = bulkAtt[enr.id]!;
    const attMarks = new Decimal(attMetrics.attendance_internal_marks);
    const totalMarks = applyRounding(
      attMarks.add(assessmentMarks).add(modelInternalMarks),
      roundingMode,
      precision
    );

    rows.push({
      student_enrollment: enr.id,
      registration_number: enr.student.registration_number,
      full_name: enr.student.full_name,
      test1_status: m1?.status ?? "MISSING",
      test1_obtained:
        m1?.obtained_marks != null ? new Decimal(m1.obtained_marks.toString()).toFixed(2) : null,
      test1_max: new Decimal(t1.max_marks.toString()).toFixed(2),
      test1_percentage: p1 ? p1.toFixed(precision) : null,
      test2_status: m2?.status ?? "MISSING",
      test2_obtained:
        m2?.obtained_marks != null ? new Decimal(m2.obtained_marks.toString()).toFixed(2) : null,
      test2_max: new Decimal(t2.max_marks.toString()).toFixed(2),
      test2_percentage: p2 ? p2.toFixed(precision) : null,
      selected_test_number: bestTestNum,
      best_of_two_percentage: bestPct ? bestPct.toFixed(precision) : null,
      assessment_internal_marks: assessmentMarks.toFixed(precision),
      assessment_internal_max: assessmentMax.toFixed(2),
      has_model_exam: Boolean(tModel),
      model_exam_name: tModel?.name ?? null,
      model_exam_status: tModel ? (mModel?.status ?? "MISSING") : null,
      model_exam_obtained:
        tModel && mModel?.obtained_marks != null
          ? new Decimal(mModel.obtained_marks.toString()).toFixed(2)
          : null,
      model_exam_max: tModel ? new Decimal(tModel.max_marks.toString()).toFixed(2) : null,
      model_exam_percentage: pModel ? pModel.toFixed(precision) : null,
      model_internal_marks: modelInternalMarks.toFixed(precision),
      model_internal_max: modelInternalMax.toFixed(2),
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
    has_model_exam: Boolean(tModel),
    blocking_issues: blockingIssues,
    rows,
  };
}

async function upsertFinalizedResultsTx(opts: {
  tx: Prisma.TransactionClient;
  cycleId: string;
  ruleVersionId: string;
  rows: Array<Record<string, unknown>>;
  actorId: string;
  finalizedAt: Date;
}) {
  const existing = await opts.tx.finalizedResult.findMany({
    where: { cycle_id: opts.cycleId },
    select: { id: true, student_enrollment_id: true },
  });
  const existingMap = new Map(existing.map((e) => [e.student_enrollment_id, e.id]));

  const toCreate: Prisma.FinalizedResultCreateManyInput[] = [];
  const toUpdate: Array<{ id: string; payload: Omit<Prisma.FinalizedResultUncheckedCreateInput, "id" | "cycle_id" | "student_enrollment_id"> }> = [];

  for (const row of opts.rows) {
    const enrId = String(row.student_enrollment);
    const payload = {
      rule_version_id: opts.ruleVersionId,
      attendance_percentage: row.attendance_percentage as string | null,
      attendance_internal_marks: String(row.attendance_internal_marks),
      test1_percentage: row.test1_percentage as string | null,
      test2_percentage: row.test2_percentage as string | null,
      best_of_two_percentage: row.best_of_two_percentage as string | null,
      selected_test_number: row.selected_test_number as number | null,
      assessment_internal_marks: String(row.assessment_internal_marks),
      model_exam_percentage: (row.model_exam_percentage as string | null) ?? null,
      model_internal_marks: String(row.model_internal_marks ?? "0.00"),
      total_internal_marks: String(row.total_internal_marks),
      calculation_snapshot: row as Prisma.InputJsonValue,
      finalized_by_id: opts.actorId,
      finalized_at: opts.finalizedAt,
    };

    const existingId = existingMap.get(enrId);
    if (existingId) {
      toUpdate.push({ id: existingId, payload });
    } else {
      toCreate.push({
        cycle_id: opts.cycleId,
        student_enrollment_id: enrId,
        ...payload,
      });
    }
  }

  if (toCreate.length) {
    await opts.tx.finalizedResult.createMany({ data: toCreate });
  }
  for (const u of toUpdate) {
    await opts.tx.finalizedResult.update({
      where: { id: u.id },
      data: u.payload,
    });
  }

  return opts.tx.finalizedResult.findMany({
    where: { cycle_id: opts.cycleId },
    include: { student_enrollment: { include: { student: true } } },
  });
}

export async function finalizeAssessmentCycle(opts: {
  cycleId: string;
  actorId: string;
  request?: FastifyRequest;
}) {
  const existing = await prisma.internalAssessmentCycle.findUnique({
    where: { id: opts.cycleId },
    include: { class_section: { include: { course: { include: { department: true } } } } },
  });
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
  return prisma.$transaction(
    async (tx) => {
      const saved = await upsertFinalizedResultsTx({
        tx,
        cycleId: existing.id,
        ruleVersionId: existing.rule_version_id,
        rows: preview.rows,
        actorId: opts.actorId,
        finalizedAt: now,
      });

      await tx.internalAssessmentCycle.update({
        where: { id: existing.id },
        data: { status: "FINALIZED" },
      });

      await recordAuditLog({
        actorId: opts.actorId,
        universityId: existing.class_section.course.department.university_id,
        action: AuditAction.FINALIZE,
        entityType: "InternalAssessmentCycle",
        entityId: existing.id,
        afterState: { finalized_count: saved.length, rule_version_id: existing.rule_version_id },
        request: opts.request,
        tx,
      });
      return saved;
    },
    { maxWait: 10000, timeout: 30000 }
  );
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
    prisma.internalAssessmentCycle.findUnique({
      where: { id: opts.cycleId },
      include: { class_section: { include: { course: { include: { department: true } } } } },
    }),
    prisma.ruleVersion.findUnique({
      where: { id: opts.targetRuleVersionId },
      include: { academic_rule: true },
    }),
  ]);
  if (!existing || !targetRv) throw new ValidationError("Cycle or RuleVersion not found.");
  if (existing.status !== "FINALIZED") {
    throw new ValidationError("Only FINALIZED assessment cycles can be recalculated.");
  }
  const cycleUnivId = existing.class_section.course.department.university_id;
  if (targetRv.academic_rule.university_id !== cycleUnivId) {
    throw new PermissionDeniedError("Target rule version does not belong to this university.");
  }
  const prevRuleId = existing.rule_version_id;

  const preview = await computeBestOfTwoPreview({
    cycleId: existing.id,
    ruleVersionOverride: targetRv,
  });
  if (preview.blocking_issues.length) {
    throw new ValidationError({
      blocking_issues: preview.blocking_issues.slice(0, 10),
      detail: "Cannot recalculate cycle with incomplete or invalid test marks.",
    });
  }
  const now = new Date();

  return prisma.$transaction(
    async (tx) => {
      await tx.internalAssessmentCycle.update({
        where: { id: existing.id },
        data: { rule_version_id: targetRv.id },
      });

      const updated = await upsertFinalizedResultsTx({
        tx,
        cycleId: existing.id,
        ruleVersionId: targetRv.id,
        rows: preview.rows,
        actorId: opts.actorId,
        finalizedAt: now,
      });

      await recordAuditLog({
        actorId: opts.actorId,
        universityId: cycleUnivId,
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
    },
    { maxWait: 10000, timeout: 30000 }
  );
}
