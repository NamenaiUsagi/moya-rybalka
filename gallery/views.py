import re
import uuid

from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.exceptions import RequestDataTooBig
from django.db import IntegrityError, OperationalError, transaction
from django.db.models import Q, Sum
from django.http import HttpResponse
from django.http.multipartparser import MultiPartParserError

from diary.images import is_jpeg
from diary.models import Trip
from diary.validation import InvalidInput
from diary.views import api, json_response

from .models import PHOTO_TYPE, VIDEO_TYPES, Photo, PhotoRemoval
from .storage import check_media_storage, lock_media_storage


MAX_BYTES = 800 * 1024
MP4_BRANDS = {
    b'isom', b'iso2', b'iso4', b'iso5', b'iso6', b'iso8', b'iso9',
    b'mp41', b'mp42', b'avc1', b'dash', b'M4V ', b'MSNV',
}
WEBM_HEADER = b'\x1a\x45\xdf\xa3'
WEBM_DOCUMENT_TYPE = b'\x42\x82\x84webm'
BYTE_RANGE = re.compile(r'bytes=([0-9]{0,20})-([0-9]{0,20})', re.IGNORECASE)


def error(code, message, status):
    return json_response({'error': code, 'message': message}, status)


def visible_photos(user):
    return Photo.objects.filter(owner=user).filter(Q(trip__isnull=True) | Q(trip__deleted=False))


def used_media_bytes(user):
    from clubs.models import ChatAttachment

    gallery_total = visible_photos(user).aggregate(total=Sum('size_bytes', default=0))['total']
    chat_total = ChatAttachment.objects.filter(owner=user).aggregate(total=Sum('size_bytes', default=0))['total']
    return gallery_total + chat_total


def media_quota_error(user, adding_bytes):
    # On the next upload, release files previously hidden by diary deletion.
    Photo.objects.filter(owner=user, trip__deleted=True).delete()
    if used_media_bytes(user) + adding_bytes > settings.MEDIA_ACCOUNT_BYTES:
        return error('media_quota', 'Место для фото и видео закончилось. Удалите ненужные вложения.', 409)
    if problem := check_media_storage(adding_bytes):
        code, message = problem
        return error(code, message, 409)
    return None


def account_matches(request):
    expected = request.headers.get('X-Gallery-User')
    return expected is None or expected == str(request.user.pk)


def metadata(photo):
    trip = photo.trip
    return {
        'id': str(photo.pk),
        'tripId': str(trip.uuid) if trip else None,
        'tripName': trip.place if trip else None,
        'tripDate': trip.date.isoformat() if trip and trip.date else None,
        'caption': photo.caption,
        'kind': 'video' if photo.media_type in VIDEO_TYPES else 'photo',
        'contentType': photo.media_type,
        'sizeBytes': photo.size_bytes,
        'createdAt': photo.created_at.isoformat(),
        'updatedAt': photo.updated_at.isoformat(),
    }


def caption_text(value):
    if not isinstance(value, str) or len(value.strip()) > 160:
        raise InvalidInput('Подпись должна содержать не больше 160 символов.')
    return value.strip()


def lock_account(user):
    get_user_model().objects.select_for_update().only('pk').get(pk=user.pk)


def video_type(content):
    header = content[:4096]
    if header[4:8] == b'ftyp':
        size = int.from_bytes(header[:4], 'big')
        major_brand = header[8:12]
        if 16 <= size <= len(header) and size < len(content) and size % 4 == 0:
            if major_brand == b'qt  ':
                return 'video/quicktime'
            if major_brand in MP4_BRANDS:
                return 'video/mp4'
    if header.startswith(WEBM_HEADER) and len(header) >= 5:
        first_byte = header[4]
        size_width = 9 - first_byte.bit_length()
        if size_width <= 4 and len(header) >= 4 + size_width:
            fields_start = 4 + size_width
            size = int.from_bytes(header[4:fields_start], 'big') & ((1 << (7 * size_width)) - 1)
            fields_end = fields_start + size
            if fields_end <= len(header) and fields_end < len(content) and WEBM_DOCUMENT_TYPE in header[fields_start:fields_end]:
                return 'video/webm'
    return None


class InvalidMedia(InvalidInput):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def read_media(request):
    if request.content_type != 'multipart/form-data':
        raise InvalidMedia('invalid', 'Не удалось прочитать вложение.')

    images = request.FILES.getlist('image')
    videos = request.FILES.getlist('video')
    if len(images) + len(videos) > 1:
        raise InvalidMedia('invalid', 'Отправьте одно фото или одно видео.')
    if videos:
        video = videos[0]
        limit = settings.MAX_TRIP_VIDEO_BYTES
        if video.size > limit:
            raise InvalidMedia('invalid_video', f'Видео должно занимать не больше {limit / (1024 * 1024):g} МБ.')
        content = video.read(limit + 1)
        media_type = video_type(content)
        if media_type is None or len(content) > limit:
            raise InvalidMedia('invalid_video', 'Не удалось открыть видео в формате MP4, MOV или WebM.')
        return content, media_type

    if not images or images[0].size > MAX_BYTES:
        raise InvalidMedia('invalid_photo', 'Фотография должна занимать не больше 800 КБ.')
    content = images[0].read(MAX_BYTES + 1)
    if len(content) > MAX_BYTES or not is_jpeg(content):
        raise InvalidMedia('invalid_photo', 'Не удалось открыть фотографию в формате JPEG.')
    return content, PHOTO_TYPE


def create_photo(request):
    content, media_type = read_media(request)
    photo_id = uuid.UUID(request.POST.get('photoId', ''))
    trip_value = request.POST.get('tripId')
    trip_id = uuid.UUID(trip_value) if trip_value else None
    caption = caption_text(request.POST.get('caption', ''))

    with transaction.atomic():
        lock_media_storage()
        lock_account(request.user)
        if PhotoRemoval.objects.filter(owner=request.user, photo_id=photo_id).exists():
            return error('photo_deleted', 'Вложение удалено.', 410)
        trip = None
        if trip_id is not None:
            trip = Trip.objects.select_for_update().filter(owner=request.user, uuid=trip_id).first()
            if trip is None:
                return error('trip_pending', 'Вложение отправится после синхронизации поездки.', 409)
            if trip.deleted:
                return error('trip_deleted', 'Поездка удалена.', 410)
        existing = Photo.objects.filter(pk=photo_id, owner=request.user, trip=trip).defer('content').first()
        if existing:
            if existing.media_type != media_type:
                return error('photo_conflict', 'Добавьте файл заново.', 409)
            return json_response({'photo': metadata(existing)})
        size = len(content)
        restricted = media_quota_error(request.user, size)
        if restricted:
            return restricted
        photo = Photo.objects.create(
            pk=photo_id, owner=request.user, trip=trip, caption=caption, content=content,
            size_bytes=size, media_type=media_type,
        )

    return json_response({'photo': metadata(photo)}, 201)


def photos(request):
    if request.method not in {'GET', 'POST'}:
        return error('method', 'Это действие сейчас недоступно.', 405)
    if not request.user.is_authenticated or not account_matches(request):
        return error('auth', 'Войдите, чтобы открыть галерею.', 401)
    try:
        if request.method == 'POST':
            return create_photo(request)
        photos = visible_photos(request.user).select_related('trip').defer('content')
        if request.GET.get('media') != '1':
            photos = photos.filter(media_type=PHOTO_TYPE, trip__isnull=False)
            return json_response({'photos': [metadata(photo) for photo in photos]})
        return json_response({
            'photos': [metadata(photo) for photo in photos],
            'usedBytes': used_media_bytes(request.user),
            'limitBytes': settings.MEDIA_ACCOUNT_BYTES,
        })
    except (ValueError, MultiPartParserError, RequestDataTooBig):
        return error('invalid', 'Не удалось прочитать данные вложения.', 400)
    except InvalidMedia as exc:
        return error(exc.code, exc.message, 400)
    except InvalidInput as exc:
        return error('invalid', exc.message, 400)
    except IntegrityError:
        return error('photo_conflict', 'Не удалось добавить вложение. Добавьте его заново.', 409)
    except OperationalError:
        return error('unavailable', 'Сервер занят. Повторим отправку автоматически.', 503)


def media_response(request, content, content_type):
    content = bytes(content)
    size = len(content)
    status = 200
    content_range = None
    if request.method == 'GET' and 'If-Range' not in request.headers:
        bounds = BYTE_RANGE.fullmatch(request.headers.get('Range', ''))
        if bounds and any(bounds.groups()):
            first, last = bounds.groups()
            if first:
                start = int(first)
                end = min(int(last) + 1, size) if last else size
            else:
                start, end = max(size - int(last), 0), size
            if start < end:
                status = 206
                content_range = f'bytes {start}-{end - 1}/{size}'
                content = content[start:end]
            else:
                status = 416
                content_range = f'bytes */{size}'
                content = b''

    response = HttpResponse(b'' if request.method == 'HEAD' else content, status=status, content_type=content_type)
    response['Accept-Ranges'] = 'bytes'
    response['Content-Length'] = str(len(content))
    if content_range:
        response['Content-Range'] = content_range
    response['Cache-Control'] = 'private, no-store'
    response['X-Content-Type-Options'] = 'nosniff'
    return response


def image(request, photo_id):
    if request.method not in {'GET', 'HEAD'}:
        return error('method', 'Это действие сейчас недоступно.', 405)
    if not request.user.is_authenticated or not account_matches(request):
        return error('auth', 'Войдите, чтобы открыть галерею.', 401)
    try:
        attachment = visible_photos(request.user).filter(pk=photo_id).values_list('content', 'media_type').first()
    except OperationalError:
        return error('unavailable', 'Сервер занят. Попробуйте ещё раз.', 503)
    if attachment is None:
        return error('photo_missing', 'Вложение не найдено.', 404)
    return media_response(request, *attachment)


@api('POST', authenticated=True)
def update_caption(request, photo_id):
    if not account_matches(request):
        return error('auth', 'Войдите, чтобы открыть галерею.', 401)
    caption = caption_text(request.payload.get('caption'))
    with transaction.atomic():
        lock_account(request.user)
        photo = visible_photos(request.user).select_related('trip').defer('content').filter(pk=photo_id).first()
        if photo is None:
            return error('photo_missing', 'Вложение не найдено.', 404)
        if photo.caption != caption:
            photo.caption = caption
            photo.save(update_fields=('caption', 'updated_at'))
    return json_response({'photo': metadata(photo)})


@api('POST', authenticated=True)
def delete_photo(request, photo_id):
    if not account_matches(request):
        return error('auth', 'Войдите, чтобы открыть галерею.', 401)
    with transaction.atomic():
        lock_account(request.user)
        # A delayed upload must not bring a removed attachment back.
        PhotoRemoval.objects.get_or_create(owner=request.user, photo_id=photo_id)
        visible_photos(request.user).filter(pk=photo_id).delete()
    return json_response({'ok': True})
