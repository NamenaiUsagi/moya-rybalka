import os
from unittest.mock import patch

from django.test import TestCase, override_settings

from diary.models import User


@override_settings(ALLOWED_HOSTS=['localhost', 'public.example.test'])
class AccountDashboardAccessTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.owner = User.objects.create_superuser('administrator@example.test')
        cls.member = User.objects.create_user('member@example.test')
        cls.staff = User.objects.create_user('staff@example.test', is_staff=True)

    def test_user_data_and_monitor_follow_the_admin_role(self):
        endpoint = '/api/site-admin/monitor'
        page = '/account/monitor/'
        public = {'secure': True, 'HTTP_HOST': 'public.example.test'}
        with self.settings(SESSION_COOKIE_SECURE=True):
            anonymous = self.client.get(page, **public)
            self.assertRedirects(anonymous, '/#/login', fetch_redirect_response=False)
            self.assertIn('no-store', anonymous.headers['Cache-Control'])
            self.assertEqual(self.client.get(endpoint, **public).status_code, 401)

            for user in [self.member, self.staff]:
                self.client.force_login(user)
                self.assertFalse(self.client.get('/api/session', **public).json()['user']['isAdmin'])
                response = self.client.get(page, **public)
                self.assertEqual(response.status_code, 403)
                self.assertIn('no-store', response.headers['Cache-Control'])
                self.assertEqual(self.client.get(endpoint, **public).status_code, 403)

            self.client.force_login(self.owner)
            self.assertTrue(self.client.get('/api/session', **public).json()['user']['isAdmin'])
            monitor = self.client.get(page, **public)
            self.assertContains(monitor, 'data-endpoint="/api/site-admin/monitor"')
            self.assertContains(monitor, 'id="storage-meter"')
            self.assertContains(monitor, 'href="/#/account"')
            self.assertIn('no-store', monitor.headers['Cache-Control'])
            with patch('diary.monitor_views.server_snapshot', return_value={'pid': 123}) as sample:
                data = self.client.get(endpoint, **public)
                self.assertEqual(data.json()['server']['pid'], 123)
                self.assertIn('no-store', data.headers['Cache-Control'])
                sample.assert_called_once_with(os.getpid())

            self.assertEqual(self.client.get('/admin/', **public).status_code, 404)
            self.assertEqual(self.client.get('/monitor/data', **public).status_code, 404)

            User.objects.filter(pk=self.owner.pk).update(is_superuser=False)
            self.assertEqual(self.client.get(endpoint, **public).status_code, 403)

    def test_storage_summary_is_only_collected_for_admins(self):
        endpoint = '/api/site-admin/monitor'
        metrics = {'usedBytes': 10, 'limitBytes': 100}
        with patch('gallery.storage.storage_snapshot', return_value=metrics) as sample:
            self.client.force_login(self.staff)
            denied = self.client.get(endpoint, HTTP_HOST='localhost')
            self.assertNotContains(denied, 'usedBytes', status_code=403)

            self.client.force_login(self.owner)
            response = self.client.get(endpoint, HTTP_HOST='localhost')
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json()['storage'], metrics)
            sample.assert_called_once_with()

    def test_storage_failure_does_not_hide_other_monitoring_data(self):
        self.client.force_login(self.owner)
        with patch('gallery.storage.storage_snapshot', side_effect=OSError), self.assertLogs('diary', 'WARNING'):
            response = self.client.get('/api/site-admin/monitor', HTTP_HOST='localhost')
        self.assertEqual(response.status_code, 200)
        self.assertIsNone(response.json()['storage'])
        self.assertIn('server', response.json())
        self.assertIn('visits', response.json())
