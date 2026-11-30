import logging
import uuid
from contextvars import ContextVar

_request_id_ctx: ContextVar[str] = ContextVar("request_id", default="-")


def get_current_request_id() -> str:
    return _request_id_ctx.get()


class RequestIDMiddleware:
    """Assigns a unique request ID to each HTTP request for log correlation and error reporting."""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        incoming_id = request.headers.get("X-Request-ID")
        request_id = incoming_id[:64] if incoming_id else uuid.uuid4().hex
        token = _request_id_ctx.set(request_id)
        request.request_id = request_id
        try:
            response = self.get_response(request)
            response["X-Request-ID"] = request_id
            return response
        finally:
            _request_id_ctx.reset(token)


class RequestIDLogFilter(logging.Filter):
    def filter(self, record):
        record.request_id = get_current_request_id()
        return True
