from datetime import date, time
from decimal import Decimal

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
from apps.departments.models import Department
from apps.holidays.models import Holiday, HolidayType
from apps.internal_assessment.models import FinalizedResult, TestMarkStatus
from apps.rules_engine.models import AcademicRule
from apps.rules_engine.services import (
    calculate_student_attendance_metrics,
    create_rule_version,
)
from apps.staff.services import create_staff_member
from apps.students.services import create_student_with_enrollment
from apps.subjects.models import StaffSubjectAssignment, Subject
from apps.timetable.models import TimetableSession
from apps.timetable.services import create_timetable_version, publish_timetable_version
from apps.university.models import University


@pytest.mark.django_db
class TestPhase5RulesEngineAndBestOfTwo:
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
        self.sub = Subject.objects.create(
            department=self.dept, course=self.course, academic_year=self.ay, semester=self.sem,
            code="CS101", name="Algorithms"
        )
        StaffSubjectAssignment.objects.create(staff=self.staff1, class_section=self.class_a, subject=self.sub)

        _, self.enr1 = create_student_with_enrollment(
            department=self.dept, registration_number="S001", full_name="Aarav", class_section=self.class_a
        )
        _, self.enr2 = create_student_with_enrollment(
            department=self.dept, registration_number="S002", full_name="Diya", class_section=self.class_a
        )

        self.rule = AcademicRule.objects.create(university=self.univ, name="UG 2026 Policy")
        self.rv1 = create_rule_version(
            academic_rule=self.rule,
            effective_from=date(2026, 7, 1),
            config={
                "min_required_percentage": "75.00",
                "od_counts_as_present": True,
                "exempted_treatment": "EXCLUDE_FROM_DENOMINATOR",
                "attendance_internal_max": "5.00",
                "test1_name": "Midterm 1",
                "test1_max_marks": "50.00",
                "test2_name": "Midterm 2",
                "test2_max_marks": "80.00",
                "assessment_internal_max": "5.00",
                "absent_policy": "TREAT_AS_ZERO",
                "exempted_policy": "USE_OTHER_VALID_TEST",
                "rounding_mode": "HALF_UP",
                "rounding_precision": 2,
            },
            actor=self.admin,
        )

    def _create_attendance_session(self, tt_ver, d: date, period: int, status_val: str, st1_att: str):
        sess = AttendanceSession.objects.create(
            timetable_version=tt_ver,
            class_section=self.class_a,
            subject=self.sub,
            scheduled_staff=self.staff1,
            academic_date=d,
            period_number=period,
            start_time=time(9, 0),
            end_time=time(10, 0),
            status=status_val,
        )
        StudentAttendance.objects.create(attendance_session=sess, student_enrollment=self.enr1, status=st1_att)
        StudentAttendance.objects.create(attendance_session=sess, student_enrollment=self.enr2, status=AttendanceStatus.PRESENT)

    def test_attendance_rule_engine_exclusions_pending_od_and_zero_sessions(self):
        # Zero conducted sessions handled safely without ZeroDivisionError
        zero_metrics = calculate_student_attendance_metrics(
            student_enrollment=self.enr1, class_section=self.class_a, subject=self.sub, rule_version=self.rv1
        )
        assert zero_metrics["eligible_conducted"] == 0
        assert zero_metrics["attendance_percentage"] is None
        assert zero_metrics["attendance_internal_marks"] == "0.00"

        tt_v1 = create_timetable_version(class_section=self.class_a)
        TimetableSession.objects.create(
            timetable_version=tt_v1, day_of_week=0, period_number=1,
            start_time=time(9, 0), end_time=time(10, 0), subject=self.sub, staff=self.staff1
        )
        publish_timetable_version(version=tt_v1, actor=self.admin)

        # 5 conducted sessions for enr1: 3 PRESENT + 1 OD + 1 ABSENT = 4/5 = 80% -> 4.00/5 internal
        self._create_attendance_session(tt_v1, date(2026, 8, 1), 1, AttendanceSessionStatus.LOCKED, AttendanceStatus.PRESENT)
        self._create_attendance_session(tt_v1, date(2026, 8, 2), 1, AttendanceSessionStatus.LOCKED, AttendanceStatus.PRESENT)
        self._create_attendance_session(tt_v1, date(2026, 8, 3), 1, AttendanceSessionStatus.LOCKED, AttendanceStatus.PRESENT)
        self._create_attendance_session(tt_v1, date(2026, 8, 4), 1, AttendanceSessionStatus.LOCKED, AttendanceStatus.OD)
        self._create_attendance_session(tt_v1, date(2026, 8, 5), 1, AttendanceSessionStatus.LOCKED, AttendanceStatus.ABSENT)
        # Plus 1 EXEMPTED (excluded from denominator), 1 PENDING (never treated as 0), 1 CANCELLED, 1 on Holiday
        self._create_attendance_session(tt_v1, date(2026, 8, 6), 1, AttendanceSessionStatus.LOCKED, AttendanceStatus.EXEMPTED)
        self._create_attendance_session(tt_v1, date(2026, 8, 7), 1, AttendanceSessionStatus.PENDING, AttendanceStatus.PENDING)
        self._create_attendance_session(tt_v1, date(2026, 8, 8), 1, AttendanceSessionStatus.CANCELLED, AttendanceStatus.ABSENT)
        Holiday.objects.create(university=self.univ, date=date(2026, 8, 9), holiday_type=HolidayType.FULL_DAY, title="Holiday")
        self._create_attendance_session(tt_v1, date(2026, 8, 9), 1, AttendanceSessionStatus.LOCKED, AttendanceStatus.ABSENT)

        m = calculate_student_attendance_metrics(
            student_enrollment=self.enr1, class_section=self.class_a, subject=self.sub, rule_version=self.rv1
        )
        assert m["eligible_attended"] == 4
        assert m["eligible_conducted"] == 5
        assert m["attendance_percentage"] == "80.00"
        assert m["attendance_internal_marks"] == "4.00"
        assert m["is_eligible"] is True
        assert m["counts"]["pending"] == 1
        assert m["counts"]["cancelled_excluded"] == 1
        assert m["counts"]["holiday_excluded"] == 1

    def test_best_of_two_normalization_missing_block_and_rule_version_preservation(self):
        self.client.force_authenticate(user=self.admin)
        cycle_resp = self.client.post(
            reverse("assessment-cycle-list"),
            {
                "class_section": str(self.class_a.id),
                "subject": str(self.sub.id),
                "rule_version": str(self.rv1.id),
                "name": "CIA 2026-27",
            },
            format="json",
        )
        assert cycle_resp.status_code == status.HTTP_201_CREATED
        cycle_id = cycle_resp.json()["id"]
        tests = cycle_resp.json()["tests"]
        t1_id = tests[0]["id"]
        t2_id = tests[1]["id"]

        # Unassigned staff2 cannot enter marks
        self.client.force_authenticate(user=self.staff2.user)
        blocked_marks = self.client.post(
            reverse("assessment-cycle-save-marks", args=[cycle_id]),
            {
                "entries": [
                    {"assessment_test": t1_id, "student_enrollment": str(self.enr1.id), "status": "SCORED", "obtained_marks": "36.00"}
                ]
            },
            format="json",
        )
        assert blocked_marks.status_code in (status.HTTP_403_FORBIDDEN, status.HTTP_404_NOT_FOUND)

        # Assigned staff1 enters marks: exceeds max_marks rejected
        self.client.force_authenticate(user=self.staff1.user)
        over_max = self.client.post(
            reverse("assessment-cycle-save-marks", args=[cycle_id]),
            {
                "entries": [
                    {"assessment_test": t1_id, "student_enrollment": str(self.enr1.id), "status": "SCORED", "obtained_marks": "51.00"}
                ]
            },
            format="json",
        )
        assert over_max.status_code == status.HTTP_400_BAD_REQUEST

        # Student 1: Test 1 = 36/50 (72%), Test 2 = 64/80 (80%) -> Best = 80% -> 4.00/5
        # Student 2: Test 1 = ABSENT (0%), Test 2 = 40/80 (50%) (or EXEMPTED test 1) -> Best = 50% -> 2.50/5
        # Leave Student 2 Test 2 MISSING first to verify finalization block!
        self.client.post(
            reverse("assessment-cycle-save-marks", args=[cycle_id]),
            {
                "entries": [
                    {"assessment_test": t1_id, "student_enrollment": str(self.enr1.id), "status": TestMarkStatus.SCORED, "obtained_marks": "36.00"},
                    {"assessment_test": t2_id, "student_enrollment": str(self.enr1.id), "status": TestMarkStatus.SCORED, "obtained_marks": "64.00"},
                    {"assessment_test": t1_id, "student_enrollment": str(self.enr2.id), "status": TestMarkStatus.EXEMPTED},
                ]
            },
            format="json",
        )

        # Staff1 cannot finalize (admin only)
        assert self.client.post(reverse("assessment-cycle-finalize", args=[cycle_id])).status_code == status.HTTP_403_FORBIDDEN

        # Admin finalize blocked while enr2 Test 2 is still MISSING
        self.client.force_authenticate(user=self.admin)
        blocked_fin = self.client.post(reverse("assessment-cycle-finalize", args=[cycle_id]))
        assert blocked_fin.status_code == status.HTTP_400_BAD_REQUEST

        # Enter enr2 Test 2 = 40/80 (50%) and finalize
        self.client.post(
            reverse("assessment-cycle-save-marks", args=[cycle_id]),
            {
                "entries": [
                    {"assessment_test": t2_id, "student_enrollment": str(self.enr2.id), "status": TestMarkStatus.SCORED, "obtained_marks": "40.00"},
                ]
            },
            format="json",
        )
        fin_resp = self.client.post(reverse("assessment-cycle-finalize", args=[cycle_id]))
        assert fin_resp.status_code == status.HTTP_200_OK
        rows = {r["student_enrollment"]: r for r in fin_resp.json()}
        assert rows[str(self.enr1.id)]["best_of_two_percentage"] == "80.00"
        assert rows[str(self.enr1.id)]["selected_test_number"] == 2
        assert rows[str(self.enr1.id)]["assessment_internal_marks"] == "4.00"
        assert rows[str(self.enr2.id)]["best_of_two_percentage"] == "50.00"
        assert rows[str(self.enr2.id)]["assessment_internal_marks"] == "2.50"

        # Creating a new RuleVersion v2 (internal_max=10) does NOT silently change finalized results
        rv2 = create_rule_version(
            academic_rule=self.rule,
            effective_from=date(2026, 10, 1),
            config={**self.rv1.config, "assessment_internal_max": "10.00"},
            actor=self.admin,
        )
        preserved = FinalizedResult.objects.get(cycle_id=cycle_id, student_enrollment=self.enr1)
        assert preserved.rule_version_id == self.rv1.id
        assert preserved.assessment_internal_marks == Decimal("4.00")

        # Authorized recalculation with mandatory reason updates snapshot to rv2 (80% of 10 = 8.00)
        recalc_resp = self.client.post(
            reverse("assessment-cycle-recalculate", args=[cycle_id]),
            {"rule_version": str(rv2.id), "reason": "Revised university CIA weightage"},
            format="json",
        )
        assert recalc_resp.status_code == status.HTTP_200_OK
        updated = FinalizedResult.objects.get(cycle_id=cycle_id, student_enrollment=self.enr1)
        assert updated.rule_version_id == rv2.id
        assert updated.assessment_internal_marks == Decimal("8.00")
