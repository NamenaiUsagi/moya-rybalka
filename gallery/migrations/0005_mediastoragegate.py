from django.db import migrations, models


def seed_media_storage_gate(apps, schema_editor):
    gate = apps.get_model('gallery', 'MediaStorageGate')
    gate.objects.using(schema_editor.connection.alias).create(pk=1)


class Migration(migrations.Migration):
    dependencies = [
        ('gallery', '0004_photo_owner_and_size'),
    ]

    operations = [
        migrations.CreateModel(
            name='MediaStorageGate',
            fields=[
                ('id', models.PositiveSmallIntegerField(default=1, editable=False, primary_key=True, serialize=False)),
            ],
            options={
                'constraints': [models.CheckConstraint(condition=models.Q(id=1), name='gallery_media_single_gate')],
            },
        ),
        migrations.RunPython(seed_media_storage_gate, migrations.RunPython.noop),
    ]
