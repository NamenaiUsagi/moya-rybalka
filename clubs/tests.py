from datetime import date
import json
import uuid

from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import connection
from django.db.migrations.executor import MigrationExecutor
from django.test import Client, TestCase, TransactionTestCase, override_settings

from diary.models import Catch, Trip, User
from diary.site_admin_actions import delete_account, delete_messages
from gallery.models import Photo
from gallery.tests import JPEG, MP4

from .models import ChatAttachment, Club, Membership, Message


class ChannelTests(TestCase):
    prefix = '/api/channels/'

    @classmethod
    def setUpTestData(cls):
        cls.owner = User.objects.create_user('organizer@example.com')
        cls.friend = User.objects.create_user('friend@example.com', first_name='Алексей')
        cls.stranger = User.objects.create_user('stranger@example.com')

    def setUp(self):
        self.owner_client = Client()
        self.owner_client.force_login(self.owner)
        self.friend_client = Client()
        self.friend_client.force_login(self.friend)
        self.stranger_client = Client()
        self.stranger_client.force_login(self.stranger)

    def post(self, client, endpoint, **data):
        return client.post(self.prefix + endpoint, data, content_type='application/json')

    def upload(self, client, club, *, nonce=None, text='', field='video', content=MP4):
        return client.post(f'{self.prefix}{club}/upload', {
            'nonce': str(nonce or uuid.uuid4()), 'text': text,
            field: SimpleUploadedFile('attachment.mp4' if field == 'video' else 'attachment.jpg', content),
        })

    def photo(self, owner, content=JPEG, **kwargs):
        return Photo.objects.create(owner=owner, content=content, size_bytes=len(content), **kwargs)

    def create(self, visibility='invite', name='У реки', **extra):
        request = {'nonce': str(uuid.uuid4()), 'name': name, 'visibility': visibility, **extra}
        response = self.post(self.owner_client, 'create', **request)
        self.assertEqual(response.status_code, 201)
        return response.json()['id']

    def test_only_public_and_invite_access_modes_are_available(self):
        declined = self.post(self.owner_client, 'create', nonce=str(uuid.uuid4()),
                             name='На выходных', visibility='friends')
        self.assertEqual(declined.status_code, 400)
        club = self.create(name='На выходных')
        detail = self.owner_client.get(f'{self.prefix}{club}/').json()
        self.assertNotIn('kind', detail['club'])
        self.assertNotIn('kind', self.owner_client.get(self.prefix).json()['clubs'][0])
        self.assertTrue(detail['club']['isOwner'])
        self.assertTrue(detail['club']['isMember'])
        self.assertEqual(detail['club']['memberCount'], 1)
        self.assertEqual(self.post(self.owner_client, f'{club}/invite', email=self.friend.email).status_code, 404)
        sent = self.post(self.owner_client, f'{club}/send', text='Привет!', nonce=str(uuid.uuid4()))
        self.assertEqual(sent.status_code, 201)

    def test_nickname_change_invalidates_member_stamp_and_updates_author(self):
        club = self.create('public')
        self.assertEqual(self.post(self.friend_client, 'join', id=club).status_code, 200)
        self.assertEqual(self.post(self.owner_client, f'{club}/send', text='Привет!', nonce=str(uuid.uuid4())).status_code, 201)
        endpoint = f'{self.prefix}{club}/'
        previous = self.friend_client.get(endpoint).json()

        response = self.owner_client.post('/api/profile/nickname', {
            'userId': str(self.owner.pk), 'nickname': 'Рыбак с Олы',
        }, content_type='application/json')
        self.assertEqual(response.status_code, 200)
        current = self.friend_client.get(endpoint, {
            'members': previous['memberStamp'], 'after': previous['messages'][-1]['id'],
        }).json()
        self.assertNotEqual(current['memberStamp'], previous['memberStamp'])
        self.assertIn('Рыбак с Олы', [member['name'] for member in current['members']])
        self.assertEqual(current['messages'], [])
        self.assertEqual(self.friend_client.get(endpoint).json()['messages'][-1]['author'], 'Рыбак с Олы')

    def test_avatar_changes_update_member_stamp_and_message_author(self):
        club = self.create('public')
        self.assertEqual(self.post(self.friend_client, 'join', id=club).status_code, 200)
        endpoint = f'{self.prefix}{club}/'
        version = uuid.uuid4()
        User.objects.filter(pk=self.friend.pk).update(avatar_version=version)
        initial_url = f'/api/profile/avatar/{self.friend.pk}/{version}'
        Message.objects.create(club_id=club, author=self.friend, nonce=uuid.uuid4(), text='Привет!')

        before = self.owner_client.get(endpoint).json()
        self.assertEqual(before['members'][1]['avatarUrl'], initial_url)
        self.assertEqual(before['messages'][0]['avatarUrl'], initial_url)

        replacement = uuid.uuid4()
        User.objects.filter(pk=self.friend.pk).update(avatar_version=replacement)
        after = self.owner_client.get(endpoint, {
            'members': before['memberStamp'], 'after': before['messages'][0]['id'],
        }).json()
        self.assertNotEqual(after['memberStamp'], before['memberStamp'])
        replacement_url = f'/api/profile/avatar/{self.friend.pk}/{replacement}'
        self.assertEqual(after['members'][1]['avatarUrl'], replacement_url)
        self.assertEqual(after['messages'], [])
        self.assertEqual(self.owner_client.get(endpoint).json()['messages'][0]['avatarUrl'], replacement_url)

        preview = self.stranger_client.get(endpoint).json()
        self.assertEqual(preview['members'], [])
        self.assertIsNone(preview['messages'][0]['avatarUrl'])
        self.assertEqual(self.post(self.owner_client, f'{club}/remove', userId=str(self.friend.pk)).status_code, 200)
        self.assertIsNone(self.owner_client.get(endpoint).json()['messages'][0]['avatarUrl'])

    def test_public_catalog_can_be_read_before_subscribing(self):
        public = self.create('public', 'Друзья Олы')
        hidden = self.create('invite', 'По коду')

        catalog = self.stranger_client.get(self.prefix + '?q=Олы').json()
        self.assertEqual([entry['id'] for entry in catalog['catalog']], [public])
        self.assertEqual(catalog['clubs'], [])
        post = self.post(self.owner_client, f'{public}/send', text='Новости', nonce=str(uuid.uuid4()))
        public_preview = self.stranger_client.get(f'{self.prefix}{public}/').json()
        self.assertFalse(public_preview['club']['isMember'])
        self.assertFalse(public_preview['club']['isOwner'])
        self.assertEqual(public_preview['club']['memberCount'], 1)
        self.assertEqual(public_preview['members'], [])
        self.assertEqual(public_preview['messages'], [post.json()['message']])
        self.assertEqual(Client().get(f'{self.prefix}{public}/').status_code, 401)
        self.assertEqual(self.stranger_client.get(f'{self.prefix}{hidden}/').status_code, 404)
        detail = self.owner_client.get(f'{self.prefix}{public}/').json()
        poll = f'{self.prefix}{public}/?members={detail["memberStamp"]}'
        self.assertIsNone(self.owner_client.get(poll).json()['members'])
        self.assertEqual(self.post(self.stranger_client, 'join', id=hidden).status_code, 404)
        for _ in range(2):
            self.assertEqual(self.post(self.stranger_client, 'join', id=public).status_code, 200)
        self.assertEqual(Membership.objects.filter(club_id=public).count(), 2)
        self.assertEqual(len(self.owner_client.get(poll).json()['members']), 2)
        joined = self.stranger_client.get(f'{self.prefix}{public}/').json()
        self.assertTrue(joined['club']['isMember'])
        self.assertEqual(joined['club']['memberCount'], 2)
        self.assertEqual(self.stranger_client.get(f'/api/clubs/{public}/').json(), joined)

    def test_invite_code_removal_and_member_privacy(self):
        club = self.create()
        detail_url = f'{self.prefix}{club}/'
        code = self.owner_client.get(detail_url).json()['club']['inviteCode']
        self.assertEqual(self.post(self.friend_client, 'join', code=code).status_code, 200)
        member_detail = self.friend_client.get(detail_url).json()
        self.assertNotIn('inviteCode', member_detail['club'])
        self.assertNotIn(self.owner.email, json.dumps(member_detail))
        self.assertEqual(member_detail['members'][1]['name'], 'Алексей')
        forbidden = self.post(self.friend_client, club + '/remove', userId=str(self.owner.pk))
        self.assertEqual(forbidden.status_code, 404)
        removed = self.post(self.owner_client, club + '/remove', userId=str(self.friend.pk))
        self.assertEqual(removed.status_code, 200)
        self.assertEqual(self.friend_client.get(detail_url).status_code, 404)
        self.assertEqual(self.post(self.friend_client, 'join', code=code).status_code, 404)
        self.assertNotEqual(self.owner_client.get(detail_url).json()['club']['inviteCode'], code)

    def test_subscriber_can_leave_without_revoking_the_invite_code(self):
        for visibility in ('public', 'invite'):
            with self.subTest(visibility=visibility):
                club = self.create(visibility)
                code = Club.objects.get(pk=club).invite_code
                lookup = {'id': club} if visibility == 'public' else {'code': code}
                self.assertEqual(self.post(self.friend_client, 'join', **lookup).status_code, 200)
                self.assertEqual(self.post(self.owner_client, f'{club}/leave').status_code, 400)
                for _ in range(2):
                    self.assertEqual(self.post(self.friend_client, f'{club}/leave').status_code, 200)
                preview = self.friend_client.get(f'{self.prefix}{club}/')
                if visibility == 'public':
                    self.assertFalse(preview.json()['club']['isMember'])
                else:
                    self.assertEqual(preview.status_code, 404)
                self.assertEqual(self.post(self.friend_client, 'join', **lookup).status_code, 200)

    def test_send_is_idempotent_and_pages_in_order(self):
        club = self.create()
        code = Club.objects.get(pk=club).invite_code
        self.post(self.friend_client, 'join', code=code)
        endpoint = f'{club}/send'
        payload = {'text': 'Привет! \n В субботу едем?', 'nonce': str(uuid.uuid4())}
        self.assertEqual(self.post(self.stranger_client, endpoint, **payload).status_code, 404)
        self.assertEqual(self.post(self.friend_client, endpoint, **payload).status_code, 404)
        first = self.post(self.owner_client, endpoint, **payload)
        repeat = self.post(self.owner_client, endpoint, **payload)
        self.assertEqual(first.status_code, 201)
        self.assertEqual(first.json(), repeat.json())
        Message.objects.bulk_create([
            Message(club_id=club, author=self.owner, nonce=uuid.uuid4(), text=f'Сообщение {number}')
            for number in range(43)
        ])
        detail = self.owner_client.get(f'{self.prefix}{club}/').json()
        self.assertEqual(len(detail['messages']), 40)
        self.assertTrue(detail['hasMore'])
        first_visible = detail['messages'][0]['id']
        history = self.owner_client.get(f'{self.prefix}{club}/?before={first_visible}').json()
        self.assertEqual(len(history['messages']), 4)
        self.assertEqual(history['messages'][0]['text'], payload['text'])
        latest = self.owner_client.get(f'{self.prefix}{club}/?after={first_visible}').json()
        self.assertEqual(latest['messages'], detail['messages'][1:])

    def test_share_only_owned_synced_trip_as_private_field_free_snapshot(self):
        club = self.create()
        code = Club.objects.get(pk=club).invite_code
        self.post(self.friend_client, 'join', code=code)
        trip = Trip.objects.create(
            owner=self.owner, place='Ола', date=date(2026, 10, 10), had_catch=True,
            notes='Личные заметки', gear='Спиннинг', latitude='59.5904', longitude='151.3047',
        )
        Catch.objects.create(trip=trip, species='Окунь', quantity=3, mass_kg='0.900', position=0)
        payload = {'tripId': str(trip.uuid), 'nonce': str(uuid.uuid4())}
        self.assertEqual(self.post(self.friend_client, f'{club}/share', **payload).status_code, 404)
        original = self.post(self.owner_client, f'{club}/share', **payload)
        self.assertEqual(original.status_code, 201)
        self.assertEqual(original.json()['message']['trip'], {
            'place': 'Ола', 'date': '2026-10-10', 'hadCatch': True,
            'catches': [{'species': 'Окунь', 'quantity': 3, 'massKg': '0.900'}],
        })
        Trip.objects.filter(pk=trip.pk).update(deleted=True, place='Изменено')
        repeated = self.post(self.owner_client, f'{club}/share', **payload)
        self.assertEqual(original.json(), repeated.json())
        detail = self.friend_client.get(f'{self.prefix}{club}/').json()
        self.assertEqual(detail['messages'], [original.json()['message']])
        self.assertEqual(self.stranger_client.get(f'{self.prefix}{club}/').status_code, 404)

    def test_shared_trip_attachments_are_confined_to_the_private_channel(self):
        club = self.create()
        other_club = self.create()
        for group in (club, other_club):
            code = Club.objects.get(pk=group).invite_code
            self.assertEqual(self.post(self.friend_client, 'join', code=code).status_code, 200)
        trip = Trip.objects.create(owner=self.owner, place='Ола', date=date(2026, 10, 10))
        other_trip = Trip.objects.create(owner=self.owner, place='Яна', date=date(2026, 10, 11))
        photo = self.photo(self.owner, trip=trip, caption='Окунь', content=b'test-photo')
        video = self.photo(
            self.owner, trip=trip, caption='У реки', content=b'test-video', media_type='video/mp4',
        )
        private_photo = self.photo(self.owner, trip=other_trip, content=b'private-photo')

        shared = self.post(self.owner_client, f'{club}/share', tripId=str(trip.uuid), nonce=str(uuid.uuid4()))
        self.assertEqual(shared.status_code, 201)
        message = shared.json()['message']
        self.assertNotIn('sourceTripId', message['trip'])
        self.assertEqual(self.friend_client.get(f'{self.prefix}{club}/').json()['messages'], [message])
        media_path = f'{self.prefix}{club}/messages/{message["id"]}/media/'
        attachments = {item['id']: item for item in message['trip']['attachments']}
        self.assertEqual(attachments, {
            str(photo.pk): {'id': str(photo.pk), 'url': media_path + str(photo.pk), 'kind': 'photo', 'caption': 'Окунь'},
            str(video.pk): {'id': str(video.pk), 'url': media_path + str(video.pk), 'kind': 'video', 'caption': 'У реки'},
        })

        photo_url = attachments[str(photo.pk)]['url']
        video_url = attachments[str(video.pk)]['url']
        received = self.friend_client.get(photo_url)
        self.assertEqual(received.status_code, 200)
        self.assertEqual(received.headers['Content-Type'], 'image/jpeg')
        self.assertIn('no-store', received.headers['Cache-Control'])
        self.assertEqual(received.content, b'test-photo')

        partial = self.friend_client.get(video_url, HTTP_RANGE='bytes=0-3')
        self.assertEqual(partial.status_code, 206)
        self.assertEqual(partial.headers['Content-Type'], 'video/mp4')
        self.assertEqual(partial.headers['Content-Range'], 'bytes 0-3/10')
        self.assertEqual(partial.content, b'test')
        head = self.friend_client.head(video_url)
        self.assertEqual(head.status_code, 200)
        self.assertEqual(head.headers['Content-Length'], '10')
        self.assertEqual(head.content, b'')

        late_photo = self.photo(self.owner, trip=trip, content=b'late-photo')
        for url in (
            media_path + str(private_photo.pk), media_path + str(late_photo.pk),
            photo_url.replace(club, other_club, 1), f'/api/gallery/photos/{photo.pk}/image',
        ):
            self.assertEqual(self.friend_client.get(url).status_code, 404)
        self.assertEqual(self.stranger_client.get(photo_url).status_code, 404)
        self.assertEqual(Client().get(photo_url).status_code, 401)

        self.assertEqual(self.post(
            self.owner_client, f'{club}/remove', userId=str(self.friend.pk),
        ).status_code, 200)
        self.assertEqual(self.friend_client.get(video_url).status_code, 404)
        deleted = self.owner_client.post(
            f'/api/gallery/photos/{photo.pk}/delete', {}, content_type='application/json',
        )
        self.assertEqual(deleted.status_code, 200)
        self.assertEqual(self.owner_client.get(photo_url).status_code, 404)
        trip.deleted = True
        trip.save(update_fields=('deleted',))
        self.assertEqual(self.owner_client.get(video_url).status_code, 404)

    def test_old_trip_message_does_not_expose_new_attachments(self):
        club = self.create()
        trip = Trip.objects.create(owner=self.owner, place='Ола', date=date(2026, 10, 10))
        snapshot = {'place': trip.place, 'date': trip.date.isoformat(), 'hadCatch': False, 'catches': []}
        message = Message.objects.create(club_id=club, author=self.owner, nonce=uuid.uuid4(), trip=snapshot)
        photo = self.photo(self.owner, trip=trip, content=b'test-photo')
        endpoint = f'{self.prefix}{club}/'
        self.assertEqual(self.owner_client.get(endpoint).json()['messages'][0]['trip'], snapshot)
        self.assertEqual(self.owner_client.get(f'{endpoint}messages/{message.pk}/media/{photo.pk}').status_code, 404)

    def test_device_upload_is_owner_only_idempotent_and_outside_gallery(self):
        club = self.create('public')
        self.assertEqual(self.post(self.friend_client, 'join', id=club).status_code, 200)
        nonce = uuid.uuid4()
        self.assertEqual(self.upload(self.stranger_client, club, nonce=nonce).status_code, 404)
        self.assertEqual(self.upload(self.friend_client, club, nonce=nonce).status_code, 404)
        self.assertEqual(self.upload(self.owner_client, club, content=b'not a video').status_code, 400)
        uploaded_photo = self.upload(self.owner_client, club, field='image', content=JPEG)
        self.assertEqual(uploaded_photo.status_code, 201)
        photo_url = uploaded_photo.json()['message']['attachments'][0]['url']
        self.assertEqual(self.friend_client.get(photo_url).content, JPEG)
        first = self.upload(self.owner_client, club, nonce=nonce, text='Видео с Олы')
        self.assertEqual(first.status_code, 201)
        repeated = self.upload(self.owner_client, club, nonce=nonce, text='Видео с Олы')
        self.assertEqual(repeated.status_code, 200)
        self.assertEqual(first.json(), repeated.json())
        self.assertEqual(ChatAttachment.objects.count(), 2)
        message = first.json()['message']
        self.assertTrue(message['deviceUpload'])
        attachment = message['attachments'][0]
        self.assertEqual(attachment['contentType'], 'video/mp4')
        self.assertEqual(self.friend_client.get(f'{self.prefix}{club}/').json()['messages'][-1], message)
        received = self.friend_client.get(attachment['url'], HTTP_RANGE='bytes=4-7')
        self.assertEqual(received.status_code, 206)
        self.assertEqual(received.content, b'ftyp')
        self.assertEqual(self.stranger_client.get(attachment['url']).content, MP4)
        self.assertEqual(Client().get(attachment['url']).status_code, 401)
        self.assertEqual(self.friend_client.get(f'/api/gallery/photos/{attachment["id"]}/image').status_code, 404)
        self.assertEqual(self.owner_client.get('/api/gallery/photos?media=1').json()['photos'], [])
        self.assertEqual(self.post(self.owner_client, f'{club}/remove', userId=str(self.friend.pk)).status_code, 200)
        self.assertEqual(self.friend_client.get(attachment['url']).content, MP4)
        delete_messages(Message.objects.filter(pk=message['id']))
        self.assertEqual(ChatAttachment.objects.count(), 1)
        self.assertEqual(self.owner_client.get(attachment['url']).status_code, 404)

    def test_gallery_selection_allows_standalone_files_without_copying_content(self):
        club = self.create('public')
        self.assertEqual(self.post(self.friend_client, 'join', id=club).status_code, 200)
        trip = Trip.objects.create(owner=self.owner, place='Яна', date=date(2026, 10, 11))
        photo = self.photo(self.owner, caption='Лодка')
        video = self.photo(self.owner, trip=trip, content=MP4, caption='У берега', media_type='video/mp4')
        private = self.photo(self.friend)
        payload = {'nonce': str(uuid.uuid4()), 'mediaIds': [str(photo.pk), str(video.pk)]}
        forbidden = self.post(
            self.owner_client, f'{club}/send', **{**payload, 'mediaIds': [str(photo.pk), str(private.pk)]},
        )
        self.assertEqual(forbidden.status_code, 400)
        self.assertEqual(Message.objects.count(), 0)
        response = self.post(self.owner_client, f'{club}/send', **payload)
        self.assertEqual(response.status_code, 201)
        message = response.json()['message']
        self.assertEqual(message['text'], '')
        self.assertEqual([item['caption'] for item in message['attachments']], ['Лодка', 'У берега'])
        self.assertEqual(Photo.objects.count(), 3)
        self.assertFalse(ChatAttachment.objects.exists())
        photo_url, video_url = (item['url'] for item in message['attachments'])
        self.assertEqual(self.friend_client.get(photo_url).content, JPEG)
        self.assertEqual(self.friend_client.get(video_url).content, MP4)
        self.assertEqual(self.stranger_client.get(photo_url).content, JPEG)
        self.assertEqual(self.friend_client.get(f'/api/gallery/photos/{photo.pk}/image').status_code, 404)
        photo.delete()
        self.assertEqual(self.friend_client.get(photo_url).status_code, 404)
        self.assertEqual(self.post(self.owner_client, f'{club}/send', **payload).json(), response.json())
        trip.deleted = True
        trip.save(update_fields=('deleted',))
        self.assertEqual(self.friend_client.get(video_url).status_code, 404)

    @override_settings(MEDIA_ACCOUNT_BYTES=len(MP4) + len(JPEG))
    def test_account_quota_applies_to_both_sources_and_sender_can_release_it(self):
        club = self.create('public')
        self.assertEqual(self.post(self.friend_client, 'join', id=club).status_code, 200)
        gallery_entry = self.photo(self.owner)
        nonce = uuid.uuid4()
        result = self.upload(self.owner_client, club, nonce=nonce, text='Заметка')
        self.assertEqual(result.status_code, 201)
        message = result.json()['message']
        media_url = message['attachments'][0]['url']
        rejected = self.upload(self.owner_client, club)
        self.assertEqual(rejected.status_code, 409)
        self.assertEqual(rejected.json()['error'], 'media_quota')
        new_photo = self.owner_client.post('/api/gallery/photos', {
            'photoId': str(uuid.uuid4()), 'image': SimpleUploadedFile('photo.jpg', JPEG),
        })
        self.assertEqual(new_photo.status_code, 409)
        endpoint = f'{club}/messages/{message["id"]}/delete-attachment'
        self.assertEqual(self.post(self.friend_client, endpoint).status_code, 404)
        self.assertEqual(self.post(self.owner_client, endpoint).status_code, 200)
        self.assertEqual(self.post(self.owner_client, endpoint).status_code, 200)
        detail = self.friend_client.get(f'{self.prefix}{club}/').json()
        self.assertEqual(detail['club']['moderationRevision'], 1)
        self.assertEqual(detail['messages'][0]['text'], 'Заметка')
        self.assertTrue(detail['messages'][0]['attachmentRemoved'])
        self.assertNotIn('attachments', detail['messages'][0])
        self.assertFalse(ChatAttachment.objects.exists())
        self.assertEqual(self.friend_client.get(media_url).status_code, 404)
        self.assertEqual(self.upload(self.owner_client, club, nonce=nonce).status_code, 200)
        self.assertFalse(ChatAttachment.objects.exists())
        self.assertEqual(self.upload(self.owner_client, club).status_code, 201)
        self.assertTrue(Photo.objects.filter(pk=gallery_entry.pk).exists())

    def test_deleting_an_account_releases_its_device_upload_under_another_owner(self):
        club = self.create('public')
        self.assertEqual(self.post(self.friend_client, 'join', id=club).status_code, 200)
        item = Message.objects.create(club_id=club, author=self.friend, nonce=uuid.uuid4(), text='Ролик')
        ChatAttachment.objects.create(
            message=item, owner=self.friend, content=MP4, size_bytes=len(MP4), media_type='video/mp4',
        )
        timeline = f'{self.prefix}{club}/'
        details = self.owner_client.get(timeline).json()['messages'][0]
        delete_account(self.friend)
        self.assertFalse(ChatAttachment.objects.exists())
        self.assertEqual(self.owner_client.get(details['attachments'][0]['url']).status_code, 404)
        message = self.owner_client.get(timeline).json()['messages'][0]
        self.assertEqual(message['text'], 'Ролик')
        self.assertIsNone(message['authorId'])

    def test_member_can_remove_own_attachment_from_old_contribution(self):
        club = self.create('public')
        self.assertEqual(self.post(self.friend_client, 'join', id=club).status_code, 200)
        item = Message.objects.create(club_id=club, author=self.friend, nonce=uuid.uuid4(), text='Старый ролик')
        attachment = ChatAttachment.objects.create(
            message=item, owner=self.friend, content=MP4, size_bytes=len(MP4), media_type='video/mp4',
        )
        path = f'{club}/messages/{item.pk}'
        self.assertEqual(self.stranger_client.get(f'{self.prefix}{path}/media/{attachment.pk}').content, MP4)
        self.assertEqual(self.post(self.owner_client, f'{path}/delete-attachment').status_code, 404)
        self.assertEqual(self.post(self.friend_client, f'{path}/delete-attachment').status_code, 200)
        self.assertEqual(self.stranger_client.get(f'{self.prefix}{path}/media/{attachment.pk}').status_code, 404)
        item.refresh_from_db()
        self.assertTrue(item.device_attachment_removed)
        self.assertEqual(item.text, 'Старый ролик')

    def test_anonymous_and_unverified_csrf_requests_are_rejected(self):
        csrf_client = Client(enforce_csrf_checks=True)
        self.assertEqual(csrf_client.get(self.prefix).status_code, 401)
        csrf_client.force_login(self.owner)
        payload = {'nonce': str(uuid.uuid4()), 'name': 'Озеро'}
        self.assertEqual(self.post(csrf_client, 'create', **payload).status_code, 403)
        session = csrf_client.get('/api/session').json()
        created = csrf_client.post(
            self.prefix + 'create', payload, content_type='application/json',
            HTTP_X_CSRFTOKEN=session['csrf'],
        )
        self.assertEqual(created.status_code, 201)
        self.assertEqual(self.post(self.owner_client, 'create', **payload).json(), created.json())
        self.assertEqual(Club.objects.count(), 1)


class ChannelMigrationTests(TransactionTestCase):
    previous = ('clubs', '0004_message_gallery_attachments_chatattachment')
    current = ('clubs', '0005_channels')

    def test_preserves_channel_and_content_ids_and_converts_friend_visibility(self):
        executor = MigrationExecutor(connection)
        self.addCleanup(lambda: MigrationExecutor(connection).migrate([self.current]))
        executor.migrate([self.previous])
        apps = executor.loader.project_state([self.previous]).apps
        user_model = apps.get_model('diary', 'User')
        club_model = apps.get_model('clubs', 'Club')
        member_model = apps.get_model('clubs', 'Membership')
        message_model = apps.get_model('clubs', 'Message')
        file_model = apps.get_model('clubs', 'ChatAttachment')
        owner = user_model.objects.create(email='previous-owner@example.test')
        friend = user_model.objects.create(email='previous-friend@example.test')
        public = club_model.objects.create(
            owner=owner, kind='chat', name='Открытый чат', visibility='public', invite_code='previous-public-code',
        )
        invited = club_model.objects.create(
            owner=owner, kind='club', name='Закрытый клуб', visibility='invite', invite_code='previous-invite-code',
        )
        friends = club_model.objects.create(
            owner=owner, kind='chat', name='Чат для друзей', visibility='friends', invite_code='previous-friend-code',
        )
        member = member_model.objects.create(user=friend, club=friends)
        post = message_model.objects.create(
            club=friends, author=friend, nonce=uuid.uuid4(), text='Поездка на реку',
        )
        attachment = file_model.objects.create(
            message=post, owner=friend, content=MP4, size_bytes=len(MP4), media_type='video/mp4',
        )

        MigrationExecutor(connection).migrate([self.current])

        self.assertEqual(Club.objects.get(pk=public.pk).visibility, 'public')
        self.assertEqual(Club.objects.get(pk=invited.pk).invite_code, invited.invite_code)
        converted = Club.objects.get(pk=friends.pk)
        self.assertEqual(converted.visibility, 'invite')
        self.assertNotEqual(converted.invite_code, friends.invite_code)
        self.assertEqual(Club.objects.filter(invite_code=converted.invite_code).count(), 1)
        self.assertEqual(Membership.objects.get(pk=member.pk).club_id, friends.pk)
        kept_post = Message.objects.get(pk=post.pk)
        self.assertEqual(kept_post.club_id, friends.pk)
        self.assertEqual(kept_post.author_id, friend.pk)
        self.assertEqual(kept_post.text, post.text)
        self.assertEqual(bytes(ChatAttachment.objects.get(pk=attachment.pk).content), MP4)
