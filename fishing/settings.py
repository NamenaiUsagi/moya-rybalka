from pathlib import Path
import os
import secrets
from urllib.parse import urlparse, unquote

from .email_config import load_local_mail

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.environ.get('FISHING_DATA_DIR', BASE_DIR / '.data'))
DATA_DIR.mkdir(parents=True, exist_ok=True)
key_file = DATA_DIR / 'secret.key'
if not key_file.exists():
    try:
        with key_file.open('x', encoding='utf-8') as stream:
            stream.write(secrets.token_urlsafe(64))
    except FileExistsError:
        pass
SECRET_KEY = os.environ.get('DJANGO_SECRET_KEY') or key_file.read_text(encoding='utf-8').strip()
DEBUG = os.environ.get('DJANGO_DEBUG', '0') == '1'
LOCAL_ADMIN_ONLY = os.environ.get('FISHING_LOCAL_ADMIN_ONLY', '0') == '1'
ALLOWED_HOSTS = os.environ.get('DJANGO_ALLOWED_HOSTS', 'localhost,127.0.0.1,[::1],testserver').split(',')
CSRF_TRUSTED_ORIGINS = [v for v in os.environ.get('CSRF_TRUSTED_ORIGINS', '').split(',') if v]
INSTALLED_APPS = ['fishing.admin_config.SiteAdminConfig', 'django.contrib.auth', 'django.contrib.contenttypes', 'django.contrib.sessions', 'django.contrib.messages', 'django.contrib.staticfiles', 'diary', 'gallery', 'clubs']
MIDDLEWARE = ['django.middleware.security.SecurityMiddleware', 'diary.middleware.PublicSiteTraffic', 'diary.middleware.LocalAdminAccess', 'whitenoise.middleware.WhiteNoiseMiddleware', 'django.contrib.sessions.middleware.SessionMiddleware', 'django.middleware.common.CommonMiddleware', 'django.middleware.csrf.CsrfViewMiddleware', 'django.contrib.auth.middleware.AuthenticationMiddleware', 'django.contrib.messages.middleware.MessageMiddleware', 'django.middleware.clickjacking.XFrameOptionsMiddleware', 'diary.middleware.ResponseHeaders']
ROOT_URLCONF = 'fishing.urls'
TEMPLATES = [{'BACKEND': 'django.template.backends.django.DjangoTemplates', 'DIRS': [BASE_DIR / 'templates'], 'APP_DIRS': True, 'OPTIONS': {'context_processors': [
    'django.template.context_processors.request',
    'django.contrib.auth.context_processors.auth',
    'django.contrib.messages.context_processors.messages',
]}}]
WSGI_APPLICATION = 'fishing.wsgi.application'
DATABASES = {'default': {'ENGINE': 'django.db.backends.sqlite3', 'NAME': DATA_DIR / 'diary.sqlite3', 'OPTIONS': {'timeout': 10}}}
database_url = os.environ.get('DATABASE_URL')
if database_url:
    db = urlparse(database_url)
    if db.scheme not in ('postgres', 'postgresql'):
        raise ValueError('DATABASE_URL must use postgresql://')
    DATABASES['default'] = {'ENGINE': 'django.db.backends.postgresql', 'NAME': unquote(db.path.lstrip('/')), 'USER': unquote(db.username or ''), 'PASSWORD': unquote(db.password or ''), 'HOST': db.hostname, 'PORT': db.port or 5432, 'CONN_MAX_AGE': 60}
AUTH_USER_MODEL = 'diary.User'
AUTH_PASSWORD_VALIDATORS = [
    {'NAME': 'django.contrib.auth.password_validation.MinimumLengthValidator', 'OPTIONS': {'min_length': 12}},
    {'NAME': 'django.contrib.auth.password_validation.CommonPasswordValidator'},
    {'NAME': 'django.contrib.auth.password_validation.NumericPasswordValidator'},
    {'NAME': 'django.contrib.auth.password_validation.UserAttributeSimilarityValidator'},
]
PASSWORD_RESET_TIMEOUT = 1800
LANGUAGE_CODE = 'ru-ru'
TIME_ZONE = 'UTC'
USE_I18N = True
USE_TZ = True
STATIC_URL = '/assets/'
STATICFILES_DIRS = [BASE_DIR / 'assets']
STATIC_ROOT = BASE_DIR / 'staticfiles'
STORAGES = {'default': {'BACKEND': 'django.core.files.storage.FileSystemStorage'}, 'staticfiles': {'BACKEND': 'whitenoise.storage.CompressedStaticFilesStorage'}}
WHITENOISE_MAX_AGE = 0
WHITENOISE_AUTOREFRESH = True
WHITENOISE_MIMETYPES = {'.webmanifest': 'application/manifest+json'}
DEFAULT_AUTO_FIELD = 'django.db.models.BigAutoField'
SESSION_COOKIE_AGE = 60 * 60 * 24 * 30
SESSION_COOKIE_HTTPONLY = True
SESSION_COOKIE_SAMESITE = 'Lax'
CSRF_COOKIE_SAMESITE = 'Strict'
SESSION_COOKIE_SECURE = os.environ.get('HTTPS_ONLY', '0') == '1'
CSRF_COOKIE_SECURE = SESSION_COOKIE_SECURE
if LOCAL_ADMIN_ONLY:
    SESSION_COOKIE_NAME = 'fishing_admin_session'
    SESSION_COOKIE_PATH = '/admin/'
    SESSION_COOKIE_SAMESITE = 'Strict'
    CSRF_COOKIE_NAME = 'fishing_admin_csrf'
    CSRF_COOKIE_PATH = '/admin/'
SECURE_SSL_REDIRECT = SESSION_COOKIE_SECURE
SECURE_HSTS_SECONDS = 31536000 if SESSION_COOKIE_SECURE else 0
SECURE_HSTS_INCLUDE_SUBDOMAINS = SESSION_COOKIE_SECURE
SECURE_HSTS_PRELOAD = SESSION_COOKIE_SECURE
SECURE_CONTENT_TYPE_NOSNIFF = True
SECURE_REFERRER_POLICY = 'same-origin'
X_FRAME_OPTIONS = 'DENY'
DATA_UPLOAD_MAX_MEMORY_SIZE = 1_000_000
MAX_TRIP_VIDEO_BYTES = 25 * 1024 * 1024
MEDIA_ACCOUNT_BYTES = 200 * 1024 * 1024
MEDIA_SERVER_BYTES = int(os.environ.get('FISHING_MEDIA_SERVER_MIB', '2048')) * 1024 * 1024
MEDIA_DISK_RESERVE_BYTES = int(os.environ.get('FISHING_MEDIA_DISK_RESERVE_MIB', '5120')) * 1024 * 1024
if MEDIA_SERVER_BYTES <= 0 or MEDIA_DISK_RESERVE_BYTES < 0:
    raise ValueError('The media storage limit must be positive and its disk reserve cannot be negative.')
EMAIL_BACKEND = 'django.core.mail.backends.smtp.EmailBackend'
local_mail = load_local_mail(DATA_DIR)
if 'EMAIL_HOST' in os.environ:
    EMAIL_HOST = os.environ['EMAIL_HOST']
    EMAIL_PORT = int(os.environ.get('EMAIL_PORT', '587'))
    EMAIL_HOST_USER = os.environ.get('EMAIL_HOST_USER', '')
    EMAIL_HOST_PASSWORD = os.environ.get('EMAIL_HOST_PASSWORD', '')
    EMAIL_USE_SSL = os.environ.get('EMAIL_USE_SSL', '0') == '1'
    EMAIL_USE_TLS = os.environ.get('EMAIL_USE_TLS', '0' if EMAIL_USE_SSL else '1') == '1'
    DEFAULT_FROM_EMAIL = os.environ.get('DEFAULT_FROM_EMAIL', EMAIL_HOST_USER or 'noreply@localhost')
else:
    sender = local_mail or {}
    EMAIL_HOST = sender.get('host', '')
    EMAIL_PORT = sender.get('port', 587)
    EMAIL_HOST_USER = sender.get('address', '')
    EMAIL_HOST_PASSWORD = sender.get('password', '')
    EMAIL_USE_SSL = bool(sender)
    EMAIL_USE_TLS = not EMAIL_USE_SSL
    DEFAULT_FROM_EMAIL = EMAIL_HOST_USER or 'noreply@localhost'
EMAIL_TIMEOUT = 5
EMAIL_VERIFICATION_REQUIRED = os.environ.get(
    'FISHING_EMAIL_VERIFICATION', '1' if local_mail is not None else '0',
) == '1'
CSRF_FAILURE_VIEW = 'diary.views.csrf_failure'
LOGGING = {'version': 1, 'disable_existing_loggers': False, 'handlers': {'console': {'class': 'logging.StreamHandler'}}, 'loggers': {'diary': {'handlers': ['console'], 'level': 'INFO'}}}
