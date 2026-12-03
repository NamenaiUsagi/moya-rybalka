import logging
import os
import sqlite3

from django.conf import settings
from django.db import DatabaseError
from django.http import Http404, HttpResponse, JsonResponse
from django.shortcuts import redirect, render
from django.views.decorators.cache import never_cache
from django.views.decorators.http import require_GET, require_POST

from gallery import storage

from . import monitoring
from .middleware import is_loopback_request
from .monitor_machine import snapshot as machine_snapshot
from .monitor_process import snapshot as server_snapshot
from .site_management import require_site_admin
from .views import api

logger = logging.getLogger('diary')


def require_local(request):
    if not is_loopback_request(request):
        raise Http404


@never_cache
@require_GET
def dashboard(request):
    require_local(request)
    return render(request, 'monitor.html')


def snapshot_response(pid=None, *, include_storage=False):
    try:
        snapshot = monitoring.snapshot()
    except sqlite3.Error:
        logger.warning('Site metrics are temporarily unreadable')
        return JsonResponse({'message': 'Не удалось прочитать статистику.'}, status=503)
    snapshot['machine'] = machine_snapshot()
    snapshot['server'] = server_snapshot(pid)
    if include_storage:
        try:
            snapshot['storage'] = storage.storage_snapshot()
        except (DatabaseError, OSError):
            logger.warning('Media storage metrics are temporarily unreadable')
            snapshot['storage'] = None
    return JsonResponse(snapshot)


@never_cache
@require_GET
def data(request):
    require_local(request)
    return snapshot_response()


@never_cache
@require_GET
def account_dashboard(request):
    if not request.user.is_authenticated:
        return redirect('/#/login')
    require_site_admin(request)
    return render(request, 'monitor.html', {'account_monitor': True})


@never_cache
@api('GET', True)
def account_data(request):
    require_site_admin(request)
    pid = os.getpid() if settings.SESSION_COOKIE_SECURE and request.is_secure() else None
    return snapshot_response(pid, include_storage=True)


@require_POST
def visit(request):
    if not settings.SESSION_COOKIE_SECURE or not request.is_secure():
        raise Http404
    monitoring.record_visit()
    return HttpResponse(status=204)
