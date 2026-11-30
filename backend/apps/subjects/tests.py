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
from apps.students.services import create_student_with_enrollment
from apps.subjects.models import StaffSubjectAssignment, Subject
from apps.university.models import University


@pytest.mark.django_db
class TestPhase3SubjectsAndAssignments:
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
        self.staff2 = create_staff_member(
            email="prof2@gtu.edu",
            username="prof2",
            full_name="Prof Two",
            password="StrongPassword!123",
            department=self.dept_ec,
            employee_code="EMP02",
        )

    def test_subject_and_staff_assignment_and_staff_student_scope(self):
        self.client.force_authenticate(user=self.cs_admin)
        sub_resp = self.client.post(
            reverse("subject-list"),
            {
                "department": str(self.dept_cs.id),
                "course": str(self.course_cs.id),
                "academic_year": str(self.ay.id),
                "semester": str(self.sem.id),
                "code": "CS101",
                "name": "Programming in Python",
                "subject_type": "THEORY",
                "max_internal_marks": "25.00",
            },
            format="json",
        )
        assert sub_resp.status_code == status.HTTP_201_CREATED
        subject_id = sub_resp.json()["id"]

        assign_resp = self.client.post(
            reverse("staff-assignment-list"),
            {
                "staff": str(self.staff1.id),
                "class_section": str(self.class_cs.id),
                "subject": subject_id,
                "is_primary": True,
            },
            format="json",
        )
        assert assign_resp.status_code == status.HTTP_201_CREATED
        assert StaffSubjectAssignment.objects.count() == 1

        # Create one CS student and one ECE student
        create_student_with_enrollment(
            department=self.dept_cs,
            registration_number="CS001",
            full_name="CS Student",
            class_section=self.class_cs,
        )
        create_student_with_enrollment(
            department=self.dept_ec,
            registration_number="EC001",
            full_name="EC Student",
            class_section=self.class_ec,
        )

        # Staff1 sees ONLY assigned CS students, never ECE students
        self.client.force_authenticate(user=self.staff1.user)
        students_resp = self.client.get(reverse("student-list"))
        assert students_resp.status_code == status.HTTP_200_OK
        reg_nos = [s["registration_number"] for s in students_resp.json()["results"]]
        assert reg_nos == ["CS001"]

        # Staff2 (unassigned) sees zero students and cannot create assignments
        self.client.force_authenticate(user=self.staff2.user)
        assert self.client.get(reverse("student-list")).json()["results"] == []
        blocked = self.client.post(
            reverse("staff-assignment-list"),
            {"staff": str(self.staff2.id), "class_section": str(self.class_ec.id), "subject": subject_id},
            format="json",
        )
        assert blocked.status_code == status.HTTP_403_FORBIDDEN

    def test_cross_department_subject_blocked(self):
        self.client.force_authenticate(user=self.cs_admin)
        resp = self.client.post(
            reverse("subject-list"),
            {
                "department": str(self.dept_ec.id),
                "course": str(self.course_ec.id),
                "academic_year": str(self.ay.id),
                "semester": str(self.sem.id),
                "code": "EC101",
                "name": "Circuits",
            },
            format="json",
        )
        assert resp.status_code == status.HTTP_403_FORBIDDEN
        assert Subject.objects.count() == 0
