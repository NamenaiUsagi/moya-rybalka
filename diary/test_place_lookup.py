import io
import json
import sqlite3
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import patch
from urllib.error import URLError
from urllib.parse import parse_qs, urlsplit

from django.conf import settings
from django.test import RequestFactory, SimpleTestCase

from . import place_lookup


PROVIDER = 'https://geocoder.example.test/reverse'


def feature(key, kind, name, lat=59.581, lon=151.300):
    return {
        'properties': {'osm_key': key, 'osm_value': kind, 'name': name},
        'geometry': {'type': 'Point', 'coordinates': [lon, lat]},
    }


def payload(*features):
    return io.BytesIO(json.dumps({'features': features}, ensure_ascii=False).encode('utf-8'))


class PlaceLookupTests(SimpleTestCase):
    def setUp(self):
        self.factory = RequestFactory()
        directory = self.enterContext(TemporaryDirectory(dir=settings.DATA_DIR))
        self.enterContext(self.settings(DATA_DIR=Path(directory)))
        self.enterContext(patch.dict('os.environ', {'FISHING_REVERSE_GEOCODER_URL': PROVIDER}))
        self.now = 100.0
        self.enterContext(patch.object(place_lookup, 'time', SimpleNamespace(time=lambda: self.now)))

    def lookup(self, lat='59.5810723', lon='151.3001234', *, authenticated=True):
        request = self.factory.get(
            '/api/places/reverse',
            {'lat': lat, 'lon': lon},
            HTTP_COOKIE='sessionid=private',
            HTTP_AUTHORIZATION='Bearer private',
            HTTP_REFERER='https://private.example.test/',
        )
        request.user = SimpleNamespace(is_authenticated=authenticated)
        return place_lookup.reverse(request)

    def test_only_rounded_coordinates_and_app_headers_go_to_configured_provider(self):
        with patch.object(place_lookup.opener, 'open', return_value=payload(feature('waterway', 'river', 'Ола'))) as open_request:
            response = self.lookup()

        self.assertEqual(response.status_code, 200)
        self.assertEqual(json.loads(response.content), {'name': 'Река Ола'})
        request = open_request.call_args.args[0]
        parsed = urlsplit(request.full_url)
        self.assertEqual(parsed.hostname, 'geocoder.example.test')
        self.assertEqual(parse_qs(parsed.query)['lat'], ['59.581'])
        self.assertEqual(parse_qs(parsed.query)['lon'], ['151.300'])
        self.assertEqual(request.get_header('Accept-language'), 'ru')
        self.assertIn('MoyaRybalka', request.get_header('User-agent'))
        self.assertEqual(request.get_header('Referer'), place_lookup.APP_URL)
        self.assertIsNone(request.get_header('Cookie'))
        self.assertIsNone(request.get_header('Authorization'))
        self.assertLessEqual(open_request.call_args.kwargs['timeout'], 3)

    def test_rejects_invalid_coordinates_and_unauthenticated_requests(self):
        with patch.object(place_lookup.opener, 'open') as open_request:
            self.assertEqual(self.lookup(authenticated=False).status_code, 401)
            for lat, lon in [('91', '0'), ('0', '-181'), ('NaN', '0'), ('0', 'Infinity'), ('', '0')]:
                with self.subTest(lat=lat, lon=lon):
                    self.assertEqual(self.lookup(lat, lon).status_code, 400)
            open_request.assert_not_called()

    def test_uses_nearby_named_water_and_locality_with_no_house_or_region_fallback(self):
        address = feature('building', 'house', 'Частный дом')
        region = feature('place', 'state', 'Магаданская область')
        locality = feature('place', 'town', 'Ола')
        distant_water = feature('water', 'lake', 'Карьер', lat=59.572)
        nearby_water = feature('waterway', 'river', 'Река Ола')
        self.assertEqual(place_lookup.extract_name(
            {'features': [address, region, locality, distant_water]}, '59.581', '151.300',
        ), 'Ола')
        self.assertEqual(place_lookup.extract_name(
            {'features': [address, locality, nearby_water]}, '59.581', '151.300',
        ), 'Река Ола')
        self.assertIsNone(place_lookup.extract_name(
            {'features': [address, region, feature('place', 'isolated_dwelling', 'Название дома')]}, '59.581', '151.300',
        ))

    def test_keeps_cached_results_available_while_shared_sqlite_is_locked(self):
        with patch.object(place_lookup.opener, 'open', return_value=payload(feature('place', 'town', 'Ола'))) as open_request:
            self.assertEqual(self.lookup().status_code, 200)
            with closing(sqlite3.connect(settings.DATA_DIR / 'reverse-places.sqlite3')) as other_db, other_db:
                other_db.execute('BEGIN IMMEDIATE')
                self.assertEqual(json.loads(self.lookup(lat='59.5814').content), {'name': 'Ола'})
                limited = self.lookup(lat='59.582')
                self.assertEqual(limited.status_code, 429)
                self.assertEqual(limited['Retry-After'], '1')
            open_request.assert_called_once()

    def test_persists_cooldown_and_caches_empty_results(self):
        with patch.object(place_lookup.opener, 'open', side_effect=[payload(), payload()]) as open_request:
            self.assertEqual(json.loads(self.lookup().content), {'name': None})
            self.assertEqual(self.lookup().status_code, 200)
            self.assertEqual(self.lookup(lat='59.582').status_code, 429)
            self.now += 1
            self.assertEqual(self.lookup(lat='59.582').status_code, 200)
            self.assertEqual(open_request.call_count, 2)

    def test_handles_unavailable_or_oversized_provider_response(self):
        with patch.object(place_lookup.opener, 'open', side_effect=[
            URLError('offline'), io.BytesIO(b'x' * (place_lookup.MAX_RESPONSE_BYTES + 1)), payload(),
        ]) as open_request:
            self.assertEqual(self.lookup().status_code, 503)
            self.assertEqual(self.lookup().status_code, 429)
            self.now += 1
            self.assertEqual(self.lookup().status_code, 503)
            self.now += 1
            self.assertEqual(self.lookup().status_code, 200)
            self.assertEqual(open_request.call_count, 3)

    def test_empty_provider_url_disables_lookup(self):
        with patch.dict('os.environ', {'FISHING_REVERSE_GEOCODER_URL': ''}), patch.object(place_lookup.opener, 'open') as open_request:
            response = self.lookup()
            self.assertEqual(response.status_code, 200)
            self.assertEqual(json.loads(response.content), {'name': None})
            open_request.assert_not_called()
