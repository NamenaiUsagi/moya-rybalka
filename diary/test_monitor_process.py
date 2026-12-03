import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from django.test import SimpleTestCase, override_settings

from . import monitor_process


class PublicProcessMetricsTests(SimpleTestCase):
    def test_discovery_checks_local_public_health_response(self):
        with TemporaryDirectory() as directory:
            config = Path(directory) / 'public-web'
            config.mkdir()
            (config / 'hostname.txt').write_text('fishing.example.ts.net', encoding='ascii')
            with override_settings(DATA_DIR=Path(directory)), patch.object(monitor_process, 'HTTPConnection') as connector:
                connection = connector.return_value
                response = connection.getresponse.return_value
                response.status = 200
                payload = {'service': 'moya-rybalka', 'ok': True, 'pid': 1234}
                response.read.return_value = json.dumps(payload).encode()
                self.assertEqual(monitor_process._public_pid(), 1234)
                connector.assert_called_once_with('127.0.0.1', 8769, timeout=0.5)
                connection.request.assert_called_once_with('GET', '/api/health', headers={
                    'Host': 'fishing.example.ts.net',
                    'X-Forwarded-Proto': 'https',
                })
                connection.close.assert_called_once()
                for invalid in (
                    {'service': 'other-app', 'ok': True, 'pid': 1234},
                    {'service': 'moya-rybalka', 'ok': False, 'pid': 1234},
                    {'service': 'moya-rybalka', 'ok': True, 'pid': True},
                ):
                    response.read.return_value = json.dumps(invalid).encode()
                    self.assertIsNone(monitor_process._public_pid())

    def test_cpu_percent_handles_reused_pid_and_intervals(self):
        with patch.object(monitor_process, '_previous_sample', None), patch.object(monitor_process, '_LOGICAL_CPUS', 4):
            measure = monitor_process._cpu_percent
            self.assertIsNone(measure(112, 9, 0, 0.0))
            self.assertEqual(measure(112, 9, 20_000_000, 2.0), 25.0)
            self.assertEqual(measure(112, 9, 20_000_000, 2.1), 25.0)
            self.assertIsNone(measure(112, 10, 1, 3.0))
            self.assertEqual(measure(112, 10, 20_000_001, 5.0), 25.0)
            self.assertIsNone(measure(112, 10, 40_000_001, 36.0))
