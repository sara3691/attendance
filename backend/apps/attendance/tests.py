from datetime import date, time

import pytest
from django.urls import reverse
from rest_framework import status
from rest_framework.test import APIClient

from apps.academics.models import AcademicYear, ClassSection, Course, Semester
from apps.accounts.models import RoleChoices
from apps.accounts.services import create_user_with_role
from apps.attendance.models import (
    AttendanceCorrectionLog,
    AttendanceSession,
    AttendanceSessionStatus,
    AttendanceStatus,
)
from apps.departments.models import Department
from apps.holidays.models import Holiday, HolidayType, LeaveStatus
from apps.staff.services import create_staff_member
from apps.students.services import create_student_with_enrollment
from apps.subjects.models import StaffSubjectAssignment, Subject
from apps.timetable.models import TimetableSession
from apps.timetable.services import (
    clone_version_to_draft,
    create_timetable_version,
    publish_timetable_version,
)
from apps.university.models import University


@pytest.mark.django_db
class TestPhase4AttendanceLeavesSubstitutionsHolidays:
    def setup_method(self):
        self.client = APIClient()
        self.univ = University.objects.create(name="Global Tech University", code="GTU")
        self.dept = Department.objects.create(university=self.univ, name="Computer Science", code="CSE")
        self.ay = AcademicYear.objects.create(
            university=self.univ, name="2026-2027", start_date=date(2026, 7, 1), end_date=date(2027, 5, 31)
        )
        self.sem = Semester.objects.create(
            academic_year=self.ay, name="Sem 1", number=1, start_date=date(2026, 7, 1), end_date=date(2026, 12, 1)
        )
        self.course = Course.objects.create(department=self.dept, name="B.Tech CSE", code="BTCSE")
        self.class_a = ClassSection.objects.create(course=self.course, semester=self.sem, name="A")

        self.admin = create_user_with_role(
            email="admin@gtu.edu",
            username="uadmin",
            full_name="Univ Admin",
            password="StrongPassword!123",
            role=RoleChoices.UNIVERSITY_ADMIN,
            university_id=self.univ.id,
        )
        self.staff1 = create_staff_member(
            email="prof1@gtu.edu",
            username="prof1",
            full_name="Prof One",
            password="StrongPassword!123",
            department=self.dept,
            employee_code="EMP01",
        )
        self.staff2 = create_staff_member(
            email="prof2@gtu.edu",
            username="prof2",
            full_name="Prof Two",
            password="StrongPassword!123",
            department=self.dept,
            employee_code="EMP02",
        )
        self.sub1 = Subject.objects.create(
            department=self.dept, course=self.course, academic_year=self.ay, semester=self.sem,
            code="CS101", name="Algorithms"
        )
        StaffSubjectAssignment.objects.create(staff=self.staff1, class_section=self.class_a, subject=self.sub1)

        _, self.enr1 = create_student_with_enrollment(
            department=self.dept, registration_number="S001", full_name="Student One", class_section=self.class_a
        )
        _, self.enr2 = create_student_with_enrollment(
            department=self.dept, registration_number="S002", full_name="Student Two", class_section=self.class_a
        )

        self.tt_v1 = create_timetable_version(class_section=self.class_a)
        self.tt_session = TimetableSession.objects.create(
            timetable_version=self.tt_v1,
            day_of_week=0,
            period_number=1,
            start_time=time(9, 0),
            end_time=time(10, 0),
            subject=self.sub1,
            staff=self.staff1,
            room_code="R101",
        )
        publish_timetable_version(version=self.tt_v1, actor=self.admin)

    def test_authorized_attendance_duplicate_block_correction_audit_and_timetable_snapshot(self):
        # Unauthorized staff2 cannot open attendance
        self.client.force_authenticate(user=self.staff2.user)
        unauth_open = self.client.post(
            reverse("attendance-session-open-session"),
            {"timetable_session": str(self.tt_session.id), "academic_date": "2026-11-30"},
            format="json",
        )
        assert unauth_open.status_code == status.HTTP_403_FORBIDDEN

        # Authorized staff1 opens and submits attendance
        self.client.force_authenticate(user=self.staff1.user)
        open_resp = self.client.post(
            reverse("attendance-session-open-session"),
            {"timetable_session": str(self.tt_session.id), "academic_date": "2026-11-30"},
            format="json",
        )
        assert open_resp.status_code == status.HTTP_200_OK
        session_id = open_resp.json()["id"]
        assert len(open_resp.json()["records"]) == 2

        sub_resp = self.client.post(
            reverse("attendance-session-submit", args=[session_id]),
            {
                "lock_immediately": True,
                "records": [
                    {"student_enrollment": str(self.enr1.id), "status": AttendanceStatus.PRESENT},
                    {"student_enrollment": str(self.enr2.id), "status": AttendanceStatus.ABSENT},
                ],
            },
            format="json",
        )
        assert sub_resp.status_code == status.HTTP_200_OK
        assert sub_resp.json()["status"] == AttendanceSessionStatus.LOCKED

        # Duplicate submission rejected
        dup_sub = self.client.post(
            reverse("attendance-session-submit", args=[session_id]),
            {
                "records": [{"student_enrollment": str(self.enr1.id), "status": AttendanceStatus.ABSENT}]
            },
            format="json",
        )
        assert dup_sub.status_code == status.HTTP_400_BAD_REQUEST

        # Staff1 cannot correct locked attendance
        staff_corr = self.client.post(
            reverse("attendance-session-correct", args=[session_id]),
            {
                "reason": "Student was on OD",
                "corrections": [{"student_enrollment": str(self.enr2.id), "status": AttendanceStatus.OD}],
            },
            format="json",
        )
        assert staff_corr.status_code == status.HTTP_403_FORBIDDEN

        # Admin correction succeeds with mandatory reason and logs AttendanceCorrectionLog
        self.client.force_authenticate(user=self.admin)
        admin_corr = self.client.post(
            reverse("attendance-session-correct", args=[session_id]),
            {
                "reason": "Approved OD certificate verified",
                "corrections": [{"student_enrollment": str(self.enr2.id), "status": AttendanceStatus.OD}],
            },
            format="json",
        )
        assert admin_corr.status_code == status.HTTP_200_OK
        assert AttendanceCorrectionLog.objects.count() == 1
        assert AttendanceCorrectionLog.objects.first().previous_status == AttendanceStatus.ABSENT
        assert AttendanceCorrectionLog.objects.first().new_status == AttendanceStatus.OD

        # Timetable edit (clone & publish v2) preserves historical AttendanceSession snapshot on v1
        v2 = clone_version_to_draft(source_version=self.tt_v1)
        publish_timetable_version(version=v2, actor=self.admin)
        hist = AttendanceSession.objects.get(id=session_id)
        assert hist.timetable_version_id == self.tt_v1.id
        assert hist.subject_id == self.sub1.id

    def test_substitute_workflow_single_session_scope_and_expiry(self):
        # Staff1 requests staff2 as substitute for 2026-12-01
        self.client.force_authenticate(user=self.staff1.user)
        req_resp = self.client.post(
            reverse("substitute-request-list"),
            {
                "proposed_substitute": str(self.staff2.id),
                "timetable_session": str(self.tt_session.id),
                "academic_date": "2026-12-01",
                "reason": "Attending conference",
            },
            format="json",
        )
        assert req_resp.status_code == status.HTTP_201_CREATED
        sub_req_id = req_resp.json()["id"]

        # Before approval, staff2 is still blocked
        self.client.force_authenticate(user=self.staff2.user)
        blocked = self.client.post(
            reverse("attendance-session-open-session"),
            {"timetable_session": str(self.tt_session.id), "academic_date": "2026-12-01"},
            format="json",
        )
        assert blocked.status_code == status.HTTP_403_FORBIDDEN

        # Admin approves substitute
        self.client.force_authenticate(user=self.admin)
        app_resp = self.client.post(
            reverse("substitute-request-review", args=[sub_req_id]),
            {"decision": "APPROVED"},
            format="json",
        )
        assert app_resp.status_code == status.HTTP_200_OK

        # Staff2 can mark ONLY 2026-12-01, NOT 2026-12-02
        self.client.force_authenticate(user=self.staff2.user)
        wrong_date = self.client.post(
            reverse("attendance-session-open-session"),
            {"timetable_session": str(self.tt_session.id), "academic_date": "2026-12-02"},
            format="json",
        )
        assert wrong_date.status_code == status.HTTP_403_FORBIDDEN

        ok_open = self.client.post(
            reverse("attendance-session-open-session"),
            {"timetable_session": str(self.tt_session.id), "academic_date": "2026-12-01"},
            format="json",
        )
        assert ok_open.status_code == status.HTTP_200_OK
        session_id = ok_open.json()["id"]

        ok_sub = self.client.post(
            reverse("attendance-session-submit", args=[session_id]),
            {
                "records": [
                    {"student_enrollment": str(self.enr1.id), "status": AttendanceStatus.PRESENT},
                    {"student_enrollment": str(self.enr2.id), "status": AttendanceStatus.PRESENT},
                ]
            },
            format="json",
        )
        assert ok_sub.status_code == status.HTTP_200_OK
        assert ok_sub.json()["marked_by_staff"] == str(self.staff2.id)

    def test_holiday_blocks_new_session_and_preserves_existing_records_and_leave_review(self):
        # Submit attendance on 2026-11-28 first
        self.client.force_authenticate(user=self.staff1.user)
        sess_id = self.client.post(
            reverse("attendance-session-open-session"),
            {"timetable_session": str(self.tt_session.id), "academic_date": "2026-11-28"},
            format="json",
        ).json()["id"]
        self.client.post(
            reverse("attendance-session-submit", args=[sess_id]),
            {"records": [{"student_enrollment": str(self.enr1.id), "status": AttendanceStatus.PRESENT}]},
            format="json",
        )

        # Admin declares holiday on 2026-12-03 and also retroactively on 2026-11-28
        Holiday.objects.create(
            university=self.univ, date=date(2026, 12, 3), holiday_type=HolidayType.FULL_DAY, title="Annual Day"
        )
        Holiday.objects.create(
            university=self.univ, date=date(2026, 11, 28), holiday_type=HolidayType.FULL_DAY, title="Retro Holiday"
        )

        # Historical attendance on 2026-11-28 is preserved!
        assert AttendanceSession.objects.filter(id=sess_id).exists()

        # New session on 2026-12-03 is blocked by holiday
        blocked = self.client.post(
            reverse("attendance-session-open-session"),
            {"timetable_session": str(self.tt_session.id), "academic_date": "2026-12-03"},
            format="json",
        )
        assert blocked.status_code == status.HTTP_400_BAD_REQUEST

        # Cancel session test
        self.client.force_authenticate(user=self.admin)
        cancel_resp = self.client.post(
            reverse("attendance-session-cancel", args=[sess_id]),
            {"cancellation_reason": "Retroactive holiday declared"},
            format="json",
        )
        assert cancel_resp.status_code == status.HTTP_200_OK
        assert cancel_resp.json()["status"] == AttendanceSessionStatus.CANCELLED

        # Leave workflow
        self.client.force_authenticate(user=self.staff1.user)
        leave_resp = self.client.post(
            reverse("leave-request-list"),
            {
                "start_date": "2026-12-10",
                "end_date": "2026-12-11",
                "leave_type": "CASUAL",
                "reason": "Personal family event",
            },
            format="json",
        )
        assert leave_resp.status_code == status.HTTP_201_CREATED
        leave_id = leave_resp.json()["id"]

        self.client.force_authenticate(user=self.admin)
        rev = self.client.post(
            reverse("leave-request-review", args=[leave_id]),
            {"decision": LeaveStatus.APPROVED, "review_remarks": "Approved"},
            format="json",
        )
        assert rev.status_code == status.HTTP_200_OK
        assert rev.json()["status"] == LeaveStatus.APPROVED
