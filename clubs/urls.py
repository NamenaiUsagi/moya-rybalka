from django.urls import path

from . import views

app_name = 'clubs'

urlpatterns = [
    path('', views.index, name='index'),
    path('create', views.create, name='create'),
    path('join', views.join, name='join'),
    path('<uuid:club_id>/', views.detail, name='detail'),
    path('<uuid:club_id>/send', views.send, name='send'),
    path('<uuid:club_id>/upload', views.upload, name='upload'),
    path('<uuid:club_id>/share', views.share, name='share'),
    path('<uuid:club_id>/messages/<int:message_id>/media/<uuid:media_id>',
         views.message_media, name='message_media'),
    path('<uuid:club_id>/messages/<int:message_id>/delete-attachment',
         views.delete_attachment, name='delete_attachment'),
    path('<uuid:club_id>/leave', views.leave, name='leave'),
    path('<uuid:club_id>/remove', views.remove, name='remove'),
]
