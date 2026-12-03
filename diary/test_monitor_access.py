from unittest.mock import patch

from django.middleware.csrf import get_token
from django.test import Client, RequestFactory, SimpleTestCase, override_settings


@override_settings(ALLOWED_HOSTS=['localhost', 'public.example.test'])
class MonitorAccessTests(SimpleTestCase):
    def test_dashboard_and_data_are_only_available_on_loopback(self):
        with patch('diary.monitoring.snapshot', return_value={'visits': {'today': 3}}):
            shell = self.client.get('/monitor/', HTTP_HOST='localhost')
            self.assertContains(shell, 'Посещения')
            self.assertNotContains(shell, 'id="storage-meter"')
            self.assertIn('no-store', shell.headers['Cache-Control'])

            data = self.client.get('/monitor/data', HTTP_HOST='localhost')
            self.assertEqual(data.json()['visits']['today'], 3)
            self.assertIn('machine', data.json())
            self.assertNotIn('storage', data.json())
            self.assertIn('no-store', data.headers['Cache-Control'])

            for path in ('/monitor/', '/monitor/data'):
                self.assertEqual(self.client.get(path, HTTP_HOST='localhost', REMOTE_ADDR='192.0.2.5').status_code, 404)
                self.assertEqual(self.client.get(path, HTTP_HOST='public.example.test').status_code, 404)
                self.assertEqual(self.client.get(path, HTTP_HOST='localhost', secure=True).status_code, 404)

            with self.settings(SESSION_COOKIE_SECURE=True), patch('diary.monitoring.record_response'):
                for path in ('/monitor/', '/monitor/data'):
                    self.assertEqual(self.client.get(path, HTTP_HOST='public.example.test', secure=True).status_code, 404)
                    self.assertEqual(self.client.get(path, HTTP_HOST='localhost').status_code, 404)

    def test_public_https_requests_and_same_origin_visits_are_collected(self):
        client = Client(enforce_csrf_checks=True)
        token_request = RequestFactory().get('/')
        csrf_token = get_token(token_request)
        client.cookies['csrftoken'] = token_request.META['CSRF_COOKIE']
        with patch('diary.monitoring.record_response') as response, patch('diary.monitoring.record_visit') as visit:
            self.assertEqual(client.get('/', HTTP_HOST='localhost').status_code, 200)
            response.assert_not_called()
            with self.settings(SESSION_COOKIE_SECURE=True):
                public = {'HTTP_HOST': 'public.example.test', 'secure': True}
                self.assertEqual(client.get('/', **public).status_code, 200)
                self.assertEqual(response.call_args.args[0], 200)
                self.assertGreaterEqual(response.call_args.args[1], 0)
                self.assertEqual(client.post('/api/monitor/visit', HTTP_ORIGIN='https://other.example.test', HTTP_X_CSRFTOKEN=csrf_token, **public).status_code, 403)
                visit.assert_not_called()
                self.assertEqual(client.post('/api/monitor/visit', HTTP_ORIGIN='https://public.example.test', HTTP_X_CSRFTOKEN=csrf_token, **public).status_code, 204)
                visit.assert_called_once_with()
