from rest_framework import serializers

from apps.imports.models import DuplicatePolicy, ExcelImportJob


class ExcelUploadSerializer(serializers.Serializer):
    file = serializers.FileField()
    class_section = serializers.UUIDField()


class InspectSheetSerializer(serializers.Serializer):
    selected_sheet = serializers.CharField(max_length=128)


class PreviewImportSerializer(serializers.Serializer):
    selected_sheet = serializers.CharField(max_length=128)
    column_mapping = serializers.DictField(child=serializers.CharField(allow_blank=True))
    duplicate_policy = serializers.ChoiceField(
        choices=DuplicatePolicy.choices, default=DuplicatePolicy.FAIL_ON_DUPLICATE
    )


class CommitImportSerializer(serializers.Serializer):
    skip_invalid_rows = serializers.BooleanField(default=False)


class ExcelImportJobSerializer(serializers.ModelSerializer):
    uploaded_by_name = serializers.CharField(source="uploaded_by.full_name", read_only=True)
    class_section_name = serializers.CharField(source="class_section.name", read_only=True)
    department_name = serializers.CharField(source="department.name", read_only=True)

    class Meta:
        model = ExcelImportJob
        fields = [
            "id",
            "uploaded_by",
            "uploaded_by_name",
            "department",
            "department_name",
            "class_section",
            "class_section_name",
            "original_filename",
            "file_size_bytes",
            "file_sha256",
            "available_sheets",
            "selected_sheet",
            "detected_headers",
            "column_mapping",
            "duplicate_policy",
            "status",
            "total_rows",
            "inserted_rows",
            "skipped_rows",
            "duplicate_rows",
            "failed_rows",
            "row_errors",
            "created_at",
            "completed_at",
        ]
        read_only_fields = fields
