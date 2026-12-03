from uuid import uuid4

from django.test import Client, TestCase

from clubs.models import Club, Membership, Message

from .models import User


class AccountAdminAPITests(TestCase):
    root = '/api/site-admin/'

    @classmethod
    def setUpTestData(cls):
        cls.admin = User.objects.create_superuser('manager@example.test', 'Demo-Manager-Phone-27')
        cls.owner = User.objects.create_user('owner@example.test', 'Demo-Club-Owner-27')
        cls.member = User.objects.create_user('angler@example.test', 'Demo-Club-Member-27', first_name='Angler')
        cls.staff = User.objects.create_user('staff@example.test', 'Demo-Site-Staff-27', is_staff=True)
        cls.club = Club.objects.create(owner=cls.owner, name='Вечер на озере', visibility=Club.Visibility.INVITE)
        cls.owner_member = Membership.objects.create(user=cls.owner, club=cls.club)
        cls.club_member = Membership.objects.create(user=cls.member, club=cls.club)
        cls.other = Club.objects.create(owner=cls.owner, name='Другой клуб')
        cls.message = Message.objects.create(club=cls.club, author=cls.member, text='Вечер у озера', nonce=uuid4())
        cls.trip = Message.objects.create(
            club=cls.club, author=cls.owner, nonce=uuid4(),
            trip={'place': 'озеро', 'date': '2026-11-24', 'notes': 'Личные заметки'},
        )

    def get(self, path, params=None):
        return self.client.get(self.root + path, params or {})

    def write(self, path, payload=None):
        return self.client.post(self.root + path, payload or {}, content_type='application/json')

    def test_every_method_requires_an_active_superuser(self):
        paths = ('users/', 'clubs/', f'clubs/{self.club.pk}/members', f'clubs/{self.club.pk}/messages')
        self.assertEqual(self.get('users/').status_code, 401)
        deleted_message = f'clubs/{self.club.pk}/messages/{self.message.pk}/delete'
        for account in (self.member, self.staff):
            self.client.force_login(account)
            for path in paths:
                with self.subTest(user=account.email, path=path):
                    response = self.get(path)
                    self.assertEqual(response.status_code, 403)
                    self.assertEqual(response.json()['error'], 'forbidden')
            self.assertEqual(self.write(deleted_message).status_code, 403)
        self.assertTrue(Message.objects.filter(pk=self.message.pk).exists())

    def test_account_api_accepts_the_signed_in_admin_on_public_https(self):
        with self.settings(ALLOWED_HOSTS=['public.example.test'], SESSION_COOKIE_SECURE=True):
            public = {'secure': True, 'HTTP_HOST': 'public.example.test'}
            self.client.force_login(self.staff)
            self.assertEqual(self.client.get(self.root + 'users/', **public).status_code, 403)
            self.client.force_login(self.admin)
            response = self.client.get(self.root + 'users/', **public)
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.headers['Cache-Control'], 'no-store')
            self.assertEqual(self.client.get('/admin/', **public).status_code, 404)

    def test_mutations_require_csrf_and_can_block_then_unblock_a_user(self):
        browser = Client(enforce_csrf_checks=True)
        browser.force_login(self.admin)
        target = f'{self.root}users/{self.member.pk}/active'
        rejected = browser.post(target, {'active': False}, content_type='application/json')
        self.assertEqual(rejected.status_code, 403)
        self.member.refresh_from_db()
        self.assertTrue(self.member.is_active)
        session = browser.get('/api/session').json()
        visitor = Client()
        visitor.force_login(self.member)
        for active in (False, True):
            result = browser.post(
                target, {'active': active}, content_type='application/json',
                HTTP_X_CSRFTOKEN=session['csrf'],
            )
            self.assertEqual(result.status_code, 200)
            self.member.refresh_from_db()
            self.assertEqual(self.member.is_active, active)
            if not active:
                self.assertIsNone(visitor.get('/api/session').json()['user'])

    def test_own_account_and_owner_membership_are_protected(self):
        self.client.force_login(self.admin)
        self.assertEqual(self.write(f'users/{self.admin.pk}/active', {'active': False}).status_code, 400)
        self.assertEqual(self.write(f'users/{self.admin.pk}/delete').status_code, 400)
        self.assertEqual(
            self.write(f'clubs/{self.club.pk}/members/{self.owner_member.pk}/delete').status_code,
            400,
        )
        self.assertEqual(self.write(f'users/{self.member.pk}/active', {'active': 'false'}).status_code, 400)
        self.admin.refresh_from_db()
        self.assertTrue(self.admin.is_active)
        self.assertTrue(Membership.objects.filter(pk=self.owner_member.pk).exists())

    def test_paginated_users_and_filtered_club_details(self):
        self.client.force_login(self.admin)
        User.objects.bulk_create([User(email=f'visitor{i:03}@example.test') for i in range(25)])
        first_page = self.get('users/').json()
        self.assertEqual(len(first_page['items']), 25)
        self.assertTrue(first_page['hasMore'])
        second_page = self.get('users/', {'page': '1'}).json()
        self.assertEqual(len(second_page['items']), 4)
        self.assertFalse(second_page['hasMore'])
        own_row = next(row for row in first_page['items'] if row['isSelf'])
        self.assertEqual(own_row['id'], str(self.admin.pk))
        self.assertTrue(own_row['isAdmin'])
        self.assertEqual(set(own_row), {'id', 'email', 'nickname', 'isActive', 'isAdmin', 'isSelf'})
        self.assertEqual(self.get('users/', {'page': '-1'}).status_code, 400)
        self.assertEqual(self.get('users/', {'q': 'a' * 101}).status_code, 400)
        self.assertEqual(
            self.get('clubs/', {'q': 'Вечер'}).json()['items'],
            [{'id': str(self.club.pk), 'name': self.club.name, 'visibility': self.club.visibility}],
        )
        members = self.get(f'clubs/{self.club.pk}/members', {'q': 'Angler'}).json()['items']
        self.assertEqual(
            members,
            [{'id': str(self.club_member.pk), 'email': self.member.email, 'nickname': 'Angler', 'isOwner': False}],
        )
        messages = self.get(f'clubs/{self.club.pk}/messages', {'q': '2026-11'}).json()['items']
        self.assertEqual(messages, [])
        found = self.get(f'clubs/{self.club.pk}/messages', {'q': 'озеро'}).json()['items']
        self.assertEqual(len(found), 1)
        self.assertEqual(found[0]['id'], str(self.trip.pk))
        self.assertEqual(found[0]['sharedTrip'], {'place': 'озеро', 'date': '2026-11-24'})

    def test_removal_keeps_club_invariants_and_updates_open_chats(self):
        self.client.force_login(self.admin)
        self.assertEqual(
            self.write(f'clubs/{self.other.pk}/messages/{self.message.pk}/delete').status_code, 404,
        )
        self.assertEqual(
            self.write(f'clubs/{self.other.pk}/members/{self.club_member.pk}/delete').status_code, 404,
        )
        self.assertTrue(Message.objects.filter(pk=self.message.pk).exists())
        old_code = self.club.invite_code
        self.assertEqual(
            self.write(f'clubs/{self.club.pk}/members/{self.club_member.pk}/delete').status_code, 200,
        )
        self.club.refresh_from_db()
        self.assertNotEqual(old_code, self.club.invite_code)
        self.assertFalse(Membership.objects.filter(pk=self.club_member.pk).exists())
        self.assertEqual(
            self.write(f'clubs/{self.club.pk}/messages/{self.message.pk}/delete').status_code, 200,
        )
        self.club.refresh_from_db()
        self.assertEqual(self.club.moderation_revision, 1)
        self.assertFalse(Message.objects.filter(pk=self.message.pk).exists())
        self.assertEqual(self.write(f'clubs/{self.club.pk}/delete').status_code, 200)
        self.assertFalse(Club.objects.filter(pk=self.club.pk).exists())
        self.assertFalse(Message.objects.filter(pk=self.trip.pk).exists())

    def test_removing_an_account_rotates_invite_and_refreshes_displayed_author(self):
        self.client.force_login(self.admin)
        response = self.write(f'users/{self.member.pk}/delete')
        self.assertEqual(response.status_code, 200)
        self.assertFalse(User.objects.filter(pk=self.member.pk).exists())
        old_code = self.club.invite_code
        self.club.refresh_from_db()
        self.assertNotEqual(old_code, self.club.invite_code)
        self.assertEqual(self.club.moderation_revision, 1)
        self.message.refresh_from_db()
        self.assertIsNone(self.message.author_id)
