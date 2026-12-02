import { Decimal } from "decimal.js";
import type { FastifyRequest } from "fastify";
import type { RuleVersion } from "@prisma/client";
import { prisma } from "../../db/prisma.js";
import { AuditAction, recordAuditLog } from "../audit/audit.service.js";
import { preloadHolidaysByDate, selectBlockingHoliday } from "../holidays/holidays.service.js";

export function defaultRuleConfig() {
  return {
    min_required_percentage: "75.00",
    periods_per_day: 6,
    period_duration_minutes: 50,
    od_counts_as_present: true,
    exempted_treatment: "EXCLUDE_FROM_DENOMINATOR",
    attendance_internal_max: "5.00",
    test1_name: "Internal Test 1",
    test1_max_marks: "50.00",
    test2_name: "Internal Test 2",
    test2_max_marks: "50.00",
    assessment_internal_max: "5.00",
    model_exam_name: "Model Exam",
    model_exam_max_marks: "100.00",
    model_internal_max: "0.00",
    absent_policy: "TREAT_AS_ZERO",
    exempted_policy: "USE_OTHER_VALID_TEST",
    rounding_mode: "HALF_UP",
    rounding_precision: 2,
  };
}

function parseBooleanConfig(val: unknown, fallback: boolean): boolean {
  if (typeof val === "boolean") return val;
  if (typeof val === "string") {
    const lower = val.trim().toLowerCase();
    if (lower === "true") return true;
    if (lower === "false") return false;
  }
  return fallback;
}

export function applyRounding(value: Decimal, roundingMode = "HALF_UP", precision = 2): Decimal {
  if (roundingMode === "NONE") return value;
  const modeMap: Record<string, Decimal.Rounding> = {
    HALF_UP: Decimal.ROUND_HALF_UP,
    CEILING: Decimal.ROUND_CEIL,
    FLOOR: Decimal.ROUND_FLOOR,
  };
  const rm = modeMap[roundingMode] ?? Decimal.ROUND_HALF_UP;
  return value.toDecimalPlaces(Math.max(0, precision), rm);
}

export async function createRuleVersion(opts: {
  academicRuleId: string;
  universityId?: string;
  ruleName: string;
  effectiveFrom: string;
  config: Record<string, unknown>;
  actorId: string;
  request?: FastifyRequest;
}) {
  const merged = { ...defaultRuleConfig(), ...opts.config };
  return prisma.$transaction(async (tx) => {
    const agg = await tx.ruleVersion.aggregate({
      where: { academic_rule_id: opts.academicRuleId },
      _max: { version_number: true },
    });
    const rv = await tx.ruleVersion.create({
      data: {
        academic_rule_id: opts.academicRuleId,
        version_number: (agg._max.version_number ?? 0) + 1,
        effective_from: opts.effectiveFrom,
        config: merged as import("@prisma/client").Prisma.InputJsonValue,
        created_by_id: opts.actorId,
      },
    });
    await recordAuditLog({
      actorId: opts.actorId,
      universityId: opts.universityId ?? null,
      action: AuditAction.CREATE,
      entityType: "RuleVersion",
      entityId: rv.id,
      afterState: {
        rule: opts.ruleName,
        version_number: rv.version_number,
        config: merged,
      },
      request: opts.request,
      tx,
    });
    return rv;
  });
}

export async function resolveRuleVersion(opts: {
  classSectionId: string;
  courseId: string;
  semesterId: string;
  academicYearId: string;
  subjectId?: string | null;
  universityId?: string | null;
}): Promise<RuleVersion | null> {
  const candidates = await prisma.ruleAssignment.findMany({
    where: {
      academic_year_id: opts.academicYearId,
      semester_id: opts.semesterId,
      is_active: true,
      rule_version: {
        academic_rule: {
          is_active: true,
          ...(opts.universityId ? { university_id: opts.universityId } : {}),
        },
      },
      OR: [
        ...(opts.subjectId
          ? [
              { subject_id: opts.subjectId, class_section_id: opts.classSectionId },
              { subject_id: opts.subjectId, class_section_id: null, course_id: opts.courseId },
              { subject_id: opts.subjectId, class_section_id: null, course_id: null },
            ]
          : []),
        { subject_id: null, class_section_id: opts.classSectionId },
        { subject_id: null, class_section_id: null, course_id: opts.courseId },
        { subject_id: null, class_section_id: null, course_id: null },
      ],
    },
    include: { rule_version: true },
  });
  if (!candidates.length) return null;

  candidates.sort((a, b) => {
    const score = (x: typeof a) => {
      if (x.subject_id && x.class_section_id) return 6;
      if (x.subject_id && x.course_id) return 5;
      if (x.subject_id) return 4;
      if (x.class_section_id) return 3;
      if (x.course_id) return 2;
      return 1;
    };
    const specDiff = score(b) - score(a);
    if (specDiff !== 0) return specDiff;
    const effDiff = b.rule_version.effective_from.localeCompare(a.rule_version.effective_from);
    if (effDiff !== 0) return effDiff;
    const verDiff = b.rule_version.version_number - a.rule_version.version_number;
    if (verDiff !== 0) return verDiff;
    return b.created_at.getTime() - a.created_at.getTime();
  });
  return candidates[0]!.rule_version;
}

export interface AttendanceMetricsResult {
  rule_version_id: string | null;
  counts: {
    present: number;
    absent: number;
    od: number;
    exempted: number;
    pending: number;
    cancelled_excluded: number;
    holiday_excluded: number;
  };
  eligible_attended: number;
  eligible_conducted: number;
  attendance_percentage: string | null;
  attendance_internal_marks: string;
  attendance_internal_max: string;
  min_required_percentage: string;
  is_eligible: boolean | null;
  rounding_mode: string;
}

export async function calculateBulkAttendanceMetrics(opts: {
  enrollmentIds: string[];
  classSectionId: string;
  universityId: string;
  departmentId: string;
  subjectId?: string | null;
  ruleVersion?: RuleVersion | null;
  startDate?: string | null;
  endDate?: string | null;
  db?: typeof prisma | import("@prisma/client").Prisma.TransactionClient;
}): Promise<Record<string, AttendanceMetricsResult>> {
  const output: Record<string, AttendanceMetricsResult> = {};
  if (!opts.enrollmentIds.length) return output;

  const db = opts.db ?? prisma;
  const rawCfg =
    opts.ruleVersion && typeof opts.ruleVersion.config === "object" && opts.ruleVersion.config
      ? (opts.ruleVersion.config as Record<string, unknown>)
      : {};
  const cfg = { ...defaultRuleConfig(), ...rawCfg };

  const odCounts = parseBooleanConfig(cfg.od_counts_as_present, true);
  const exemptedTreatment = String(cfg.exempted_treatment ?? "EXCLUDE_FROM_DENOMINATOR");
  const roundingMode = String(cfg.rounding_mode ?? "HALF_UP");
  const precision = Math.min(4, Math.max(0, Number(cfg.rounding_precision ?? 2) || 2));
  const minReqPct = new Decimal(String(cfg.min_required_percentage ?? "75.00"));
  const attInternalMax = new Decimal(String(cfg.attendance_internal_max ?? "5.00"));

  const sessions = await db.attendanceSession.findMany({
    where: {
      class_section_id: opts.classSectionId,
      ...(opts.subjectId ? { subject_id: opts.subjectId } : {}),
      ...(opts.startDate || opts.endDate
        ? {
            academic_date: {
              ...(opts.startDate ? { gte: opts.startDate } : {}),
              ...(opts.endDate ? { lte: opts.endDate } : {}),
            },
          }
        : {}),
    },
  });

  const conductedDates = Array.from(
    new Set(
      sessions
        .filter((s) => s.status === "SUBMITTED" || s.status === "LOCKED")
        .map((s) => s.academic_date)
    )
  );
  const holidaysByDate = await preloadHolidaysByDate({
    universityId: opts.universityId,
    departmentId: opts.departmentId,
    classSectionId: opts.classSectionId,
    dates: conductedDates,
  });

  const validSessions = [];
  let cancelledExcluded = 0;
  let holidayExcluded = 0;
  for (const sess of sessions) {
    if (sess.status === "CANCELLED") {
      cancelledExcluded += 1;
      continue;
    }
    if (sess.status !== "SUBMITTED" && sess.status !== "LOCKED") {
      continue;
    }
    const dayHolidays = holidaysByDate.get(sess.academic_date) ?? [];
    if (selectBlockingHoliday(dayHolidays, sess.start_time)) {
      holidayExcluded += 1;
      continue;
    }
    validSessions.push(sess);
  }

  const validSessionIds = validSessions.map((s) => s.id);
  const recordsByEnr = new Map<string, Map<string, string>>();
  for (const eid of opts.enrollmentIds) recordsByEnr.set(eid, new Map());

  if (validSessionIds.length) {
    const records = await db.studentAttendance.findMany({
      where: {
        student_enrollment_id: { in: opts.enrollmentIds },
        attendance_session_id: { in: validSessionIds },
      },
      select: { student_enrollment_id: true, attendance_session_id: true, status: true },
    });
    for (const r of records) {
      recordsByEnr.get(r.student_enrollment_id)?.set(r.attendance_session_id, r.status);
    }
  }

  for (const enrId of opts.enrollmentIds) {
    const counts = {
      present: 0,
      absent: 0,
      od: 0,
      exempted: 0,
      pending: 0,
      cancelled_excluded: cancelledExcluded,
      holiday_excluded: holidayExcluded,
    };
    const enrMap = recordsByEnr.get(enrId)!;
    for (const sess of validSessions) {
      const st = enrMap.get(sess.id) ?? "PENDING";
      if (st === "PRESENT") counts.present += 1;
      else if (st === "ABSENT") counts.absent += 1;
      else if (st === "OD") counts.od += 1;
      else if (st === "EXEMPTED") counts.exempted += 1;
      else counts.pending += 1;
    }

    let eligibleConducted = counts.present + counts.absent + counts.od;
    if (exemptedTreatment === "COUNT_AS_PRESENT" || exemptedTreatment === "INCLUDE_IN_DENOMINATOR") {
      eligibleConducted += counts.exempted;
    }

    let eligibleAttended = counts.present + (odCounts ? counts.od : 0);
    if (exemptedTreatment === "COUNT_AS_PRESENT") {
      eligibleAttended += counts.exempted;
    }

    let pctStr: string | null = null;
    let internalMarksStr = new Decimal(0).toFixed(precision);
    let isEligible: boolean | null = null;

    if (eligibleConducted > 0) {
      const rawPct = new Decimal(eligibleAttended).div(eligibleConducted).mul(100);
      const pct = applyRounding(rawPct, roundingMode, precision);
      const rawMarks = new Decimal(eligibleAttended).div(eligibleConducted).mul(attInternalMax);
      const internalMarks = applyRounding(rawMarks, roundingMode, precision);
      pctStr = pct.toFixed(precision);
      internalMarksStr = internalMarks.toFixed(precision);
      isEligible = pct.gte(minReqPct);
    }

    output[enrId] = {
      rule_version_id: opts.ruleVersion?.id ?? null,
      counts,
      eligible_attended: eligibleAttended,
      eligible_conducted: eligibleConducted,
      attendance_percentage: pctStr,
      attendance_internal_marks: internalMarksStr,
      attendance_internal_max: attInternalMax.toFixed(2),
      min_required_percentage: minReqPct.toFixed(2),
      is_eligible: isEligible,
      rounding_mode: roundingMode,
    };
  }

  return output;
}
