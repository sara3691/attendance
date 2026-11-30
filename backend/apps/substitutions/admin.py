from django.contrib import admin

from apps.substitutions.models import SubstituteApproval, SubstituteRequest

admin.site.register(SubstituteRequest)
admin.site.register(SubstituteApproval)
