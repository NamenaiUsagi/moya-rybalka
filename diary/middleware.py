from time import perf_counter

from django.conf import settings
from django.http import HttpResponseNotFound
from django.http.request import split_domain_port
from django.utils.cache import add_never_cache_headers

from . import monitoring


PERMISSIONS_POLICY = 'geolocation=(self), camera=(), microphone=()'


def content_security_policy(script_sources="'self'"):
    return (
        "default-src 'self'; "
        f"script-src {script_sources}; "
        "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://tile.openstreetmap.org; "
        "media-src 'self' blob:; font-src 'self'; connect-src 'self'; object-src 'none'; "
        "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; worker-src 'self'"
    )


def is_loopback_request(request):
    return (
        not settings.SESSION_COOKIE_SECURE
        and not request.is_secure()
        and request.META.get('REMOTE_ADDR') in {'127.0.0.1', '::1'}
        and split_domain_port(request.get_host())[0] in {'localhost', '127.0.0.1', '[::1]'}
    )


class LocalAdminAccess:
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        path = request.path_info
        admin_path = path == '/admin' or path.startswith('/admin/')
        if admin_path and not settings.LOCAL_ADMIN_ONLY:
            return HttpResponseNotFound()
        if not settings.LOCAL_ADMIN_ONLY:
            return self.get_response(request)
        if not is_loopback_request(request) or not (admin_path or path.startswith('/assets/admin/') or path == '/api/health'):
            return HttpResponseNotFound()
        response = self.get_response(request)
        if admin_path:
            add_never_cache_headers(response)
        return response


class PublicSiteTraffic:
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        if (
            not settings.SESSION_COOKIE_SECURE
            or not request.is_secure()
            or request.path in {'/api/health', '/api/monitor/visit'}
        ):
            return self.get_response(request)
        start = perf_counter()
        response = self.get_response(request)
        monitoring.record_response(response.status_code, (perf_counter() - start) * 1000)
        return response


class ResponseHeaders:
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        response = self.get_response(request)
        response['Permissions-Policy'] = PERMISSIONS_POLICY
        response.setdefault('Content-Security-Policy', content_security_policy())
        if request.path.startswith('/api/') or request.path == '/account/monitor/':
            response['Cache-Control'] = 'no-store'
        return response
