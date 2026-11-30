from datetime import date

import pytest
from django.urls import reverse
from rest_framework import status
from rest_framework.test import APIClient

from apps.academics.models import AcademicYear, ClassSection, Course, Semester
from apps.accounts.models import RoleChoices
from apps.accounts.services import create_user_with_role
from apps.departments.models import Department
from apps.staff.services import create_staff_member
from apps.subjects.models import StaffSubjectAssignment, Subject
from apps.timetable.models import SaturdayOverrideMode, TimetableStatus, TimetableVersion
from apps.university.models import University


@pytest.mark.django_db
class TestPhase3Timetable:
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
        self.class_a = ClassSection.objects.create(course=self.course, semester=self.sem, name="A", room_code="R101")
        self.class_b = ClassSection.objects.create(course=self.course, semester=self.sem, name="B", room_code="R102")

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
        self.sub2 = Subject.objects.create(
            department=self.dept, course=self.course, academic_year=self.ay, semester=self.sem,
            code="CS102", name="Databases"
        )
        StaffSubjectAssignment.objects.create(staff=self.staff1, class_section=self.class_a, subject=self.sub1)
        StaffSubjectAssignment.objects.create(staff=self.staff1, class_section=self.class_b, subject=self.sub1)
        StaffSubjectAssignment.objects.create(staff=self.staff2, class_section=self.class_b, subject=self.sub2)

    def test_timetable_lifecycle_conflicts_immutability_and_saturday_override(self):
        self.client.force_authenticate(user=self.admin)

        # Create draft version v1 for Class A
        v1_resp = self.client.post(
            reverse("timetable-version-list"),
            {"class_section": str(self.class_a.id)},
            format="json",
        )
        assert v1_resp.status_code == status.HTTP_201_CREATED
        v1_id = v1_resp.json()["id"]

        # Add Monday P1 for staff1 in R101
        s1_resp = self.client.post(
            reverse("timetable-session-list"),
            {
                "timetable_version": v1_id,
                "day_of_week": 0,
                "period_number": 1,
                "start_time": "09:00:00",
                "end_time": "10:00:00",
                "subject": str(self.sub1.id),
                "staff": str(self.staff1.id),
                "room_code": "R101",
            },
            format="json",
        )
        assert s1_resp.status_code == status.HTTP_201_CREATED
        s1_id = s1_resp.json()["id"]

        # Publish v1
        pub_resp = self.client.post(reverse("timetable-version-publish", args=[v1_id]))
        assert pub_resp.status_code == status.HTTP_200_OK
        assert pub_resp.json()["status"] == TimetableStatus.PUBLISHED

        # Published version must be immutable
        edit_pub = self.client.patch(
            reverse("timetable-session-detail", args=[s1_id]),
            {"room_code": "R999"},
            format="json",
        )
        assert edit_pub.status_code == status.HTTP_400_BAD_REQUEST

        # Create draft for Class B and verify staff1 conflict & room R101 conflict
        v_b = self.client.post(
            reverse("timetable-version-list"),
            {"class_section": str(self.class_b.id)},
            format="json",
        ).json()["id"]

        staff_conflict = self.client.post(
            reverse("timetable-session-list"),
            {
                "timetable_version": v_b,
                "day_of_week": 0,
                "period_number": 1,
                "start_time": "09:30:00",
                "end_time": "10:30:00",
                "subject": str(self.sub1.id),
                "staff": str(self.staff1.id),
                "room_code": "R102",
            },
            format="json",
        )
        assert staff_conflict.status_code == status.HTTP_400_BAD_REQUEST
        assert "Staff conflict" in str(staff_conflict.json())

        room_conflict = self.client.post(
            reverse("timetable-session-list"),
            {
                "timetable_version": v_b,
                "day_of_week": 0,
                "period_number": 1,
                "start_time": "09:00:00",
                "end_time": "10:00:00",
                "subject": str(self.sub2.id),
                "staff": str(self.staff2.id),
                "room_code": "R101",
            },
            format="json",
        )
        assert room_conflict.status_code == status.HTTP_400_BAD_REQUEST
        assert "Classroom conflict" in str(room_conflict.json())

        # Clone Class A v1 -> v2 draft and publish; v1 becomes ARCHIVED and retains its sessions
        v2_id = self.client.post(reverse("timetable-version-clone-draft", args=[v1_id])).json()["id"]
        pub_v2 = self.client.post(reverse("timetable-version-publish", args=[v2_id]))
        assert pub_v2.status_code == status.HTTP_200_OK
        assert TimetableVersion.objects.get(id=v1_id).status == TimetableStatus.ARCHIVED
        assert TimetableVersion.objects.get(id=v1_id).sessions.count() == 1

        # Saturday override: 2026-12-05 is a Saturday
        sat_bad = self.client.post(
            reverse("saturday-override-list"),
            {
                "university": str(self.univ.id),
                "academic_date": "2026-12-07",  # Monday
                "mode": SaturdayOverrideMode.FOLLOW_WEEKDAY,
                "follow_weekday": 0,
            },
            format="json",
        )
        assert sat_bad.status_code == status.HTTP_400_BAD_REQUEST

        sat_ok = self.client.post(
            reverse("saturday-override-list"),
            {
                "university": str(self.univ.id),
                "academic_date": "2026-12-05",  # Saturday
                "mode": SaturdayOverrideMode.FOLLOW_WEEKDAY,
                "follow_weekday": 0,
                "reason": "Compensatory Monday schedule",
            },
            format="json",
        )
        assert sat_ok.status_code == status.HTTP_201_CREATED

        # Staff1 personal timetable returns only staff1's published sessions
        self.client.force_authenticate(user=self.staff1.user)
        my_resp = self.client.get(reverse("timetable-my-schedule"))
        assert my_resp.status_code == status.HTTP_200_OK
        assert len(my_resp.json()["sessions"]) == 1
        assert my_resp.json()["sessions"][0]["subject_code"] == "CS101"
