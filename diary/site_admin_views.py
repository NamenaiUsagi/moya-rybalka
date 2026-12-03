from functools import wraps

from django.core.exceptions import PermissionDenied
from django.db.models import Q
from django.http import Http404
from django.shortcuts import get_object_or_404

from clubs.models import Club, Membership, Message
from clubs.views import display_name

from .models import User
from .site_admin_actions import delete_account, delete_messages, remove_participant
from .site_management import is_site_admin, require_site_admin
from .validation import InvalidInput
from .views import api, json_response

PAGE_SIZE = 25


def site_admin_api(method):
    def decorate(view):
        @api(method, True)
        @wraps(view)
        def allowed(request, *args, **kwargs):
            try:
                require_site_admin(request)
                return view(request, *args, **kwargs)
            except PermissionDenied:
                return json_response({'error': 'forbidden', 'message': 'Раздел доступен администратору.'}, 403)
            except Http404:
                return json_response({'error': 'not_found', 'message': 'Запись не найдена.'}, 404)
        return allowed
    return decorate


def search_term(request):
    term = request.GET.get('q', '').strip()
    if len(term) > 100:
        raise InvalidInput('Сократите поисковый запрос до 100 символов.')
    return term


def page_response(request, queryset, item_data):
    cursor = request.GET.get('page', '0')
    if len(cursor) > 5 or not cursor.isascii() or not cursor.isdecimal():
        raise InvalidInput('Укажите номер страницы от 0 до 99999.')
    offset = int(cursor) * PAGE_SIZE
    rows = list(queryset[offset:offset + PAGE_SIZE + 1])
    return json_response({
        'items': [item_data(row) for row in rows[:PAGE_SIZE]],
        'hasMore': len(rows) > PAGE_SIZE,
    })


@site_admin_api('GET')
def users(request):
    accounts = User.objects.order_by('email', 'pk').only(
        'email', 'first_name', 'is_active', 'is_staff', 'is_superuser',
    )
    term = search_term(request)
    if term:
        accounts = accounts.filter(Q(email__icontains=term) | Q(first_name__icontains=term))

    def item(account):
        return {
            'id': str(account.pk), 'email': account.email, 'nickname': account.first_name.strip(),
            'isActive': account.is_active, 'isAdmin': is_site_admin(account),
            'isSelf': account.pk == request.user.pk,
        }
    return page_response(request, accounts, item)


@site_admin_api('POST')
def account_active(request, user_id):
    if user_id == request.user.pk:
        raise InvalidInput('Статус собственного аккаунта изменить нельзя.')
    active = request.payload.get('active')
    if type(active) is not bool:
        raise InvalidInput('Укажите, должен ли аккаунт быть активным.')
    if not User.objects.filter(pk=user_id).update(is_active=active):
        raise Http404
    return json_response({'ok': True})


@site_admin_api('POST')
def account_delete(request, user_id):
    if user_id == request.user.pk:
        raise InvalidInput('Собственный аккаунт нельзя удалить через администрирование.')
    delete_account(get_object_or_404(User, pk=user_id))
    return json_response({'ok': True})


@site_admin_api('GET')
def clubs(request):
    queryset = Club.objects.order_by('name', 'pk').only('name', 'visibility')
    term = search_term(request)
    if term:
        queryset = queryset.filter(name__icontains=term)
    return page_response(request, queryset, lambda club: {
        'id': str(club.pk), 'name': club.name, 'visibility': club.visibility,
    })


@site_admin_api('GET')
def members(request, club_id):
    club = get_object_or_404(Club.objects.only('owner'), pk=club_id)
    queryset = Membership.objects.filter(club_id=club_id).order_by('user__email', 'pk').select_related('user').only(
        'user__email', 'user__first_name',
    )
    term = search_term(request)
    if term:
        queryset = queryset.filter(Q(user__email__icontains=term) | Q(user__first_name__icontains=term))
    return page_response(request, queryset, lambda membership: {
        'id': str(membership.pk), 'email': membership.user.email, 'nickname': membership.user.first_name.strip(),
        'isOwner': membership.user_id == club.owner_id,
    })


@site_admin_api('GET')
def messages(request, club_id):
    get_object_or_404(Club.objects.only('pk'), pk=club_id)
    queryset = Message.objects.filter(club_id=club_id).order_by('-pk').select_related('author').only(
        'author__email', 'author__first_name', 'text', 'trip', 'created_at', 'device_attachment_removed',
    )
    term = search_term(request)
    if term:
        queryset = queryset.filter(
            Q(text__icontains=term) | Q(author__email__icontains=term)
            | Q(author__first_name__icontains=term) | Q(trip__place__icontains=term),
        )

    def item(message):
        trip = message.trip
        return {
            'id': str(message.pk), 'author': display_name(message.author), 'text': message.text,
            'sharedTrip': {'place': trip.get('place', ''), 'date': trip.get('date')} if isinstance(trip, dict) else None,
            'mediaLabel': ('Файл удалён' if message.device_attachment_removed else 'Фото или видео')
            if not message.text and trip is None else '',
            'createdAt': message.created_at.isoformat(),
        }
    return page_response(request, queryset, item)


@site_admin_api('POST')
def club_delete(request, club_id):
    get_object_or_404(Club, pk=club_id).delete()
    return json_response({'ok': True})


@site_admin_api('POST')
def member_delete(request, club_id, membership_id):
    member = get_object_or_404(Membership.objects.select_related('club'), pk=membership_id, club_id=club_id)
    if member.user_id == member.club.owner_id:
        raise InvalidInput('Владельца канала нельзя удалить из списка подписчиков.')
    remove_participant(member)
    return json_response({'ok': True})


@site_admin_api('POST')
def message_delete(request, club_id, message_id):
    queryset = Message.objects.filter(pk=message_id, club_id=club_id)
    if not queryset.exists():
        raise Http404
    delete_messages(queryset)
    return json_response({'ok': True})
