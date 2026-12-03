from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
import re

from .limits import MAX_CATCH_MASS_KG, MAX_CATCH_QUANTITY, MAX_GEAR_LENGTH, MAX_PLACE_LENGTH

class InvalidInput(Exception):
    def __init__(self, message, fields=None):
        self.message, self.fields = message, fields or {}

def validate_trip(data):
    if not isinstance(data, dict):
        raise InvalidInput('Не удалось прочитать запись. Проверьте данные.')
    errors = {}
    def text(key, maximum, required=False):
        value = data.get(key) or ''
        if not isinstance(value, str):
            errors[key] = 'Введите текст.'
            return ''
        value = value.strip()
        if required and not value: errors[key] = 'Укажите место рыбалки.'
        if len(value) > maximum: errors[key] = f'Не больше {maximum} символов.'
        return value
    text_limits = [('place', MAX_PLACE_LENGTH), ('weather', 500), ('gear', MAX_GEAR_LENGTH), ('notes', 5000)]
    out = {key: text(key, maximum, key == 'place') for key, maximum in text_limits}
    try:
        if not isinstance(data.get('date'), str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}', data['date']): raise ValueError()
        day = date.fromisoformat(data['date'])
        timezone = data.get('timezone') or 'UTC'
        if not isinstance(timezone, str) or len(timezone) > 100: raise ValueError()
        local_today = datetime.now(ZoneInfo(timezone)).date()
        if day > local_today or day.year < 1900: raise ValueError()
        out['date'] = day
    except (ValueError, TypeError, ZoneInfoNotFoundError):
        errors['date'] = 'Укажите дату с 1900 года, не позднее сегодняшней. Проверьте часы устройства.'
    had_catch = data.get('hadCatch')
    if not isinstance(had_catch, bool): errors['hadCatch'] = 'Выберите результат рыбалки.'
    out['had_catch'] = had_catch is True
    catches = data.get('catches', [])
    out['catches'] = []
    if not isinstance(catches, list) or len(catches) > 100:
        errors['catches'] = 'В одной поездке может быть не больше 100 записей улова.'
        catches = []
    if had_catch is True and not catches: errors['catches'] = 'Добавьте хотя бы одну запись улова.'
    if had_catch is False and catches: errors['catches'] = 'Для поездки без улова записи о рыбе не нужны.'
    for i, row in enumerate(catches):
        prefix = f'catches.{i}.'
        if not isinstance(row, dict):
            errors[prefix+'species'] = 'Проверьте запись улова.'
            continue
        species = row.get('species')
        if not isinstance(species, str) or not species.strip() or len(species) > 100: errors[prefix+'species'] = 'Укажите вид рыбы, не больше 100 символов.'
        quantity = row.get('quantity')
        if type(quantity) is not int or not 1 <= quantity <= MAX_CATCH_QUANTITY:
            errors[prefix+'quantity'] = 'Укажите целое количество от 1 до 9 999.'
        raw_mass = row.get('massKg')
        mass = None
        if raw_mass is not None and raw_mass != '':
            try:
                if not isinstance(raw_mass, str) or not re.fullmatch(r'\d{1,5}([.,]\d{1,3})?', raw_mass): raise ValueError()
                mass = Decimal(raw_mass.replace(',', '.'))
                if not Decimal('0') < mass <= MAX_CATCH_MASS_KG: raise ValueError()
            except (ValueError, InvalidOperation):
                errors[prefix+'massKg'] = 'Укажите массу от 0,001 до 9 999,999 кг, до трёх знаков после запятой.'
        out['catches'].append({'species': str(species or '').strip(), 'quantity': quantity, 'mass_kg': mass})
    for field, limit in [('latitude', 90), ('longitude', 180)]:
        value = data.get(field)
        try:
            value = None if value in (None, '') else Decimal(str(value))
            if value is not None and (not value.is_finite() or not -limit <= value <= limit): raise ValueError()
            out[field] = value
        except (ValueError, InvalidOperation): errors[field] = 'Проверьте координаты.'
    if (out.get('latitude') is None) != (out.get('longitude') is None): errors['latitude'] = 'Широту и долготу нужно указать вместе.'
    if errors: raise InvalidInput('Проверьте выделенные поля.', errors)
    return out
