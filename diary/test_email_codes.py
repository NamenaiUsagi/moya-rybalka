import re
from datetime import timedelta
from unittest.mock import patch

from django.core import mail
from django.test import Client, TestCase, override_settings
from django.utils import timezone

from .models import EmailChallenge, User


PASSWORD = 'Fishing-tests-5831!'
EMAIL = 'angler@example.test'


@override_settings(
    EMAIL_VERIFICATION_REQUIRED=True,
    EMAIL_BACKEND='django.core.mail.backends.locmem.EmailBackend',
    EMAIL_HOST='smtp.example.test',
)
class EmailVerificationTests(TestCase):
    def setUp(self):
        mail.get_connection()

    def post(self, path, data, client=None):
        return (client or self.client).post(path, data, content_type='application/json')

    def first_step(self, path='/api/register', client=None, **overrides):
        return self.post(path, {
            'email': EMAIL, 'password': PASSWORD, 'passwordAgain': PASSWORD, **overrides,
        }, client)

    def challenge(self, path='/api/register', client=None, **overrides):
        response = self.first_step(path, client, **overrides)
        self.assertEqual(response.status_code, 202, response.json())
        result = response.json()
        return result['challengeId'], self.mail_code()

    def mail_code(self):
        return re.search(r'^\d{6}$', mail.outbox[-1].body, re.MULTILINE).group()

    def verify(self, challenge_id, code, client=None):
        return self.post('/api/auth/code', {'challengeId': challenge_id, 'code': code}, client)

    def resend(self, challenge_id):
        return self.post('/api/auth/code/resend', {'challengeId': challenge_id})

    def test_registration_creates_account_and_session_only_after_code(self):
        challenge_id, code = self.challenge()

        self.assertEqual(mail.outbox[0].to, [EMAIL])
        self.assertIsNone(self.client.get('/api/session').json()['user'])
        self.assertFalse(User.objects.filter(email=EMAIL).exists())
        pending = EmailChallenge.objects.get(challenge_id=challenge_id)
        self.assertNotEqual(pending.code_digest, code)
        self.assertNotEqual(pending.password_proof, PASSWORD)
        self.assertEqual(self.verify(challenge_id, code, Client()).json()['error'], 'challenge')

        response = self.verify(challenge_id, code)
        self.assertEqual(response.status_code, 201)
        user = User.objects.get(email=EMAIL)
        self.assertTrue(user.check_password(PASSWORD))
        self.assertEqual(response.json()['user']['id'], str(user.pk))
        self.assertEqual(self.client.get('/api/session').json()['user']['id'], str(user.pk))
        self.assertFalse(EmailChallenge.objects.filter(challenge_id=challenge_id).exists())
        self.assertEqual(self.verify(challenge_id, code).json()['error'], 'challenge')

    def test_login_uses_password_before_email_and_validates_existing_account(self):
        user = User.objects.create_user(EMAIL, PASSWORD)
        self.assertEqual(self.first_step('/api/login', password='incorrect').status_code, 400)
        self.assertEqual(len(mail.outbox), 0)

        challenge_id, code = self.challenge('/api/login')
        self.assertIsNone(self.client.get('/api/session').json()['user'])
        self.assertNotEqual(EmailChallenge.objects.get(challenge_id=challenge_id).password_proof, user.password)
        response = self.verify(challenge_id, code)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['user']['id'], str(user.pk))

    def test_failed_guesses_are_bounded_and_resend_rotates_code(self):
        challenge_id, code = self.challenge()
        wrong = '123456' if code != '123456' else '654321'

        for _ in range(4):
            self.assertEqual(self.verify(challenge_id, wrong).json()['error'], 'invalid')
        exhausted = self.verify(challenge_id, wrong)
        self.assertEqual(exhausted.status_code, 429)
        self.assertEqual(exhausted.json()['error'], 'attempts')
        self.assertEqual(self.verify(challenge_id, code).json()['error'], 'attempts')

        cooled = self.resend(challenge_id)
        self.assertEqual(cooled.status_code, 429)
        self.assertGreater(int(cooled['Retry-After']), 0)
        self.assertEqual(len(mail.outbox), 1)
        EmailChallenge.objects.filter(challenge_id=challenge_id).update(
            issued_at=timezone.now() - timedelta(minutes=2)
        )
        response = self.resend(challenge_id)
        self.assertEqual(response.status_code, 202)
        replacement_id = response.json()['challengeId']
        replacement_code = self.mail_code()
        self.assertNotEqual(replacement_id, challenge_id)
        self.assertNotEqual(replacement_code, code)
        self.assertEqual(self.verify(challenge_id, code).json()['error'], 'challenge')
        self.assertEqual(self.verify(replacement_id, replacement_code).status_code, 201)

    def test_old_password_or_inactive_user_cannot_confirm(self):
        user = User.objects.create_user(EMAIL, PASSWORD)
        challenge_id, code = self.challenge('/api/login')
        user.set_password('New-password-4193!')
        user.save(update_fields=['password'])

        self.assertEqual(self.verify(challenge_id, code).json()['error'], 'challenge')
        self.assertIsNone(self.client.get('/api/session').json()['user'])

    def test_expired_code_can_resend_until_confirmation_flow_expires(self):
        challenge_id, code = self.challenge()
        earlier = timezone.now() - timedelta(minutes=2)
        EmailChallenge.objects.filter(challenge_id=challenge_id).update(
            issued_at=earlier, expires_at=earlier,
        )
        self.assertEqual(self.verify(challenge_id, code).json()['error'], 'expired')
        response = self.resend(challenge_id)
        self.assertEqual(response.status_code, 202)
        replacement_id = response.json()['challengeId']

        EmailChallenge.objects.filter(challenge_id=replacement_id).update(flow_expires_at=earlier)
        self.assertEqual(self.resend(replacement_id).json()['error'], 'challenge')
        self.assertEqual(self.verify(replacement_id, self.mail_code()).json()['error'], 'challenge')

    def test_mail_failure_stops_authentication_and_does_not_destroy_code_on_resend(self):
        with patch('diary.email_codes.send_mail', side_effect=OSError):
            response = self.first_step()
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json()['error'], 'mail_unavailable')
        self.assertFalse(User.objects.filter(email=EMAIL).exists())
        self.assertFalse(EmailChallenge.objects.exists())
        self.assertIsNone(self.client.get('/api/session').json()['user'])

        challenge_id, code = self.challenge()
        EmailChallenge.objects.filter(challenge_id=challenge_id).update(
            issued_at=timezone.now() - timedelta(minutes=2),
        )
        with patch('diary.email_codes.send_mail', return_value=0):
            response = self.resend(challenge_id)
        self.assertEqual(response.status_code, 503)
        self.assertEqual(self.verify(challenge_id, code).status_code, 201)

    def test_challenges_are_replaced_when_a_new_flow_starts_in_same_browser(self):
        pending_id, old_code = self.challenge()
        replacement_id, new_code = self.challenge(email='another@example.test')
        self.assertEqual(self.verify(pending_id, old_code).json()['error'], 'challenge')
        self.assertEqual(self.verify(replacement_id, new_code).status_code, 201)
        self.assertFalse(User.objects.filter(email=EMAIL).exists())

    def test_csrf_is_required_for_verification_and_resend(self):
        client = Client(enforce_csrf_checks=True)
        code = {'challengeId': 'dummy', 'code': '123456'}
        self.assertEqual(self.post('/api/auth/code', code, client).status_code, 403)
        self.assertEqual(self.post('/api/auth/code/resend', code, client).status_code, 403)