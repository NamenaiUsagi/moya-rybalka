import uuid

from django.test import Client, TestCase, override_settings
from django.urls import reverse

from clubs.models import Club, Membership, Message
from diary.models import User


@override_settings(LOCAL_ADMIN_ONLY=True, SESSION_COOKIE_SECURE=False, ALLOWED_HOSTS=['localhost'])
class AdminModerationTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.administrator = User.objects.create_superuser('administrator@example.test')
        cls.member = User.objects.create_user('participant@example.test')
        cls.owner = User.objects.create_user('owner@example.test')
        cls.club = Club.objects.create(
            owner=cls.owner, name='Тестовый канал', visibility=Club.Visibility.INVITE,
        )
        cls.membership = Membership.objects.create(club=cls.club, user=cls.member)
        cls.owner_membership = Membership.objects.create(club=cls.club, user=cls.owner)
        cls.message = Message.objects.create(
            club=cls.club, author=cls.member, text='Тестовое сообщение', nonce=uuid.uuid4(),
        )

    def setUp(self):
        self.client.defaults['HTTP_HOST'] = 'localhost:8770'
        self.client.force_login(self.administrator)

    def test_channel_catalog_lists_both_access_modes(self):
        Club.objects.create(owner=self.owner, name='Открытые рыбалки', visibility=Club.Visibility.PUBLIC)

        self.assertContains(self.client.get(reverse('admin:index')), 'Каналы')
        response = self.client.get(reverse('admin:clubs_club_changelist'))
        for label in ('Тестовый канал', 'Открытые рыбалки', 'Публичный', 'По приглашению'):
            self.assertContains(response, label)

    def test_account_block_and_unblock(self):
        member_client = Client(HTTP_HOST='localhost:8770')
        member_client.force_login(self.member)
        url = reverse('admin:diary_user_change', args=[self.member.pk])
        self.assertEqual(self.client.post(url, {'_save': '1'}).status_code, 302)
        self.member.refresh_from_db()
        self.assertFalse(self.member.is_active)
        with self.settings(LOCAL_ADMIN_ONLY=False):
            self.assertIsNone(member_client.get('/api/session').json()['user'])

        self.assertEqual(self.client.post(url, {'_save': '1', 'is_active': 'on'}).status_code, 302)
        self.member.refresh_from_db()
        self.assertTrue(self.member.is_active)

    def test_administrator_cannot_demote_or_delete_self(self):
        pk = self.administrator.pk
        edit = reverse('admin:diary_user_change', args=[pk])
        self.assertEqual(self.client.post(edit, {'_save': '1'}).status_code, 302)
        self.administrator.refresh_from_db()
        self.assertTrue(self.administrator.is_active)
        self.assertTrue(self.administrator.is_staff)
        self.assertTrue(self.administrator.is_superuser)

        remove = reverse('admin:diary_user_delete', args=[pk])
        self.assertEqual(self.client.post(remove, {'post': 'yes'}).status_code, 403)
        self.assertTrue(User.objects.filter(pk=pk).exists())

        self.client.post(reverse('admin:diary_user_changelist'), {
            'action': 'delete_selected', '_selected_action': [pk, self.member.pk], 'post': 'yes',
        })
        self.assertTrue(User.objects.filter(pk=self.member.pk).exists())

    def test_removing_a_member_rotates_the_invitation_code(self):
        remove_owner = reverse('admin:clubs_membership_delete', args=[self.owner_membership.pk])
        self.assertEqual(self.client.post(remove_owner, {'post': 'yes'}).status_code, 403)
        self.assertTrue(Membership.objects.filter(pk=self.owner_membership.pk).exists())

        original_code = self.club.invite_code
        url = reverse('admin:clubs_membership_delete', args=[self.membership.pk])
        self.assertEqual(self.client.get(url).status_code, 200)
        self.assertTrue(Membership.objects.filter(pk=self.membership.pk).exists())
        self.assertEqual(self.client.post(url, {'post': 'yes'}).status_code, 302)
        self.assertFalse(Membership.objects.filter(pk=self.membership.pk).exists())
        self.club.refresh_from_db()
        self.assertNotEqual(self.club.invite_code, original_code)

    def test_deleting_a_message_requires_confirmation(self):
        url = reverse('admin:clubs_message_delete', args=[self.message.pk])
        self.assertEqual(self.client.get(url).status_code, 200)
        self.assertTrue(Message.objects.filter(pk=self.message.pk).exists())
        self.assertEqual(self.client.post(url, {'post': 'yes'}).status_code, 302)
        self.assertFalse(Message.objects.filter(pk=self.message.pk).exists())
        self.club.refresh_from_db()
        self.assertEqual(self.club.moderation_revision, 1)

    def test_bulk_deleting_messages_updates_moderation_revision_once_per_club(self):
        second = Message.objects.create(
            club=self.club, author=self.owner, text='Второе сообщение', nonce=uuid.uuid4(),
        )
        url = reverse('admin:clubs_message_changelist')
        response = self.client.post(url, {
            'action': 'delete_selected', '_selected_action': [self.message.pk, second.pk], 'post': 'yes',
        })
        self.assertEqual(response.status_code, 302)
        self.assertEqual(Message.objects.filter(club=self.club).count(), 0)
        self.club.refresh_from_db()
        self.assertEqual(self.club.moderation_revision, 1)

    def test_deleting_another_account_rotates_the_invitation_code(self):
        original_code = self.club.invite_code
        url = reverse('admin:diary_user_delete', args=[self.member.pk])
        self.assertEqual(self.client.get(url).status_code, 200)
        self.assertTrue(User.objects.filter(pk=self.member.pk).exists())
        self.assertEqual(self.client.post(url, {'post': 'yes'}).status_code, 302)
        self.assertFalse(User.objects.filter(pk=self.member.pk).exists())
        self.assertFalse(Membership.objects.filter(pk=self.membership.pk).exists())
        self.club.refresh_from_db()
        self.assertNotEqual(self.club.invite_code, original_code)
        self.assertEqual(self.club.moderation_revision, 1)
        self.message.refresh_from_db()
        self.assertIsNone(self.message.author)
