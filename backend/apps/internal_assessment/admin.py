from django.contrib import admin

from apps.internal_assessment.models import (
    AssessmentTest,
    FinalizedResult,
    InternalAssessmentCycle,
    MarkCorrectionLog,
    StudentTestMark,
)

admin.site.register(InternalAssessmentCycle)
admin.site.register(AssessmentTest)
admin.site.register(StudentTestMark)
admin.site.register(MarkCorrectionLog)
admin.site.register(FinalizedResult)
