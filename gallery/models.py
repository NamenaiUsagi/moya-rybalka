import uuid

from django.conf import settings
from django.db import models


PHOTO_TYPE = 'image/jpeg'
VIDEO_TYPES = ('video/mp4', 'video/webm', 'video/quicktime')


class Photo(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='gallery_media')
    trip = models.ForeignKey('diary.Trip', on_delete=models.CASCADE, related_name='photos', null=True, blank=True)
    caption = models.CharField(max_length=160, blank=True)
    content = models.BinaryField()
    size_bytes = models.PositiveIntegerField()
    media_type = models.CharField(
        max_length=20,
        choices=((PHOTO_TYPE, 'JPEG'), (VIDEO_TYPES[0], 'MP4'), (VIDEO_TYPES[1], 'WebM'), (VIDEO_TYPES[2], 'MOV')),
        default=PHOTO_TYPE,
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ('-created_at', 'id')


class PhotoRemoval(models.Model):
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE)
    photo_id = models.UUIDField()

    class Meta:
        constraints = [models.UniqueConstraint(fields=('owner', 'photo_id'), name='gallery_photo_removed')]


class MediaStorageGate(models.Model):
    id = models.PositiveSmallIntegerField(primary_key=True, default=1, editable=False)

    class Meta:
        constraints = [models.CheckConstraint(condition=models.Q(id=1), name='gallery_media_single_gate')]
