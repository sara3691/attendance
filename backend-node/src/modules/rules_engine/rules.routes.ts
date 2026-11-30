import type { FastifyInstance } from "fastify";
import { Decimal } from "decimal.js";
import { z } from "zod";
import { NotFoundError, PermissionDeniedError, ValidationError } from "../../common/errors.js";
import { buildPaginatedResponse, parsePagination } from "../../common/pagination.js";
import { prisma } from "../../db/prisma.js";
import {
  getScopedUniversityIds,
  requireTeachingStaffOrAbove,
  requireUniversityAdmin,
} from "../accounts/permissions.js";
import { createRuleVersion } from "./rules.service.js";

function validateRuleConfig(cfg: Record<string, unknown>): Record<string, unknown> {
  const numericKeys = [
    "min_required_percentage",
    "attendance_internal_max",
    "test1_max_marks",
    "test2_max_marks",
    "assessment_internal_max",
  ];
  for (const key of numericKeys) {
    if (key in cfg && cfg[key] !== undefined && cfg[key] !== null) {
      try {
        const d = new Decimal(String(cfg[key]));
        if (d.lt(0)) throw new Error("negative");
      } catch {
        throw new ValidationError({ config: `${key} must be a non-negative number.` });
      }
    }
  }
  return cfg;
}

const ruleCreateSchema = z.object({
  university: z.string().uuid(),
  name: z.string().min(1).max(150),
  rule_type: z.enum(["ATTENDANCE", "INTERNAL_ASSESSMENT", "COMBINED"]).default("COMBINED"),
  is_active: z.boolean().optional().default(true),
});

const versionCreateSchema = z.object({
  effective_from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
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

export async function rulesRoutes(app: FastifyInstance) {
  // ---- Rule Assignments (register before :pk so /assignments/ doesn't collide with /:pk/) ----
  app.get("/assignments/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    const { page, pageSize, skip, take } = parsePagination(request);
    const univIds = getScopedUniversityIds(request.user!);
    const where =
      univIds !== null
        ? { rule_version: { academic_rule: { university_id: { in: Array.from(univIds) } } } }
        : {};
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
    const univIds = getScopedUniversityIds(request.user!);
    if (univIds !== null && !univIds.has(rv.academic_rule.university_id)) {
      throw new PermissionDeniedError("Cannot assign a rule version from another university.");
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

  // ---- Academic Rules ----
  app.get("/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    const { page, pageSize, skip, take } = parsePagination(request);
    const univIds = getScopedUniversityIds(request.user!);
    const where = univIds !== null ? { university_id: { in: Array.from(univIds) } } : {};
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
        name: body.name.trim(),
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
