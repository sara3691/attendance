import type { FastifyInstance } from "fastify";
import { Decimal } from "decimal.js";
import { z } from "zod";
import { NotFoundError, PermissionDeniedError, ValidationError } from "../../common/errors.js";
import { buildPaginatedResponse, parsePagination } from "../../common/pagination.js";
import { isValidCalendarDate } from "../../common/timezone.js";
import { prisma } from "../../db/prisma.js";
import {
  getScopedUniversityIds,
  requireTeachingStaffOrAbove,
  requireUniversityAdmin,
} from "../accounts/permissions.js";
import { createRuleVersion } from "./rules.service.js";

const VALID_EXEMPTED_TREATMENT = new Set([
  "EXCLUDE_FROM_DENOMINATOR",
  "COUNT_AS_PRESENT",
  "INCLUDE_IN_DENOMINATOR",
]);
const VALID_ABSENT_POLICY = new Set(["TREAT_AS_ZERO", "EXCLUDE"]);
const VALID_EXEMPTED_POLICY = new Set(["USE_OTHER_VALID_TEST", "TREAT_AS_ZERO", "EXCLUDE"]);
const VALID_ROUNDING_MODE = new Set(["HALF_UP", "CEILING", "FLOOR", "NONE"]);

function validateRuleConfig(cfg: Record<string, unknown>): Record<string, unknown> {
  const nonNegativeKeys = [
    "min_required_percentage",
    "attendance_internal_max",
    "assessment_internal_max",
    "model_internal_max",
  ];
  const positiveKeys = ["test1_max_marks", "test2_max_marks", "model_exam_max_marks"];

  for (const key of nonNegativeKeys) {
    if (key in cfg && cfg[key] !== undefined && cfg[key] !== null) {
      let d: Decimal;
      try {
        d = new Decimal(String(cfg[key]));
      } catch {
        throw new ValidationError({ config: `${key} must be a valid non-negative number.` });
      }
      if (!d.isFinite() || d.lt(0)) {
        throw new ValidationError({ config: `${key} must be a non-negative finite number.` });
      }
      if (key === "min_required_percentage" && d.gt(100)) {
        throw new ValidationError({ config: "min_required_percentage cannot exceed 100." });
      }
    }
  }

  for (const key of positiveKeys) {
    if (key in cfg && cfg[key] !== undefined && cfg[key] !== null) {
      let d: Decimal;
      try {
        d = new Decimal(String(cfg[key]));
      } catch {
        throw new ValidationError({ config: `${key} must be a valid positive number.` });
      }
      if (!d.isFinite() || d.lte(0)) {
        throw new ValidationError({ config: `${key} must be greater than zero.` });
      }
    }
  }

  if ("od_counts_as_present" in cfg && cfg.od_counts_as_present !== undefined) {
    if (typeof cfg.od_counts_as_present !== "boolean") {
      throw new ValidationError({ config: "od_counts_as_present must be a boolean." });
    }
  }
  if ("rounding_precision" in cfg && cfg.rounding_precision !== undefined) {
    const p = Number(cfg.rounding_precision);
    if (!Number.isInteger(p) || p < 0 || p > 4) {
      throw new ValidationError({ config: "rounding_precision must be an integer between 0 and 4." });
    }
  }
  if ("periods_per_day" in cfg && cfg.periods_per_day !== undefined) {
    const n = Number(cfg.periods_per_day);
    if (!Number.isInteger(n) || n < 1 || n > 20) {
      throw new ValidationError({ config: "periods_per_day must be an integer between 1 and 20." });
    }
  }
  if ("period_duration_minutes" in cfg && cfg.period_duration_minutes !== undefined) {
    const n = Number(cfg.period_duration_minutes);
    if (!Number.isInteger(n) || n < 1 || n > 240) {
      throw new ValidationError({ config: "period_duration_minutes must be an integer between 1 and 240." });
    }
  }
  if (
    "exempted_treatment" in cfg &&
    cfg.exempted_treatment !== undefined &&
    !VALID_EXEMPTED_TREATMENT.has(String(cfg.exempted_treatment))
  ) {
    throw new ValidationError({ config: "Invalid exempted_treatment option." });
  }
  if (
    "absent_policy" in cfg &&
    cfg.absent_policy !== undefined &&
    !VALID_ABSENT_POLICY.has(String(cfg.absent_policy))
  ) {
    throw new ValidationError({ config: "Invalid absent_policy option." });
  }
  if (
    "exempted_policy" in cfg &&
    cfg.exempted_policy !== undefined &&
    !VALID_EXEMPTED_POLICY.has(String(cfg.exempted_policy))
  ) {
    throw new ValidationError({ config: "Invalid exempted_policy option." });
  }
  if (
    "rounding_mode" in cfg &&
    cfg.rounding_mode !== undefined &&
    !VALID_ROUNDING_MODE.has(String(cfg.rounding_mode))
  ) {
    throw new ValidationError({ config: "Invalid rounding_mode option." });
  }
  return cfg;
}

const ruleCreateSchema = z.object({
  university: z.string().uuid(),
  name: z.string().trim().min(1).max(150),
  rule_type: z.enum(["ATTENDANCE", "INTERNAL_ASSESSMENT", "COMBINED"]).default("COMBINED"),
  is_active: z.boolean().optional().default(true),
});

const rulePatchSchema = z.object({
  name: z.string().trim().min(1).max(150).optional(),
  rule_type: z.enum(["ATTENDANCE", "INTERNAL_ASSESSMENT", "COMBINED"]).optional(),
  is_active: z.boolean().optional(),
});

const versionCreateSchema = z.object({
  effective_from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine(isValidCalendarDate, { message: "Invalid calendar date." }),
  config: z.record(z.unknown()),
});

const assignmentCreateSchema = z.object({
  rule_version: z.string().uuid(),
  academic_year: z.string().uuid(),
  semester: z.string().uuid(),
  course: z.string().uuid().nullable().optional(),
  class_section: z.string().uuid().nullable().optional(),
  subject: z.string().uuid().nullable().optional(),
  is_active: z.boolean().optional().default(true),
});

const assignmentPatchSchema = z.object({
  is_active: z.boolean(),
});

export async function rulesRoutes(app: FastifyInstance) {
  // ---- Rule Assignments (register before :pk so /assignments/ doesn't collide with /:pk/) ----
  app.get("/assignments/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    const { page, pageSize, skip, take } = parsePagination(request);
    const q = request.query as { university?: string; is_active?: string };
    const univIds = getScopedUniversityIds(request.user!);
    const where: import("@prisma/client").Prisma.RuleAssignmentWhereInput = {
      rule_version: {
        academic_rule: {
          ...(univIds !== null ? { university_id: { in: Array.from(univIds) } } : {}),
          ...(q.university ? { university_id: q.university } : {}),
        },
      },
      ...(q.is_active !== undefined ? { is_active: q.is_active === "true" } : {}),
    };
    const [count, rows] = await Promise.all([
      prisma.ruleAssignment.count({ where }),
      prisma.ruleAssignment.findMany({
        where,
        include: { rule_version: { include: { academic_rule: true } } },
        orderBy: { created_at: "desc" },
        skip,
        take,
      }),
    ]);
    return buildPaginatedResponse({
      count,
      results: rows.map((a) => ({
        id: a.id,
        rule_version: a.rule_version_id,
        rule_name: a.rule_version.academic_rule.name,
        version_number: a.rule_version.version_number,
        academic_year: a.academic_year_id,
        semester: a.semester_id,
        course: a.course_id,
        class_section: a.class_section_id,
        subject: a.subject_id,
        is_active: a.is_active,
        created_at: a.created_at.toISOString(),
      })),
      page,
      pageSize,
      request,
    });
  });

  app.post("/assignments/", { preHandler: [requireUniversityAdmin] }, async (request, reply) => {
    const body = assignmentCreateSchema.parse(request.body);
    const rv = await prisma.ruleVersion.findUnique({
      where: { id: body.rule_version },
      include: { academic_rule: true },
    });
    if (!rv) throw new NotFoundError("Rule version not found.");
    const univId = rv.academic_rule.university_id;
    const univIds = getScopedUniversityIds(request.user!);
    if (univIds !== null && !univIds.has(univId)) {
      throw new PermissionDeniedError("Cannot assign a rule version from another university.");
    }

    const [ay, sem] = await Promise.all([
      prisma.academicYear.findFirst({ where: { id: body.academic_year, university_id: univId } }),
      prisma.semester.findFirst({ where: { id: body.semester, academic_year_id: body.academic_year } }),
    ]);
    if (!ay || !sem) {
      throw new ValidationError("Academic year or semester is invalid for this rule's university.");
    }

    if (body.course) {
      const course = await prisma.course.findFirst({
        where: { id: body.course, is_deleted: false, department: { university_id: univId } },
      });
      if (!course) {
        throw new ValidationError({ course: "Course does not belong to this rule's university." });
      }
    }
    if (body.class_section) {
      const cls = await prisma.classSection.findFirst({
        where: {
          id: body.class_section,
          is_deleted: false,
          semester_id: body.semester,
          course: { department: { university_id: univId } },
        },
      });
      if (!cls) {
        throw new ValidationError({
          class_section: "Class section does not belong to the selected semester and university.",
        });
      }
      if (body.course && cls.course_id !== body.course) {
        throw new ValidationError({
          class_section: "Class section does not belong to the selected course.",
        });
      }
    }
    if (body.subject) {
      const subj = await prisma.subject.findFirst({
        where: {
          id: body.subject,
          is_deleted: false,
          semester_id: body.semester,
          department: { university_id: univId },
        },
      });
      if (!subj) {
        throw new ValidationError({
          subject: "Subject does not belong to the selected semester and university.",
        });
      }
      if (body.course && subj.course_id !== body.course) {
        throw new ValidationError({
          subject: "Subject does not belong to the selected course.",
        });
      }
    }

    const obj = await prisma.ruleAssignment.create({
      data: {
        rule_version_id: rv.id,
        academic_year_id: body.academic_year,
        semester_id: body.semester,
        course_id: body.course ?? null,
        class_section_id: body.class_section ?? null,
        subject_id: body.subject ?? null,
        is_active: body.is_active,
      },
      include: { rule_version: { include: { academic_rule: true } } },
    });
    return reply.status(201).send({
      id: obj.id,
      rule_version: obj.rule_version_id,
      rule_name: obj.rule_version.academic_rule.name,
      version_number: obj.rule_version.version_number,
      academic_year: obj.academic_year_id,
      semester: obj.semester_id,
      course: obj.course_id,
      class_section: obj.class_section_id,
      subject: obj.subject_id,
      is_active: obj.is_active,
      created_at: obj.created_at.toISOString(),
    });
  });

  app.patch("/assignments/:pk/", { preHandler: [requireUniversityAdmin] }, async (request) => {
    const { pk } = request.params as { pk: string };
    const body = assignmentPatchSchema.parse(request.body);
    const univIds = getScopedUniversityIds(request.user!);
    const existing = await prisma.ruleAssignment.findFirst({
      where: {
        id: pk,
        ...(univIds !== null
          ? { rule_version: { academic_rule: { university_id: { in: Array.from(univIds) } } } }
          : {}),
      },
    });
    if (!existing) throw new NotFoundError("Rule assignment not found.");
    const updated = await prisma.ruleAssignment.update({
      where: { id: pk },
      data: { is_active: body.is_active },
      include: { rule_version: { include: { academic_rule: true } } },
    });
    return {
      id: updated.id,
      rule_version: updated.rule_version_id,
      rule_name: updated.rule_version.academic_rule.name,
      version_number: updated.rule_version.version_number,
      academic_year: updated.academic_year_id,
      semester: updated.semester_id,
      course: updated.course_id,
      class_section: updated.class_section_id,
      subject: updated.subject_id,
      is_active: updated.is_active,
      created_at: updated.created_at.toISOString(),
    };
  });

  app.delete("/assignments/:pk/", { preHandler: [requireUniversityAdmin] }, async (request, reply) => {
    const { pk } = request.params as { pk: string };
    const univIds = getScopedUniversityIds(request.user!);
    const existing = await prisma.ruleAssignment.findFirst({
      where: {
        id: pk,
        ...(univIds !== null
          ? { rule_version: { academic_rule: { university_id: { in: Array.from(univIds) } } } }
          : {}),
      },
    });
    if (!existing) throw new NotFoundError("Rule assignment not found.");
    await prisma.ruleAssignment.delete({ where: { id: pk } });
    return reply.status(204).send();
  });

  // ---- Academic Rules ----
  app.get("/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    const { page, pageSize, skip, take } = parsePagination(request);
    const q = request.query as { university?: string; is_active?: string };
    const univIds = getScopedUniversityIds(request.user!);
    const where: import("@prisma/client").Prisma.AcademicRuleWhereInput = {
      ...(univIds !== null ? { university_id: { in: Array.from(univIds) } } : {}),
      ...(q.university ? { university_id: q.university } : {}),
      ...(q.is_active !== undefined ? { is_active: q.is_active === "true" } : {}),
    };
    const [count, rows] = await Promise.all([
      prisma.academicRule.count({ where }),
      prisma.academicRule.findMany({
        where,
        include: { versions: { orderBy: { version_number: "desc" } } },
        orderBy: { name: "asc" },
        skip,
        take,
      }),
    ]);
    return buildPaginatedResponse({
      count,
      results: rows.map((r) => ({
        id: r.id,
        university: r.university_id,
        name: r.name,
        rule_type: r.rule_type,
        is_active: r.is_active,
        versions: r.versions.map((v) => ({
          id: v.id,
          academic_rule: v.academic_rule_id,
          rule_name: r.name,
          version_number: v.version_number,
          effective_from: v.effective_from,
          config: v.config,
          created_at: v.created_at.toISOString(),
        })),
        created_at: r.created_at.toISOString(),
      })),
      page,
      pageSize,
      request,
    });
  });

  app.post("/", { preHandler: [requireUniversityAdmin] }, async (request, reply) => {
    const body = ruleCreateSchema.parse(request.body);
    const univIds = getScopedUniversityIds(request.user!);
    if (univIds !== null && !univIds.has(body.university)) {
      throw new PermissionDeniedError("Cannot create academic rule for another university.");
    }
    const obj = await prisma.academicRule.create({
      data: {
        university_id: body.university,
        name: body.name,
        rule_type: body.rule_type,
        is_active: body.is_active,
      },
    });
    return reply.status(201).send({
      id: obj.id,
      university: obj.university_id,
      name: obj.name,
      rule_type: obj.rule_type,
      is_active: obj.is_active,
      versions: [],
      created_at: obj.created_at.toISOString(),
    });
  });

  app.patch("/:pk/", { preHandler: [requireUniversityAdmin] }, async (request) => {
    const { pk } = request.params as { pk: string };
    const body = rulePatchSchema.parse(request.body);
    const univIds = getScopedUniversityIds(request.user!);
    const rule = await prisma.academicRule.findFirst({
      where: {
        id: pk,
        ...(univIds !== null ? { university_id: { in: Array.from(univIds) } } : {}),
      },
    });
    if (!rule) throw new NotFoundError("Academic rule not found.");
    const updated = await prisma.academicRule.update({
      where: { id: pk },
      data: {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.rule_type !== undefined ? { rule_type: body.rule_type } : {}),
        ...(body.is_active !== undefined ? { is_active: body.is_active } : {}),
      },
      include: { versions: { orderBy: { version_number: "desc" } } },
    });
    return {
      id: updated.id,
      university: updated.university_id,
      name: updated.name,
      rule_type: updated.rule_type,
      is_active: updated.is_active,
      versions: updated.versions.map((v) => ({
        id: v.id,
        academic_rule: v.academic_rule_id,
        rule_name: updated.name,
        version_number: v.version_number,
        effective_from: v.effective_from,
        config: v.config,
        created_at: v.created_at.toISOString(),
      })),
      created_at: updated.created_at.toISOString(),
    };
  });

  app.post("/:pk/versions/", { preHandler: [requireUniversityAdmin] }, async (request, reply) => {
    const { pk } = request.params as { pk: string };
    const univIds = getScopedUniversityIds(request.user!);
    const rule = await prisma.academicRule.findFirst({
      where: {
        id: pk,
        ...(univIds !== null ? { university_id: { in: Array.from(univIds) } } : {}),
      },
    });
    if (!rule) throw new NotFoundError("Academic rule not found.");
    const body = versionCreateSchema.parse(request.body);
    const validConfig = validateRuleConfig(body.config);
    const rv = await createRuleVersion({
      academicRuleId: rule.id,
      universityId: rule.university_id,
      ruleName: rule.name,
      effectiveFrom: body.effective_from,
      config: validConfig,
      actorId: request.user!.id,
      request,
    });
    return reply.status(201).send({
      id: rv.id,
      academic_rule: rv.academic_rule_id,
      rule_name: rule.name,
      version_number: rv.version_number,
      effective_from: rv.effective_from,
      config: rv.config,
      created_at: rv.created_at.toISOString(),
    });
  });
}
