from django.contrib.auth.models import AbstractBaseUser, BaseUserManager, PermissionsMixin
from django.db import models
from django.db.models import Q

from common.models import TimeStampedModel


class UserManager(BaseUserManager):
    def create_user(self, email: str, username: str, full_name: str, password: str | None = None, **extra_fields):
        if not email:
            raise ValueError("Email address is required.")
        if not username:
            raise ValueError("Username is required.")
        email = self.normalize_email(email)
        user = self.model(email=email, username=username, full_name=full_name, **extra_fields)
        if password:
            user.set_password(password)
        else:
            user.set_unusable_password()
        user.save(using=self._db)
        return user

    def create_superuser(self, email: str, username: str, full_name: str, password: str, **extra_fields):
        extra_fields.setdefault("is_staff", True)
        extra_fields.setdefault("is_superuser", True)
        extra_fields.setdefault("is_active", True)
        user = self.create_user(email=email, username=username, full_name=full_name, password=password, **extra_fields)
        RoleAssignment.objects.get_or_create(
            user=user,
            role=RoleChoices.SUPER_ADMIN,
            university_id=None,
            department_id=None,
            defaults={"is_active": True},
        )
        return user


class User(AbstractBaseUser, PermissionsMixin, TimeStampedModel):
    email = models.EmailField(unique=True, max_length=254)
    username = models.CharField(unique=True, max_length=64)
    full_name = models.CharField(max_length=150)
    is_active = models.BooleanField(default=True)
    is_staff = models.BooleanField(default=False)
    failed_login_attempts = models.PositiveIntegerField(default=0)
    locked_until = models.DateTimeField(null=True, blank=True)

    objects = UserManager()

    USERNAME_FIELD = "username"
    REQUIRED_FIELDS = ["email", "full_name"]

    class Meta:
        db_table = "accounts_user"
        ordering = ["full_name", "username"]

    def __str__(self) -> str:
        return f"{self.full_name} ({self.username})"


class RoleChoices(models.TextChoices):
    SUPER_ADMIN = "SUPER_ADMIN", "Super Admin"
    UNIVERSITY_ADMIN = "UNIVERSITY_ADMIN", "University Admin"
    DEPARTMENT_ADMIN = "DEPARTMENT_ADMIN", "Department Admin"
    TEACHING_STAFF = "TEACHING_STAFF", "Teaching Staff"


class RoleAssignment(TimeStampedModel):
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="role_assignments")
    role = models.CharField(max_length=32, choices=RoleChoices.choices)
    university_id = models.UUIDField(null=True, blank=True, db_index=True)
    department_id = models.UUIDField(null=True, blank=True, db_index=True)
    is_active = models.BooleanField(default=True, db_index=True)

    class Meta:
        db_table = "accounts_role_assignment"
        constraints = [
            models.UniqueConstraint(
                fields=["user", "role", "university_id", "department_id"],
                condition=Q(is_active=True),
                name="uq_active_role_assignment",
            )
        ]

    def __str__(self) -> str:
        return f"{self.user.username} -> {self.role}"
