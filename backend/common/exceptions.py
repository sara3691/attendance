import logging

from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import IntegrityError
from rest_framework import status
from rest_framework.exceptions import APIException
from rest_framework.response import Response
from rest_framework.views import exception_handler

from common.middleware import get_current_request_id

logger = logging.getLogger(__name__)


def custom_exception_handler(exc, context):
    """Return a consistent, safe JSON error envelope without exposing stack traces or secrets."""
    if isinstance(exc, DjangoValidationError):
        exc = APIException(detail=exc.message_dict if hasattr(exc, "message_dict") else exc.messages)
        exc.status_code = status.HTTP_400_BAD_REQUEST

    response = exception_handler(exc, context)
    request_id = get_current_request_id()

    if response is not None:
        code = getattr(exc, "default_code", "API_ERROR").upper()
        if response.status_code == status.HTTP_403_FORBIDDEN:
            code = "PERMISSION_DENIED"
        elif response.status_code == status.HTTP_401_UNAUTHORIZED:
            code = "AUTHENTICATION_REQUIRED"
        elif response.status_code == status.HTTP_404_NOT_FOUND:
            code = "NOT_FOUND"
        elif response.status_code == status.HTTP_429_TOO_MANY_REQUESTS:
            code = "RATE_LIMIT_EXCEEDED"

        detail = response.data
        message = "Request failed."
        details = detail
        if isinstance(detail, dict) and "detail" in detail:
            message = str(detail["detail"])
            details = {k: v for k, v in detail.items() if k != "detail"}
        elif isinstance(detail, list) and detail:
            message = str(detail[0])

        response.data = {
            "error": {
                "code": code,
                "message": message,
                "details": details,
                "request_id": request_id,
            }
        }
        return response

    if isinstance(exc, IntegrityError):
        logger.warning("Database integrity error", exc_info=True)
        return Response(
            {
                "error": {
                    "code": "CONFLICT",
                    "message": "A record with conflicting unique values already exists.",
                    "details": {},
                    "request_id": request_id,
                }
            },
            status=status.HTTP_409_CONFLICT,
        )

    logger.error("Unhandled server exception", exc_info=True)
    return Response(
        {
            "error": {
                "code": "INTERNAL_SERVER_ERROR",
                "message": "An unexpected internal error occurred.",
                "details": {},
                "request_id": request_id,
            }
        },
        status=status.HTTP_500_INTERNAL_SERVER_ERROR,
    )
