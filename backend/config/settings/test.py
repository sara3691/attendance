import os

from .base import *  # noqa: F401, F403

DEBUG = False
SECRET_KEY = "test-only-secret-key-not-for-production"

# Use PostgreSQL when TEST_USE_POSTGRES=true; otherwise SQLite in-memory allows
# isolated unit/permission tests on machines without a local Postgres daemon.
if os.getenv("TEST_USE_POSTGRES", "false").lower() not in ("1", "true", "yes"):
    DATABASES = {
        "default": {
            "ENGINE": "django.db.backends.sqlite3",
            "NAME": ":memory:",
        }
    }

REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"] = {  # noqa: F405
    "anon": "1000/minute",
    "user": "1000/minute",
    "login": "100/minute",
    "password_reset": "100/minute",
    "change_password": "100/minute",
}
