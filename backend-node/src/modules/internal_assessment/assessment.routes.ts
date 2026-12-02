import type { FastifyInstance } from "fastify";
import { Decimal } from "decimal.js";
import { z } from "zod";
import { NotFoundError, PermissionDeniedError } from "../../common/errors.js";
import { buildPaginatedResponse, parsePagination } from "../../common/pagination.js";
import { prisma } from "../../db/prisma.js";
import {
  getScopedDepartmentIds,
  getScopedUniversityIds,
  getUserRoles,
  requireDepartmentAdminOrAbove,
  requireTeachingStaffOrAbove,
  requireUniversityAdmin,
  RoleChoices,
} from "../accounts/permissions.js";
import {
  computeBestOfTwoPreview,
  correctTestMark,
  createAssessmentCycle,
  finalizeAssessmentCycle,
  recalculateFinalizedCycle,
  saveTestMarks,
} from "./assessment.service.js";

const createCycleSchema = z.object({
  class_section: z.string().uuid(),
  subject: z.string().uuid(),
  rule_version: z.string().uuid(),
  name: z.string().trim().min(1).max(128),
  test1_name: z.string().trim().max(100).optional(),
  test1_max_marks: z.union([z.string(), z.number()]).optional(),
  test2_name: z.string().trim().max(100).optional(),
  test2_max_marks: z.union([z.string(), z.number()]).optional(),
  include_model_exam: z.boolean().optional(),
  model_exam_name: z.string().trim().max(100).optional(),
  model_exam_max_marks: z.union([z.string(), z.number()]).optional(),
});

const markStatusEnum = z.enum(["SCORED", "ABSENT", "EXEMPTED", "PENDING", "MISSING"]);

const saveMarksSchema = z.object({
  entries: z
    .array(
      z.object({
        assessment_test: z.string().uuid(),
        student_enrollment: z.string().uuid(),
        status: markStatusEnum,
        obtained_marks: z.union([z.string(), z.number()]).nullable().optional(),
      })
    )
    .min(1),
});

const correctMarkSchema = z.object({
  assessment_test: z.string().uuid(),
  student_enrollment: z.string().uuid(),
  new_status: markStatusEnum,
  new_marks: z.union([z.string(), z.number()]).nullable().optional(),
  reason: z.string().trim().min(3),
});

const recalculateSchema = z.object({
  rule_version: z.string().uuid(),
  reason: z.string().trim().min(3),
});

const cycleInclude = {
  class_section: { include: { course: { include: { department: true } } } },
  subject: { select: { code: true, name: true } },
  tests: { orderBy: { test_number: "asc" as const } },
} as const;

type CycleWithIncludes = import("@prisma/client").Prisma.InternalAssessmentCycleGetPayload<{
  include: typeof cycleInclude;
}>;

function serializeCycle(c: CycleWithIncludes) {
  return {
    id: c.id,
    academic_year: c.academic_year_id,
    semester: c.semester_id,
    class_section: c.class_section_id,
    class_section_label: `${c.class_section.course.code} ${c.class_section.name}`,
    subject: c.subject_id,
    subject_code: c.subject.code,
    subject_name: c.subject.name,
    rule_version: c.rule_version_id,
    name: c.name,
    status: c.status,
    tests: c.tests.map((t) => ({
      id: t.id,
      test_number: t.test_number,
      test_type: t.test_type,
      name: t.name,
      max_marks: new Decimal(t.max_marks.toString()).toFixed(2),
      conducted_date: t.conducted_date,
    })),
    created_at: c.created_at.toISOString(),
  };
}

function serializeFinalizedResult(r: {
  id: string;
  student_enrollment_id: string;
  rule_version_id: string;
  attendance_percentage: import("@prisma/client").Prisma.Decimal | null;
  attendance_internal_marks: import("@prisma/client").Prisma.Decimal;
  test1_percentage: import("@prisma/client").Prisma.Decimal | null;
  test2_percentage: import("@prisma/client").Prisma.Decimal | null;
  best_of_two_percentage: import("@prisma/client").Prisma.Decimal | null;
  selected_test_number: number | null;
  assessment_internal_marks: import("@prisma/client").Prisma.Decimal;
  model_exam_percentage: import("@prisma/client").Prisma.Decimal | null;
  model_internal_marks: import("@prisma/client").Prisma.Decimal;
  total_internal_marks: import("@prisma/client").Prisma.Decimal;
  calculation_snapshot: unknown;
  finalized_at: Date;
  student_enrollment: { student: { registration_number: string; full_name: string } };
}) {
  return {
    id: r.id,
    student_enrollment: r.student_enrollment_id,
    registration_number: r.student_enrollment.student.registration_number,
    full_name: r.student_enrollment.student.full_name,
    rule_version: r.rule_version_id,
    attendance_percentage: r.attendance_percentage
      ? new Decimal(r.attendance_percentage.toString()).toFixed(2)
      : null,
    attendance_internal_marks: new Decimal(r.attendance_internal_marks.toString()).toFixed(2),
    test1_percentage: r.test1_percentage
      ? new Decimal(r.test1_percentage.toString()).toFixed(2)
      : null,
    test2_percentage: r.test2_percentage
      ? new Decimal(r.test2_percentage.toString()).toFixed(2)
      : null,
    best_of_two_percentage: r.best_of_two_percentage
      ? new Decimal(r.best_of_two_percentage.toString()).toFixed(2)
      : null,
    selected_test_number: r.selected_test_number,
    assessment_internal_marks: new Decimal(r.assessment_internal_marks.toString()).toFixed(2),
    model_exam_percentage: r.model_exam_percentage
      ? new Decimal(r.model_exam_percentage.toString()).toFixed(2)
      : null,
    model_internal_marks: new Decimal(r.model_internal_marks.toString()).toFixed(2),
    total_internal_marks: new Decimal(r.total_internal_marks.toString()).toFixed(2),
    calculation_snapshot: r.calculation_snapshot,
    finalized_at: r.finalized_at.toISOString(),
  };
}

async function getAuthorizedCycle(user: NonNullable<import("fastify").FastifyRequest["user"]>, pk: string) {
  const roles = getUserRoles(user);
  const cycle = await prisma.internalAssessmentCycle.findUnique({
    where: { id: pk },
    include: cycleInclude,
  });
  if (!cycle) throw new NotFoundError("Assessment cycle not found.");

  if (roles.size === 1 && roles.has(RoleChoices.TEACHING_STAFF)) {
    const assigned = await prisma.staffSubjectAssignment.findFirst({
      where: {
        staff: { user_id: user.id, is_active: true, is_deleted: false },
        class_section_id: cycle.class_section_id,
        subject_id: cycle.subject_id,
        is_active: true,
        is_deleted: false,
      },
    });
    if (!assigned) throw new NotFoundError("Assessment cycle not found.");
    return cycle;
  }

  const univIds = getScopedUniversityIds(user);
  if (univIds !== null && !univIds.has(cycle.class_section.course.department.university_id)) {
    throw new NotFoundError("Assessment cycle not found.");
  }
  const deptIds = getScopedDepartmentIds(user);
  if (deptIds !== null && !deptIds.has(cycle.class_section.course.department_id)) {
    throw new NotFoundError("Assessment cycle not found.");
  }
  return cycle;
}

export async function assessmentRoutes(app: FastifyInstance) {
  app.get("/cycles/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    const { page, pageSize, skip, take } = parsePagination(request);
    const q = request.query as {
      academic_year?: string;
      semester?: string;
      class_section?: string;
      subject?: string;
      status?: string;
    };
    const roles = getUserRoles(request.user!);
    let scopeWhere: Record<string, unknown> = {};

    if (roles.size === 1 && roles.has(RoleChoices.TEACHING_STAFF)) {
      const pairs = await prisma.staffSubjectAssignment.findMany({
        where: {
          staff: { user_id: request.user!.id, is_active: true, is_deleted: false },
          is_active: true,
          is_deleted: false,
        },
        select: { class_section_id: true, subject_id: true },
      });
      scopeWhere = pairs.length
        ? {
            OR: pairs.map((p) => ({
              class_section_id: p.class_section_id,
              subject_id: p.subject_id,
            })),
          }
        : { id: "__none__" };
    } else {
      const univIds = getScopedUniversityIds(request.user!);
      const deptIds = getScopedDepartmentIds(request.user!);
      if (univIds !== null || deptIds !== null) {
        scopeWhere = {
          class_section: {
            course: {
              ...(deptIds !== null ? { department_id: { in: Array.from(deptIds) } } : {}),
              ...(univIds !== null ? { department: { university_id: { in: Array.from(univIds) } } } : {}),
            },
          },
        };
      }
    }

    const filterWhere = {
      ...(q.academic_year ? { academic_year_id: q.academic_year } : {}),
      ...(q.semester ? { semester_id: q.semester } : {}),
      ...(q.class_section ? { class_section_id: q.class_section } : {}),
      ...(q.subject ? { subject_id: q.subject } : {}),
      ...(q.status ? { status: q.status } : {}),
    };
    const where = { AND: [scopeWhere, filterWhere] };

    const [count, rows] = await Promise.all([
      prisma.internalAssessmentCycle.count({ where }),
      prisma.internalAssessmentCycle.findMany({
        where,
        include: cycleInclude,
        orderBy: { created_at: "desc" },
        skip,
        take,
      }),
    ]);

    return buildPaginatedResponse({
      count,
      results: rows.map(serializeCycle),
      page,
      pageSize,
      request,
    });
  });

  app.post("/cycles/", { preHandler: [requireDepartmentAdminOrAbove] }, async (request, reply) => {
    const body = createCycleSchema.parse(request.body);
    const cls = await prisma.classSection.findFirst({
      where: { id: body.class_section, is_deleted: false },
      include: { course: { include: { department: true } } },
    });
    if (!cls) throw new NotFoundError("Class section not found.");

    const univIds = getScopedUniversityIds(request.user!);
    if (univIds !== null && !univIds.has(cls.course.department.university_id)) {
      throw new PermissionDeniedError("Cannot create assessment cycle outside your university.");
    }
    const deptIds = getScopedDepartmentIds(request.user!);
    if (deptIds !== null && !deptIds.has(cls.course.department_id)) {
      throw new PermissionDeniedError("Cannot create assessment cycle outside your department.");
    }

    const cycleId = await createAssessmentCycle({
      classSectionId: cls.id,
      subjectId: body.subject,
      ruleVersionId: body.rule_version,
      name: body.name,
      test1Name: body.test1_name,
      test1MaxMarks: body.test1_max_marks,
      test2Name: body.test2_name,
      test2MaxMarks: body.test2_max_marks,
      includeModelExam: body.include_model_exam,
      modelExamName: body.model_exam_name,
      modelExamMaxMarks: body.model_exam_max_marks,
      actorId: request.user!.id,
      request,
    });
    const full = await prisma.internalAssessmentCycle.findUniqueOrThrow({
      where: { id: cycleId },
      include: cycleInclude,
    });
    return reply.status(201).send(serializeCycle(full));
  });

  app.get("/cycles/:pk/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    const { pk } = request.params as { pk: string };
    const cycle = await getAuthorizedCycle(request.user!, pk);
    return serializeCycle(cycle);
  });

  app.get("/cycles/:pk/marks/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    const { pk } = request.params as { pk: string };
    const cycle = await getAuthorizedCycle(request.user!, pk);
    const marks = await prisma.studentTestMark.findMany({
      where: { assessment_test: { cycle_id: cycle.id } },
      include: { student_enrollment: { include: { student: true } } },
      orderBy: [
        { student_enrollment: { roll_number: "asc" } },
        { student_enrollment: { student: { registration_number: "asc" } } },
      ],
    });
    return marks.map((m) => ({
      id: m.id,
      assessment_test: m.assessment_test_id,
      student_enrollment: m.student_enrollment_id,
      registration_number: m.student_enrollment.student.registration_number,
      full_name: m.student_enrollment.student.full_name,
      obtained_marks:
        m.obtained_marks !== null ? new Decimal(m.obtained_marks.toString()).toFixed(2) : null,
      status: m.status,
      updated_at: m.updated_at.toISOString(),
    }));
  });

  app.post(
    "/cycles/:pk/save-marks/",
    { preHandler: [requireTeachingStaffOrAbove] },
    async (request) => {
      const { pk } = request.params as { pk: string };
      const cycle = await getAuthorizedCycle(request.user!, pk);
      const body = saveMarksSchema.parse(request.body);
      await saveTestMarks({
        cycleId: cycle.id,
        entries: body.entries,
        user: request.user!,
      });
      return { detail: "Test marks saved." };
    }
  );

  app.post(
    "/cycles/:pk/correct-mark/",
    { preHandler: [requireDepartmentAdminOrAbove] },
    async (request) => {
      const { pk } = request.params as { pk: string };
      const cycle = await getAuthorizedCycle(request.user!, pk);
      const deptIds = getScopedDepartmentIds(request.user!);
      if (deptIds !== null && !deptIds.has(cycle.class_section.course.department_id)) {
        throw new PermissionDeniedError("Cannot correct marks outside your department.");
      }
      const body = correctMarkSchema.parse(request.body);
      const updated = await correctTestMark({
        cycleId: cycle.id,
        assessmentTestId: body.assessment_test,
        studentEnrollmentId: body.student_enrollment,
        newStatus: body.new_status,
        newMarks: body.new_marks,
        reason: body.reason,
        actor: request.user!,
        request,
      });
      return {
        id: updated.id,
        assessment_test: updated.assessment_test_id,
        student_enrollment: updated.student_enrollment_id,
        registration_number: updated.student_enrollment.student.registration_number,
        full_name: updated.student_enrollment.student.full_name,
        obtained_marks:
          updated.obtained_marks !== null
            ? new Decimal(updated.obtained_marks.toString()).toFixed(2)
            : null,
        status: updated.status,
        updated_at: updated.updated_at.toISOString(),
      };
    }
  );

  app.get("/cycles/:pk/preview/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    const { pk } = request.params as { pk: string };
    const cycle = await getAuthorizedCycle(request.user!, pk);
    return computeBestOfTwoPreview({ cycleId: cycle.id });
  });

  app.post("/cycles/:pk/finalize/", { preHandler: [requireUniversityAdmin] }, async (request) => {
    const { pk } = request.params as { pk: string };
    const cycle = await getAuthorizedCycle(request.user!, pk);
    const results = await finalizeAssessmentCycle({
      cycleId: cycle.id,
      actorId: request.user!.id,
      request,
    });
    return results.map(serializeFinalizedResult);
  });

  app.post("/cycles/:pk/recalculate/", { preHandler: [requireUniversityAdmin] }, async (request) => {
    const { pk } = request.params as { pk: string };
    const cycle = await getAuthorizedCycle(request.user!, pk);
    const body = recalculateSchema.parse(request.body);
    const results = await recalculateFinalizedCycle({
      cycleId: cycle.id,
      targetRuleVersionId: body.rule_version,
      reason: body.reason,
      actorId: request.user!.id,
      request,
    });
    return results.map(serializeFinalizedResult);
  });

  app.get("/cycles/:pk/results/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    const { pk } = request.params as { pk: string };
    const cycle = await getAuthorizedCycle(request.user!, pk);
    const results = await prisma.finalizedResult.findMany({
      where: { cycle_id: cycle.id },
      include: { student_enrollment: { include: { student: true } } },
    });
    return results.map(serializeFinalizedResult);
  });
}
