from django.db import connection
from rest_framework import status
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView


class LivenessCheckView(APIView):
    """Lightweight liveness probe confirming the WSGI process is responsive."""

    permission_classes = [AllowAny]
    authentication_classes = []

    def get(self, request):
        return Response({"status": "ok"}, status=status.HTTP_200_OK)


class ReadinessCheckView(APIView):
    """Readiness probe verifying database connectivity."""

    permission_classes = [AllowAny]
    authentication_classes = []

    def get(self, request):
        try:
            with connection.cursor() as cursor:
                cursor.execute("SELECT 1")
                cursor.fetchone()
            return Response({"status": "ready", "database": "connected"}, status=status.HTTP_200_OK)
        except Exception:
            return Response(
                {"status": "not_ready", "database": "unavailable"},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
