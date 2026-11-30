from datetime import date
from unittest.mock import patch

import pytest
from django.core.cache import cache
from django.db import IntegrityError, transaction
from django.urls import reverse
from rest_framework import status
from rest_framework.test import APIClient
from rest_framework.throttling import ScopedRateThrottle

from apps.academics.models import AcademicYear, ClassSection, Course, Semester
from apps.accounts.models import RoleChoices
from apps.accounts.services import create_user_with_role
from apps.departments.models import Department
from apps.rules_engine.models import AcademicRule
from apps.staff.services import create_staff_member
from apps.students.models import Student
from apps.students.services import create_student_with_enrollment
from apps.university.models import University


@pytest.mark.django_db
class TestPhase7SecurityAndIntegrity:
    def setup_method(self):
        cache.clear()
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
        self.staff_cs = create_staff_member(
            email="staffcs@gtu.edu",
            username="staffcs",
            full_name="Staff CS",
            password="StrongPassword!123",
            department=self.dept_cs,
            employee_code="EMP01",
        )

    def test_url_id_manipulation_cross_department_idor_blocked(self):
        ec_student, _ = create_student_with_enrollment(
            department=self.dept_ec,
            registration_number="EC999",
            full_name="ECE Student",
            class_section=self.class_ec,
        )

        # CS Department Admin attempts direct URL ID retrieval/deletion on ECE student
        self.client.force_authenticate(user=self.cs_admin)
        get_resp = self.client.get(reverse("student-detail", args=[ec_student.id]))
        assert get_resp.status_code in (status.HTTP_403_FORBIDDEN, status.HTTP_404_NOT_FOUND)

        del_resp = self.client.delete(reverse("student-detail", args=[ec_student.id]))
        assert del_resp.status_code in (status.HTTP_403_FORBIDDEN, status.HTTP_404_NOT_FOUND)

        # Teaching staff attempts direct URL ID retrieval on ECE student
        self.client.force_authenticate(user=self.staff_cs.user)
        staff_get = self.client.get(reverse("student-detail", args=[ec_student.id]))
        assert staff_get.status_code in (status.HTTP_403_FORBIDDEN, status.HTTP_404_NOT_FOUND)

    def test_database_unique_constraint_enforced_at_orm_level(self):
        Student.objects.create(
            university=self.univ,
            department=self.dept_cs,
            registration_number="UQ001",
            full_name="Student One",
        )
        with pytest.raises(IntegrityError):
            with transaction.atomic():
                Student.objects.create(
                    university=self.univ,
                    department=self.dept_cs,
                    registration_number="UQ001",
                    full_name="Duplicate Student",
                )

    def test_login_rate_limiting_enforced(self):
        cache.clear()
        with patch.dict(ScopedRateThrottle.THROTTLE_RATES, {"login": "3/minute"}):
            for _ in range(3):
                self.client.post(
                    reverse("auth-login"),
                    {"identifier": "nonexistent", "password": "wrong"},
                    format="json",
                )
            throttled = self.client.post(
                reverse("auth-login"),
                {"identifier": "nonexistent", "password": "wrong"},
                format="json",
            )
        assert throttled.status_code == status.HTTP_429_TOO_MANY_REQUESTS
        assert throttled.json()["error"]["code"] == "RATE_LIMIT_EXCEEDED"

    def test_xss_input_stored_verbatim_and_returned_safely_in_json(self):
        self.client.force_authenticate(user=self.cs_admin)
        xss_name = '<script>alert("xss")</script>'
        resp = self.client.post(
            reverse("student-list"),
            {
                "department": str(self.dept_cs.id),
                "registration_number": "XSS001",
                "full_name": xss_name,
                "class_section": str(self.class_cs.id),
            },
            format="json",
        )
        assert resp.status_code == status.HTTP_201_CREATED
        assert resp.headers["Content-Type"].startswith("application/json")
        assert resp.json()["full_name"] == xss_name

    def test_openapi_schema_endpoint_available_when_authenticated(self):
        self.client.force_authenticate(user=self.cs_admin)
        resp = self.client.get(reverse("schema"))
        assert resp.status_code == status.HTTP_200_OK

    def test_staff_colleagues_endpoint_returns_same_university_staff(self):
        staff1 = create_staff_member(
            email="staff1@gtu.edu",
            username="staff1",
            full_name="Staff One",
            password="StrongPassword!123",
            department=self.dept_cs,
            employee_code="EMP001",
        )
        create_staff_member(
            email="staff2@gtu.edu",
            username="staff2",
            full_name="Staff Two",
            password="StrongPassword!123",
            department=self.dept_ec,
            employee_code="EMP002",
        )
        other_univ = University.objects.create(name="Other Univ", code="OTH")
        other_dept = Department.objects.create(university=other_univ, name="Other Dept", code="OD")
        create_staff_member(
            email="other@oth.edu",
            username="otherstaff",
            full_name="Other Staff",
            password="StrongPassword!123",
            department=other_dept,
            employee_code="EMP999",
        )
        self.client.force_authenticate(user=staff1.user)
        resp = self.client.get(reverse("staff-colleagues"))
        assert resp.status_code == status.HTTP_200_OK
        codes = {item["employee_code"] for item in resp.json()}
        assert {"EMP001", "EMP002"}.issubset(codes)
        assert "EMP999" not in codes

    def test_scoped_university_admin_cannot_create_rule_or_user_for_other_university(self):
        other_univ = University.objects.create(name="Other Univ 2", code="OTH2")
        u_admin = create_user_with_role(
            email="uadmin@gtu.edu",
            username="uadmin",
            full_name="Univ Admin",
            password="StrongPassword!123",
            role=RoleChoices.UNIVERSITY_ADMIN,
            university_id=self.univ.id,
        )
        self.client.force_authenticate(user=u_admin)
        rule_resp = self.client.post(
            reverse("academic-rule-list"),
            {"university": str(other_univ.id), "name": "Cross Univ Rule", "rule_type": "COMBINED"},
            format="json",
        )
        assert rule_resp.status_code == status.HTTP_403_FORBIDDEN

        user_resp = self.client.post(
            reverse("user-list-create"),
            {
                "email": "baduser@oth2.edu",
                "username": "baduser",
                "full_name": "Bad User",
                "password": "StrongPassword!123",
                "role": RoleChoices.DEPARTMENT_ADMIN,
                "university_id": str(other_univ.id),
            },
            format="json",
        )
        assert user_resp.status_code == status.HTTP_403_FORBIDDEN

    def test_rule_version_create_rejects_negative_config_values(self):
        u_admin = create_user_with_role(
            email="uadmin2@gtu.edu",
            username="uadmin2",
            full_name="Univ Admin 2",
            password="StrongPassword!123",
            role=RoleChoices.UNIVERSITY_ADMIN,
            university_id=self.univ.id,
        )
        rule = AcademicRule.objects.create(university=self.univ, name="Test Rule", rule_type="COMBINED")
        self.client.force_authenticate(user=u_admin)
        resp = self.client.post(
            reverse("academic-rule-create-version", kwargs={"pk": rule.id}),
            {
                "effective_from": "2026-07-01",
                "config": {"min_required_percentage": -10},
            },
            format="json",
        )
        assert resp.status_code == status.HTTP_400_BAD_REQUEST

    def test_session_preserved_on_password_change_and_cookies_cleared_on_logout(self):
        from django.test import Client

        web = Client(enforce_csrf_checks=True)
        csrf_resp = web.get(reverse("auth-csrf"))
        csrf_token = csrf_resp.cookies["csrftoken"].value

        login_resp = web.post(
            reverse("auth-login"),
            data={"identifier": "csadmin", "password": "StrongPassword!123"},
            content_type="application/json",
            HTTP_X_CSRFTOKEN=csrf_token,
        )
        assert login_resp.status_code == status.HTTP_200_OK
        csrf_token = web.cookies["csrftoken"].value

        pw_resp = web.post(
            reverse("auth-change-password"),
            data={
                "current_password": "StrongPassword!123",
                "new_password": "EvenStrongerPass!456",
            },
            content_type="application/json",
            HTTP_X_CSRFTOKEN=csrf_token,
        )
        assert pw_resp.status_code == status.HTTP_200_OK

        # Session must remain valid after password change
        me_resp = web.get(reverse("auth-me"))
        assert me_resp.status_code == status.HTTP_200_OK

        logout_resp = web.post(
            reverse("auth-logout"),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=web.cookies["csrftoken"].value,
        )
        assert logout_resp.status_code == status.HTTP_200_OK
        assert logout_resp.cookies["sessionid"].value == ""
        assert web.get(reverse("auth-me")).status_code == status.HTTP_403_FORBIDDEN

    def test_staff_password_reset_unlocks_account_and_enforces_scope(self):
        from datetime import timedelta

        from django.utils import timezone

        staff_cs = create_staff_member(
            email="resetstaff@gtu.edu",
            username="resetstaff",
            full_name="Reset Staff",
            password="InitialPassword!123",
            department=self.dept_cs,
            employee_code="EMP_RST_1",
        )
        staff_ec = create_staff_member(
            email="ecstaff@gtu.edu",
            username="ecstaff",
            full_name="EC Staff",
            password="InitialPassword!123",
            department=self.dept_ec,
            employee_code="EMP_RST_2",
        )
        # Simulate locked account
        staff_cs.user.failed_login_attempts = 5
        staff_cs.user.locked_until = timezone.now() + timedelta(minutes=15)
        staff_cs.user.save(update_fields=["failed_login_attempts", "locked_until"])

        # Teaching staff cannot reset passwords
        self.client.force_authenticate(user=staff_cs.user)
        denied_resp = self.client.post(
            reverse("staff-reset-password", kwargs={"pk": staff_cs.id}),
            {"new_password": "NewStrongPassword!999"},
            format="json",
        )
        assert denied_resp.status_code == status.HTTP_403_FORBIDDEN

        # CS Department Admin cannot reset EC staff password (404 because scoped queryset)
        self.client.force_authenticate(user=self.cs_admin)
        cross_dept_resp = self.client.post(
            reverse("staff-reset-password", kwargs={"pk": staff_ec.id}),
            {"new_password": "NewStrongPassword!999"},
            format="json",
        )
        assert cross_dept_resp.status_code in (status.HTTP_403_FORBIDDEN, status.HTTP_404_NOT_FOUND)

        # CS Department Admin resets CS Teaching Staff password and unlocks account
        ok_resp = self.client.post(
            reverse("staff-reset-password", kwargs={"pk": staff_cs.id}),
            {"new_password": "NewStrongPassword!999", "reason": "Staff forgot password"},
            format="json",
        )
        assert ok_resp.status_code == status.HTTP_200_OK
        staff_cs.user.refresh_from_db()
        assert staff_cs.user.failed_login_attempts == 0
        assert staff_cs.user.locked_until is None
        assert staff_cs.user.check_password("NewStrongPassword!999")

    def test_scoped_university_admin_audit_logs_isolated(self):
        from apps.audit.models import AuditAction
        from apps.audit.services import record_audit_log

        other_univ = University.objects.create(name="Isolated Univ", code="ISO")
        u_admin_a = create_user_with_role(
            email="ua_a@gtu.edu",
            username="ua_a",
            full_name="UA A",
            password="StrongPassword!123",
            role=RoleChoices.UNIVERSITY_ADMIN,
            university_id=self.univ.id,
        )
        u_admin_b = create_user_with_role(
            email="ua_b@iso.edu",
            username="ua_b",
            full_name="UA B",
            password="StrongPassword!123",
            role=RoleChoices.UNIVERSITY_ADMIN,
            university_id=other_univ.id,
        )
        record_audit_log(actor=u_admin_b, action=AuditAction.CREATE, entity_type="SecretUnivB", entity_id="1")

        self.client.force_authenticate(user=u_admin_a)
        resp = self.client.get(reverse("audit-log-list"))
        assert resp.status_code == status.HTTP_200_OK
        entities = {row["entity_type"] for row in resp.json()["results"]}
        assert "SecretUnivB" not in entities
