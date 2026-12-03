import json
import logging
import math
import sqlite3
from contextlib import closing
from itertools import chain
from pathlib import Path
from tempfile import SpooledTemporaryFile
from urllib.parse import urlencode

from django.conf import settings
from django.http import FileResponse
from django.views.decorators.gzip import gzip_page

from .views import api, json_response, limit


logger = logging.getLogger(__name__)
ATTRIBUTION = '© OpenStreetMap'
ATTRIBUTION_URL = 'https://www.openstreetmap.org/copyright'
LICENSE_URL = 'https://opendatacommons.org/licenses/odbl/1-0/'
SOURCE_ARCHIVE_URL = '/api/places/offline-area/source'
COORDINATES = ('west', 'south', 'east', 'north')


def error(code, message, status):
    return json_response({'error': code, 'message': message}, status)


def unavailable():
    return error(
        'offline_map_unavailable',
        'Не удалось открыть данные для офлайн-карты. Попробуйте позже.',
        503,
    )


def dataset_path():
    default = Path(settings.BASE_DIR) / 'map_data' / 'offline-detail.sqlite3'
    return Path(getattr(settings, 'OFFLINE_AREA_DATASET', default))


def dataset():
    uri = dataset_path().resolve().as_uri() + '?mode=ro'
    return closing(sqlite3.connect(uri, uri=True, timeout=1))


def valid_rectangle(bbox):
    west, south, east, north = bbox
    return -180 <= west < east <= 180 and -90 <= south < north <= 90


def rectangle(query):
    values = [query.getlist(key) for key in COORDINATES]
    if any(len(matches) != 1 or len(matches[0]) > 32 for matches in values):
        raise ValueError('Expected longitude and latitude bounds')
    bbox = [float(matches[0]) for matches in values]
    if not all(map(math.isfinite, bbox)) or not valid_rectangle(bbox):
        raise ValueError('Invalid rectangle')
    return bbox


def dataset_metadata(database):
    metadata = dict(database.execute(
        "SELECT key, value FROM map_metadata WHERE key IN ('coverage', 'source', 'date')",
    ))
    bbox = json.loads(metadata.get('coverage', 'null'))
    if (
        not isinstance(bbox, list) or len(bbox) != 4
        or any(type(value) not in (int, float) or not math.isfinite(value) for value in bbox)
        or not valid_rectangle(bbox)
    ):
        raise ValueError('Invalid map coverage')
    fields = {
        'bbox': bbox,
        'attribution': ATTRIBUTION,
        'attributionUrl': ATTRIBUTION_URL,
        'license': LICENSE_URL,
        'sourceUrl': SOURCE_ARCHIVE_URL,
    }
    for key in ('source', 'date'):
        if metadata.get(key):
            fields[key] = metadata[key]
    return fields


@api('GET', authenticated=True)
def coverage(request):
    try:
        with dataset() as database:
            metadata = dataset_metadata(database)
    except (OSError, sqlite3.Error, ValueError):
        logger.warning('Offline map coverage is unavailable', exc_info=True)
        return unavailable()
    return json_response(metadata)


@api('GET', authenticated=True)
def source(request):
    restricted = limit(request, 'offline-map-source', str(request.user.pk), maximum=4, seconds=300, ip_maximum=12)
    if restricted:
        return restricted
    try:
        response = FileResponse(
            dataset_path().open('rb'), as_attachment=True,
            filename='moya-rybalka-magadan-osm.sqlite3', content_type='application/vnd.sqlite3',
        )
    except OSError:
        logger.warning('Offline map source archive is unavailable', exc_info=True)
        return unavailable()
    response['Link'] = f'<{LICENSE_URL}>; rel="license"'
    return response


def features_in(database, bbox):
    west, south, east, north = bbox
    return database.execute(
        '''
        SELECT f.kind, f.subtype, f.name, f.geometry
        FROM map_bounds AS r CROSS JOIN map_features AS f
        WHERE r.west <= ? AND r.east >= ? AND r.south <= ? AND r.north >= ?
          AND f.id = r.id
        ORDER BY r.id
        ''',
        (east, west, north, south),
    )


def encode(data):
    return json.dumps(data, ensure_ascii=False, separators=(',', ':')).encode('utf-8')


def feature_collection(database, bbox, metadata):
    rows = iter(features_in(database, bbox))
    first = next(rows, None)
    if first is None:
        return error(
            'offline_area_empty',
            'В этом участке нет доступных дорог или водоёмов. Выберите соседнюю область.',
            422,
        )

    data_url = '/api/places/offline-area?' + urlencode(dict(zip(COORDINATES, bbox)))
    header = encode({**metadata, 'type': 'FeatureCollection', 'bbox': bbox, 'dataUrl': data_url})
    # Keep large exports out of RAM. FileResponse closes the temporary file when the response ends.
    result = SpooledTemporaryFile(max_size=1024 * 1024)
    try:
        result.write(header[:-1] + b',"features":[')
        for index, (kind, subtype, name, geometry) in enumerate(chain((first,), rows)):
            properties = {'kind': kind}
            if subtype:
                properties['subtype'] = subtype
            if name:
                properties['name'] = name
            if index:
                result.write(b',')
            result.write(encode({
                'type': 'Feature',
                'geometry': json.loads(geometry),
                'properties': properties,
            }))
        result.write(b']}')
        result.seek(0)
        return FileResponse(result, content_type='application/geo+json')
    except BaseException:
        result.close()
        raise


@gzip_page
@api('GET', authenticated=True)
def detail(request):
    try:
        west, south, east, north = bbox = rectangle(request.GET)
    except ValueError:
        return error('offline_area_invalid', 'Не удалось прочитать границы участка.', 400)
    try:
        with dataset() as database:
            metadata = dataset_metadata(database)
            min_x, min_y, max_x, max_y = metadata['bbox']
            if not (min_x <= west and south >= min_y and east <= max_x and north <= max_y):
                return error(
                    'offline_area_outside_coverage',
                    'Этот участок выходит за границы загружаемой карты. Выберите область ближе к Магадану.',
                    400,
                )
            return feature_collection(database, bbox, metadata)
    except (OSError, sqlite3.Error, ValueError):
        logger.warning('Offline map data is unavailable', exc_info=True)
        return unavailable()
