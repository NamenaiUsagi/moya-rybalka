import re
import secrets
import uuid
from datetime import timedelta
from math import ceil

from django.conf import settings
from django.core.mail import send_mail
from django.db import IntegrityError, transaction
from django.db.models import F
from django.utils import timezone
from django.utils.crypto import constant_time_compare, salted_hmac

from .models import EmailChallenge, User


SESSION_KEY = 'email_code_browser'
CODE_LIFETIME = timedelta(minutes=10)
FLOW_LIFETIME = timedelta(minutes=30)
RESEND_DELAY = timedelta(seconds=60)
MAX_ATTEMPTS = 5
ACCOUNT_EXISTS_MESSAGE = (
    'Не удалось создать аккаунт с этой почтой. Попробуйте войти или восстановить пароль.'
)


class ChallengeError(Exception):
    def __init__(self, code, message, status=400, *, fields=None, retry_after=None):
        super().__init__(message)
        self.code = code
        self.status = status
        self.fields = fields
        self.retry_after = retry_after


def invalid_challenge():
    return ChallengeError(
        'challenge', 'Подтверждение больше недоступно. Начните вход или регистрацию заново.'
    )


def invalid_code(message='Введите шестизначный код из письма.'):
    return ChallengeError('invalid', message, fields={'code': message})


def attempts_exhausted():
    return ChallengeError('attempts', 'Слишком много попыток. Запросите новый код.', 429)


def binding(request, *, create=False):
    nonce = request.session.get(SESSION_KEY)
    if not nonce:
        if not create:
            raise invalid_challenge()
        nonce = secrets.token_urlsafe(32)
        request.session[SESSION_KEY] = nonce
    return salted_hmac('fishing.email-code-browser', nonce, algorithm='sha256').hexdigest()


def code_digest(challenge_id, code):
    return salted_hmac(
        'fishing.email-code', f'{challenge_id}:{code}', algorithm='sha256',
    ).hexdigest()


def find_challenge(request):
    raw_id = request.payload.get('challengeId')
    if not isinstance(raw_id, str) or len(raw_id) != 36:
        raise invalid_challenge()
    try:
        challenge_id = uuid.UUID(raw_id)
    except ValueError:
        raise invalid_challenge() from None
    challenge = EmailChallenge.objects.filter(
        session_binding=binding(request), challenge_id=challenge_id,
        flow_expires_at__gt=timezone.now(),
    ).first()
    if challenge is None:
        raise invalid_challenge()
    return challenge


def new_code(now, flow_expires_at, previous=None):
    code = f'{secrets.randbelow(1_000_000):06d}'
    while previous and constant_time_compare(
        code_digest(previous.challenge_id, code), previous.code_digest,
    ):
        code = f'{secrets.randbelow(1_000_000):06d}'
    challenge_id = uuid.uuid4()
    return code, {
        'challenge_id': challenge_id,
        'code_digest': code_digest(challenge_id, code),
        'issued_at': now,
        'expires_at': min(now + CODE_LIFETIME, flow_expires_at),
        'attempts': 0,
    }


def send_code(email, code, *, registering):
    action = 'для регистрации' if registering else 'для входа'
    try:
        sent = send_mail(
            f'Код {action} — Моя рыбалка',
            f'Ваш код {action} в «Мою рыбалку»:\n\n{code}\n\n'
            'Код действует до 10 минут. Никому не сообщайте его.\n'
            'Если вы не запрашивали код, проигнорируйте это письмо.',
            settings.DEFAULT_FROM_EMAIL,
            [email],
        )
    except (OSError, ValueError):
        sent = 0
    if sent != 1:
        raise ChallengeError(
            'mail_unavailable', 'Сейчас не получается отправить код. Попробуйте позже.', 503,
        )


def code_response(values):
    now = timezone.now()
    return {
        'challengeId': str(values['challenge_id']),
        'codeExpiresIn': max(0, ceil((values['expires_at'] - now).total_seconds())),
        'resendIn': max(0, ceil((values['issued_at'] + RESEND_DELAY - now).total_seconds())),
    }


def start(request, user, *, registering):
    now = timezone.now()
    flow_expires_at = now + FLOW_LIFETIME
    code, values = new_code(now, flow_expires_at)
    # Limit retention of expired codes and pending registration password hashes.
    EmailChallenge.objects.filter(flow_expires_at__lte=now).delete()
    challenge, _ = EmailChallenge.objects.update_or_create(
        session_binding=binding(request, create=True),
        defaults={
            **values,
            'email': user.email,
            'user_id': None if registering else user.pk,
            'password_proof': user.password if registering else user.get_session_auth_hash(),
            'flow_expires_at': flow_expires_at,
        },
    )
    try:
        send_code(challenge.email, code, registering=registering)
    except ChallengeError:
        EmailChallenge.objects.filter(pk=challenge.pk, challenge_id=challenge.challenge_id).delete()
        raise
    return code_response(values)


def resend_delay(challenge, now):
    delay = (challenge.issued_at + RESEND_DELAY - now).total_seconds()
    if delay > 0:
        seconds = ceil(delay)
        raise ChallengeError(
            'rate', f'Новый код можно запросить через {seconds} сек.', 429, retry_after=seconds,
        )


def valid_login_user(challenge, *, lock=False):
    users = User.objects.select_for_update() if lock else User.objects
    user = users.filter(pk=challenge.user_id, email=challenge.email, is_active=True).first()
    if user is None or not constant_time_compare(user.get_session_auth_hash(), challenge.password_proof):
        return None
    return user


def resend(challenge):
    now = timezone.now()
    resend_delay(challenge, now)
    if challenge.user_id is not None and valid_login_user(challenge) is None:
        raise invalid_challenge()
    code, values = new_code(now, challenge.flow_expires_at, challenge)
    updated = EmailChallenge.objects.filter(
        pk=challenge.pk, challenge_id=challenge.challenge_id,
        flow_expires_at__gt=now, issued_at__lte=now - RESEND_DELAY,
    ).update(**values)
    if not updated:
        raise invalid_challenge()
    try:
        send_code(challenge.email, code, registering=challenge.user_id is None)
    except ChallengeError:
        EmailChallenge.objects.filter(
            pk=challenge.pk, challenge_id=values['challenge_id'],
        ).update(**{name: getattr(challenge, name) for name in values})
        raise
    return code_response(values)


def consume(request):
    challenge = find_challenge(request)
    code = request.payload.get('code')
    if not isinstance(code, str) or re.fullmatch(r'[0-9]{6}', code) is None:
        raise invalid_code()
    now = timezone.now()
    if challenge.attempts >= MAX_ATTEMPTS:
        raise attempts_exhausted()
    if challenge.expires_at <= now:
        raise ChallengeError('expired', 'Срок действия кода истёк. Запросите новый.')
    pending = EmailChallenge.objects.filter(
        pk=challenge.pk, challenge_id=challenge.challenge_id,
        attempts__lt=MAX_ATTEMPTS, expires_at__gt=now,
    )
    if not constant_time_compare(code_digest(challenge.challenge_id, code), challenge.code_digest):
        changed = pending.update(attempts=F('attempts') + 1)
        if not changed:
            raise invalid_challenge()
        if challenge.attempts + 1 >= MAX_ATTEMPTS:
            raise attempts_exhausted()
        raise invalid_code('Код не подошёл. Проверьте его и попробуйте ещё раз.')

    registering = challenge.user_id is None
    with transaction.atomic():
        # Claim this exact code with a conditional write before using it.
        if not pending.update(attempts=MAX_ATTEMPTS):
            raise invalid_challenge()
        EmailChallenge.objects.filter(pk=challenge.pk, challenge_id=challenge.challenge_id).delete()
        if registering:
            try:
                with transaction.atomic():
                    user = User.objects.create(email=challenge.email, password=challenge.password_proof)
            except IntegrityError:
                user = None
        else:
            user = valid_login_user(challenge, lock=True)
    if user is None:
        if registering:
            raise ChallengeError('account', ACCOUNT_EXISTS_MESSAGE)
        raise invalid_challenge()
    request.session.pop(SESSION_KEY, None)
    return user, registering