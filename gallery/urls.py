from django.urls import path

from . import views


urlpatterns = [
    path('photos', views.photos, name='gallery_photos'),
    path('photos/<uuid:photo_id>/image', views.image, name='gallery_image'),
    path('photos/<uuid:photo_id>/caption', views.update_caption, name='gallery_caption'),
    path('photos/<uuid:photo_id>/delete', views.delete_photo, name='gallery_delete'),
]
