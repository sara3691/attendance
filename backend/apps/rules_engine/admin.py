from django.contrib import admin

from apps.rules_engine.models import AcademicRule, RuleAssignment, RuleVersion

admin.site.register(AcademicRule)
admin.site.register(RuleVersion)
admin.site.register(RuleAssignment)
