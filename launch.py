"""Local desktop launcher. The server is bound to this computer only."""
import os
import signal
import subprocess
import sys
import time
import urllib.request
import json
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent
os.chdir(ROOT)


def status(url, admin_mode):
    try:
        with urllib.request.urlopen(url + '/api/health', timeout=1) as response:
            data = json.load(response)
            return data if data.get('service') == 'moya-rybalka' and bool(data.get('admin')) == admin_mode else None
    except Exception:
        return None

def main():
    admin_mode = '--admin' in sys.argv
    file_prefix = 'admin' if admin_mode else 'server'
    url = 'http://127.0.0.1:8770' if admin_mode else 'http://localhost:8768'
    landing = url + '/admin/' if admin_mode else url
    if admin_mode:
        os.environ.update(
            FISHING_LOCAL_ADMIN_ONLY='1', FISHING_PORT='8770', HTTPS_ONLY='0',
            DJANGO_ALLOWED_HOSTS='127.0.0.1,localhost,[::1]', FISHING_TRUST_LOCAL_PROXY='0',
        )
    current = status(url, admin_mode)
    if '--stop' in sys.argv:
        pid_file = ROOT / '.data' / f'{file_prefix}.pid'
        if current and pid_file.exists() and int(pid_file.read_text()) == current.get('pid'):
            os.kill(current['pid'], signal.SIGTERM)
            print('Приложение остановлено. Сохранённые записи остались на месте.')
        else:
            print('Приложение уже остановлено.')
        return
    if not current:
        print('Открываем администрирование…' if admin_mode else 'Открываем ваш дневник…')
        os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'fishing.settings')
        import django
        django.setup()
        from django.core.management import call_command
        call_command('migrate', interactive=False, verbosity=0)
        call_command('collectstatic', interactive=False, verbosity=0)
        (ROOT / '.data').mkdir(exist_ok=True)
        with (ROOT / '.data' / f'{file_prefix}.log').open('ab') as log:
            subprocess.Popen([sys.executable, str(ROOT/'server.py')], cwd=ROOT, stdin=subprocess.DEVNULL, stdout=log, stderr=log, creationflags=subprocess.CREATE_NO_WINDOW if os.name=='nt' else 0, close_fds=True)
        for _ in range(60):
            if status(url, admin_mode): break
            time.sleep(.25)
        else:
            raise RuntimeError(f'Не удалось запустить сервер. Подробности в .data/{file_prefix}.log')
    if '--no-browser' not in sys.argv:
        webbrowser.open(landing)
    print(landing)

if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print(str(error))
        sys.exit(1)
