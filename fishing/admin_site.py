from django.contrib.admin import AdminSite
from django.contrib.admin.forms import AdminAuthenticationForm


class SiteAdminAuthenticationForm(AdminAuthenticationForm):
    def confirm_login_allowed(self, user):
        super().confirm_login_allowed(user)
        if not user.is_superuser:
            raise self.get_invalid_login_error()


class SiteAdmin(AdminSite):
    site_header = 'Администрирование «Моей рыбалки»'
    site_title = 'Администрирование'
    index_title = 'Управление сайтом'
    site_url = 'http://127.0.0.1:8768/monitor/'
    login_form = SiteAdminAuthenticationForm

    def has_permission(self, request):
        return super().has_permission(request) and request.user.is_superuser
