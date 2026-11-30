from django.db import transaction

from apps.accounts.models import RoleChoices
from apps.accounts.services import create_user_with_role
from apps.audit.models import AuditAction
from apps.audit.services import record_audit_log
from apps.departments.models import Department
from apps.staff.models import StaffProfile


@transaction.atomic
def create_staff_member(
    *,
    email: str,
    username: str,
    full_name: str,
    password: str,
    department: Department,
    employee_code: str,
    designation: str = "Assistant Professor",
    phone: str = "",
    role: str = RoleChoices.TEACHING_STAFF,
    actor=None,
    request=None,
) -> StaffProfile:
    user = create_user_with_role(
        email=email,
        username=username,
        full_name=full_name,
        password=password,
        role=role,
        university_id=department.university_id,
        department_id=department.id,
    )
    profile = StaffProfile.objects.create(
        user=user,
        university=department.university,
        department=department,
        employee_code=employee_code.strip().upper(),
        designation=designation,
        phone=phone,
        is_active=True,
    )
    record_audit_log(
        actor=actor,
        action=AuditAction.CREATE,
        entity_type="StaffProfile",
        entity_id=profile.id,
        after_state={
            "employee_code": profile.employee_code,
            "department_id": str(department.id),
            "role": role,
        },
        request=request,
    )
    return profile
