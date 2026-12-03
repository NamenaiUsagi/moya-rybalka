import secrets
import uuid

from django.conf import settings
from django.db import models


def new_invite_code():
    return secrets.token_urlsafe(12)


class Club(models.Model):
    class Visibility(models.TextChoices):
        PUBLIC = 'public', 'Публичный'
        INVITE = 'invite', 'По приглашению'

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    name = models.CharField(max_length=80)
    description = models.CharField(max_length=280, blank=True)
    visibility = models.CharField(
        max_length=8, choices=Visibility, default=Visibility.INVITE
    )
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE)
    invite_code = models.CharField(max_length=24, unique=True, default=new_invite_code)
    moderation_revision = models.PositiveBigIntegerField(default=0, editable=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['name', 'pk']
        verbose_name = 'канал'
        verbose_name_plural = 'каналы'
        constraints = [
            models.CheckConstraint(condition=models.Q(visibility__in=('public', 'invite')), name='channel_visibility_valid'),
        ]


class Membership(models.Model):
    club = models.ForeignKey(Club, on_delete=models.CASCADE, related_name='memberships')
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE)
    joined_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        verbose_name = 'подписчик'
        verbose_name_plural = 'подписчики'
        constraints = [
            models.UniqueConstraint(fields=['club', 'user'], name='club_member_unique')
        ]


class Message(models.Model):
    club = models.ForeignKey(Club, on_delete=models.CASCADE, related_name='messages')
    author = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)
    nonce = models.UUIDField()
    text = models.CharField(max_length=2000, blank=True)
    trip = models.JSONField(null=True, blank=True)
    gallery_attachments = models.JSONField(null=True, blank=True)
    device_attachment_removed = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        verbose_name = 'публикация'
        verbose_name_plural = 'публикации'
        constraints = [
            models.UniqueConstraint(
                fields=['club', 'author', 'nonce'], name='club_message_nonce_unique'
            )
        ]
        indexes = [models.Index(fields=['club', 'id'], name='club_message_timeline')]


class ChatAttachment(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    message = models.OneToOneField(Message, on_delete=models.CASCADE, related_name='device_attachment')
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='+')
    media_type = models.CharField(max_length=24)
    size_bytes = models.PositiveIntegerField()
    content = models.BinaryField()
