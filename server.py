import os
from pathlib import Path

os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'fishing.settings')
from django.conf import settings
from fishing.wsgi import application
from waitress import serve

if __name__ == '__main__':
    admin_mode = os.environ.get('FISHING_LOCAL_ADMIN_ONLY') == '1'
    port = int(os.environ.get('FISHING_PORT', '8770' if admin_mode else '8768'))
    proxy_options = {}
    if os.environ.get('FISHING_TRUST_LOCAL_PROXY') == '1':
        proxy_options = {
            'trusted_proxy': '127.0.0.1',
            'trusted_proxy_headers': {'x-forwarded-proto', 'x-forwarded-for'},
        }

    Path('.data').mkdir(exist_ok=True)
    pid_file = Path('.data/admin.pid' if admin_mode else '.data/server.pid')
    pid_file.write_text(str(os.getpid()), encoding='ascii')
    serve(
        application, host='127.0.0.1', port=port, threads=4, channel_timeout=30,
        max_request_body_size=settings.MAX_TRIP_VIDEO_BYTES + 64 * 1024,
        clear_untrusted_proxy_headers=True,
        **proxy_options,
    )
