import sqlite3
from contextlib import closing
from datetime import datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from django.test import SimpleTestCase

from .monitoring import _Meter, _Totals, _snapshot, _store, _utc_text


class SiteMetricsTests(SimpleTestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.path = Path(temporary.name) / 'metrics.sqlite3'
        self.now = int(datetime(2026, 11, 24, 0, 2, 15).timestamp())
        self.minute = self.now - self.now % 60

    def test_empty_snapshot_does_not_create_database(self):
        result = _snapshot(self.path, self.now)
        self.assertIsNone(result['startedAt'])
        self.assertEqual(result['visits']['week'], 0)
        self.assertEqual(len(result['visits']['days']), 7)
        self.assertEqual(result['traffic']['requests'], 0)
        self.assertEqual(len(result['traffic']['minutes']), 30)
        self.assertFalse(self.path.exists())

    def test_rollups_keep_original_start_and_use_local_date(self):
        yesterday = self.minute - 180
        old = int((datetime(2026, 11, 24) - timedelta(days=10)).timestamp())
        cutoff = self.minute - 8 * 86400
        _store(
            self.path,
            {old: _Totals(9, 9, 0, 81), yesterday: _Totals(1, 2, 1, 40), self.minute: _Totals(2, 1, 0, 16)},
            yesterday + 11,
            cutoff,
        )
        _store(
            self.path,
            {self.minute: _Totals(1, 2, 0, 40), old: _Totals(5, 5, 0, 50)},
            self.now,
            cutoff,
        )

        result = _snapshot(self.path, self.now)
        self.assertEqual(result['startedAt'], _utc_text(yesterday + 11))
        self.assertEqual(result['visits']['today'], 3)
        self.assertEqual(result['visits']['week'], 4)
        self.assertEqual(result['visits']['days'][-2:], [
            {'date': '2026-11-23', 'count': 1},
            {'date': '2026-11-24', 'count': 3},
        ])
        self.assertEqual(result['traffic']['requests'], 5)
        self.assertEqual(result['traffic']['serverErrors'], 1)
        self.assertEqual(result['traffic']['averageMs'], 19.2)
        self.assertEqual(result['traffic']['minutes'][-1]['requests'], 3)
        with closing(sqlite3.connect(self.path)) as connection:
            self.assertIsNone(connection.execute('SELECT minute FROM metrics WHERE minute = ?', (old,)).fetchone())

    def test_failed_batch_is_added_once_on_retry(self):
        meter = _Meter(self.path)
        with patch('diary.monitoring.time.time', return_value=self.now), patch('diary.monitoring.Thread'):
            meter.add(_Totals(1, 1, 0, 48))
            with self.assertLogs('diary.monitoring', level='WARNING'), patch(
                'diary.monitoring._store', side_effect=sqlite3.OperationalError('test lock')
            ):
                meter._flush()
            meter.add(_Totals(1, 1, 1, 50))
            meter._flush()
            meter._flush()

        result = _snapshot(self.path, self.now)
        self.assertEqual(result['visits']['today'], 2)
        self.assertEqual(result['traffic']['requests'], 2)
        self.assertEqual(result['traffic']['serverErrors'], 1)
        self.assertEqual(result['traffic']['averageMs'], 49.0)

