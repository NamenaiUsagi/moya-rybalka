from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

from django.db import connection, transaction
from django.test import TestCase, override_settings

from clubs.models import ChatAttachment, Club, Message
from diary.models import ProfileAvatar, Trip, User

from .models import MediaStorageGate, Photo
from .storage import check_media_storage, lock_media_storage, storage_snapshot


@override_settings(MEDIA_SERVER_BYTES=200, MEDIA_DISK_RESERVE_BYTES=50)
class MediaStorageTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        owner = User.objects.create_user('media-storage@example.test')
        trip = Trip.objects.create(owner=owner, deleted=True)
        gallery_item = Photo.objects.create(owner=owner, trip=trip, content=b'p' * 30, size_bytes=30)
        Photo.objects.create(owner=owner, content=b'v' * 60, size_bytes=60, media_type='video/webm')
        club = Club.objects.create(owner=owner, name='Storage')
        message = Message.objects.create(club=club, author=owner, nonce=uuid4())
        ChatAttachment.objects.create(
            message=message, owner=owner, content=b'c' * 50, size_bytes=50, media_type='video/quicktime',
        )
        Message.objects.create(
            club=club, author=owner, nonce=uuid4(), gallery_attachments=[{'id': str(gallery_item.pk)}],
        )
        ProfileAvatar.objects.create(user=owner, image=b'a' * 10)

    def test_reports_only_stored_bytes_including_hidden_and_linked_media(self):
        with patch('gallery.storage.shutil.disk_usage', return_value=SimpleNamespace(free=124, total=1000)):
            usage = storage_snapshot()
        self.assertEqual(usage['usedBytes'], 150)
        self.assertEqual(usage['galleryBytes'], 90)
        self.assertEqual(usage['chatBytes'], 50)
        self.assertEqual(usage['avatarBytes'], 10)
        self.assertEqual(usage['photoBytes'], 40)
        self.assertEqual(usage['videoBytes'], 110)
        self.assertEqual(usage['limitBytes'], 200)
        self.assertEqual(usage['diskFreeBytes'], 124)
        self.assertEqual(usage['diskTotalBytes'], 1000)
        self.assertEqual(usage['reserveBytes'], 50)
        self.assertEqual(usage['diskGuardActive'], connection.vendor == 'sqlite')
        self.assertEqual(usage['practicalRemainingBytes'], 37 if connection.vendor == 'sqlite' else 50)

    def test_quota_accepts_exact_capacity_and_allows_nongrowing_replacement(self):
        with patch('gallery.storage.shutil.disk_usage', return_value=SimpleNamespace(free=1000, total=1000)):
            self.assertIsNone(check_media_storage(50))
            self.assertEqual(check_media_storage(51)[0], 'server_media_limit')
            with override_settings(MEDIA_SERVER_BYTES=100):
                self.assertIsNone(check_media_storage(0, write_bytes=15))
                self.assertIsNone(check_media_storage(-5, write_bytes=10))

    def test_disk_guard_checks_actual_write_size_and_handles_unavailable_measurement(self):
        if connection.vendor != 'sqlite':
            self.skipTest('The disk reserve applies to the local SQLite database.')
        disk = SimpleNamespace(free=124, total=1000)
        with patch('gallery.storage.shutil.disk_usage', return_value=disk):
            self.assertIsNone(check_media_storage(0, write_bytes=37))
            self.assertEqual(check_media_storage(-5, write_bytes=38)[0], 'server_disk_low')
        with patch('gallery.storage.shutil.disk_usage', side_effect=OSError):
            self.assertEqual(check_media_storage(10)[0], 'server_disk_low')
            self.assertIsNone(check_media_storage(0))
            usage = storage_snapshot()
            self.assertIsNone(usage['diskFreeBytes'])
            self.assertIsNone(usage['practicalRemainingBytes'])
            self.assertEqual(usage['usedBytes'], 150)

    def test_missing_gate_is_restored_in_transaction(self):
        MediaStorageGate.objects.all().delete()
        with transaction.atomic():
            lock_media_storage()
            lock_media_storage()
        self.assertEqual(list(MediaStorageGate.objects.values_list('pk', flat=True)), [1])
