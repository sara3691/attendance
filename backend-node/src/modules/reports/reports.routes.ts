import type { FastifyInstance } from "fastify";
import { requireTeachingStaffOrAbove } from "../accounts/permissions.js";
import { AuditAction, recordAuditLog } from "../audit/audit.service.js";
import { exportReportCsv, exportReportPdf, exportReportXlsx } from "./exporters.js";
import { generateReport, getDashboardSummary } from "./reports.service.js";

export async function reportsRoutes(app: FastifyInstance) {
  app.get("/dashboard/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    return getDashboardSummary(request.user!);
  });

  app.get("/generate/", { preHandler: [requireTeachingStaffOrAbove] }, async (request) => {
    const q = request.query as Record<string, string | undefined>;
    const reportType = q.type || "class_attendance";
    const filters: Record<string, string> = {};
    for (const [k, v] of Object.entries(q)) {
      if (k !== "type" && v) filters[k] = v;
    }
    return generateReport({ reportType, user: request.user!, filters });
  });

  app.get("/export/", { preHandler: [requireTeachingStaffOrAbove] }, async (request, reply) => {
    const q = request.query as Record<string, string | undefined>;
    const reportType = q.type || "class_attendance";
    const fmt = (q.export_format || "csv").toLowerCase();
    const filters: Record<string, string> = {};
    for (const [k, v] of Object.entries(q)) {
      if (k !== "type" && k !== "export_format" && v) filters[k] = v;
    }

    const report = await generateReport({ reportType, user: request.user!, filters });

    await recordAuditLog({
      actorId: request.user!.id,
      action: AuditAction.EXPORT,
      entityType: "Report",
      entityId: reportType,
      afterState: { format: fmt, row_count: report.rows.length },
      request,
    });

    if (fmt === "xlsx") {
      const payload = await exportReportXlsx(report);
      return reply
        .header(
          "Content-Type",
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        )
        .header("Content-Disposition", `attachment; filename="${reportType}.xlsx"`)
        .send(payload);
    }

    if (fmt === "pdf") {
      const payload = await exportReportPdf(report);
      return reply
        .header("Content-Type", "application/pdf")
        .header("Content-Disposition", `attachment; filename="${reportType}.pdf"`)
        .send(payload);
    }

    const payload = exportReportCsv(report);
    return reply
      .header("Content-Type", "text/csv; charset=utf-8")
      .header("Content-Disposition", `attachment; filename="${reportType}.csv"`)
      .send(payload);
  });
}
