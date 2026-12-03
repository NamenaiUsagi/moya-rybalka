from django.apps import AppConfig
from django.db.backends.signals import connection_created

def configure_connection(sender, connection, **kwargs):
    if connection.vendor == 'sqlite':
        with connection.cursor() as cursor:
            cursor.execute('PRAGMA busy_timeout=10000')
            if connection.settings_dict['NAME'] != ':memory:' and not str(connection.settings_dict['NAME']).startswith('file:memory'):
                cursor.execute('PRAGMA journal_mode=WAL')

class DiaryConfig(AppConfig):
    name = 'diary'
    def ready(self):
        connection_created.connect(configure_connection, dispatch_uid='fishing-sqlite')
