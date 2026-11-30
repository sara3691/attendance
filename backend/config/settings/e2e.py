from pathlib import Path

from .base import *

DEBUG = True
SECRET_KEY = "e2e-local-only-secret-key-not-for-production"
SESSION_COOKIE_SECURE = False
CSRF_COOKIE_SECURE = False

DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.sqlite3",
        "NAME": str(Path(__file__).resolve().parent.parent.parent / ".e2e_tmp.sqlite3"),
    }
}
