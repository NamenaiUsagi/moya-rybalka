from django.test import Client, TestCase, override_settings

from diary.models import User


@override_settings(ALLOWED_HOSTS=['127.0.0.1', 'localhost', 'public.example.test'])
class AdminAccessTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.password = 'Separate-Admin-Web-526!'
        cls.owner = User.objects.create_superuser('administrator@example.test', cls.password)
        cls.staff = User.objects.create_user('staff@example.test', cls.password, is_staff=True)

    def test_admin_is_only_available_on_the_separate_loopback_service(self):
        self.assertEqual(self.client.get('/admin/', HTTP_HOST='localhost').status_code, 404)
        with self.settings(SESSION_COOKIE_SECURE=True):
            self.assertEqual(self.client.get('/admin/', secure=True, HTTP_HOST='public.example.test').status_code, 404)
        with self.settings(LOCAL_ADMIN_ONLY=True):
            self.assertEqual(self.client.get('/admin/', HTTP_HOST='localhost', REMOTE_ADDR='192.0.2.5').status_code, 404)
            self.assertEqual(self.client.get('/admin/', HTTP_HOST='public.example.test').status_code, 404)
            self.assertEqual(self.client.get('/admin/', secure=True, HTTP_HOST='localhost').status_code, 404)
            self.assertEqual(self.client.get('/sw.js', HTTP_HOST='localhost').status_code, 404)
            self.assertEqual(self.client.get('/admin/', HTTP_HOST='localhost').status_code, 302)

    @override_settings(LOCAL_ADMIN_ONLY=True)
    def test_only_the_active_superuser_can_enter(self):
        data = {'password': self.password}
        self.assertEqual(self.client.post('/admin/login/', {**data, 'username': self.staff.email}, HTTP_HOST='localhost').status_code, 200)
        self.assertEqual(self.client.get('/admin/', HTTP_HOST='localhost').status_code, 302)

        browser = Client()
        response = browser.post('/admin/login/', {**data, 'username': self.owner.email}, HTTP_HOST='localhost')
        self.assertEqual(response.status_code, 302)
        panel = browser.get('/admin/', HTTP_HOST='localhost')
        self.assertContains(panel, 'Управление сайтом')
        self.assertIn('no-store', panel.headers['Cache-Control'])
