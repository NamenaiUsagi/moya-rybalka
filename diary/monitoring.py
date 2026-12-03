import logging
import sqlite3
import time
from contextlib import closing
from dataclasses import dataclass
from datetime import datetime, time as midnight, timedelta, timezone
from pathlib import Path
from threading import Lock, Thread

from django.conf import settings

logger = logging.getLogger('diary.monitoring')
_RETENTION_SECONDS = 8 * 24 * 60 * 60
_FLUSH_SECONDS = 5


@dataclass(slots=True)
class _Totals:
    visits: int = 0
    requests: int = 0
    server_errors: int = 0
    total_ms: float = 0.0

    def add(self, other):
        self.visits += other.visits
        self.requests += other.requests
        self.server_errors += other.server_errors
        self.total_ms += other.total_ms

    def traffic(self):
        return {
            'requests': self.requests,
            'serverErrors': self.server_errors,
            'averageMs': round(self.total_ms / self.requests, 1) if self.requests else None,
        }


def _store(path, batch, started_at, cutoff):
    with closing(sqlite3.connect(path, timeout=0.5)) as connection:
        connection.execute('PRAGMA journal_mode = WAL')
        with connection:
            connection.execute('BEGIN')
            connection.execute("""
                CREATE TABLE IF NOT EXISTS metrics (
                    minute INTEGER PRIMARY KEY,
                    visits INTEGER NOT NULL,
                    requests INTEGER NOT NULL,
                    server_errors INTEGER NOT NULL,
                    total_ms REAL NOT NULL
                )
            """)
            connection.execute("""
                CREATE TABLE IF NOT EXISTS collection (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    started_at INTEGER NOT NULL
                )
            """)
            connection.execute("""
                INSERT INTO collection (id, started_at) VALUES (1, ?)
                ON CONFLICT(id) DO UPDATE SET started_at = excluded.started_at
                WHERE excluded.started_at < collection.started_at
            """, (started_at,))
            connection.executemany("""
                INSERT INTO metrics (minute, visits, requests, server_errors, total_ms)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(minute) DO UPDATE SET
                    visits = metrics.visits + excluded.visits,
                    requests = metrics.requests + excluded.requests,
                    server_errors = metrics.server_errors + excluded.server_errors,
                    total_ms = metrics.total_ms + excluded.total_ms
            """, (
                (minute, totals.visits, totals.requests, totals.server_errors, totals.total_ms)
                for minute, totals in batch.items() if minute >= cutoff
            ))
            connection.execute('DELETE FROM metrics WHERE minute < ?', (cutoff,))


class _Meter:
    def __init__(self, path):
        self.path = path
        self._pending = {}
        self._started_at = None
        self._lock = Lock()
        self._writer = None
        self._write_failed = False

    def add(self, sample):
        now = int(time.time())
        minute = now - now % 60
        with self._lock:
            if self._started_at is None:
                self._started_at = now
            totals = self._pending.get(minute)
            if totals is None:
                self._pending[minute] = sample
            else:
                totals.add(sample)
            if self._writer is None:
                self._writer = Thread(target=self._run_writer, daemon=True, name='site-metrics')
                try:
                    self._writer.start()
                except RuntimeError:
                    self._writer = None

    def _run_writer(self):
        while True:
            self._flush()
            time.sleep(_FLUSH_SECONDS)

    def _flush(self):
        with self._lock:
            batch, self._pending = self._pending, {}
            started_at = self._started_at
        if not batch:
            return
        cutoff = int(time.time()) - _RETENTION_SECONDS
        try:
            _store(self.path, batch, started_at, cutoff)
        except (OSError, sqlite3.Error):
            # Keep the batch for the next attempt without delaying public responses.
            with self._lock:
                for minute, totals in batch.items():
                    if minute >= cutoff:
                        recent = self._pending.get(minute)
                        if recent is None:
                            self._pending[minute] = totals
                        else:
                            recent.add(totals)
            if not self._write_failed:
                self._write_failed = True
                logger.warning('Site metrics could not be written. The writer will retry.', exc_info=True)
        else:
            self._write_failed = False


def _load(path, oldest, newest):
    if not path.exists():
        return None, {}
    uri = f'{path.resolve().as_uri()}?mode=ro'
    with closing(sqlite3.connect(uri, timeout=0.5, uri=True)) as connection:
        connection.execute('BEGIN')
        if not connection.execute(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'collection'"
        ).fetchone():
            # The first writer may have opened the file before committing its schema.
            return None, {}
        started = connection.execute('SELECT started_at FROM collection WHERE id = 1').fetchone()
        rows = connection.execute("""
            SELECT minute, visits, requests, server_errors, total_ms
            FROM metrics WHERE minute BETWEEN ? AND ?
        """, (oldest, newest))
        return (started[0] if started else None), {
            minute: _Totals(visits, requests, errors, duration)
            for minute, visits, requests, errors, duration in rows
        }


def _utc_text(timestamp):
    return datetime.fromtimestamp(timestamp, timezone.utc).isoformat(timespec='seconds')


def _snapshot(path, now):
    newest = now - now % 60
    oldest_minute = newest - 29 * 60
    today = datetime.fromtimestamp(now).date()
    day_counts = {today - timedelta(days=i): 0 for i in range(6, -1, -1)}
    oldest_day = int(datetime.combine(min(day_counts), midnight.min).timestamp())
    started, series = _load(path, min(oldest_minute, oldest_day), newest)

    for minute, totals in series.items():
        day = datetime.fromtimestamp(minute).date()
        if day in day_counts:
            day_counts[day] += totals.visits

    recent = _Totals()
    minutes = []
    for minute in range(oldest_minute, newest + 1, 60):
        totals = series.get(minute, _Totals())
        minutes.append({'time': _utc_text(minute), **totals.traffic()})
        if minute >= newest - 4 * 60:
            recent.add(totals)

    return {
        'updatedAt': _utc_text(now),
        'startedAt': _utc_text(started) if started is not None else None,
        'visits': {
            'today': day_counts[today],
            'week': sum(day_counts.values()),
            'days': [{'date': day.isoformat(), 'count': count} for day, count in day_counts.items()],
        },
        'traffic': {**recent.traffic(), 'minutes': minutes},
    }


_meter = _Meter(Path(settings.DATA_DIR) / 'site-metrics.sqlite3')


def record_response(status: int, duration_ms: float) -> None:
    _meter.add(_Totals(requests=1, server_errors=int(500 <= status < 600), total_ms=max(0.0, duration_ms)))


def record_visit() -> None:
    _meter.add(_Totals(visits=1))


def snapshot() -> dict:
    return _snapshot(_meter.path, int(time.time()))

