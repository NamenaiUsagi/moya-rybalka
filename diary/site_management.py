from django.core.exceptions import PermissionDenied


def is_site_admin(user):
    return user.is_authenticated and user.is_active and user.is_staff and user.is_superuser


def require_site_admin(request):
    if not is_site_admin(request.user):
        raise PermissionDenied
