import uuid
from base64 import b64decode
from datetime import date

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import Client, TestCase, override_settings

from diary.models import Trip
from .models import Photo
from .views import MAX_BYTES


# A 2×2 JPEG generated for testing. It contains no external data.
JPEG = b64decode(
    '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsL'
    'EBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQU'
    'FBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAACAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcI'
    'CQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRol'
    'JicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ip'
    'qrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAA'
    'AAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLR'
    'ChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaX'
    'mJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEA'
    'PwD8rbi4lu55J55HmmlYu8kjFmdickknkknvRRRVS3ZlR/hx9Ef/2Q=='
)
PHOTOS = '/api/gallery/photos'
# Container headers with a trailing payload for exercising MIME detection and byte ranges.
MP4 = b'\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isommp41\x00\x00\x00\x0cmdatdata'
WEBM = b'\x1a\x45\xdf\xa3\x87\x42\x82\x84webm\x18\x53\x80\x67\xff'
MOV = MP4.replace(b'isom', b'qt  ')


class GalleryTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.owner = get_user_model().objects.create_user(email='owner@example.test')
        cls.other = get_user_model().objects.create_user(email='other@example.test')
        cls.trip = Trip.objects.create(owner=cls.owner, place='Река Ола', date=date(2026, 6, 12))

    def setUp(self):
        self.client.force_login(self.owner)
        self.photo_id = uuid.uuid4()

    def url(self, action):
        return f'{PHOTOS}/{self.photo_id}/{action}'

    def upload(self, *, client=None, trip=None, content=JPEG, caption='Вечер на реке', photo_id=None, standalone=False):
        return (client or self.client).post(PHOTOS, {
            'photoId': str(photo_id or self.photo_id),
            **({} if standalone else {'tripId': str(trip or self.trip.uuid)}),
            'caption': caption,
            'image': SimpleUploadedFile('river.jpg', content, content_type='image/jpeg'),
        })

    def upload_video(self, *, content=MP4, photo_id=None, trip=None, standalone=False):
        return self.client.post(PHOTOS, {
            'photoId': str(photo_id or self.photo_id),
            **({} if standalone else {'tripId': str(trip or self.trip.uuid)}),
            'caption': 'Улов на видео',
            'video': SimpleUploadedFile('river.bin', content, content_type='application/octet-stream'),
        })

    def test_retries_create_one_photo_and_allow_caption_edit(self):
        first = self.upload()
        self.assertEqual(first.status_code, 201)
        self.assertEqual(first.json()['photo']['tripName'], 'Река Ола')
        self.assertEqual(self.upload(caption='Повтор').status_code, 200)
        self.assertEqual(Photo.objects.count(), 1)
        self.assertEqual(Photo.objects.get().caption, 'Вечер на реке')
        update = self.client.post(self.url('caption'), {'caption': ' Окунь '}, content_type='application/json')
        self.assertEqual(update.status_code, 200)
        self.assertEqual(update.json()['photo']['caption'], 'Окунь')
        image = self.client.get(self.url('image'))
        self.assertEqual(image['Content-Type'], 'image/jpeg')
        self.assertEqual(image.content, JPEG)

    def test_other_accounts_cannot_read_or_change_images(self):
        self.assertEqual(self.upload().status_code, 201)
        stranger = Client()
        self.assertEqual(stranger.get(PHOTOS).status_code, 401)
        stranger.force_login(self.other)
        self.assertEqual(stranger.get(PHOTOS).json()['photos'], [])
        self.assertEqual(stranger.get(self.url('image')).status_code, 404)
        self.assertEqual(stranger.post(self.url('caption'), {'caption': 'Чужая подпись'}, content_type='application/json').status_code, 404)
        self.assertEqual(stranger.post(self.url('delete'), {}, content_type='application/json').status_code, 200)
        self.assertTrue(Photo.objects.filter(pk=self.photo_id).exists())
        self.assertEqual(self.client.get(PHOTOS, headers={'X-Gallery-User': self.other.pk}).status_code, 401)

    def test_upload_waits_for_trip(self):
        missing = uuid.uuid4()
        response = self.upload(trip=missing)
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.json()['error'], 'trip_pending')
        Trip.objects.create(owner=self.owner, uuid=missing, place='Река')
        self.assertEqual(self.upload(trip=missing).status_code, 201)

    def test_photo_validation(self):
        self.assertEqual(self.upload(content=b'<svg/>').status_code, 400)
        self.assertEqual(self.upload(content=b'A' * (MAX_BYTES + 1)).status_code, 400)
        self.assertEqual(self.upload(caption='я' * 161).status_code, 400)

    def test_deleted_trip_hides_its_photos(self):
        self.assertEqual(self.upload().status_code, 201)
        Trip.objects.filter(pk=self.trip.pk).update(deleted=True)
        self.assertEqual(self.client.get(PHOTOS).json()['photos'], [])
        self.assertEqual(self.client.get(PHOTOS + '?media=1').json()['usedBytes'], 0)
        self.assertEqual(self.client.get(self.url('image')).status_code, 404)
        self.assertEqual(self.upload().status_code, 410)

    def test_delete_is_idempotent_and_requires_csrf(self):
        protected = Client(enforce_csrf_checks=True)
        protected.force_login(self.owner)
        self.assertEqual(self.upload(client=protected).status_code, 403)
        self.assertEqual(self.upload().status_code, 201)
        for _ in range(2):
            response = self.client.post(self.url('delete'), {}, content_type='application/json')
            self.assertEqual(response.status_code, 200)
        self.assertEqual(Photo.objects.count(), 0)

    def test_delayed_upload_cannot_restore_removed_photo(self):
        removed = self.client.post(self.url('delete'), {}, content_type='application/json')
        self.assertEqual(removed.status_code, 200)
        delayed = self.upload()
        self.assertEqual(delayed.status_code, 410)
        self.assertEqual(delayed.json()['error'], 'photo_deleted')
        self.assertEqual(Photo.objects.count(), 0)

    def test_mixed_gallery_is_opt_in_and_video_retries_are_idempotent(self):
        jpeg_id = uuid.uuid4()
        self.assertEqual(self.upload(photo_id=jpeg_id).status_code, 201)
        uploaded = self.upload_video()
        self.assertEqual(uploaded.status_code, 201)
        video = uploaded.json()['photo']
        self.assertEqual(video['kind'], 'video')
        self.assertEqual(video['contentType'], 'video/mp4')
        retry = self.upload_video()
        self.assertEqual(retry.status_code, 200)
        self.assertEqual(retry.json()['photo'], video)
        self.assertEqual(self.upload().status_code, 409)
        self.assertEqual(Photo.objects.count(), 2)

        photos = self.client.get(PHOTOS).json()['photos']
        self.assertEqual([(photo['id'], photo['kind']) for photo in photos], [(str(jpeg_id), 'photo')])
        attachments = self.client.get(PHOTOS + '?media=1').json()['photos']
        self.assertEqual({item['kind'] for item in attachments}, {'photo', 'video'})

        edited = self.client.post(self.url('caption'), {'caption': 'На реке'}, content_type='application/json')
        self.assertEqual(edited.json()['photo']['caption'], 'На реке')
        self.assertEqual(edited.json()['photo']['kind'], 'video')
        self.assertEqual(self.client.post(self.url('delete'), {}, content_type='application/json').status_code, 200)
        self.assertEqual(self.client.get(self.url('image')).status_code, 404)
        self.assertEqual(self.upload_video().status_code, 410)

    def test_video_is_private_and_supports_byte_ranges(self):
        self.assertEqual(self.upload_video(content=WEBM).json()['photo']['contentType'], 'video/webm')
        url = self.url('image')
        size = len(WEBM)

        full = self.client.get(url)
        self.assertEqual(full.status_code, 200)
        self.assertEqual(full.content, WEBM)
        self.assertEqual(full['Content-Type'], 'video/webm')
        self.assertEqual(full['Content-Length'], str(size))
        self.assertEqual(full['Accept-Ranges'], 'bytes')
        self.assertIn('no-store', full['Cache-Control'])
        self.assertEqual(full['X-Content-Type-Options'], 'nosniff')

        cases = [
            ('bytes=2-5', WEBM[2:6], f'bytes 2-5/{size}'),
            ('bytes=2-', WEBM[2:], f'bytes 2-{size - 1}/{size}'),
            ('bytes=-3', WEBM[-3:], f'bytes {size - 3}-{size - 1}/{size}'),
            ('bytes=0-999', WEBM, f'bytes 0-{size - 1}/{size}'),
        ]
        for header, content, content_range in cases:
            with self.subTest(range=header):
                partial = self.client.get(url, headers={'Range': header})
                self.assertEqual(partial.status_code, 206)
                self.assertEqual(partial.content, content)
                self.assertEqual(partial['Content-Length'], str(len(content)))
                self.assertEqual(partial['Content-Range'], content_range)

        missing = self.client.get(url, headers={'Range': f'bytes={size}-'})
        self.assertEqual(missing.status_code, 416)
        self.assertEqual(missing['Content-Range'], f'bytes */{size}')
        self.assertEqual(missing['Content-Length'], '0')
        head = self.client.head(url)
        self.assertEqual(head.status_code, 200)
        self.assertEqual(head.content, b'')
        self.assertEqual(head['Content-Length'], str(size))

        stranger = Client()
        self.assertEqual(stranger.get(url, headers={'Range': 'bytes=0-1'}).status_code, 401)
        stranger.force_login(self.other)
        self.assertEqual(stranger.get(url, headers={'Range': 'bytes=0-1'}).status_code, 404)
        self.assertEqual(self.client.get(url, headers={'X-Gallery-User': str(self.other.pk)}).status_code, 401)

    def test_video_format_and_file_size_limit(self):
        for content in (b'<html>fake</html>', JPEG, MP4[:24], WEBM.replace(b'webm', b'other')):
            with self.subTest(content=content[:12]):
                self.assertEqual(self.upload_video(content=content).json()['error'], 'invalid_video')
        with override_settings(MAX_TRIP_VIDEO_BYTES=len(MP4) - 1):
            self.assertEqual(self.upload_video().json()['error'], 'invalid_video')

        response = self.upload_video(content=MOV, standalone=True)
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json()['photo']['contentType'], 'video/quicktime')
        self.assertEqual(self.client.get(self.url('image'))['Content-Type'], 'video/quicktime')

    def test_gallery_accepts_standalone_private_attachments(self):
        result = self.upload(standalone=True)
        self.assertEqual(result.status_code, 201)
        photo = result.json()['photo']
        self.assertEqual((photo['tripId'], photo['tripName'], photo['tripDate']), (None, None, None))
        self.assertEqual(photo['sizeBytes'], len(JPEG))
        self.assertEqual(self.client.get(self.url('image')).content, JPEG)
        self.assertEqual(self.upload(standalone=True).status_code, 200)
        self.assertEqual(self.client.get(PHOTOS).json()['photos'], [])

        gallery = self.client.get(PHOTOS + '?media=1').json()
        self.assertEqual(gallery['photos'], [photo])
        self.assertEqual(gallery['usedBytes'], len(JPEG))
        stranger = Client()
        stranger.force_login(self.other)
        self.assertEqual(stranger.get(self.url('image')).status_code, 404)
        self.assertEqual(stranger.get(PHOTOS + '?media=1').json()['usedBytes'], 0)

    def test_quota_counts_bytes_across_gallery_and_trip_files(self):
        with override_settings(MEDIA_ACCOUNT_BYTES=len(JPEG) + len(MP4)):
            self.assertEqual(self.upload(standalone=True).status_code, 201)
            self.assertEqual(self.upload_video(photo_id=uuid.uuid4()).status_code, 201)
            denied = self.upload_video(photo_id=uuid.uuid4())
            self.assertEqual(denied.status_code, 409)
            self.assertEqual(denied.json()['error'], 'media_quota')
            self.assertEqual(self.upload(standalone=True).status_code, 200)
            full = self.client.get(PHOTOS + '?media=1').json()
            self.assertEqual(full['usedBytes'], full['limitBytes'])
            self.assertEqual(self.client.post(self.url('delete'), {}, content_type='application/json').status_code, 200)
            self.assertEqual(self.upload_video(photo_id=uuid.uuid4(), standalone=True).status_code, 201)

    def test_quantity_is_unlimited_within_byte_quota(self):
        with override_settings(MEDIA_ACCOUNT_BYTES=13 * len(JPEG) + 4 * len(MP4)):
            for _ in range(13):
                self.assertEqual(self.upload(photo_id=uuid.uuid4()).status_code, 201)
            for _ in range(4):
                self.assertEqual(self.upload_video(photo_id=uuid.uuid4()).status_code, 201)
        self.assertEqual(Photo.objects.filter(owner=self.owner, trip=self.trip).count(), 17)
