import hashlib
import json
import uuid

from django.db import transaction
from django.db.models import Count, Exists, OuterRef, Q
from django.urls import reverse
from django.views.decorators.http import require_safe

from diary.models import Trip
from diary.validation import InvalidInput
from diary.views import api, avatar_url, json_response, limit
from gallery import views as gallery_views
from gallery.models import VIDEO_TYPES
from gallery.storage import lock_media_storage

from .models import ChatAttachment, Club, Membership, Message, new_invite_code

PAGE_SIZE = 40
CATALOG_SIZE = 24


def error(code, message, status):
    return json_response({'error': code, 'message': message}, status)


def unavailable():
    return error('club_not_found', 'Канал не найден или у вас нет доступа.', 404)


def display_name(user):
    if user is None:
        return 'Бывший участник'
    return user.first_name.strip() or user.email.split('@', 1)[0][:48] or 'Участник'


def tile(club):
    return {
        'id': str(club.pk), 'name': club.name, 'description': club.description,
        'visibility': club.visibility, 'memberCount': club.member_count,
    }


def attachment_data(attachment_id, media_type, caption=''):
    return {
        'id': str(attachment_id), 'kind': 'video' if media_type in VIDEO_TYPES else 'photo',
        'caption': caption, 'contentType': media_type,
    }


def attachment_urls(message, attachments):
    return [
        {
            **attachment,
            'url': reverse('clubs:message_media', kwargs={
                'club_id': message.club_id, 'message_id': message.pk, 'media_id': attachment['id'],
            }),
        }
        for attachment in attachments
    ]


def message_data(message, *, show_avatar=True):
    trip = message.trip
    if trip and 'attachments' in trip:
        trip = {key: value for key, value in trip.items() if key != 'sourceTripId'}
        trip['attachments'] = attachment_urls(message, trip['attachments'])
    data = {
        'id': str(message.pk),
        'authorId': str(message.author_id) if message.author_id else None,
        'author': display_name(message.author),
        'avatarUrl': avatar_url(message.author) if show_avatar else None,
        'text': message.text,
        'trip': trip,
        'createdAt': message.created_at.isoformat(),
    }
    attachments = message.gallery_attachments
    device_attachment = getattr(message, 'device_attachment', None)
    if device_attachment:
        attachments = [attachment_data(device_attachment.pk, device_attachment.media_type)]
        data['deviceUpload'] = True
    if message.device_attachment_removed:
        data['attachmentRemoved'] = True
    if attachments:
        data['attachments'] = attachment_urls(message, attachments)
    return data


def clean_text(payload, key, max_length, label, required=True):
    value = payload.get(key, '')
    if not isinstance(value, str) or '\x00' in value:
        raise InvalidInput(f'Проверьте поле «{label}».')
    value = value.strip()
    if len(value) > max_length or (required and not value):
        raise InvalidInput(f'Проверьте поле «{label}». Максимум {max_length} знаков.')
    return value


def clean_uuid(payload, key, message):
    return checked_uuid(payload.get(key), message)


def checked_uuid(value, message):
    try:
        return uuid.UUID(value)
    except (ValueError, TypeError, AttributeError):
        raise InvalidInput(message)


def clean_media_ids(payload):
    values = payload.get('mediaIds', [])
    if not isinstance(values, list):
        raise InvalidInput('Проверьте список вложений.')
    return list(dict.fromkeys(checked_uuid(value, 'Проверьте список вложений.') for value in values))


def checked_cursor(request, name, default=None):
    try:
        value = int(request.GET[name]) if name in request.GET else default
        if value is not None and not 0 <= value < 2 ** 63:
            raise ValueError
    except (ValueError, TypeError):
        raise InvalidInput('Не удалось прочитать номер страницы.')
    return value


def lock_member_club(request, club_id):
    club = Club.objects.select_for_update().filter(pk=club_id).first()
    if club and Membership.objects.filter(club=club, user=request.user).exists():
        return club
    return None


def lock_owner_club(request, club_id):
    return Club.objects.select_for_update().filter(pk=club_id, owner=request.user).first()


def readable_clubs(user):
    membership = Membership.objects.filter(club_id=OuterRef('pk'), user=user)
    return Club.objects.annotate(is_member=Exists(membership)).filter(
        Q(visibility=Club.Visibility.PUBLIC) | Q(is_member=True),
    )


@api('GET', True)
def index(request):
    participating = Membership.objects.filter(user=request.user).values('club_id')
    clubs = Club.objects.annotate(member_count=Count('memberships'))
    own_clubs = clubs.filter(pk__in=participating)
    search = request.GET.get('q', '').strip()[:80]
    page = min(checked_cursor(request, 'page', 0), 10000)
    start = page * CATALOG_SIZE
    catalog = list(clubs.filter(visibility=Club.Visibility.PUBLIC, name__icontains=search)
                   .exclude(pk__in=participating)[start:start + CATALOG_SIZE + 1])
    return json_response({
        'viewer': str(request.user.pk),
        'clubs': [tile(club) for club in own_clubs],
        'catalog': [tile(club) for club in catalog[:CATALOG_SIZE]],
        'moreCatalog': len(catalog) > CATALOG_SIZE,
    })


@api('POST', True)
def create(request):
    payload = request.payload
    club_id = clean_uuid(payload, 'nonce', 'Не удалось подготовить канал. Повторите действие.')
    name = clean_text(payload, 'name', 80, 'Название канала')
    description = clean_text(payload, 'description', 280, 'Описание', required=False)
    visibility = payload.get('visibility', Club.Visibility.INVITE)
    if visibility not in Club.Visibility.values:
        raise InvalidInput('Выберите тип доступа к каналу.')
    known = Club.objects.filter(pk=club_id, owner=request.user).first()
    if known:
        return json_response({'id': str(known.pk)})
    restricted = limit(request, 'club-create', str(request.user.pk), maximum=15, seconds=3600)
    if restricted:
        return restricted
    with transaction.atomic():
        club, created = Club.objects.get_or_create(
            pk=club_id,
            defaults={
                'owner': request.user, 'name': name, 'description': description,
                'visibility': visibility,
            },
        )
        if club.owner_id != request.user.pk:
            return error('club_create', 'Повторите создание канала.', 409)
        Membership.objects.get_or_create(club=club, user=request.user)
    return json_response({'id': str(club.pk)}, 201 if created else 200)


@api('POST', True)
def join(request):
    payload = request.payload
    if 'id' in payload:
        club_id = clean_uuid(payload, 'id', 'Не удалось открыть канал.')
        lookup = {'pk': club_id, 'visibility': Club.Visibility.PUBLIC}
    else:
        code = clean_text(payload, 'code', 24, 'Код приглашения')
        restricted = limit(request, 'club-join', str(request.user.pk), maximum=45, seconds=600)
        if restricted:
            return restricted
        lookup = {'invite_code': code, 'visibility': Club.Visibility.INVITE}
    with transaction.atomic():
        club = Club.objects.select_for_update().filter(**lookup).first()
        if not club:
            return error('club_join', 'Канал или приглашение не найдено.', 404)
        Membership.objects.get_or_create(club=club, user=request.user)
    return json_response({'id': str(club.pk)})


@api('GET', True)
def detail(request, club_id):
    club = readable_clubs(request.user).annotate(member_count=Count('memberships')).filter(pk=club_id).first()
    if not club:
        return unavailable()
    before = checked_cursor(request, 'before')
    after = checked_cursor(request, 'after')
    if before is not None and after is not None:
        raise InvalidInput('Укажите только одну границу сообщений.')
    messages = Message.objects.filter(club=club).select_related('author', 'device_attachment').only(
        'club', 'text', 'trip', 'created_at', 'gallery_attachments', 'device_attachment_removed',
        'author__first_name', 'author__email', 'author__avatar_version',
        'device_attachment__media_type',
    )
    if after is None:
        if before is not None:
            messages = messages.filter(pk__lt=before)
        page = list(messages.order_by('-pk')[:PAGE_SIZE + 1])
        selected = reversed(page[:PAGE_SIZE])
    else:
        page = list(messages.filter(pk__gt=after).order_by('pk')[:PAGE_SIZE + 1])
        selected = page[:PAGE_SIZE]
    club_members = list(club.memberships.select_related('user').only(
        'user__first_name', 'user__email', 'user__avatar_version',
    ).order_by('joined_at', 'pk')) if club.is_member else []
    member_ids = {member.user_id for member in club_members}
    members = [
        {'id': str(member.user_id), 'name': display_name(member.user),
         'avatarUrl': avatar_url(member.user), 'isOwner': member.user_id == club.owner_id}
        for member in club_members
    ]
    member_stamp = hashlib.sha256(json.dumps(members).encode()).hexdigest()
    is_owner = request.user.pk == club.owner_id
    result = {
        'viewer': str(request.user.pk),
        'club': {
            'id': str(club.pk), 'name': club.name, 'description': club.description,
            'visibility': club.visibility, 'isOwner': is_owner, 'isMember': club.is_member,
            'memberCount': club.member_count,
            'moderationRevision': club.moderation_revision,
        },
        'memberStamp': member_stamp,
        'members': members if request.GET.get('members') != member_stamp else None,
        'messages': [
            message_data(message, show_avatar=message.author_id in member_ids) for message in selected
        ],
        'hasMore': len(page) > PAGE_SIZE,
    }
    if is_owner and club.visibility == Club.Visibility.INVITE:
        result['club']['inviteCode'] = club.invite_code
    return json_response(result)


def previous_message(request, club, nonce):
    return Message.objects.select_related('author', 'device_attachment').defer(
        'device_attachment__content',
    ).filter(
        club=club, author=request.user, nonce=nonce
    ).first()


@api('POST', True)
def send(request, club_id):
    nonce = clean_uuid(request.payload, 'nonce', 'Повторите отправку публикации.')
    media_ids = clean_media_ids(request.payload)
    text = clean_text(request.payload, 'text', 2000, 'Текст публикации', required=not media_ids)
    with transaction.atomic():
        if media_ids:
            gallery_views.lock_account(request.user)
        club = lock_owner_club(request, club_id)
        if not club:
            return unavailable()
        if prior := previous_message(request, club, nonce):
            return json_response({'message': message_data(prior)})
        attachments = None
        if media_ids:
            available = {
                pk: attachment_data(pk, media_type, caption)
                for pk, media_type, caption in gallery_views.visible_photos(request.user).filter(
                    pk__in=media_ids,
                ).values_list('pk', 'media_type', 'caption')
            }
            if len(available) != len(media_ids):
                raise InvalidInput('Одно из вложений недоступно. Выберите файлы заново.')
            attachments = [available[pk] for pk in media_ids]
        item = Message.objects.create(
            club=club, author=request.user, nonce=nonce, text=text, gallery_attachments=attachments,
        )
        return json_response({'message': message_data(item)}, 201)


@api('POST', True, multipart=True)
def upload(request, club_id):
    nonce = clean_uuid(request.payload, 'nonce', 'Повторите отправку вложения.')
    text = clean_text(request.payload, 'text', 2000, 'Текст публикации', required=False)
    with transaction.atomic():
        lock_media_storage()
        gallery_views.lock_account(request.user)
        club = lock_owner_club(request, club_id)
        if not club:
            return unavailable()
        if prior := previous_message(request, club, nonce):
            return json_response({'message': message_data(prior)})
        try:
            content, media_type = gallery_views.read_media(request)
        except gallery_views.InvalidMedia as invalid:
            return error(invalid.code, invalid.message, 400)
        if quota_error := gallery_views.media_quota_error(request.user, len(content)):
            return quota_error
        item = Message.objects.create(club=club, author=request.user, nonce=nonce, text=text)
        ChatAttachment.objects.create(
            message=item, owner=request.user, media_type=media_type, size_bytes=len(content), content=content,
        )
        return json_response({'message': message_data(item)}, 201)


@api('POST', True)
def delete_attachment(request, club_id, message_id):
    with transaction.atomic():
        gallery_views.lock_account(request.user)
        club = lock_member_club(request, club_id)
        if not club:
            return unavailable()
        item = Message.objects.filter(pk=message_id, club=club, author=request.user).first()
        if item and item.device_attachment_removed:
            return json_response({'ok': True})
        if item:
            deleted, _ = ChatAttachment.objects.filter(message=item, owner=request.user).delete()
            if deleted:
                item.device_attachment_removed = True
                item.save(update_fields=('device_attachment_removed',))
                club.moderation_revision += 1
                club.save(update_fields=('moderation_revision',))
                return json_response({'ok': True})
        return error('club_media_not_found', 'Вложение недоступно.', 404)


@api('POST', True)
def share(request, club_id):
    nonce = clean_uuid(request.payload, 'nonce', 'Повторите публикацию поездки.')
    trip_id = clean_uuid(request.payload, 'tripId', 'Выберите поездку для публикации.')
    with transaction.atomic():
        # Дневник меняет поездку и улов под блокировкой владельца.
        gallery_views.lock_account(request.user)
        club = lock_owner_club(request, club_id)
        if not club:
            return unavailable()
        if prior := previous_message(request, club, nonce):
            return json_response({'message': message_data(prior)})
        trip = Trip.objects.filter(owner=request.user, uuid=trip_id, deleted=False).first()
        if not trip or trip.date is None:
            return error('club_trip', 'Поездка ещё не синхронизирована или недоступна.', 404)
        snapshot = {
            'place': trip.place, 'date': trip.date.isoformat(), 'hadCatch': trip.had_catch,
            'catches': [
                {'species': caught.species, 'quantity': caught.quantity,
                 'massKg': str(caught.mass_kg) if caught.mass_kg is not None else None}
                for caught in trip.catches.all()
            ],
        }
        attachments = [
            {'id': str(photo_id), 'kind': 'video' if media_type in VIDEO_TYPES else 'photo',
             'caption': caption}
            for photo_id, media_type, caption in trip.photos.values_list('pk', 'media_type', 'caption')
        ]
        if attachments:
            snapshot.update(sourceTripId=str(trip.uuid), attachments=attachments)
        item = Message.objects.create(club=club, author=request.user, nonce=nonce, trip=snapshot)
        return json_response({'message': message_data(item)}, 201)


@require_safe
def message_media(request, club_id, message_id, media_id):
    if not request.user.is_authenticated:
        return error('auth', 'Войдите, чтобы открыть вложение.', 401)
    missing = error('club_media_not_found', 'Вложение недоступно.', 404)
    accessible = readable_clubs(request.user).order_by().values('pk')
    message = Message.objects.filter(
        pk=message_id, club_id=club_id, club_id__in=accessible,
        author__isnull=False,
    ).values('author_id', 'trip', 'gallery_attachments', 'device_attachment__id').first()
    if message is None:
        return missing
    author_id = message['author_id']
    if message['device_attachment__id'] == media_id:
        media = ChatAttachment.objects.filter(
            pk=media_id, message_id=message_id, owner_id=author_id,
        ).values_list('content', 'media_type').first()
    else:
        snapshot = message['trip']
        attachments = snapshot.get('attachments') if snapshot else message['gallery_attachments']
        if not any(attachment['id'] == str(media_id) for attachment in attachments or ()):
            return missing
        candidates = gallery_views.visible_photos(author_id).filter(pk=media_id)
        if snapshot:
            if not snapshot.get('sourceTripId'):
                return missing
            candidates = candidates.filter(trip__uuid=snapshot['sourceTripId'])
        media = candidates.values_list('content', 'media_type').first()
    if media is None:
        return missing
    return gallery_views.media_response(request, *media)


@api('POST', True)
def leave(request, club_id):
    with transaction.atomic():
        club = lock_member_club(request, club_id)
        if club:
            if club.owner_id == request.user.pk:
                raise InvalidInput('Владелец не может отписаться от своего канала.')
            Membership.objects.filter(club=club, user=request.user).delete()
    return json_response({'ok': True})


@api('POST', True)
def remove(request, club_id):
    member_id = request.payload.get('userId', '')
    if not isinstance(member_id, str) or not member_id.isascii() or not member_id.isdecimal():
        raise InvalidInput('Выберите подписчика.')
    if len(member_id) > 19 or int(member_id) >= 2 ** 63:
        raise InvalidInput('Выберите подписчика.')
    with transaction.atomic():
        club = lock_owner_club(request, club_id)
        if not club:
            return unavailable()
        if int(member_id) == club.owner_id:
            raise InvalidInput('Владельца нельзя удалить из канала.')
        removed, _ = Membership.objects.filter(club=club, user_id=member_id).delete()
        if removed and club.visibility == Club.Visibility.INVITE:
            club.invite_code = new_invite_code()
            club.save(update_fields=['invite_code'])
    return json_response({'ok': True})
