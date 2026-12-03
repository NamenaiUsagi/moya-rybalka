"""Local SMTP setup for the Windows desktop deployment."""

import argparse
import ctypes
from datetime import datetime, timezone
from email.message import EmailMessage
import getpass
import json
import logging
import os
from pathlib import Path
import re
import secrets
import smtplib
import ssl
import sys
from tempfile import NamedTemporaryFile
import warnings


CONFIG_NAME = 'mail-settings.json'
SETUP_LOG_NAME = 'mail-setup.log'
SMTP_SSL_PORT = 465
SMTP_HOSTS = {
    'yandex.ru': 'smtp.yandex.ru',
    'ya.ru': 'smtp.yandex.ru',
    'mail.ru': 'smtp.mail.ru',
    'inbox.ru': 'smtp.mail.ru',
    'bk.ru': 'smtp.mail.ru',
    'list.ru': 'smtp.mail.ru',
}


class DataBlob(ctypes.Structure):
    _fields_ = [('size', ctypes.c_uint32), ('data', ctypes.POINTER(ctypes.c_ubyte))]


def windows_protected_data(data, *, decrypt=False):
    if sys.platform != 'win32':
        raise OSError('Windows is required to use the local mail settings.')
    buffer = (ctypes.c_ubyte * len(data)).from_buffer_copy(data)
    source = DataBlob(len(data), buffer)
    result = DataBlob()
    dpapi = ctypes.WinDLL('crypt32', use_last_error=True)
    local_free = ctypes.WinDLL('kernel32', use_last_error=True).LocalFree
    local_free.argtypes = (ctypes.c_void_p,)
    local_free.restype = ctypes.c_void_p
    transform = dpapi.CryptUnprotectData if decrypt else dpapi.CryptProtectData
    transform.argtypes = (
        ctypes.POINTER(DataBlob), ctypes.c_void_p, ctypes.c_void_p,
        ctypes.c_void_p, ctypes.c_void_p, ctypes.c_uint32, ctypes.POINTER(DataBlob),
    )
    transform.restype = ctypes.c_int
    try:
        # CRYPTPROTECT_UI_FORBIDDEN. Default protection uses the Windows user.
        if not transform(ctypes.byref(source), None, None, None, None, 1, ctypes.byref(result)):
            raise ctypes.WinError(ctypes.get_last_error())
        return ctypes.string_at(result.data, result.size)
    finally:
        ctypes.memset(buffer, 0, len(data))
        if result.data:
            ctypes.memset(result.data, 0, result.size)
            local_free(result.data)


def load_local_mail(data_dir):
    try:
        config = json.loads((data_dir / CONFIG_NAME).read_text(encoding='utf-8'))
        address = config['address']
        host = smtp_host(address)
        if not host:
            raise ValueError('Invalid sender.')
        password = windows_protected_data(bytes.fromhex(config['password']), decrypt=True).decode('utf-8')
        if not password:
            raise ValueError('Missing app password.')
        return {'host': host, 'port': SMTP_SSL_PORT, 'address': address, 'password': password}
    except FileNotFoundError:
        return None
    except (OSError, ValueError, KeyError, TypeError):
        logging.getLogger(__name__).error('The local email configuration could not be loaded.')
        return {}


def smtp_host(address):
    if isinstance(address, str) and re.fullmatch(r'[A-Za-z0-9._+-]+@[a-z.]+', address):
        return SMTP_HOSTS.get(address.rsplit('@', 1)[1])
    return None


def write_local_mail(data_dir, address, password):
    data_dir.mkdir(parents=True, exist_ok=True)
    payload = {'address': address, 'password': windows_protected_data(password.encode('utf-8')).hex()}
    temporary = NamedTemporaryFile(mode='w', encoding='utf-8', dir=data_dir, delete=False)
    temporary_path = Path(temporary.name)
    try:
        with temporary:
            json.dump(payload, temporary)
        temporary_path.replace(data_dir / CONFIG_NAME)
    finally:
        temporary_path.unlink(missing_ok=True)


def record_setup(data_dir, status):
    try:
        data_dir.mkdir(parents=True, exist_ok=True)
        with (data_dir / SETUP_LOG_NAME).open('a', encoding='utf-8') as log:
            print(datetime.now(timezone.utc).isoformat(timespec='seconds'), status, file=log)
    except OSError:
        pass


def verify_delivery(data_dir, host, address, password, recipient, *, recipient_confirmed=False):
    context = ssl.create_default_context()
    while True:
        if recipient_confirmed:
            entered_address = ''
            recipient_confirmed = False
        else:
            record_setup(data_dir, 'waiting_for_recipient')
            entered_address = input(f'Куда отправить проверочный код? Enter — на {recipient}: ').strip()
        selected = entered_address or recipient
        if not re.fullmatch(
            r'[A-Za-z0-9._+-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*\.)[A-Za-z]{2,63}', selected,
        ):
            print('Проверьте адрес для проверочного письма.')
            recipient = address
            continue
        recipient = selected
        code = f'{secrets.randbelow(1_000_000):06d}'
        message = EmailMessage()
        message['From'] = address
        message['To'] = recipient
        message['Subject'] = 'Проверка отправки писем — Моя рыбалка'
        message.set_content(f'Код проверки отправки писем в «Моей рыбалке»:\n\n{code}\n')

        try:
            print('Подключаемся к почтовому серверу…', flush=True)
            record_setup(data_dir, 'connecting')
            with smtplib.SMTP_SSL(host, SMTP_SSL_PORT, timeout=10, context=context) as connection:
                record_setup(data_dir, 'authenticating')
                connection.login(address, password)
                record_setup(data_dir, 'sending')
                connection.send_message(message)
                record_setup(data_dir, 'smtp_accepted')
        except smtplib.SMTPRecipientsRefused:
            record_setup(data_dir, 'recipient_refused')
            print('Почтовый сервер отклонил адрес получателя. Проверьте адрес или укажите другой.')
            continue

        print(f'Сервер принял письмо для {recipient}. Проверьте входящие и «Спам».')
        record_setup(data_dir, 'waiting_for_code')
        while entered := input('Код из письма. Если письма нет, нажмите Enter: ').strip():
            if secrets.compare_digest(entered.encode('utf-8'), code.encode('ascii')):
                return
            print('Код не подошёл. Введите код из последнего проверочного письма.')
        print('Можно указать другой адрес или отправить код повторно.')


def read_app_password(address, password_window, recipient=''):
    if password_window:
        import tkinter
        from tkinter import simpledialog

        parent = tkinter.Tk()
        parent.withdraw()
        parent.attributes('-topmost', True)
        try:
            next_step = (
                f'Нажмите ОК, чтобы отправить проверочный код на\n{recipient}.'
                if recipient else 'После этого вернитесь в командную строку.'
            )
            value = simpledialog.askstring(
                'Моя рыбалка — пароль приложения',
                f'Вставьте пароль приложения для\n{address}\n\n{next_step}',
                parent=parent,
                show='*',
            )
            return (value or '').strip()
        finally:
            parent.destroy()

    with warnings.catch_warnings():
        warnings.simplefilter('error', getpass.GetPassWarning)
        return getpass.getpass('Пароль приложения: ').strip()


def configure(sender='', recipient='', password_window=False):
    if sys.platform != 'win32' or not sys.stdin.isatty():
        print('Откройте настройку почты в обычном окне Windows.')
        return 1

    print('Настройка отправителя «Моей рыбалки».')
    print('Подойдёт ящик Яндекс Почты или Mail.ru. Создайте пароль приложения в настройках этого ящика.')
    default_data = Path(__file__).resolve().parent.parent / '.data'
    data_dir = Path(os.environ.get('FISHING_DATA_DIR', default_data))
    record_setup(data_dir, 'waiting_for_sender')
    try:
        address = (sender or input('Адрес отправителя: ')).strip().lower()
        host = smtp_host(address)
        if not host:
            record_setup(data_dir, 'unsupported_sender')
            print('Укажите адрес Яндекс Почты или Mail.ru.')
            return 1
        if sender:
            print(f'Адрес отправителя: {address}')

        record_setup(data_dir, 'waiting_for_app_password')
        if password_window:
            print('Пароль приложения вводится в отдельном окне Windows.', flush=True)
        password = read_app_password(address, password_window, recipient)
        if not password:
            record_setup(data_dir, 'empty_app_password')
            print('Введите пароль приложения.')
            return 1

        verify_delivery(
            data_dir, host, address, password, recipient or address,
            recipient_confirmed=bool(password_window and recipient),
        )
        record_setup(data_dir, 'saving_settings')
        write_local_mail(data_dir, address, password)
    except smtplib.SMTPAuthenticationError as error:
        record_setup(data_dir, f'auth_refused_{error.smtp_code}')
        print(f'Почтовый сервер не принял пароль приложения (SMTP {error.smtp_code}).')
        if host == 'smtp.mail.ru':
            print('В новом ящике Mail.ru проверьте раздел «Безопасность → Внешние сервисы».')
        return 1
    except smtplib.SMTPResponseException as error:
        record_setup(data_dir, f'smtp_error_{error.smtp_code}')
        print(f'Почтовый сервер не принял команду (SMTP {error.smtp_code}).')
        return 1
    except TimeoutError:
        record_setup(data_dir, 'smtp_timeout')
        print('Почтовый сервер не ответил вовремя.')
        return 1
    except UnicodeError:
        record_setup(data_dir, 'invalid_app_password_characters')
        print('Проверьте раскладку и скопируйте пароль приложения из настроек почты.')
        return 1
    except (getpass.GetPassWarning, OSError):
        record_setup(data_dir, 'local_or_network_error')
        print('Не удалось подключиться к почтовому серверу или сохранить настройки.')
        return 1
    except (EOFError, KeyboardInterrupt):
        record_setup(data_dir, 'cancelled')
        print('\nНастройка отменена.')
        return 1

    record_setup(data_dir, 'confirmed')
    print('Отправитель подключён. Коды включатся после перезапуска сервера.')
    return 0


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--sender', default='')
    parser.add_argument('--recipient', default='')
    parser.add_argument('--password-window', action='store_true')
    arguments = parser.parse_args()
    raise SystemExit(configure(arguments.sender, arguments.recipient, arguments.password_window))
