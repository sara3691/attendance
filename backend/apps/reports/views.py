from django.http import HttpResponse
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.permissions import IsTeachingStaffOrAbove
from apps.audit.models import AuditAction
from apps.audit.services import record_audit_log
from apps.reports.exporters import export_report_csv, export_report_pdf, export_report_xlsx
from apps.reports.services import generate_report, get_dashboard_summary


class DashboardSummaryView(APIView):
    permission_classes = [IsTeachingStaffOrAbove]

    def get(self, request):
        return Response(get_dashboard_summary(user=request.user))


class ReportGenerateView(APIView):
    permission_classes = [IsTeachingStaffOrAbove]

    def get(self, request):
        report_type = request.query_params.get("type", "class_attendance")
        filters = {k: v for k, v in request.query_params.items() if k != "type" and v}
        report = generate_report(report_type=report_type, user=request.user, filters=filters)
        return Response(report)


class ReportExportView(APIView):
    permission_classes = [IsTeachingStaffOrAbove]

    def get(self, request):
        report_type = request.query_params.get("type", "class_attendance")
        fmt = request.query_params.get("export_format", "csv").lower()
        filters = {
            k: v
            for k, v in request.query_params.items()
            if k not in ("type", "export_format") and v
        }
        report = generate_report(report_type=report_type, user=request.user, filters=filters)

        record_audit_log(
            actor=request.user,
            action=AuditAction.EXPORT,
            entity_type="Report",
            entity_id=report_type,
            after_state={"format": fmt, "row_count": len(report["rows"])},
            request=request,
        )

        if fmt == "xlsx":
            payload = export_report_xlsx(report)
            resp = HttpResponse(
                payload,
                content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            )
            resp["Content-Disposition"] = f'attachment; filename="{report_type}.xlsx"'
            return resp
        if fmt == "pdf":
            payload = export_report_pdf(report)
            resp = HttpResponse(payload, content_type="application/pdf")
            resp["Content-Disposition"] = f'attachment; filename="{report_type}.pdf"'
            return resp

        payload = export_report_csv(report)
        resp = HttpResponse(payload, content_type="text/csv; charset=utf-8")
        resp["Content-Disposition"] = f'attachment; filename="{report_type}.csv"'
        return resp
