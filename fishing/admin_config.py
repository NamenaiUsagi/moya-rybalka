from django.contrib.admin.apps import AdminConfig


class SiteAdminConfig(AdminConfig):
    default_site = 'fishing.admin_site.SiteAdmin'
