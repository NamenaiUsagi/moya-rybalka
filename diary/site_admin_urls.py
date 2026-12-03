from django.urls import path

from . import site_admin_views as views

urlpatterns = [
    path('users/', views.users),
    path('users/<int:user_id>/active', views.account_active),
    path('users/<int:user_id>/delete', views.account_delete),
    path('clubs/', views.clubs),
    path('clubs/<uuid:club_id>/members', views.members),
    path('clubs/<uuid:club_id>/messages', views.messages),
    path('clubs/<uuid:club_id>/delete', views.club_delete),
    path('clubs/<uuid:club_id>/members/<int:membership_id>/delete', views.member_delete),
    path('clubs/<uuid:club_id>/messages/<int:message_id>/delete', views.message_delete),
]
