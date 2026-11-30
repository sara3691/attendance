from django.urls import path
from rest_framework_simplejwt.views import TokenObtainPairView, TokenRefreshView

from apps.accounts.views import (
    ChangePasswordView,
    CsrfTokenView,
    MeView,
    SessionLoginView,
    SessionLogoutView,
    UserListCreateView,
    UserResetPasswordView,
)

urlpatterns = [
    path("csrf/", CsrfTokenView.as_view(), name="auth-csrf"),
    path("login/", SessionLoginView.as_view(), name="auth-login"),
    path("logout/", SessionLogoutView.as_view(), name="auth-logout"),
    path("me/", MeView.as_view(), name="auth-me"),
    path("change-password/", ChangePasswordView.as_view(), name="auth-change-password"),
    # Native mobile/desktop JWT endpoints (not used by browser SPA)
    path("token/", TokenObtainPairView.as_view(), name="token-obtain-pair"),
    path("token/refresh/", TokenRefreshView.as_view(), name="token-refresh"),
    # Admin user management
    path("users/", UserListCreateView.as_view(), name="user-list-create"),
    path("users/<uuid:pk>/reset-password/", UserResetPasswordView.as_view(), name="user-reset-password"),
]
