import json
import math
import os
import sqlite3
import time
import unicodedata
from contextlib import closing
from decimal import Decimal, InvalidOperation
from http.client import HTTPException
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from django.conf import settings

from .limits import MAX_PLACE_LENGTH
from .validation import InvalidInput
from .views import api, json_response


DEFAULT_PROVIDER = 'https://photon.komoot.io/reverse'
APP_URL = os.environ.get('FISHING_PUBLIC_URL') or None
CACHE_TTL_SECONDS = 7 * 24 * 60 * 60
EMPTY_CACHE_TTL_SECONDS = 24 * 60 * 60
MAX_CACHE_ENTRIES = 10_000
MAX_RESPONSE_BYTES = 32 * 1024
LOOKUP_TIMEOUT_SECONDS = 2.5
MAX_WATER_DISTANCE_METERS = 400

SETTLEMENT_TYPES = ('city', 'town', 'village', 'hamlet', 'locality', 'suburb', 'neighbourhood')
WATER_LABELS = {
    'river': 'Река', 'stream': 'Ручей', 'lake': 'Озеро', 'pond': 'Пруд',
    'reservoir': 'Водохранилище', 'bay': 'Залив', 'canal': 'Канал',
}
WATER_TAGS = (
    'waterway', 'water', 'natural:water', 'natural:bay',
    'landuse:reservoir', 'place:sea',
)
WATER_TYPES = (*WATER_LABELS, 'water', 'basin', 'lagoon', 'sea', 'ocean')


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


opener = build_opener(NoRedirect())


def rounded_coordinate(raw, maximum):
    if not raw or len(raw) > 32:
        raise InvalidInput('Проверьте координаты.')
    try:
        value = Decimal(raw)
        if not value.is_finite() or not -maximum <= value <= maximum:
            raise InvalidOperation
        rounded = value.quantize(Decimal('0.001'))
    except InvalidOperation:
        raise InvalidInput('Проверьте координаты.') from None
    return str(abs(rounded) if not rounded else rounded)


def clean_name(value):
    if not isinstance(value, str):
        return None
    cleaned = ''.join(char for char in ' '.join(value.split()) if not unicodedata.category(char).startswith('C'))
    return cleaned[:MAX_PLACE_LENGTH].rstrip() or None


def water_name(name, kind):
    label = WATER_LABELS.get(kind)
    if label and label.lower() not in name.lower().replace('-', ' ').split():
        return clean_name(f'{label} {name}')
    return name


def nearby_water(feature, point):
    geometry = feature.get('geometry')
    if not isinstance(geometry, dict) or geometry.get('type') != 'Point':
        return False
    coordinates = geometry.get('coordinates')
    if (
        not isinstance(coordinates, list) or len(coordinates) != 2
        or any(type(value) not in (int, float) for value in coordinates)
    ):
        return False
    lon, lat = coordinates
    if not (-180 <= lon <= 180 and -90 <= lat <= 90):
        return False
    point_lat, point_lon = point
    delta_lon = (lon - point_lon + 180) % 360 - 180
    dy = (lat - point_lat) * 111_320
    dx = delta_lon * math.cos(math.radians(point_lat)) * 111_320
    return math.hypot(dx, dy) <= MAX_WATER_DISTANCE_METERS


def extract_name(data, lat, lon):
    if not isinstance(data, dict) or not isinstance(data.get('features'), list):
        raise ValueError('Unexpected reverse geocoding result.')
    point = float(lat), float(lon)
    locality = None
    for feature in data['features']:
        props = feature.get('properties') if isinstance(feature, dict) else None
        if not isinstance(props, dict):
            continue
        key, kind = props.get('osm_key'), props.get('osm_value')
        name = clean_name(props.get('name'))
        if not name:
            continue
        if kind in WATER_TYPES and key in ('waterway', 'water', 'natural', 'landuse', 'place'):
            if nearby_water(feature, point):
                return water_name(name, kind)
        if locality is None and key == 'place' and kind in SETTLEMENT_TYPES:
            locality = name
    return locality


def fetch_name(provider_url, lat, lon):
    provider = urlsplit(provider_url)
    if (
        provider.scheme != 'https' or not provider.hostname or provider.username is not None
        or provider.query or provider.fragment
    ):
        raise ValueError('Configure an HTTPS reverse geocoding endpoint without query or credentials.')
    query = [('lat', lat), ('lon', lon), ('radius', 2), ('limit', 10)]
    query.extend(('osm_tag', value) for value in WATER_TAGS)
    query.extend(('osm_tag', f'place:{value}') for value in SETTLEMENT_TYPES)
    headers = {
        'Accept': 'application/json',
        'Accept-Language': 'ru',
        'User-Agent': 'MoyaRybalka/1.0',
    }
    if APP_URL:
        headers['User-Agent'] += f' (+{APP_URL})'
        headers['Referer'] = APP_URL
    request = Request(provider._replace(query=urlencode(query)).geturl(), headers=headers)
    try:
        with opener.open(request, timeout=LOOKUP_TIMEOUT_SECONDS) as response:
            payload = response.read(MAX_RESPONSE_BYTES + 1)
    except HTTPError as error:
        error.close()
        raise
    if len(payload) > MAX_RESPONSE_BYTES:
        raise ValueError('Reverse geocoding response exceeds the limit.')
    return extract_name(json.loads(payload), lat, lon)


def cached_name(db, key, now):
    return db.execute(
        'SELECT name FROM place_cache WHERE provider = ? AND lat = ? AND lon = ? AND expires > ?',
        (*key, now),
    ).fetchone()


def lookup(provider, lat, lon):
    cache_path = Path(settings.DATA_DIR) / 'reverse-places.sqlite3'
    key = provider, lat, lon
    with closing(sqlite3.connect(cache_path, timeout=0.05)) as db:
        db.execute(
            'CREATE TABLE IF NOT EXISTS place_cache ('
            'provider TEXT, lat TEXT, lon TEXT, name TEXT, expires REAL, PRIMARY KEY(provider, lat, lon))',
        )
        db.execute('CREATE TABLE IF NOT EXISTS throttle (id INTEGER PRIMARY KEY, complete_time REAL)')
        hit = cached_name(db, key, time.time())
        if hit is not None:
            return hit[0], 200

        # This dedicated SQLite transaction keeps both Waitress processes from
        # querying the provider concurrently. Cached results need only a read.
        with db:
            db.execute('BEGIN IMMEDIATE')
            now = time.time()
            hit = cached_name(db, key, now)
            if hit is not None:
                return hit[0], 200
            previous = db.execute('SELECT complete_time FROM throttle WHERE id = 1').fetchone()
            if previous and 0 <= now - previous[0] < 1:
                return None, 429

            try:
                name = fetch_name(provider, lat, lon)
            except (URLError, OSError, HTTPException, ValueError, RecursionError):
                name, status = None, 503
            else:
                status = 200
            finished = time.time()
            db.execute('INSERT OR REPLACE INTO throttle VALUES (1, ?)', (finished,))
            if status == 200:
                ttl = CACHE_TTL_SECONDS if name else EMPTY_CACHE_TTL_SECONDS
                db.execute('INSERT OR REPLACE INTO place_cache VALUES (?, ?, ?, ?, ?)', (*key, name, finished + ttl))
                db.execute('DELETE FROM place_cache WHERE expires < ?', (finished,))
                if db.execute('SELECT COUNT(*) FROM place_cache').fetchone()[0] > MAX_CACHE_ENTRIES:
                    db.execute('DELETE FROM place_cache WHERE rowid = (SELECT rowid FROM place_cache ORDER BY expires LIMIT 1)')
            return name, status


@api('GET', True)
def reverse(request):
    lat = rounded_coordinate(request.GET.get('lat'), 90)
    lon = rounded_coordinate(request.GET.get('lon'), 180)
    provider = os.environ.get('FISHING_REVERSE_GEOCODER_URL', DEFAULT_PROVIDER).strip()
    name, status = None, 200
    if provider:
        try:
            name, status = lookup(provider, lat, lon)
        except sqlite3.Error as error:
            locked = getattr(error, 'sqlite_errorcode', None) in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED)
            status = 429 if locked else 503
    response = json_response({'name': name}, status)
    if status == 429:
        response['Retry-After'] = '1'
    return response
