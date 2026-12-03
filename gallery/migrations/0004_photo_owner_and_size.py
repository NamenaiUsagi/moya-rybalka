import django.db.models.deletion
from django.conf import settings
from django.db import migrations, models
from django.db.migrations.exceptions import IrreversibleError
from django.db.models import OuterRef, Subquery
from django.db.models.functions import Length


def populate_owner_and_size(apps, schema_editor):
    Photo = apps.get_model('gallery', 'Photo')
    Trip = apps.get_model('diary', 'Trip')
    database = schema_editor.connection.alias
    trip_owner = Trip.objects.using(database).filter(pk=OuterRef('trip_id')).values('owner_id')
    Photo.objects.using(database).update(owner_id=Subquery(trip_owner), size_bytes=Length('content'))


def ensure_no_standalone_media(apps, schema_editor):
    Photo = apps.get_model('gallery', 'Photo')
    if Photo.objects.using(schema_editor.connection.alias).filter(trip_id=None).exists():
        raise IrreversibleError('Standalone gallery media would be lost by reverting this migration.')


class Migration(migrations.Migration):
    dependencies = [
        ('gallery', '0003_photo_media_type'),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.AddField(
            model_name='photo',
            name='owner',
            field=models.ForeignKey(null=True, on_delete=django.db.models.deletion.CASCADE,
                                    related_name='gallery_media', to=settings.AUTH_USER_MODEL),
        ),
        migrations.AddField(
            model_name='photo',
            name='size_bytes',
            field=models.PositiveIntegerField(default=0),
            preserve_default=False,
        ),
        migrations.AlterField(
            model_name='photo',
            name='media_type',
            field=models.CharField(
                choices=[('image/jpeg', 'JPEG'), ('video/mp4', 'MP4'), ('video/webm', 'WebM'),
                         ('video/quicktime', 'MOV')],
                default='image/jpeg', max_length=20,
            ),
        ),
        migrations.AlterField(
            model_name='photo',
            name='trip',
            field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.CASCADE,
                                    related_name='photos', to='diary.trip'),
        ),
        migrations.RunPython(populate_owner_and_size, ensure_no_standalone_media),
        migrations.AlterField(
            model_name='photo',
            name='owner',
            field=models.ForeignKey(on_delete=django.db.models.deletion.CASCADE,
                                    related_name='gallery_media', to=settings.AUTH_USER_MODEL),
        ),
    ]
