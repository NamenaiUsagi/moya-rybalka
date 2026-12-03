from django.contrib import admin
from django.contrib.auth.admin import UserAdmin
from django.contrib.auth.forms import AdminPasswordChangeForm
from django.core.exceptions import PermissionDenied

from .models import User
from .site_admin_actions import delete_account


class AccountPasswordForm(AdminPasswordChangeForm):
    def save(self, commit=True):
        user = super().save(commit=False)
        if commit:
            user.save(update_fields=['password'])
        return user


@admin.register(User)
class DiaryUserAdmin(UserAdmin):
    change_password_form = AccountPasswordForm
    fieldsets = (
        (None, {'fields': ('email', 'first_name', 'password')}),
        ('Права доступа', {
            'fields': ('is_active', 'is_staff', 'is_superuser', 'groups', 'user_permissions'),
        }),
        ('Даты', {'fields': ('last_login', 'date_joined')}),
    )
    readonly_fields = ('email', 'first_name', 'last_login', 'date_joined')
    list_display = ('email', 'nickname', 'is_active', 'is_staff', 'is_superuser')
    list_filter = ('is_active', 'is_superuser', 'is_staff')
    search_fields = ('email', 'first_name')
    ordering = ('email',)
    actions = None

    @admin.display(description='Ник', ordering='first_name')
    def nickname(self, user):
        return user.first_name or self.get_empty_value_display()

    def has_add_permission(self, request):
        return False

    def save_model(self, request, obj, form, change):
        fields = [name for name in ('is_active', 'is_staff', 'is_superuser') if name in form.changed_data]
        if fields:
            obj.save(update_fields=fields)

    def get_readonly_fields(self, request, obj=None):
        fields = super().get_readonly_fields(request, obj)
        if obj is not None and obj.pk == request.user.pk:
            return (*fields, 'is_active', 'is_staff', 'is_superuser')
        return fields

    def has_delete_permission(self, request, obj=None):
        if obj is not None and obj.pk == request.user.pk:
            return False
        return super().has_delete_permission(request, obj)

    def delete_model(self, request, obj):
        if not self.has_delete_permission(request, obj):
            raise PermissionDenied
        delete_account(obj)
