from collections import namedtuple
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from unittest.mock import patch
from uuid import uuid4

from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import connections
from django.test import Client, TestCase, TransactionTestCase, override_settings

from clubs.models import ChatAttachment, Club, Membership
from gallery.models import Photo
from gallery.tests import JPEG, MP4

from .models import ProfileAvatar, User


GALLERY = '/api/gallery/photos'
AVATAR = '/api/profile/avatar'
DISK_RESERVE = 1024 * 1024
DISK_TOTAL = 16 * DISK_RESERVE
DiskUsage = namedtuple('DiskUsage', 'total used free')


def post_json(client, url, payload=None):
    return client.post(url, payload or {}, content_type='application/json')


def gallery_upload(client, media_id=None):
    return client.post(GALLERY, {
        'photoId': str(media_id or uuid4()),
        'image': SimpleUploadedFile('photo.jpg', JPEG, content_type='image/jpeg'),
    })


def chat_url(club, action):
    return f'/api/channels/{club.pk}/{action}'


def chat_upload(client, club, nonce=None, *, video=False):
    field, name, content, mime = ('video', 'video.mp4', MP4, 'video/mp4') if video else (
        'image', 'photo.jpg', JPEG, 'image/jpeg')
    return client.post(chat_url(club, 'upload'), {
        'nonce': str(nonce or uuid4()), field: SimpleUploadedFile(name, content, content_type=mime),
    })


def avatar_upload(client, user, image=JPEG):
    return client.post(AVATAR, {
        'userId': str(user.pk),
        'image': SimpleUploadedFile('avatar.jpg', image, content_type='image/jpeg'),
    })


@override_settings(MEDIA_DISK_RESERVE_BYTES=0)
class MediaStorageEndpointTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.owner = User.objects.create_user('quota-owner@example.test')
        cls.member = User.objects.create_user('quota-member@example.test')
        cls.club = Club.objects.create(owner=cls.owner, name='У озера')
        cls.member_channel = Club.objects.create(owner=cls.member, name='У реки')
        Membership.objects.bulk_create([
            Membership(club=cls.club, user=cls.owner),
            Membership(club=cls.club, user=cls.member),
            Membership(club=cls.member_channel, user=cls.member),
        ])

    def setUp(self):
        self.client.force_login(self.owner)
        self.member_client = Client()
        self.member_client.force_login(self.member)

    def assert_quota_error(self, response, code='server_media_limit'):
        self.assertEqual(response.status_code, 409)
        error = response.json()
        self.assertEqual(error['error'], code)
        self.assertTrue(error['message'].strip())

    @override_settings(MEDIA_SERVER_BYTES=2 * len(JPEG) + len(MP4))
    def test_gallery_chat_and_avatars_for_different_users_share_server_quota(self):
        media_id, nonce = uuid4(), uuid4()
        self.assertEqual(gallery_upload(self.client, media_id).status_code, 201)
        message = chat_upload(self.member_client, self.member_channel, nonce, video=True)
        self.assertEqual(message.status_code, 201)
        self.assertEqual(avatar_upload(self.member_client, self.member).status_code, 200)

        self.assert_quota_error(gallery_upload(self.member_client))
        self.assert_quota_error(chat_upload(self.client, self.club))
        self.assert_quota_error(avatar_upload(self.client, self.owner))
        self.assertEqual(gallery_upload(self.client, media_id).status_code, 200)
        retry = chat_upload(self.member_client, self.member_channel, nonce, video=True)
        self.assertEqual(retry.status_code, 200)
        self.assertEqual(retry.json()['message']['id'], message.json()['message']['id'])
        self.assertEqual(retry.json()['message']['attachments'], message.json()['message']['attachments'])

        reference = post_json(self.client, chat_url(self.club, 'send'), {
            'nonce': str(uuid4()), 'mediaIds': [str(media_id)],
        })
        self.assertEqual(reference.status_code, 201)
        url = reference.json()['message']['attachments'][0]['url']
        self.assertEqual(self.member_client.get(url).content, JPEG)
        self.assertEqual(Photo.objects.count(), 1)
        self.assertEqual(ChatAttachment.objects.count(), 1)
        self.assertEqual(ProfileAvatar.objects.count(), 1)

    @override_settings(MEDIA_SERVER_BYTES=len(JPEG))
    def test_deleting_gallery_chat_and_avatar_files_releases_server_quota(self):
        media_id = uuid4()
        self.assertEqual(gallery_upload(self.client, media_id).status_code, 201)
        self.assert_quota_error(chat_upload(self.member_client, self.member_channel))
        self.assertEqual(post_json(self.client, f'{GALLERY}/{media_id}/delete').status_code, 200)

        result = chat_upload(self.member_client, self.member_channel)
        self.assertEqual(result.status_code, 201)
        message_id = result.json()['message']['id']
        self.assert_quota_error(avatar_upload(self.client, self.owner))
        url = chat_url(self.member_channel, f'messages/{message_id}/delete-attachment')
        self.assertEqual(post_json(self.member_client, url).status_code, 200)

        self.assertEqual(avatar_upload(self.client, self.owner).status_code, 200)
        self.assert_quota_error(gallery_upload(self.member_client))
        removed = post_json(self.client, f'{AVATAR}/remove', {'userId': str(self.owner.pk)})
        self.assertEqual(removed.status_code, 200)
        self.assertEqual(gallery_upload(self.member_client).status_code, 201)

    @override_settings(MEDIA_SERVER_BYTES=len(JPEG))
    def test_replacing_avatar_checks_net_change_and_preserves_current_file_on_rejection(self):
        first = avatar_upload(self.client, self.owner)
        self.assertEqual(first.status_code, 200)
        replacement = avatar_upload(self.client, self.owner)
        self.assertEqual(replacement.status_code, 200)
        url = replacement.json()['user']['avatarUrl']
        self.assertNotEqual(url, first.json()['user']['avatarUrl'])

        # Insert a valid JPEG comment after the start marker to make a larger image.
        larger_image = JPEG[:2] + b'\xff\xfe\x00\x06test' + JPEG[2:]
        self.assert_quota_error(avatar_upload(self.client, self.owner, larger_image))
        self.assertEqual(self.client.get(url).content, JPEG)
        self.assertEqual(self.client.get('/api/session').json()['user']['avatarUrl'], url)

    @override_settings(MEDIA_SERVER_BYTES=DISK_TOTAL, MEDIA_DISK_RESERVE_BYTES=DISK_RESERVE)
    @patch('gallery.storage.shutil.disk_usage')
    def test_disk_reserve_guards_each_upload_and_does_not_consume_quota(self, disk_usage):
        # Keep the reserve plus space for the SQLite write and WAL, minus one byte.
        free = DISK_RESERVE + 2 * len(JPEG) - 1
        disk_usage.return_value = DiskUsage(DISK_TOTAL, DISK_TOTAL - free, free)
        self.assert_quota_error(gallery_upload(self.client), 'server_disk_low')
        self.assert_quota_error(chat_upload(self.member_client, self.member_channel), 'server_disk_low')
        self.assert_quota_error(avatar_upload(self.client, self.owner), 'server_disk_low')
        self.assertFalse(Photo.objects.exists())
        self.assertFalse(ChatAttachment.objects.exists())
        self.assertFalse(ProfileAvatar.objects.exists())

        free += 1
        disk_usage.return_value = DiskUsage(DISK_TOTAL, DISK_TOTAL - free, free)
        self.assertEqual(gallery_upload(self.client).status_code, 201)


@override_settings(MEDIA_SERVER_BYTES=len(JPEG), MEDIA_DISK_RESERVE_BYTES=0)
class MediaStorageConcurrentUploadTest(TransactionTestCase):
    def test_two_accounts_cannot_commit_uploads_past_quota(self):
        owner = User.objects.create_user('quota-race-owner@example.test')
        member = User.objects.create_user('quota-race-member@example.test')
        club = Club.objects.create(owner=member, name='Проверка лимита')
        Membership.objects.create(club=club, user=member)
        self.client.force_login(owner)
        member_client = Client()
        member_client.force_login(member)
        ready = Barrier(2, timeout=5)

        def upload(operation):
            try:
                ready.wait()
                return operation().status_code
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=2) as workers:
            photo = workers.submit(upload, lambda: gallery_upload(self.client))
            message = workers.submit(upload, lambda: chat_upload(member_client, club))
            statuses = sorted((photo.result(timeout=15), message.result(timeout=15)))

        self.assertEqual(statuses[0], 201)
        self.assertIn(statuses[1], [409, 503])
        self.assertEqual(Photo.objects.count() + ChatAttachment.objects.count(), 1)
        retry = chat_upload(member_client, club) if Photo.objects.exists() else gallery_upload(self.client)
        self.assertEqual(retry.status_code, 409)
        self.assertEqual(retry.json()['error'], 'server_media_limit')
