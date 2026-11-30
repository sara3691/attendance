from datetime import timedelta

from django.contrib.auth import authenticate, login, logout, update_session_auth_hash
from django.contrib.auth.password_validation import validate_password
from django.db import transaction
from django.db.models import Q
from django.utils import timezone
from rest_framework.exceptions import AuthenticationFailed, ValidationError

from apps.accounts.models import RoleAssignment, RoleChoices, User
from apps.audit.models import AuditAction
from apps.audit.services import record_audit_log

MAX_FAILED_LOGIN_ATTEMPTS = 5
LOCKOUT_DURATION_MINUTES = 15


def authenticate_and_login(*, request, identifier: str, password: str) -> User:
    """Authenticate by username or email with account lockout protection."""
    candidate = User.objects.filter(
        Q(username__iexact=identifier.strip()) | Q(email__iexact=identifier.strip())
    ).first()

    if candidate and candidate.locked_until and candidate.locked_until > timezone.now():
        raise AuthenticationFailed("Account is temporarily locked due to repeated failed login attempts.")

    user = None
    if candidate:
        user = authenticate(request=request, username=candidate.username, password=password)

    if user is None:
        if candidate:
            candidate.failed_login_attempts += 1
            update_fields = ["failed_login_attempts", "updated_at"]
            if candidate.failed_login_attempts >= MAX_FAILED_LOGIN_ATTEMPTS:
                candidate.locked_until = timezone.now() + timedelta(minutes=LOCKOUT_DURATION_MINUTES)
                update_fields.append("locked_until")
            candidate.save(update_fields=update_fields)
        raise AuthenticationFailed("Invalid credentials.")

    if not user.is_active:
        raise AuthenticationFailed("User account is inactive.")

    if candidate.failed_login_attempts > 0 or candidate.locked_until is not None:
        candidate.failed_login_attempts = 0
        candidate.locked_until = None
        candidate.save(update_fields=["failed_login_attempts", "locked_until", "updated_at"])

    login(request, user)
    record_audit_log(
        actor=user,
        action=AuditAction.LOGIN,
        entity_type="User",
        entity_id=user.id,
        after_state={"username": user.username},
        request=request,
    )
    return User.objects.prefetch_related("role_assignments").get(pk=user.pk)


def logout_session(*, request) -> None:
    if request.user and request.user.is_authenticated:
        record_audit_log(
            actor=request.user,
            action=AuditAction.LOGOUT,
            entity_type="User",
            entity_id=request.user.id,
            request=request,
        )
    logout(request)


def change_user_password(*, user: User, current_password: str, new_password: str, request=None) -> None:
    if not user.check_password(current_password):
        raise ValidationError({"current_password": ["Current password is incorrect."]})
    validate_password(new_password, user=user)
    user.set_password(new_password)
    user.save(update_fields=["password", "updated_at"])
    if request is not None:
        update_session_auth_hash(request, user)


@transaction.atomic
def admin_reset_user_password(
    *,
    target_user: User,
    new_password: str,
    actor: User,
    reason: str = "",
    request=None,
) -> None:
    validate_password(new_password, user=target_user)
    target_user.set_password(new_password)
    target_user.failed_login_attempts = 0
    target_user.locked_until = None
    target_user.save(update_fields=["password", "failed_login_attempts", "locked_until", "updated_at"])
    record_audit_log(
        actor=actor,
        action=AuditAction.UPDATE,
        entity_type="UserPasswordReset",
        entity_id=target_user.id,
        after_state={"username": target_user.username, "account_unlocked": True},
        reason=reason or "Admin password reset",
        request=request,
    )


@transaction.atomic
def create_user_with_role(
    *,
    email: str,
    username: str,
    full_name: str,
    password: str,
    role: str = RoleChoices.TEACHING_STAFF,
    university_id=None,
    department_id=None,
) -> User:
    validate_password(password)
    user = User.objects.create_user(
        email=email,
        username=username,
        full_name=full_name,
        password=password,
    )
    RoleAssignment.objects.create(
        user=user,
        role=role,
        university_id=university_id,
        department_id=department_id,
        is_active=True,
    )
    return user
