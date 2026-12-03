import shutil
from pathlib import Path

from django.conf import settings
from django.db import connection
from django.db.models import Q, Sum
from django.db.models.functions import Length
from django.db.transaction import TransactionManagementError

from clubs.models import ChatAttachment
from diary.models import ProfileAvatar

from .models import VIDEO_TYPES, MediaStorageGate, Photo


def lock_media_storage():
    """Serialize new media writes before reading the storage totals."""
    if not connection.in_atomic_block:
        raise TransactionManagementError('The media storage gate must be acquired inside a transaction.')
    gate = MediaStorageGate.objects.filter(pk=1)
    # An UPDATE takes the writer lock in SQLite and a row lock in PostgreSQL.
    # Acquire it before any reads in the transaction so concurrent uploads see committed sizes.
    if not gate.update(id=1):
        MediaStorageGate.objects.get_or_create(pk=1)
        gate.update(id=1)


def attachment_usage(queryset):
    return queryset.aggregate(
        total=Sum('size_bytes', default=0),
        videos=Sum('size_bytes', filter=Q(media_type__in=VIDEO_TYPES), default=0),
    )


def media_usage():
    gallery = attachment_usage(Photo.objects.all())
    chat = attachment_usage(ChatAttachment.objects.all())
    avatar_bytes = ProfileAvatar.objects.aggregate(total=Sum(Length('image'), default=0))['total']
    used_bytes = gallery['total'] + chat['total'] + avatar_bytes
    video_bytes = gallery['videos'] + chat['videos']
    return {
        'usedBytes': used_bytes,
        'galleryBytes': gallery['total'],
        'chatBytes': chat['total'],
        'avatarBytes': avatar_bytes,
        'photoBytes': used_bytes - video_bytes,
        'videoBytes': video_bytes,
    }


def sqlite_database_path():
    if connection.vendor != 'sqlite':
        return None
    name = str(connection.settings_dict['NAME'])
    return None if name == ':memory:' or name.startswith('file:') else Path(name)


def disk_usage(database_path):
    volume = database_path.parent if database_path else settings.DATA_DIR
    try:
        return shutil.disk_usage(volume)
    except OSError:
        return None


def sqlite_database_bytes(database_path):
    if database_path is None:
        return None
    try:
        main_size = database_path.stat().st_size
        try:
            journal_size = database_path.with_name(database_path.name + '-wal').stat().st_size
        except FileNotFoundError:
            journal_size = 0
        return main_size + journal_size
    except OSError:
        return None


def disk_write_budget(disk):
    # SQLite can temporarily keep pages in both the database and its write-ahead log.
    return max(0, (disk.free - settings.MEDIA_DISK_RESERVE_BYTES) // 2)


def check_media_storage(added_bytes, *, write_bytes=None):
    if added_bytes > 0 and media_usage()['usedBytes'] + added_bytes > settings.MEDIA_SERVER_BYTES:
        return 'server_media_limit', 'Хранилище фото и видео на сервере заполнено. Попробуйте позже.'

    written = max(added_bytes, 0) if write_bytes is None else write_bytes
    if written > 0 and connection.vendor == 'sqlite':
        disk = disk_usage(sqlite_database_path())
        if disk is None or written > disk_write_budget(disk):
            return 'server_disk_low', 'Сейчас на диске сервера недостаточно места для загрузки. Попробуйте позже.'
    return None


def storage_snapshot():
    database_path = sqlite_database_path()
    disk = disk_usage(database_path)
    usage = media_usage()
    limit_bytes = settings.MEDIA_SERVER_BYTES
    remaining = max(0, limit_bytes - usage['usedBytes'])
    disk_guard_active = connection.vendor == 'sqlite'
    if disk_guard_active:
        remaining = min(remaining, disk_write_budget(disk)) if disk is not None else None
    return {
        **usage,
        'limitBytes': limit_bytes,
        'diskFreeBytes': disk.free if disk is not None else None,
        'diskTotalBytes': disk.total if disk is not None else None,
        'databaseBytes': sqlite_database_bytes(database_path),
        'reserveBytes': settings.MEDIA_DISK_RESERVE_BYTES,
        'diskGuardActive': disk_guard_active,
        'practicalRemainingBytes': remaining,
    }
