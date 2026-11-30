from django.conf import settings
from django.db import models
from django.db.models import Q

from apps.academics.models import ClassSection
from apps.staff.models import StaffProfile
from apps.students.models import StudentEnrollment
from apps.subjects.models import Subject
from apps.timetable.models import TimetableSession, TimetableVersion
from common.models import TimeStampedModel


class AttendanceSessionStatus(models.TextChoices):
    PENDING = "PENDING", "Pending"
    SUBMITTED = "SUBMITTED", "Submitted"
    LOCKED = "LOCKED", "Locked"
    CANCELLED = "CANCELLED", "Cancelled"


class AttendanceSession(TimeStampedModel):
    """
    Period-wise attendance session storing immutable timetable/session snapshots
    so future timetable edits never alter historical attendance records.
    """

    timetable_session = models.ForeignKey(
        TimetableSession,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="attendance_sessions",
    )
    timetable_version = models.ForeignKey(
        TimetableVersion,
        on_delete=models.PROTECT,
        related_name="attendance_sessions",
    )
    class_section = models.ForeignKey(
        ClassSection, on_delete=models.PROTECT, related_name="attendance_sessions"
    )
    subject = models.ForeignKey(
        Subject, on_delete=models.PROTECT, related_name="attendance_sessions"
    )
    scheduled_staff = models.ForeignKey(
        StaffProfile, on_delete=models.PROTECT, related_name="scheduled_attendance_sessions"
    )
    marked_by_staff = models.ForeignKey(
        StaffProfile,
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        related_name="marked_attendance_sessions",
    )
    academic_date = models.DateField(db_index=True)
    period_number = models.PositiveSmallIntegerField()
    start_time = models.TimeField()
    end_time = models.TimeField()
    status = models.CharField(
        max_length=20,
        choices=AttendanceSessionStatus.choices,
        default=AttendanceSessionStatus.PENDING,
        db_index=True,
    )
    cancellation_reason = models.TextField(blank=True, default="")
    submitted_at = models.DateTimeField(null=True, blank=True)
    locked_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "attendance_session"
        ordering = ["-academic_date", "period_number"]
        constraints = [
            models.UniqueConstraint(
                fields=["class_section", "academic_date", "period_number"],
                condition=~Q(status="CANCELLED"),
                name="uq_attendance_class_date_period_active",
            )
        ]

    def __str__(self) -> str:
        return f"{self.academic_date} P{self.period_number} {self.subject.code} ({self.status})"


class AttendanceStatus(models.TextChoices):
    PRESENT = "PRESENT", "Present"
    ABSENT = "ABSENT", "Absent"
    OD = "OD", "Official Duty"
    EXEMPTED = "EXEMPTED", "Exempted"
    PENDING = "PENDING", "Pending"


class StudentAttendance(TimeStampedModel):
    attendance_session = models.ForeignKey(
        AttendanceSession, on_delete=models.CASCADE, related_name="records"
    )
    student_enrollment = models.ForeignKey(
        StudentEnrollment, on_delete=models.PROTECT, related_name="attendance_records"
    )
    status = models.CharField(
        max_length=20,
        choices=AttendanceStatus.choices,
        default=AttendanceStatus.PENDING,
        db_index=True,
    )
    remarks = models.CharField(max_length=255, blank=True, default="")
    marked_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="+",
    )
    marked_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "attendance_student_attendance"
        ordering = ["student_enrollment__roll_number", "student_enrollment__student__registration_number"]
        constraints = [
            models.UniqueConstraint(
                fields=["attendance_session", "student_enrollment"],
                name="uq_attendance_session_enrollment",
            )
        ]

    def __str__(self) -> str:
        return f"{self.student_enrollment.student.registration_number}: {self.status}"


class AttendanceCorrectionLog(models.Model):
    student_attendance = models.ForeignKey(
        StudentAttendance, on_delete=models.CASCADE, related_name="correction_logs"
    )
    previous_status = models.CharField(max_length=20, choices=AttendanceStatus.choices)
    new_status = models.CharField(max_length=20, choices=AttendanceStatus.choices)
    reason = models.TextField()
    corrected_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="attendance_corrections"
    )
    corrected_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "attendance_correction_log"
        ordering = ["-corrected_at"]
