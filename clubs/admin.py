from django.contrib import admin
from django.contrib.admin.templatetags.admin_urls import add_preserved_filters
from django.core.exceptions import PermissionDenied
from django.db import router
from django.urls import reverse

from diary.site_admin_actions import delete_messages, remove_participant

from .models import Club, Membership, Message


class ModerationAdmin(admin.ModelAdmin):
    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def response_delete(self, request, obj_display, obj_id):
        response = super().response_delete(request, obj_display, obj_id)
        if response.status_code == 302 and self.has_view_permission(request):
            info = self.opts.app_label, self.opts.model_name
            url = reverse('admin:%s_%s_changelist' % info, current_app=self.admin_site.name)
            response['Location'] = add_preserved_filters({
                'preserved_filters': self.get_preserved_filters(request), 'opts': self.opts,
            }, url)
        return response


@admin.register(Club)
class ClubAdmin(ModerationAdmin):
    list_display = ('name', 'visibility', 'owner', 'created_at')
    list_filter = ('visibility',)
    list_select_related = ('owner',)
    search_fields = ('name', 'owner__email')
    fields = ('name', 'visibility', 'description', 'owner', 'created_at')


@admin.register(Membership)
class MembershipAdmin(ModerationAdmin):
    list_display = ('club', 'user', 'joined_at')
    list_select_related = ('club', 'user')
    search_fields = ('club__name', 'user__email', 'user__first_name')
    fields = ('club', 'user', 'joined_at')
    actions = None

    def has_delete_permission(self, request, obj=None):
        if obj is not None and obj.user_id == obj.club.owner_id:
            return False
        return super().has_delete_permission(request, obj)

    def delete_model(self, request, obj):
        if not self.has_delete_permission(request, obj):
            raise PermissionDenied
        remove_participant(obj)


@admin.register(Message)
class MessageAdmin(ModerationAdmin):
    list_display = ('summary', 'club', 'author', 'created_at')
    list_filter = ('created_at',)
    list_select_related = ('club', 'author')
    search_fields = ('text', 'club__name', 'author__email', 'author__first_name')
    fields = ('club', 'author', 'created_at', 'text', 'trip')
    ordering = ('-created_at', '-pk')

    @admin.display(description='Публикация', ordering='text')
    def summary(self, message):
        if message.text:
            return message.text[:120]
        if message.trip:
            return 'Отчёт об улове'
        return 'Файл удалён' if message.device_attachment_removed else 'Фото или видео'

    def delete_model(self, request, obj):
        database = router.db_for_write(Message, instance=obj)
        self.delete_queryset(request, Message.objects.using(database).filter(pk=obj.pk))

    def delete_queryset(self, request, queryset):
        delete_messages(queryset)
