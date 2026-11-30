from django.conf import settings
from django.shortcuts import get_object_or_404
from django.utils.decorators import method_decorator
from django.views.decorators.csrf import ensure_csrf_cookie
from rest_framework import generics, status
from rest_framework.exceptions import PermissionDenied
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.models import RoleChoices, User
from apps.accounts.permissions import (
    IsUniversityAdmin,
    get_scoped_university_ids,
    get_user_roles,
    is_super_admin,
)
from apps.accounts.serializers import (
    AdminResetPasswordSerializer,
    ChangePasswordSerializer,
    LoginSerializer,
    UserCreateSerializer,
    UserListSerializer,
    UserMeSerializer,
)
from apps.accounts.services import (
    admin_reset_user_password,
    authenticate_and_login,
    change_user_password,
    create_user_with_role,
    logout_session,
)


@method_decorator(ensure_csrf_cookie, name="dispatch")
class CsrfTokenView(APIView):
    """Issues CSRF cookie for browser session authentication."""

    permission_classes = [AllowAny]
    authentication_classes = []

    def get(self, request):
        return Response({"detail": "CSRF cookie set."}, status=status.HTTP_200_OK)


class SessionLoginView(APIView):
    """Authenticates user via Argon2id and creates an HttpOnly server-side session."""

    permission_classes = [AllowAny]
    throttle_scope = "login"

    def post(self, request):
        serializer = LoginSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        user = authenticate_and_login(
            request=request,
            identifier=serializer.validated_data["identifier"],
            password=serializer.validated_data["password"],
        )
        return Response(UserMeSerializer(user).data, status=status.HTTP_200_OK)


class SessionLogoutView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request):
        logout_session(request=request)
        resp = Response({"detail": "Logged out successfully."}, status=status.HTTP_200_OK)
        resp.delete_cookie(settings.SESSION_COOKIE_NAME)
        resp.delete_cookie(settings.CSRF_COOKIE_NAME)
        return resp


class MeView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        user = User.objects.prefetch_related("role_assignments").get(pk=request.user.pk)
        return Response(UserMeSerializer(user).data, status=status.HTTP_200_OK)


class ChangePasswordView(APIView):
    permission_classes = [IsAuthenticated]
    throttle_scope = "change_password"

    def post(self, request):
        serializer = ChangePasswordSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        change_user_password(
            user=request.user,
            current_password=serializer.validated_data["current_password"],
            new_password=serializer.validated_data["new_password"],
            request=request,
        )
        return Response({"detail": "Password updated successfully."}, status=status.HTTP_200_OK)


class UserListCreateView(generics.ListCreateAPIView):
    permission_classes = [IsUniversityAdmin]

    def get_queryset(self):
        qs = User.objects.prefetch_related("role_assignments").all()
        univ_ids = get_scoped_university_ids(self.request.user)
        if univ_ids is not None:
            qs = qs.filter(role_assignments__university_id__in=univ_ids).distinct()
        return qs

    def get_serializer_class(self):
        if self.request.method == "POST":
            return UserCreateSerializer
        return UserListSerializer

    def create(self, request, *args, **kwargs):
        serializer = UserCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        if data["role"] == RoleChoices.SUPER_ADMIN and not is_super_admin(request.user):
            raise PermissionDenied("Only a Super Admin can create another Super Admin.")
        univ_ids = get_scoped_university_ids(request.user)
        if univ_ids is not None:
            target_univ = data.get("university_id")
            if not target_univ or target_univ not in univ_ids:
                raise PermissionDenied("Cannot create users outside your assigned university.")
        user = create_user_with_role(**data)
        return Response(UserListSerializer(user).data, status=status.HTTP_201_CREATED)


class UserResetPasswordView(APIView):
    permission_classes = [IsUniversityAdmin]
    throttle_scope = "password_reset"

    def post(self, request, pk):
        target_user = get_object_or_404(User, pk=pk)
        target_roles = get_user_roles(target_user)
        if RoleChoices.SUPER_ADMIN in target_roles and not is_super_admin(request.user):
            raise PermissionDenied("Only a Super Admin can reset another Super Admin's password.")

        univ_ids = get_scoped_university_ids(request.user)
        if univ_ids is not None:
            if not target_user.role_assignments.filter(is_active=True, university_id__in=univ_ids).exists():
                raise PermissionDenied("Cannot reset password for a user outside your university.")

        serializer = AdminResetPasswordSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        admin_reset_user_password(
            target_user=target_user,
            new_password=serializer.validated_data["new_password"],
            actor=request.user,
            reason=serializer.validated_data.get("reason", ""),
            request=request,
        )
        return Response({"detail": f"Password reset successfully for {target_user.username}."}, status=status.HTTP_200_OK)
