import pytest
from django.urls import reverse
from rest_framework import status
from rest_framework.test import APIClient

from apps.accounts.models import RoleChoices, User
from apps.accounts.services import create_user_with_role
from common.timezone import get_university_now, get_university_today


@pytest.mark.django_db
class TestPhase1AuthAndPermissions:
    def setup_method(self):
        self.client = APIClient()
        self.admin_user = create_user_with_role(
            email="admin@university.edu",
            username="univadmin",
            full_name="University Admin",
            password="StrongPassword!123",
            role=RoleChoices.UNIVERSITY_ADMIN,
        )
        self.staff_user = create_user_with_role(
            email="staff@university.edu",
            username="profsharma",
            full_name="Prof. Sharma",
            password="StrongPassword!123",
            role=RoleChoices.TEACHING_STAFF,
        )

    def test_password_hashed_with_argon2id(self):
        assert self.admin_user.password.startswith("argon2$argon2id$")

    def test_health_endpoints(self):
        live = self.client.get(reverse("health-live"))
        ready = self.client.get(reverse("health-ready"))
        assert live.status_code == status.HTTP_200_OK
        assert ready.status_code == status.HTTP_200_OK
        assert ready.json()["database"] == "connected"

    def test_unauthenticated_access_denied_by_default(self):
        resp = self.client.get(reverse("auth-me"))
        assert resp.status_code == status.HTTP_403_FORBIDDEN or resp.status_code == status.HTTP_401_UNAUTHORIZED
        assert "error" in resp.json()
        assert "request_id" in resp.json()["error"]

    def test_valid_session_login_and_me_and_logout(self):
        resp = self.client.post(
            reverse("auth-login"),
            {"identifier": "profsharma", "password": "StrongPassword!123"},
            format="json",
        )
        assert resp.status_code == status.HTTP_200_OK
        assert resp.json()["username"] == "profsharma"
        assert RoleChoices.TEACHING_STAFF in resp.json()["roles"]

        me = self.client.get(reverse("auth-me"))
        assert me.status_code == status.HTTP_200_OK
        assert me.json()["email"] == "staff@university.edu"

        out = self.client.post(reverse("auth-logout"))
        assert out.status_code == status.HTTP_200_OK

        me_after = self.client.get(reverse("auth-me"))
        assert me_after.status_code in (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN)

    def test_invalid_login_and_account_lockout(self):
        for _ in range(5):
            resp = self.client.post(
                reverse("auth-login"),
                {"identifier": "profsharma", "password": "WrongPassword!"},
                format="json",
            )
            assert resp.status_code in (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN)

        self.staff_user.refresh_from_db()
        assert self.staff_user.failed_login_attempts == 5
        assert self.staff_user.locked_until is not None

        # Even valid password is rejected while locked
        locked_resp = self.client.post(
            reverse("auth-login"),
            {"identifier": "profsharma", "password": "StrongPassword!123"},
            format="json",
        )
        assert locked_resp.status_code in (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN)

    def test_staff_denied_admin_user_management(self):
        self.client.force_authenticate(user=self.staff_user)
        resp = self.client.get(reverse("user-list-create"))
        assert resp.status_code == status.HTTP_403_FORBIDDEN
        assert resp.json()["error"]["code"] == "PERMISSION_DENIED"

    def test_university_admin_can_list_and_create_users(self):
        self.client.force_authenticate(user=self.admin_user)
        resp = self.client.post(
            reverse("user-list-create"),
            {
                "email": "newstaff@university.edu",
                "username": "newstaff",
                "full_name": "New Staff",
                "password": "AnotherStrongPassword!1",
                "role": RoleChoices.TEACHING_STAFF,
            },
            format="json",
        )
        assert resp.status_code == status.HTTP_201_CREATED
        assert User.objects.filter(username="newstaff").exists()

    def test_csrf_enforced_for_session_post_requests(self):
        csrf_client = APIClient(enforce_csrf_checks=True)
        # Without CSRF token, authenticated POST to logout must fail with 403
        csrf_client.force_login(self.staff_user)
        resp = csrf_client.post(reverse("auth-logout"))
        assert resp.status_code == status.HTTP_403_FORBIDDEN

        # Fetch CSRF token and retry
        csrf_resp = csrf_client.get(reverse("auth-csrf"))
        assert csrf_resp.status_code == status.HTTP_200_OK
        csrftoken = csrf_resp.cookies["csrftoken"].value
        resp_ok = csrf_client.post(
            reverse("auth-logout"),
            HTTP_X_CSRFTOKEN=csrftoken,
        )
        assert resp_ok.status_code == status.HTTP_200_OK

    def test_jwt_token_obtain_and_refresh(self):
        resp = self.client.post(
            reverse("token-obtain-pair"),
            {"username": "profsharma", "password": "StrongPassword!123"},
            format="json",
        )
        assert resp.status_code == status.HTTP_200_OK
        assert "access" in resp.json()
        assert "refresh" in resp.json()

        refresh_resp = self.client.post(
            reverse("token-refresh"),
            {"refresh": resp.json()["refresh"]},
            format="json",
        )
        assert refresh_resp.status_code == status.HTTP_200_OK
        assert "access" in refresh_resp.json()

    def test_university_timezone_is_asia_kolkata(self):
        now = get_university_now()
        assert str(now.tzinfo) == "Asia/Kolkata"
        assert get_university_today() == now.date()
