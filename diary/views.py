import hashlib
import json
import logging
import os
import time
import unicodedata
import uuid
from functools import wraps
from pathlib import Path
from django.conf import settings
from django.contrib.auth import authenticate, login, logout
from django.contrib.auth.password_validation import validate_password
from django.contrib.auth.tokens import default_token_generator
from django.core.exceptions import ValidationError, RequestDataTooBig
from django.core.mail import send_mail
from django.core.validators import validate_email
from django.db import IntegrityError, OperationalError, transaction
from django.db.models.functions import Length
from django.http import JsonResponse, FileResponse, HttpResponse
from django.http.multipartparser import MultiPartParserError
from django.middleware.csrf import get_token
from django.utils import timezone
from django.utils.encoding import force_bytes, force_str
from django.utils.http import urlsafe_base64_encode, urlsafe_base64_decode
from django.views.decorators.gzip import gzip_page
from clubs.models import Membership
from gallery.storage import check_media_storage, lock_media_storage
from . import email_codes
from .images import is_jpeg
from .site_management import is_site_admin
from .models import User, ProfileAvatar, Trip, Catch, Receipt, Change, ServerState, RateLimit
from .validation import InvalidInput, validate_trip
from .web_shell import get_web_bundle

logger = logging.getLogger('diary')
AVATAR_MAX_BYTES = 192 * 1024
AVATAR_MAX_EDGE = 256

def json_response(data, status=200):
    return JsonResponse(data, status=status, json_dumps_params={'ensure_ascii': False})

def api(method, authenticated=False, *, multipart=False):
    def decorate(fn):
        @wraps(fn)
        def wrapped(request, *args, **kwargs):
            if request.method != method: return json_response({'error': 'method', 'message': 'Это действие сейчас недоступно.'}, 405)
            if authenticated and not request.user.is_authenticated: return json_response({'error': 'auth', 'message': 'Войдите снова. Ваши записи на устройстве сохранены.'}, 401)
            try:
                if method == 'POST':
                    if multipart:
                        if request.content_type != 'multipart/form-data':
                            raise InvalidInput('Не удалось прочитать файл.')
                        request.payload = request.POST
                    else:
                        if request.content_type != 'application/json': raise InvalidInput('Не удалось прочитать запрос.')
                        request.payload = json.loads(request.body)
                        if not isinstance(request.payload, dict): raise InvalidInput('Не удалось прочитать запрос.')
                return fn(request, *args, **kwargs)
            except (json.JSONDecodeError, UnicodeDecodeError, RequestDataTooBig, MultiPartParserError):
                return json_response({'error': 'invalid', 'message': 'Не удалось прочитать данные или запись слишком большая.'}, 400)
            except InvalidInput as error:
                return json_response({'error': 'invalid', 'message': error.message, 'fields': error.fields}, 400)
            except OperationalError:
                logger.warning('Database temporarily unavailable at %s', request.path)
                return json_response({'error': 'unavailable', 'message': 'Сервер занят. Повторим попытку автоматически.'}, 503)
        return wrapped
    return decorate

def csrf_failure(request, reason=''):
    return json_response({'error': 'csrf', 'message': 'Обновите соединение и повторите действие. Записи на устройстве сохранены.'}, 403)

def generation():
    return str(ServerState.objects.get_or_create(pk=1)[0].generation)

def avatar_url(user):
    if user and user.avatar_version:
        return f'/api/profile/avatar/{user.pk}/{user.avatar_version}'
    return None


def user_data(user):
    return {
        'id': str(user.pk), 'email': user.email, 'nickname': user.first_name.strip(),
        'avatarUrl': avatar_url(user),
        'isAdmin': is_site_admin(user),
        'joined': user.date_joined.isoformat(),
    }

def auth_response(request):
    return {'user': user_data(request.user), 'csrf': get_token(request), 'generation': generation(), 'passwordReset': bool(settings.EMAIL_HOST), 'emailVerification': settings.EMAIL_VERIFICATION_REQUIRED}

def limit(request, action, identity='', maximum=12, seconds=300, *, ip_maximum=None):
    # Hash identifiers after the server has resolved the client address.
    ip = request.META.get('REMOTE_ADDR', '')
    keys = [(ip, ip_maximum or maximum)]
    if identity:
        keys.append((identity.lower(), maximum))
    for value, threshold in keys:
        key = hashlib.sha256(f'{action}:{value}'.encode()).hexdigest()
        now = int(time.time())
        with transaction.atomic():
            row, _ = RateLimit.objects.select_for_update().get_or_create(key=key, defaults={'window': now})
            if now - row.window >= seconds: row.count, row.window = 0, now
            row.count += 1
            row.save()
            if row.count > threshold:
                return json_response({'error': 'rate', 'message': 'Слишком много попыток. Подождите несколько минут.'}, 429)
    return None

def credentials(payload, repeat=False):
    email, password = payload.get('email'), payload.get('password')
    if not isinstance(email, str) or not isinstance(password, str) or len(password) > 256:
        raise InvalidInput('Проверьте почту и пароль.')
    email = email.strip().lower()
    try: validate_email(email)
    except ValidationError: raise InvalidInput('Проверьте адрес почты.', {'email': 'Например, name@example.ru'})
    if len(email) > 254: raise InvalidInput('Адрес почты слишком длинный.')
    if repeat and password != payload.get('passwordAgain'): raise InvalidInput('Пароли не совпадают.', {'passwordAgain': 'Введите тот же пароль.'})
    return email, password

def password_check(password, user):
    try: validate_password(password, user)
    except ValidationError as error: raise InvalidInput('Выберите более надёжный пароль.', {'password': ' '.join(error.messages)})

@gzip_page
def shell(request):
    bundle = get_web_bundle()
    return HttpResponse(bundle.html, headers=bundle.html_headers)


@gzip_page
def service_worker(request):
    response = HttpResponse(get_web_bundle().worker, content_type='application/javascript; charset=utf-8')
    response['Cache-Control'] = 'no-cache'
    response['Service-Worker-Allowed'] = '/'
    return response

@api('GET')
def health(request):
    data = {'service': 'moya-rybalka', 'ok': True, 'pid': os.getpid()}
    if settings.LOCAL_ADMIN_ONLY:
        data['admin'] = True
    return json_response(data)

@api('GET')
def session(request):
    if request.user.is_authenticated: return json_response(auth_response(request))
    return json_response({'user': None, 'csrf': get_token(request), 'generation': generation(), 'passwordReset': bool(settings.EMAIL_HOST), 'emailVerification': settings.EMAIL_VERIFICATION_REQUIRED})

@api('POST')
def register(request):
    email, password = credentials(request.payload, True)
    blocked = limit(request, 'register', maximum=10, seconds=3600)
    if blocked: return blocked
    user = User(email=email)
    password_check(password, user)
    if settings.EMAIL_VERIFICATION_REQUIRED:
        if User.objects.filter(email__iexact=email).exists():
            return json_response({'error': 'account', 'message': email_codes.ACCOUNT_EXISTS_MESSAGE}, 400)
        user.set_password(password)
        return start_email_verification(request, user, registering=True)
    try:
        with transaction.atomic(): user = User.objects.create_user(email=email, password=password)
    except IntegrityError:
        return json_response({'error': 'account', 'message': email_codes.ACCOUNT_EXISTS_MESSAGE}, 400)
    login(request, user)
    logger.info('Account registered id=%s', user.pk)
    return json_response(auth_response(request), 201)

@api('POST')
def sign_in(request):
    email, password = credentials(request.payload)
    blocked = limit(request, 'login', email, maximum=15)
    if blocked: return blocked
    user = authenticate(request, email=email, password=password)
    if user is None:
        logger.info('Login refused')
        return json_response({'error': 'credentials', 'message': 'Почта или пароль не подходят. Проверьте их и попробуйте ещё раз.'}, 400)
    if settings.EMAIL_VERIFICATION_REQUIRED:
        return start_email_verification(request, user, registering=False)
    return complete_sign_in(request, user, registering=False)


def complete_sign_in(request, user, *, registering):
    login(request, user)
    logger.info('Account registered id=%s' if registering else 'Login id=%s', user.pk)
    return json_response(auth_response(request), 201 if registering else 200)


def code_failure(error):
    data = {'error': error.code, 'message': str(error)}
    if error.fields:
        data['fields'] = error.fields
    if error.retry_after:
        data['resendIn'] = error.retry_after
    response = json_response(data, error.status)
    if error.retry_after:
        response['Retry-After'] = str(error.retry_after)
    return response


def email_send_limit(request, email):
    return limit(request, 'email-code-send', email, maximum=6, seconds=1800, ip_maximum=30)


def start_email_verification(request, user, *, registering):
    blocked = email_send_limit(request, user.email)
    if blocked:
        return blocked
    try:
        values = email_codes.start(request, user, registering=registering)
    except email_codes.ChallengeError as error:
        return code_failure(error)
    return json_response(values, 202)


@api('POST')
def verify_email_code(request):
    try:
        if not settings.EMAIL_VERIFICATION_REQUIRED:
            raise email_codes.invalid_challenge()
        user, registering = email_codes.consume(request)
    except email_codes.ChallengeError as error:
        return code_failure(error)
    return complete_sign_in(request, user, registering=registering)


@api('POST')
def resend_email_code(request):
    try:
        if not settings.EMAIL_VERIFICATION_REQUIRED:
            raise email_codes.invalid_challenge()
        challenge = email_codes.find_challenge(request)
        email_codes.resend_delay(challenge, timezone.now())
        blocked = email_send_limit(request, challenge.email)
        if blocked:
            return blocked
        values = email_codes.resend(challenge)
    except email_codes.ChallengeError as error:
        return code_failure(error)
    return json_response(values, 202)


@api('POST', True)
def sign_out(request):
    logout(request)
    return json_response({'ok': True, 'csrf': get_token(request)})

@api('POST', True)
def change_nickname(request):
    user = request.user
    if request.payload.get('userId') != str(user.pk):
        return json_response({'error': 'auth', 'message': 'Войдите в нужный аккаунт и попробуйте снова.'}, 409)
    nickname = request.payload.get('nickname')
    if not isinstance(nickname, str):
        raise InvalidInput('Введите ник.', {'nickname': 'Введите текст.'})
    nickname = unicodedata.normalize('NFC', nickname.strip())
    if len(nickname) > 48:
        raise InvalidInput('Ник слишком длинный.', {'nickname': 'Не больше 48 символов.'})
    if any(unicodedata.category(char) in {'Cc', 'Cf', 'Cs', 'Zl', 'Zp'} for char in nickname):
        raise InvalidInput('Проверьте ник.', {'nickname': 'Введите ник в одну строку без управляющих символов.'})
    user.first_name = nickname
    user.save(update_fields=['first_name'])
    return json_response({'user': user_data(user)})


def save_avatar(user_id, image):
    with transaction.atomic():
        if image is not None:
            lock_media_storage()
        user = User.objects.select_for_update().get(pk=user_id)
        avatars = ProfileAvatar.objects.filter(user=user)
        if image is None:
            avatars.delete()
            user.avatar_version = None
        else:
            old_size = avatars.values_list(Length('image'), flat=True).first() or 0
            if problem := check_media_storage(len(image) - old_size, write_bytes=len(image)):
                code, message = problem
                return json_response({'error': code, 'message': message}, 409)
            ProfileAvatar.objects.update_or_create(user=user, defaults={'image': image})
            user.avatar_version = uuid.uuid4()
        user.save(update_fields=['avatar_version'])
    return json_response({'user': user_data(user)})


@api('POST', True, multipart=True)
def change_avatar(request):
    if request.payload.get('userId') != str(request.user.pk):
        return json_response({'error': 'auth', 'message': 'Войдите в нужный аккаунт и попробуйте снова.'}, 409)
    image = request.FILES.get('image')
    if image is None or image.size > AVATAR_MAX_BYTES:
        raise InvalidInput('Не удалось загрузить аватарку.', {'image': 'Выберите изображение для профиля.'})
    content = image.read(AVATAR_MAX_BYTES + 1)
    if len(content) > AVATAR_MAX_BYTES or not is_jpeg(content, max_edge=AVATAR_MAX_EDGE, square=True):
        raise InvalidInput('Не удалось открыть аватарку.', {'image': 'Выберите другой файл.'})
    return save_avatar(request.user.pk, content)


@api('POST', True)
def remove_avatar(request):
    if request.payload.get('userId') != str(request.user.pk):
        return json_response({'error': 'auth', 'message': 'Войдите в нужный аккаунт и попробуйте снова.'}, 409)
    return save_avatar(request.user.pk, None)


@api('GET', True)
def avatar_image(request, user_id, version):
    avatars = ProfileAvatar.objects.filter(user_id=user_id, user__avatar_version=version)
    if user_id != request.user.pk:
        viewer_clubs = Membership.objects.filter(user=request.user).values('club_id')
        shared_members = Membership.objects.filter(club_id__in=viewer_clubs).values('user_id')
        avatars = avatars.filter(user_id__in=shared_members)
    image = avatars.values_list('image', flat=True).first()
    if image is None:
        return json_response({'error': 'avatar_not_found', 'message': 'Аватарка недоступна.'}, 404)
    return HttpResponse(bytes(image), content_type='image/jpeg')


@api('POST', True)
def change_password(request):
    old, new = request.payload.get('currentPassword'), request.payload.get('password')
    blocked = limit(request, 'password', str(request.user.pk), maximum=10)
    if blocked: return blocked
    if not isinstance(old, str) or not request.user.check_password(old): raise InvalidInput('Текущий пароль не подходит.', {'currentPassword': 'Проверьте текущий пароль.'})
    if not isinstance(new, str) or len(new) > 256: raise InvalidInput('Проверьте новый пароль.')
    if new != request.payload.get('passwordAgain'): raise InvalidInput('Новые пароли не совпадают.', {'passwordAgain': 'Введите тот же пароль.'})
    password_check(new, request.user)
    request.user.set_password(new)
    request.user.save(update_fields=['password'])
    logout(request)
    return json_response({'ok': True, 'csrf': get_token(request)})

@api('POST')
def request_reset(request):
    blocked = limit(request, 'reset', maximum=5, seconds=1800)
    if blocked: return blocked
    email = request.payload.get('email', '')
    if not isinstance(email, str): raise InvalidInput('Проверьте адрес почты.')
    try: validate_email(email)
    except ValidationError: raise InvalidInput('Проверьте адрес почты.', {'email': 'Введите адрес вашей почты.'})
    if not settings.EMAIL_HOST:
        return json_response({'error': 'mail_unavailable', 'message': 'Сейчас не получается отправить письмо. Попробуйте позже.'}, 503)
    user = User.objects.filter(email=email.strip().lower(), is_active=True).first()
    if user:
        uid = urlsafe_base64_encode(force_bytes(user.pk))
        token = default_token_generator.make_token(user)
        url = request.build_absolute_uri('/') + f'#/reset/{uid}/{token}'
        try:
            send_mail('Восстановление доступа — Моя рыбалка', f'Чтобы задать новый пароль, перейдите по ссылке:\n{url}\n\nСсылка действует 30 минут. Если вы не запрашивали смену пароля, просто проигнорируйте письмо.', settings.DEFAULT_FROM_EMAIL, [user.email])
        except Exception:
            logger.warning('Password reset mail could not be delivered')
            return json_response({'error': 'mail_unavailable', 'message': 'Сейчас не получается отправить письмо. Попробуйте позже.'}, 503)
    return json_response({'ok': True, 'message': 'Если аккаунт с такой почтой существует, письмо со ссылкой будет отправлено.'})

@api('POST')
def confirm_reset(request):
    blocked = limit(request, 'confirm-reset', maximum=15)
    if blocked: return blocked
    try: user = User.objects.get(pk=force_str(urlsafe_base64_decode(request.payload.get('uid', ''))), is_active=True)
    except (ValueError, TypeError, OverflowError, User.DoesNotExist, UnicodeDecodeError): user = None
    token = request.payload.get('token', '')
    if not user or not isinstance(token, str) or not default_token_generator.check_token(user, token):
        raise InvalidInput('Ссылка уже использована или срок её действия истёк. Запросите новое письмо.')
    password = request.payload.get('password')
    if not isinstance(password, str) or len(password) > 256: raise InvalidInput('Проверьте новый пароль.')
    if password != request.payload.get('passwordAgain'): raise InvalidInput('Пароли не совпадают.', {'passwordAgain': 'Введите тот же пароль.'})
    password_check(password, user)
    with transaction.atomic():
        user = User.objects.select_for_update().get(pk=user.pk)
        if not default_token_generator.check_token(user, token): raise InvalidInput('Ссылка уже использована. Запросите новое письмо.')
        user.set_password(password)
        user.save(update_fields=['password'])
    logout(request)
    return json_response({'ok': True, 'csrf': get_token(request)})

def serialize_trip(trip):
    result = {'id': str(trip.uuid), 'version': trip.version, 'deleted': trip.deleted, 'updatedAt': trip.updated_at.isoformat()}
    if not trip.deleted:
        result['data'] = {'place': trip.place, 'date': trip.date.isoformat(), 'hadCatch': trip.had_catch, 'weather': trip.weather or None, 'gear': trip.gear or None, 'notes': trip.notes or None, 'latitude': str(trip.latitude) if trip.latitude is not None else None, 'longitude': str(trip.longitude) if trip.longitude is not None else None, 'catches': [{'species': c.species, 'quantity': c.quantity, 'massKg': str(c.mass_kg) if c.mass_kg is not None else None} for c in trip.catches.all()]}
    return result

@api('POST', True)
def operation(request):
    payload = request.payload
    try:
        op_id, trip_id = uuid.UUID(payload['operationId']), uuid.UUID(payload['tripId'])
        base = payload['baseVersion']
        if type(base) is not int or not 0 <= base <= 9_000_000_000_000_000: raise ValueError()
        kind = payload['kind']
        if kind not in ('save', 'delete'): raise ValueError()
    except (KeyError, ValueError, TypeError, AttributeError): raise InvalidInput('Не удалось прочитать изменение.')
    request_hash = hashlib.sha256(json.dumps(payload, sort_keys=True, ensure_ascii=False, separators=(',', ':')).encode()).hexdigest()
    with transaction.atomic():
        owner = User.objects.select_for_update().get(pk=request.user.pk)
        current_generation = generation()
        if payload.get('generation') != current_generation:
            return json_response({'error': 'reset_required', 'message': 'Нужно сверить дневник с сервером. Записи на устройстве сохранены.', 'generation': current_generation}, 409)
        receipt = Receipt.objects.filter(owner=owner, operation_id=op_id).first()
        if receipt:
            if receipt.request_hash != request_hash: return json_response({'error': 'operation_reused', 'message': 'Эта запись требует повторной проверки. Ваши данные сохранены.'}, 409)
            return json_response(receipt.response)
        trip = Trip.objects.filter(owner=owner, uuid=trip_id).first()
        current_version = trip.version if trip else 0
        if current_version != base:
            result = {'status': 'conflict', 'trip': serialize_trip(trip) if trip else {'id': str(trip_id), 'version': 0, 'deleted': True}, 'generation': current_generation}
        else:
            values = validate_trip(payload.get('data')) if kind == 'save' else None
            if trip is None: trip = Trip(owner=owner, uuid=trip_id)
            trip.version, trip.deleted = current_version + 1, kind == 'delete'
            if values:
                catches = values.pop('catches')
                for key, value in values.items(): setattr(trip, key, value)
            else:
                catches = []
                trip.place, trip.date, trip.had_catch = '', None, False
                trip.weather, trip.gear, trip.notes = '', '', ''
                trip.latitude, trip.longitude = None, None
            trip.save()
            trip.catches.all().delete()
            Catch.objects.bulk_create([Catch(trip=trip, position=i, **row) for i,row in enumerate(catches)])
            owner.revision += 1
            owner.save(update_fields=['revision'])
            snapshot = serialize_trip(trip)
            Change.objects.create(owner=owner, revision=owner.revision, snapshot=snapshot)
            result = {'status': 'ok', 'trip': snapshot, 'generation': current_generation}
        Receipt.objects.create(owner=owner, operation_id=op_id, request_hash=request_hash, response=result)
    return json_response(result)

@api('GET', True)
def changes(request):
    try:
        after = int(request.GET.get('after', 0))
        count = max(1, min(int(request.GET.get('limit', 100)), 200))
        if after < 0: raise ValueError()
    except (ValueError, TypeError): raise InvalidInput('Не удалось прочитать запрос дневника.')
    current_generation = generation()
    expected = request.GET.get('generation')
    latest = User.objects.get(pk=request.user.pk).revision
    if (expected and expected != current_generation) or after > latest:
        return json_response({'error': 'reset_required', 'message': 'Нужно сверить дневник с сервером. Записи на устройстве сохранены.', 'generation': current_generation}, 409)
    rows = list(Change.objects.filter(owner=request.user, revision__gt=after).order_by('revision')[:count+1])
    has_more = len(rows) > count
    rows = rows[:count]
    return json_response({'changes': [{'cursor': row.revision, 'trip': row.snapshot} for row in rows], 'cursor': rows[-1].revision if rows else after, 'hasMore': has_more, 'generation': current_generation})
