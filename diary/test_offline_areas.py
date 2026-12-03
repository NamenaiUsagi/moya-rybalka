import json
import sqlite3
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

from django.test import RequestFactory, SimpleTestCase

from . import offline_areas


DEFAULT_BBOX = {'west': '150.75', 'south': '59.52', 'east': '151', 'north': '59.65'}
DATASET_BBOX = [145.0, 58.0, 164.0, 66.0]
DATASET_SOURCE = 'https://example.test/map-data.pbf'


class OfflineAreaTests(SimpleTestCase):
    def setUp(self):
        super().setUp()
        self.factory = RequestFactory()
        directory = self.enterContext(TemporaryDirectory())
        self.path = Path(directory) / 'offline.sqlite3'
        self.enterContext(self.settings(OFFLINE_AREA_DATASET=self.path))
        with closing(sqlite3.connect(self.path)) as database, database:
            database.executescript(
                '''
                CREATE TABLE map_metadata(key TEXT PRIMARY KEY, value TEXT NOT NULL);
                CREATE TABLE map_features(
                    id INTEGER PRIMARY KEY, kind TEXT NOT NULL, subtype TEXT NOT NULL,
                    name TEXT, geometry TEXT NOT NULL
                );
                CREATE VIRTUAL TABLE map_bounds USING rtree(id, west, east, south, north);
                '''
            )
            database.executemany(
                'INSERT INTO map_metadata VALUES (?, ?)',
                [('coverage', json.dumps(DATASET_BBOX)), ('source', DATASET_SOURCE), ('date', '2026-11-30')],
            )
            entries = [
                ('road', 'track', 'Дорога к реке', [[150.75, 59.52], [150.9, 59.6]]),
                ('river', 'river', 'Ола', [[150.8, 59.53], [150.9, 59.54]]),
                ('lake', 'lake', 'Озеро', [[150.81, 59.55], [150.82, 59.57], [150.83, 59.55], [150.81, 59.55]]),
                ('road', 'primary', 'Дорога вне участка', [[152.0, 60.0], [152.3, 60.1]]),
            ]
            for key, (kind, subtype, name, coordinates) in enumerate(entries, 1):
                geometry = (
                    {'type': 'Polygon', 'coordinates': [coordinates]} if kind == 'lake'
                    else {'type': 'LineString', 'coordinates': coordinates}
                )
                database.execute(
                    'INSERT INTO map_features VALUES (?, ?, ?, ?, ?)',
                    (key, kind, subtype, name, json.dumps(geometry)),
                )
                x, y = zip(*coordinates)
                database.execute(
                    'INSERT INTO map_bounds VALUES (?, ?, ?, ?, ?)',
                    (key, min(x), max(x), min(y), max(y)),
                )

    def get(self, params=None, *, endpoint=offline_areas.detail, auth=True):
        request = self.factory.get('/api/places/offline-area', DEFAULT_BBOX if params is None else params)
        request.user = SimpleNamespace(is_authenticated=auth)
        response = endpoint(request)
        try:
            content = b''.join(response.streaming_content) if response.streaming else response.content
            return response, json.loads(content)
        finally:
            response.close()

    def test_coverage_describes_available_bounds_and_data_source(self):
        response, data = self.get(endpoint=offline_areas.coverage)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(data['bbox'], DATASET_BBOX)
        self.assertEqual(data['source'], DATASET_SOURCE)
        self.assertEqual(data['sourceUrl'], offline_areas.SOURCE_ARCHIVE_URL)
        self.assertEqual(data['license'], offline_areas.LICENSE_URL)

    def test_detail_returns_only_intersecting_roads_and_water_with_attribution(self):
        response, data = self.get()
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.streaming)
        self.assertEqual(response['Content-Type'], 'application/geo+json')
        self.assertEqual(data['type'], 'FeatureCollection')
        self.assertEqual(data['bbox'], [float(value) for value in DEFAULT_BBOX.values()])
        self.assertEqual(data['attribution'], '© OpenStreetMap')
        self.assertEqual(data['attributionUrl'], offline_areas.ATTRIBUTION_URL)
        self.assertEqual(data['license'], offline_areas.LICENSE_URL)
        self.assertEqual(data['sourceUrl'], offline_areas.SOURCE_ARCHIVE_URL)
        self.assertEqual(data['date'], '2026-11-30')
        features = data['features']
        self.assertEqual([item['properties']['kind'] for item in features], ['road', 'river', 'lake'])
        self.assertEqual(features[0]['properties']['subtype'], 'track')
        self.assertEqual(features[1]['properties']['name'], 'Ола')
        self.assertEqual(features[2]['geometry']['type'], 'Polygon')
        url = urlsplit(data['dataUrl'])
        self.assertEqual(url.path, '/api/places/offline-area')
        self.assertEqual(
            {key: float(value[0]) for key, value in parse_qs(url.query).items()},
            {key: float(value) for key, value in DEFAULT_BBOX.items()},
        )

    def test_download_requires_authentication(self):
        for endpoint in (offline_areas.coverage, offline_areas.detail, offline_areas.source):
            with self.subTest(endpoint=endpoint):
                response, data = self.get(endpoint=endpoint, auth=False)
                self.assertEqual(response.status_code, 401)
                self.assertEqual(data['error'], 'auth')

    def test_source_streams_the_same_database_with_license(self):
        request = self.factory.get(offline_areas.SOURCE_ARCHIVE_URL)
        request.user = SimpleNamespace(is_authenticated=True, pk=1)
        with patch.object(offline_areas, 'limit', return_value=None) as limit:
            response = offline_areas.source(request)
        self.addCleanup(response.close)
        self.assertEqual(response.status_code, 200)
        self.assertIn('attachment; filename="moya-rybalka-magadan-osm.sqlite3"', response['Content-Disposition'])
        self.assertIn(offline_areas.LICENSE_URL, response['Link'])
        self.assertEqual(b''.join(response.streaming_content), self.path.read_bytes())
        limit.assert_called_once_with(request, 'offline-map-source', '1', maximum=4, seconds=300, ip_maximum=12)

    def test_invalid_bounds_are_rejected_before_opening_dataset(self):
        with patch.object(offline_areas, 'dataset') as dataset:
            cases = [
                {},
                {**DEFAULT_BBOX, 'west': 'NaN'},
                {**DEFAULT_BBOX, 'south': 'inf'},
                {**DEFAULT_BBOX, 'west': '152'},
                {**DEFAULT_BBOX, 'north': '91'},
                {**DEFAULT_BBOX, 'south': ['59.52', '59.53']},
            ]
            for params in cases:
                with self.subTest(params=params):
                    response, data = self.get(params)
                    self.assertEqual(response.status_code, 400)
                    self.assertEqual(data['error'], 'offline_area_invalid')
            dataset.assert_not_called()

    def test_download_accepts_the_full_dataset_extent(self):
        response, data = self.get(dict(zip(offline_areas.COORDINATES, DATASET_BBOX)))
        self.assertEqual(response.status_code, 200)
        self.assertEqual(data['bbox'], DATASET_BBOX)
        self.assertEqual(len(data['features']), 4)
        self.assertEqual(data['features'][-1]['properties']['name'], 'Дорога вне участка')

    def test_unsupported_and_empty_areas_have_distinct_errors(self):
        response, data = self.get({**DEFAULT_BBOX, 'west': '166', 'east': '166.2'})
        self.assertEqual(response.status_code, 400)
        self.assertEqual(data['error'], 'offline_area_outside_coverage')
        response, data = self.get({**DEFAULT_BBOX, 'west': '160', 'east': '160.2'})
        self.assertEqual(response.status_code, 422)
        self.assertEqual(data['error'], 'offline_area_empty')

    def test_missing_dataset_returns_retryable_error(self):
        self.path.unlink()
        with self.assertLogs('diary.offline_areas', level='WARNING'):
            response, data = self.get()
        self.assertEqual(response.status_code, 503)
        self.assertEqual(data['error'], 'offline_map_unavailable')
