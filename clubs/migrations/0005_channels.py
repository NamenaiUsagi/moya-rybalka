import secrets

from django.db import migrations, models


def convert_friend_channels(apps, schema_editor):
    channels = apps.get_model('clubs', 'Club').objects.using(schema_editor.connection.alias)
    legacy_ids = channels.filter(visibility='friends').values_list('pk', flat=True)
    for channel_id in list(legacy_ids):
        code = secrets.token_urlsafe(12)
        while channels.filter(invite_code=code).exists():
            code = secrets.token_urlsafe(12)
        channels.filter(pk=channel_id).update(visibility='invite', invite_code=code)


class Migration(migrations.Migration):
    dependencies = [
        ('clubs', '0004_message_gallery_attachments_chatattachment'),
    ]

    operations = [
        migrations.RunPython(convert_friend_channels, migrations.RunPython.noop),
        migrations.RemoveField(model_name='club', name='kind'),
        migrations.AlterField(
            model_name='club',
            name='visibility',
            field=models.CharField(
                choices=[('public', 'Публичный'), ('invite', 'По приглашению')],
                default='invite',
                max_length=8,
            ),
        ),
        migrations.AddConstraint(
            model_name='club',
            constraint=models.CheckConstraint(
                condition=models.Q(visibility__in=('public', 'invite')),
                name='channel_visibility_valid',
            ),
        ),
        migrations.AlterModelOptions(
            name='club',
            options={'ordering': ['name', 'pk'], 'verbose_name': 'канал', 'verbose_name_plural': 'каналы'},
        ),
        migrations.AlterModelOptions(
            name='membership',
            options={'verbose_name': 'подписчик', 'verbose_name_plural': 'подписчики'},
        ),
        migrations.AlterModelOptions(
            name='message',
            options={'verbose_name': 'публикация', 'verbose_name_plural': 'публикации'},
        ),
    ]
