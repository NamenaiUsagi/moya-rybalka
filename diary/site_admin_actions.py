from django.db import router, transaction
from django.db.models import F

from clubs.models import Club, Membership, Message, new_invite_code

from .models import User


def delete_account(account):
    database = router.db_for_write(User, instance=account)
    with transaction.atomic(using=database):
        joined_clubs = Membership.objects.using(database).filter(user=account).values('club_id')
        invitations = list(
            Club.objects.using(database).select_for_update()
            .filter(pk__in=joined_clubs, visibility=Club.Visibility.INVITE)
            .exclude(owner=account)
            .order_by('pk')
        )
        author_clubs = list(
            Message.objects.using(database).filter(author=account)
            .order_by().values_list('club_id', flat=True).distinct()
        )
        account.delete(using=database)
        Club.objects.using(database).filter(pk__in=author_clubs).update(
            moderation_revision=F('moderation_revision') + 1,
        )
        for club in invitations:
            club.invite_code = new_invite_code()
            club.save(using=database, update_fields=['invite_code'])


def remove_participant(membership):
    database = router.db_for_write(Membership, instance=membership)
    with transaction.atomic(using=database):
        club = Club.objects.using(database).select_for_update().filter(pk=membership.club_id).first()
        if club is None:
            return
        removed, _ = Membership.objects.using(database).filter(pk=membership.pk).exclude(user_id=club.owner_id).delete()
        if removed and club.visibility == Club.Visibility.INVITE:
            club.invite_code = new_invite_code()
            club.save(using=database, update_fields=['invite_code'])


def delete_messages(queryset):
    with transaction.atomic(using=queryset.db):
        clubs = list(queryset.order_by().values_list('club_id', flat=True).distinct())
        queryset.delete()
        Club.objects.using(queryset.db).filter(pk__in=clubs).update(
            moderation_revision=F('moderation_revision') + 1,
        )
