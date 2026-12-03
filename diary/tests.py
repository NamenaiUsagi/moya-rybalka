import json
import uuid
from datetime import date, timedelta
from decimal import Decimal
from django.db import DataError, IntegrityError, transaction
from django.test import TestCase, Client, override_settings
from django.contrib.auth.tokens import default_token_generator
from django.utils.http import urlsafe_base64_encode
from django.utils.encoding import force_bytes
from django.core import mail
from django.core.files.uploadedfile import SimpleUploadedFile

from clubs.models import Club, Membership
from gallery.tests import JPEG
from .models import User, Trip, Catch, Receipt, Change, ServerState, ProfileAvatar
from .validation import validate_trip, InvalidInput

PASSWORD = 'Fishing-tests-5831!'

class DiaryTests(TestCase):
    def setUp(self):
        self.a = User.objects.create_user('a@example.test', PASSWORD)
        self.b = User.objects.create_user('b@example.test', PASSWORD)
        self.client.force_login(self.a)
        self.generation = str(ServerState.objects.get_or_create(pk=1)[0].generation)
        self.trip_id = str(uuid.uuid4())

    def post(self, path, data, client=None):
        return (client or self.client).post(path, json.dumps(data), content_type='application/json')

    def data(self, **changes):
        data = {'place': 'Река Ола', 'date': '2026-09-20', 'hadCatch': True, 'catches': [{'species': 'Окунь', 'quantity': 3, 'massKg': '0.900'}, {'species': 'Щука', 'quantity': 1, 'massKg': None}], 'weather': None, 'gear': None, 'notes': None, 'latitude': None, 'longitude': None, 'timezone': 'Asia/Magadan'}
        data.update(changes)
        return data

    def op(self, base=0, kind='save', data=None, trip_id=None, op_id=None, client=None):
        payload = {'operationId': op_id or str(uuid.uuid4()), 'tripId': trip_id or self.trip_id, 'baseVersion': base, 'kind': kind, 'generation': self.generation}
        if kind == 'save': payload['data'] = data or self.data()
        return self.post('/api/operations', payload, client)

    def test_account_registration_hashes_password_and_requires_no_email_confirmation(self):
        self.client.logout()
        response = self.post('/api/register', {'email': ' NEW@EXAMPLE.TEST ', 'password': PASSWORD, 'passwordAgain': PASSWORD})
        self.assertEqual(response.status_code, 201)
        user = User.objects.get(email='new@example.test')
        self.assertTrue(user.check_password(PASSWORD))
        self.assertNotEqual(user.password, PASSWORD)
        self.assertEqual(response.json()['user']['id'], str(user.id))

    def test_change_nickname_preserves_email_and_current_session(self):
        endpoint = '/api/profile/nickname'
        response = self.post(endpoint, {'userId': str(self.a.pk), 'nickname': '  Рыбак с Олы  '})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['user']['nickname'], 'Рыбак с Олы')
        session = self.client.get('/api/session').json()['user']
        self.assertEqual(session['id'], str(self.a.pk))
        self.assertEqual(session['email'], self.a.email)
        self.assertEqual(session['nickname'], 'Рыбак с Олы')

        self.assertEqual(self.post(endpoint, {'userId': str(self.b.pk), 'nickname': 'Чужой ник'}).status_code, 409)
        for nickname in (None, 'Р' * 49, 'Рыбак\nс Олы', 'Рыбак\u202eс Олы'):
            self.assertEqual(self.post(endpoint, {'userId': str(self.a.pk), 'nickname': nickname}).status_code, 400)
        self.a.refresh_from_db()
        self.b.refresh_from_db()
        self.assertEqual(self.a.first_name, 'Рыбак с Олы')
        self.assertEqual(self.b.first_name, '')

        response = self.post(endpoint, {'userId': str(self.a.pk), 'nickname': ''})
        self.assertEqual(response.json()['user']['nickname'], '')
        self.client.logout()
        self.assertEqual(self.post(endpoint, {'userId': str(self.a.pk), 'nickname': 'Новый ник'}).status_code, 401)

    def test_avatar_replacement_updates_session_and_requires_shared_club(self):
        endpoint = '/api/profile/avatar'

        def upload(content=JPEG, user_id=None):
            return self.client.post(endpoint, {
                'userId': str(user_id if user_id is not None else self.a.pk),
                'image': SimpleUploadedFile('picture.jpg', content, content_type='image/jpeg'),
            })

        self.assertEqual(upload(user_id=self.b.pk).status_code, 409)
        self.assertEqual(upload(content=b'broken image').status_code, 400)
        first = upload()
        self.assertEqual(first.status_code, 200)
        url = first.json()['user']['avatarUrl']
        self.assertEqual(self.client.get('/api/session').json()['user']['avatarUrl'], url)
        self.assertEqual(Client().get(url).status_code, 401)
        outsider = Client()
        outsider.force_login(self.b)
        self.assertEqual(outsider.get(url).status_code, 404)

        club = Club.objects.create(owner=self.a, name='У реки')
        Membership.objects.create(club=club, user=self.a)
        Membership.objects.create(club=club, user=self.b)
        photo = outsider.get(url)
        self.assertEqual(photo.content, JPEG)
        self.assertEqual(photo.headers['Content-Type'], 'image/jpeg')
        self.assertEqual(photo.headers['Cache-Control'], 'no-store')

        second = upload().json()['user']['avatarUrl']
        self.assertNotEqual(second, url)
        self.assertEqual(self.client.get(url).status_code, 404)
        self.assertEqual(outsider.get(second).status_code, 200)
        Membership.objects.filter(club=club, user=self.a).delete()
        self.assertEqual(outsider.get(second).status_code, 404)

        response = self.post(endpoint + '/remove', {'userId': str(self.a.pk)})
        self.assertIsNone(response.json()['user']['avatarUrl'])
        self.assertEqual(self.client.get(second).status_code, 404)
        self.assertFalse(ProfileAvatar.objects.filter(user=self.a).exists())

    def test_email_uniqueness_ignores_case(self):
        response = self.post('/api/register', {'email': 'A@EXAMPLE.TEST', 'password': PASSWORD, 'passwordAgain': PASSWORD})
        self.assertEqual(response.status_code, 400)
        self.assertEqual(User.objects.count(), 2)

    def test_wrong_password_is_rejected(self):
        self.client.logout()
        self.assertEqual(self.post('/api/login', {'email': self.a.email, 'password': 'Wrong-password-123'}).status_code, 400)
        self.assertIsNone(self.client.get('/api/session').json()['user'])

    def test_requests_require_csrf_cookie_and_token(self):
        client = Client(enforce_csrf_checks=True)
        client.force_login(self.a)
        response = client.get('/api/session')
        self.assertEqual(self.post('/api/logout', {}, client).status_code, 403)
        response = client.post('/api/logout', '{}', content_type='application/json', HTTP_X_CSRFTOKEN=response.json()['csrf'])
        self.assertEqual(response.status_code, 200)

    def test_save_trip_with_two_catches_and_optional_mass(self):
        response = self.op()
        self.assertEqual(response.status_code, 200)
        snapshot = response.json()['trip']
        self.assertEqual(snapshot['version'], 1)
        self.assertEqual([r['quantity'] for r in snapshot['data']['catches']], [3,1])
        self.assertIsNone(snapshot['data']['catches'][1]['massKg'])
        self.assertEqual(Trip.objects.get().owner, self.a)
        self.assertEqual(Catch.objects.count(), 2)

    def test_no_catch_is_valid_and_has_no_catch_rows(self):
        response = self.op(data=self.data(hadCatch=False, catches=[]))
        self.assertEqual(response.status_code, 200)
        self.assertEqual(Catch.objects.count(), 0)

    def test_trip_accepts_maximum_values_from_requirements(self):
        place = 'Р' * 200
        gear = 'С' * 1000
        response = self.op(data=self.data(
            place=place,
            gear=gear,
            catches=[{'species': 'Окунь', 'quantity': 9999, 'massKg': '9999,999'}],
        ))
        self.assertEqual(response.status_code, 200)
        trip = Trip.objects.get()
        self.assertEqual(trip.place, place)
        self.assertEqual(trip.gear, gear)
        catch = trip.catches.get()
        self.assertEqual(catch.quantity, 9999)
        self.assertEqual(catch.mass_kg, Decimal('9999.999'))

    def test_trip_rejects_values_one_step_above_each_limit(self):
        invalid = (
            ({'place': 'Р' * 201}, 'place'),
            ({'gear': 'С' * 1001}, 'gear'),
            ({'catches': [{'species': 'Окунь', 'quantity': 10000, 'massKg': None}]}, 'catches.0.quantity'),
            ({'catches': [{'species': 'Окунь', 'quantity': 1, 'massKg': '10000.000'}]}, 'catches.0.massKg'),
        )
        for fields, error_field in invalid:
            with self.subTest(field=error_field):
                response = self.op(data=self.data(**fields))
                self.assertEqual(response.status_code, 400)
                self.assertIn(error_field, response.json()['fields'])
        self.assertFalse(Trip.objects.exists())
        self.assertFalse(Receipt.objects.exists())

    def test_database_enforces_catch_limits(self):
        trip = Trip.objects.create(owner=self.a)
        valid = Catch.objects.create(trip=trip, position=0, species='Окунь', quantity=9999, mass_kg=Decimal('9999.999'))
        for fields in ({'quantity': 10000, 'mass_kg': None}, {'quantity': 1, 'mass_kg': Decimal('10000.000')}):
            with self.subTest(fields=fields), self.assertRaises((DataError, IntegrityError)), transaction.atomic():
                Catch.objects.create(trip=trip, position=1, species='Окунь', **fields)
        self.assertEqual(list(trip.catches.values_list('pk', flat=True)), [valid.pk])

    def test_invalid_trip_does_not_partially_persist(self):
        response = self.op(data=self.data(catches=[{'species':'Окунь','quantity':0,'massKg':'-1'}]))
        self.assertEqual(response.status_code, 400)
        self.assertEqual(Trip.objects.count(), 0)
        self.assertEqual(Receipt.objects.count(), 0)
        self.assertEqual(Change.objects.count(), 0)

    def test_duplicate_operation_is_applied_once(self):
        op_id = str(uuid.uuid4())
        first = self.op(op_id=op_id)
        second = self.op(op_id=op_id)
        self.assertEqual(first.json(), second.json())
        self.assertEqual(Trip.objects.get().version, 1)
        self.assertEqual(Change.objects.count(), 1)
        self.assertEqual(Receipt.objects.count(), 1)

    def test_operation_id_cannot_be_reused_for_different_content(self):
        op_id = str(uuid.uuid4())
        self.op(op_id=op_id)
        self.assertEqual(self.op(op_id=op_id, data=self.data(place='Другое место')).status_code, 409)
        self.assertEqual(Trip.objects.get().place, 'Река Ола')

    def test_stale_edit_returns_both_sides_without_overwriting_server(self):
        self.op()
        self.op(base=1, data=self.data(notes='Изменено на втором устройстве'))
        response = self.op(base=1, data=self.data(notes='Моя офлайн-правка'))
        self.assertEqual(response.json()['status'], 'conflict')
        self.assertEqual(response.json()['trip']['data']['notes'], 'Изменено на втором устройстве')
        self.assertEqual(Trip.objects.get().version, 2)
        self.assertEqual(Change.objects.count(), 2)

    def test_selected_local_version_can_be_saved_after_conflict(self):
        self.op()
        self.op(base=1, data=self.data(notes='Второе устройство'))
        conflict = self.op(base=1).json()
        response = self.op(base=conflict['trip']['version'], data=self.data(notes='Выбранный вариант'))
        self.assertEqual(response.json()['trip']['version'], 3)
        self.assertEqual(Trip.objects.get().notes, 'Выбранный вариант')

    def test_users_cannot_read_or_overwrite_each_others_trips(self):
        self.op()
        other = Client()
        other.force_login(self.b)
        self.assertEqual(other.get('/api/changes').json()['changes'], [])
        response = self.op(client=other, data=self.data(place='Место второго аккаунта'))
        self.assertEqual(response.json()['status'], 'ok')
        self.assertEqual(Trip.objects.count(), 2)
        self.assertEqual(Trip.objects.get(owner=self.a).place, 'Река Ола')
        self.assertEqual(Trip.objects.get(owner=self.b).place, 'Место второго аккаунта')

    def test_delete_is_propagated_as_a_tombstone_and_catches_are_removed(self):
        self.op()
        response = self.op(base=1, kind='delete')
        self.assertTrue(response.json()['trip']['deleted'])
        self.assertEqual(Catch.objects.count(), 0)
        self.assertTrue(self.client.get('/api/changes?after=1').json()['changes'][0]['trip']['deleted'])

    def test_edit_cannot_silently_restore_deleted_trip(self):
        self.op()
        self.op(base=1, kind='delete')
        response = self.op(base=1)
        self.assertEqual(response.json()['status'], 'conflict')
        self.assertTrue(response.json()['trip']['deleted'])

    def test_history_pagination_never_skips_revisions(self):
        for n in range(5): self.op(trip_id=str(uuid.uuid4()), data=self.data(place=f'Место {n}'))
        page = self.client.get('/api/changes?after=0&limit=2').json()
        self.assertEqual(page['cursor'], 2)
        self.assertTrue(page['hasMore'])
        cursors = [c['cursor'] for c in page['changes']]
        while page['hasMore']:
            page = self.client.get(f"/api/changes?after={page['cursor']}&limit=2").json()
            cursors.extend(c['cursor'] for c in page['changes'])
        self.assertEqual(cursors, [1,2,3,4,5])

    def test_changed_server_generation_blocks_mutation(self):
        self.generation = str(uuid.uuid4())
        self.assertEqual(self.op().status_code, 409)
        self.assertEqual(Trip.objects.count(), 0)

    def test_cursor_ahead_of_server_requires_review(self):
        self.assertEqual(self.client.get('/api/changes?after=999').status_code, 409)

    def test_authentication_is_required_for_user_data(self):
        self.client.logout()
        self.assertEqual(self.client.get('/api/changes').status_code, 401)
        self.assertEqual(self.op().status_code, 401)

    def test_validation_limits_dates_catches_coordinates_and_precision(self):
        for changes in [
            {'date': (date.today()+timedelta(days=2)).isoformat()},
            {'hadCatch':False,'catches':[{'species':'Щука','quantity':1,'massKg':None}]},
            {'catches':[{'species':'Щука','quantity':1,'massKg':'1.0001'}]},
            {'catches':[{'species':'Щука','quantity':1,'massKg':None}]*101},
            {'latitude':'91','longitude':'40'},
            {'latitude':'59.5','longitude':None},
        ]:
            with self.subTest(changes=changes), self.assertRaises(InvalidInput): validate_trip(self.data(**changes))
        self.assertEqual(str(validate_trip(self.data(catches=[{'species':'Щука','quantity':1,'massKg':'1,250'}]))['catches'][0]['mass_kg']), '1.250')

    def test_password_change_revokes_other_sessions(self):
        other = Client()
        other.force_login(self.a)
        response = self.post('/api/password/change', {'currentPassword':PASSWORD,'password':'A-new-fishing-992!','passwordAgain':'A-new-fishing-992!'})
        self.assertEqual(response.status_code, 200)
        self.assertIsNone(other.get('/api/session').json()['user'])
        self.assertIsNone(self.client.get('/api/session').json()['user'])

    @override_settings(EMAIL_BACKEND='django.core.mail.backends.locmem.EmailBackend', EMAIL_HOST='smtp.example.test')
    def test_reset_link_is_sent_and_is_single_use(self):
        self.client.logout()
        response = self.post('/api/password/reset', {'email': self.a.email})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(mail.outbox), 1)
        self.assertIn('#/reset/', mail.outbox[0].body)
        token = default_token_generator.make_token(self.a)
        payload = {'uid':urlsafe_base64_encode(force_bytes(self.a.pk)),'token':token,'password':'A-new-fishing-472!','passwordAgain':'A-new-fishing-472!'}
        self.assertEqual(self.post('/api/password/confirm', payload).status_code, 200)
        self.assertEqual(self.post('/api/password/confirm', payload).status_code, 400)

    def test_weak_password_and_mismatched_confirmation_are_rejected(self):
        for password, again in [('short','short'), (PASSWORD,'different')]:
            self.assertEqual(self.post('/api/register', {'email':'new@example.test','password':password,'passwordAgain':again}).status_code, 400)

    def test_shell_has_no_demo_controls_and_api_responses_are_not_cached(self):
        response = self.client.get('/')
        self.assertNotContains(response, 'Учебный прототип')
        self.assertEqual(self.client.get('/api/session')['Cache-Control'], 'no-store')
        self.assertIn("frame-ancestors 'none'", response['Content-Security-Policy'])
        with override_settings(EMAIL_HOST=''):
            self.assertFalse(self.client.get('/api/session').json()['passwordReset'])
        with override_settings(EMAIL_HOST='smtp.example.test'):
            self.assertTrue(self.client.get('/api/session').json()['passwordReset'])
