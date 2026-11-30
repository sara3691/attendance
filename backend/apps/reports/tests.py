from datetime import date, time

import pytest
from django.urls import reverse
from rest_framework import status
from rest_framework.test import APIClient

from apps.academics.models import AcademicYear, ClassSection, Course, Semester
from apps.accounts.models import RoleChoices
from apps.accounts.services import create_user_with_role
from apps.attendance.models import (
    AttendanceSession,
    AttendanceSessionStatus,
    AttendanceStatus,
    StudentAttendance,
)
from apps.audit.models import AuditAction, AuditLog
from apps.departments.models import Department
from apps.holidays.models import LeaveRequest, LeaveStatus
from apps.holidays.services import review_leave_request
from apps.notifications.models import Notification
from apps.staff.services import create_staff_member
from apps.students.services import create_student_with_enrollment
from apps.subjects.models import StaffSubjectAssignment, Subject
from apps.timetable.models import TimetableSession
from apps.timetable.services import create_timetable_version, publish_timetable_version
from apps.university.models import University


@pytest.mark.django_db
class TestPhase6ReportsExportsDashboardsAudit:
    def setup_method(self):
        self.client = APIClient()
        self.univ = University.objects.create(name="Global Tech University", code="GTU")
        self.dept_cs = Department.objects.create(university=self.univ, name="Computer Science", code="CSE")
        self.dept_ec = Department.objects.create(university=self.univ, name="Electronics", code="ECE")
        self.ay = AcademicYear.objects.create(
            university=self.univ, name="2026-2027", start_date=date(2026, 7, 1), end_date=date(2027, 5, 31)
        )
        self.sem = Semester.objects.create(
            academic_year=self.ay, name="Sem 1", number=1, start_date=date(2026, 7, 1), end_date=date(2026, 12, 1)
        )
        self.course_cs = Course.objects.create(department=self.dept_cs, name="B.Tech CSE", code="BTCSE")
        self.course_ec = Course.objects.create(department=self.dept_ec, name="B.Tech ECE", code="BTECE")
        self.class_cs = ClassSection.objects.create(course=self.course_cs, semester=self.sem, name="A")
        self.class_ec = ClassSection.objects.create(course=self.course_ec, semester=self.sem, name="A")

        self.admin = create_user_with_role(
            email="admin@gtu.edu",
            username="uadmin",
            full_name="Univ Admin",
            password="StrongPassword!123",
            role=RoleChoices.UNIVERSITY_ADMIN,
            university_id=self.univ.id,
        )
        self.cs_admin = create_user_with_role(
            email="csadmin@gtu.edu",
            username="csadmin",
            full_name="CS Admin",
            password="StrongPassword!123",
            role=RoleChoices.DEPARTMENT_ADMIN,
            university_id=self.univ.id,
            department_id=self.dept_cs.id,
        )
        self.staff1 = create_staff_member(
            email="prof1@gtu.edu",
            username="prof1",
            full_name="Prof One",
            password="StrongPassword!123",
            department=self.dept_cs,
            employee_code="EMP01",
        )
        self.sub_cs = Subject.objects.create(
            department=self.dept_cs, course=self.course_cs, academic_year=self.ay, semester=self.sem,
            code="CS101", name="Algorithms"
        )
        StaffSubjectAssignment.objects.create(staff=self.staff1, class_section=self.class_cs, subject=self.sub_cs)

        _, self.enr_cs = create_student_with_enrollment(
            department=self.dept_cs, registration_number="CS01", full_name="=CMD|Aarav", class_section=self.class_cs
        )
        _, self.enr_ec = create_student_with_enrollment(
            department=self.dept_ec, registration_number="EC01", full_name="Diya ECE", class_section=self.class_ec
        )

        tt = create_timetable_version(class_section=self.class_cs)
        TimetableSession.objects.create(
            timetable_version=tt, day_of_week=0, period_number=1,
            start_time=time(9, 0), end_time=time(10, 0), subject=self.sub_cs, staff=self.staff1
        )
        publish_timetable_version(version=tt, actor=self.admin)
        sess = AttendanceSession.objects.create(
            timetable_version=tt, class_section=self.class_cs, subject=self.sub_cs,
            scheduled_staff=self.staff1, academic_date=date(2026, 8, 1),
            period_number=1, start_time=time(9, 0), end_time=time(10, 0),
            status=AttendanceSessionStatus.LOCKED,
        )
        StudentAttendance.objects.create(
            attendance_session=sess, student_enrollment=self.enr_cs, status=AttendanceStatus.PRESENT
        )

    def test_dashboards_and_permission_scoped_reports_and_exports(self):
        # Admin dashboard
        self.client.force_authenticate(user=self.admin)
        dash = self.client.get(reverse("reports-dashboard"))
        assert dash.status_code == status.HTTP_200_OK
        assert dash.json()["role_view"] == "ADMIN"
        assert dash.json()["total_students"] == 2

        # Staff dashboard
        self.client.force_authenticate(user=self.staff1.user)
        staff_dash = self.client.get(reverse("reports-dashboard"))
        assert staff_dash.status_code == status.HTTP_200_OK
        assert staff_dash.json()["role_view"] == "STAFF"
        assert staff_dash.json()["assigned_classes_count"] == 1

        # Staff cannot view unrelated class or ECE department or import_history or audit logs
        assert self.client.get(reverse("reports-generate"), {"type": "class_attendance", "class_section": str(self.class_ec.id)}).status_code == status.HTTP_403_FORBIDDEN
        assert self.client.get(reverse("reports-generate"), {"type": "import_history"}).status_code == status.HTTP_403_FORBIDDEN
        assert self.client.get(reverse("audit-log-list")).status_code == status.HTTP_403_FORBIDDEN

        # Department Admin blocked from ECE department report
        self.client.force_authenticate(user=self.cs_admin)
        assert self.client.get(reverse("reports-generate"), {"type": "class_attendance", "department": str(self.dept_ec.id)}).status_code == status.HTTP_403_FORBIDDEN

        # Staff receives ONLY assigned CS01 student in attendance_eligibility report
        self.client.force_authenticate(user=self.staff1.user)
        rep = self.client.get(reverse("reports-generate"), {"type": "attendance_eligibility"})
        assert rep.status_code == status.HTTP_200_OK
        assert [r["registration_number"] for r in rep.json()["rows"]] == ["CS01"]
        assert rep.json()["rows"][0]["attendance_percentage"] == "100.00"

        # Exports: CSV (formula sanitized), XLSX (PK header), PDF (%PDF header)
        self.client.force_authenticate(user=self.admin)
        csv_resp = self.client.get(reverse("reports-export"), {"type": "class_attendance", "export_format": "csv"})
        assert csv_resp.status_code == status.HTTP_200_OK
        assert b"'=CMD|Aarav" in csv_resp.content

        xlsx_resp = self.client.get(reverse("reports-export"), {"type": "class_attendance", "export_format": "xlsx"})
        assert xlsx_resp.status_code == status.HTTP_200_OK
        assert xlsx_resp.content.startswith(b"PK\x03\x04")

        pdf_resp = self.client.get(reverse("reports-export"), {"type": "class_attendance", "export_format": "pdf"})
        assert pdf_resp.status_code == status.HTTP_200_OK
        assert pdf_resp.content.startswith(b"%PDF-")

        assert AuditLog.objects.filter(action=AuditAction.EXPORT).count() == 3
        assert self.client.get(reverse("audit-log-list")).status_code == status.HTTP_200_OK

    def test_notifications_created_on_leave_review_and_marked_read(self):
        leave = LeaveRequest.objects.create(
            staff=self.staff1, start_date=date(2026, 9, 1), end_date=date(2026, 9, 2), reason="Medical"
        )
        review_leave_request(leave_request=leave, decision=LeaveStatus.APPROVED, reviewer=self.admin)
        assert Notification.objects.filter(recipient=self.staff1.user, is_read=False).count() == 1

        self.client.force_authenticate(user=self.staff1.user)
        notif_list = self.client.get(reverse("notification-list"))
        assert notif_list.status_code == status.HTTP_200_OK
        notif_id = notif_list.json()["results"][0]["id"]

        mark_resp = self.client.post(reverse("notification-read", args=[notif_id]))
        assert mark_resp.status_code == status.HTTP_200_OK
        assert mark_resp.json()["is_read"] is True
