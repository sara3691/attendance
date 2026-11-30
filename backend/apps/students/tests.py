from datetime import date

import pytest
from django.urls import reverse
from rest_framework import status
from rest_framework.test import APIClient

from apps.academics.models import AcademicYear, ClassSection, Course, Semester
from apps.accounts.models import RoleChoices
from apps.accounts.services import create_user_with_role
from apps.departments.models import Department
from apps.students.models import EnrollmentStatus, Student, StudentEnrollment
from apps.university.models import University


@pytest.mark.django_db
class TestPhase2AcademicsAndStudents:
    def setup_method(self):
        self.client = APIClient()
        self.univ1 = University.objects.create(name="Global Tech University", code="GTU")
        self.univ2 = University.objects.create(name="Metro State University", code="MSU")

        self.dept_cs = Department.objects.create(university=self.univ1, name="Computer Science", code="CSE")
        self.dept_ec = Department.objects.create(university=self.univ1, name="Electronics", code="ECE")
        self.dept_u2 = Department.objects.create(university=self.univ2, name="Computer Science", code="CSE")

        self.ay = AcademicYear.objects.create(
            university=self.univ1,
            name="2026-2027",
            start_date=date(2026, 7, 1),
            end_date=date(2027, 5, 31),
            is_current=True,
        )
        self.sem1 = Semester.objects.create(
            academic_year=self.ay,
            name="Semester 1",
            number=1,
            start_date=date(2026, 7, 1),
            end_date=date(2026, 11, 30),
        )
        self.sem2 = Semester.objects.create(
            academic_year=self.ay,
            name="Semester 2",
            number=2,
            start_date=date(2027, 1, 1),
            end_date=date(2027, 5, 31),
        )

        self.course_cs = Course.objects.create(department=self.dept_cs, name="B.Tech CSE", code="BTCSE")
        self.course_ec = Course.objects.create(department=self.dept_ec, name="B.Tech ECE", code="BTECE")
        self.class_cs_s1 = ClassSection.objects.create(course=self.course_cs, semester=self.sem1, name="A")
        self.class_cs_s2 = ClassSection.objects.create(course=self.course_cs, semester=self.sem2, name="A")
        self.class_ec_s1 = ClassSection.objects.create(course=self.course_ec, semester=self.sem1, name="A")

        self.univ_admin = create_user_with_role(
            email="uadmin@gtu.edu",
            username="uadmin",
            full_name="Univ Admin",
            password="StrongPassword!123",
            role=RoleChoices.UNIVERSITY_ADMIN,
            university_id=self.univ1.id,
        )
        self.cs_dept_admin = create_user_with_role(
            email="csadmin@gtu.edu",
            username="csadmin",
            full_name="CS Dept Admin",
            password="StrongPassword!123",
            role=RoleChoices.DEPARTMENT_ADMIN,
            university_id=self.univ1.id,
            department_id=self.dept_cs.id,
        )
        self.staff_user = create_user_with_role(
            email="staff@gtu.edu",
            username="staff1",
            full_name="Staff One",
            password="StrongPassword!123",
            role=RoleChoices.TEACHING_STAFF,
            university_id=self.univ1.id,
            department_id=self.dept_cs.id,
        )

    def test_manual_student_creation_and_duplicate_regno_constraint(self):
        self.client.force_authenticate(user=self.cs_dept_admin)
        payload = {
            "department": str(self.dept_cs.id),
            "registration_number": "GTU2026001",
            "full_name": "Aarav Patel",
            "class_section": str(self.class_cs_s1.id),
            "roll_number": "01",
        }
        resp = self.client.post(reverse("student-list"), payload, format="json")
        assert resp.status_code == status.HTTP_201_CREATED
        assert Student.objects.count() == 1
        assert StudentEnrollment.objects.count() == 1

        # Duplicate registration number in same university must fail
        dup = self.client.post(reverse("student-list"), payload, format="json")
        assert dup.status_code == status.HTTP_400_BAD_REQUEST

        # Same registration number in another university is allowed
        ay2 = AcademicYear.objects.create(
            university=self.univ2, name="2026-2027", start_date=date(2026, 7, 1), end_date=date(2027, 5, 31)
        )
        sem2_u2 = Semester.objects.create(
            academic_year=ay2, name="Sem 1", number=1, start_date=date(2026, 7, 1), end_date=date(2026, 12, 1)
        )
        course_u2 = Course.objects.create(department=self.dept_u2, name="B.Tech CSE", code="BTCSE")
        class_u2 = ClassSection.objects.create(course=course_u2, semester=sem2_u2, name="A")

        super_admin = create_user_with_role(
            email="super@erp.edu",
            username="super",
            full_name="Super Admin",
            password="StrongPassword!123",
            role=RoleChoices.SUPER_ADMIN,
        )
        self.client.force_authenticate(user=super_admin)
        resp_u2 = self.client.post(
            reverse("student-list"),
            {
                "department": str(self.dept_u2.id),
                "registration_number": "GTU2026001",
                "full_name": "Different Student",
                "class_section": str(class_u2.id),
            },
            format="json",
        )
        assert resp_u2.status_code == status.HTTP_201_CREATED
        assert Student.objects.count() == 2

    def test_cross_department_access_blocked_for_department_admin(self):
        self.client.force_authenticate(user=self.cs_dept_admin)
        # CS Dept Admin cannot create a student in ECE department
        resp = self.client.post(
            reverse("student-list"),
            {
                "department": str(self.dept_ec.id),
                "registration_number": "EC2026001",
                "full_name": "ECE Student",
                "class_section": str(self.class_ec_s1.id),
            },
            format="json",
        )
        assert resp.status_code == status.HTTP_403_FORBIDDEN

    def test_teaching_staff_denied_student_creation(self):
        self.client.force_authenticate(user=self.staff_user)
        resp = self.client.post(
            reverse("student-list"),
            {
                "department": str(self.dept_cs.id),
                "registration_number": "GTU2026002",
                "full_name": "Blocked",
                "class_section": str(self.class_cs_s1.id),
            },
            format="json",
        )
        assert resp.status_code == status.HTTP_403_FORBIDDEN

    def test_student_promotion_reuses_master_record_and_preserves_history(self):
        self.client.force_authenticate(user=self.univ_admin)
        create_resp = self.client.post(
            reverse("student-list"),
            {
                "department": str(self.dept_cs.id),
                "registration_number": "GTU2026010",
                "full_name": "Diya Nair",
                "class_section": str(self.class_cs_s1.id),
                "roll_number": "10",
            },
            format="json",
        )
        assert create_resp.status_code == status.HTTP_201_CREATED
        student_id = create_resp.json()["id"]
        src_enrollment_id = create_resp.json()["enrollments"][0]["id"]

        promote_resp = self.client.post(
            reverse("student-promote"),
            {
                "source_enrollment_ids": [src_enrollment_id],
                "target_class_section": str(self.class_cs_s2.id),
            },
            format="json",
        )
        assert promote_resp.status_code == status.HTTP_201_CREATED
        assert promote_resp.json()["promoted_count"] == 1

        # Master student count stays 1; enrollments count becomes 2
        assert Student.objects.filter(id=student_id).count() == 1
        enrollments = StudentEnrollment.objects.filter(student_id=student_id).order_by("semester__number")
        assert enrollments.count() == 2
        assert enrollments[0].status == EnrollmentStatus.PROMOTED
        assert enrollments[1].status == EnrollmentStatus.ACTIVE
        assert enrollments[1].class_section_id == self.class_cs_s2.id

    def test_semester_date_must_fall_within_academic_year(self):
        self.client.force_authenticate(user=self.univ_admin)
        resp = self.client.post(
            reverse("semester-list"),
            {
                "academic_year": str(self.ay.id),
                "name": "Invalid Sem",
                "number": 3,
                "start_date": "2028-01-01",
                "end_date": "2028-05-01",
            },
            format="json",
        )
        assert resp.status_code == status.HTTP_400_BAD_REQUEST
