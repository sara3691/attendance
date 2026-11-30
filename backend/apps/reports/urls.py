from django.urls import path

from apps.reports.views import DashboardSummaryView, ReportExportView, ReportGenerateView

urlpatterns = [
    path("dashboard/", DashboardSummaryView.as_view(), name="reports-dashboard"),
    path("generate/", ReportGenerateView.as_view(), name="reports-generate"),
    path("export/", ReportExportView.as_view(), name="reports-export"),
]
