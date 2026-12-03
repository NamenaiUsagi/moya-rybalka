import ctypes
import json
import os
import re
from contextlib import closing
from ctypes import wintypes
from dataclasses import dataclass
from http.client import HTTPConnection, HTTPException
from pathlib import Path
from threading import Lock
from time import monotonic

from django.conf import settings

from .monitor_machine import kernel32, ticks


class _ProcessMemoryCounters(ctypes.Structure):
    _fields_ = [
        ('size', wintypes.DWORD),
        ('page_faults', wintypes.DWORD),
        ('peak_working_set', ctypes.c_size_t),
        ('working_set', ctypes.c_size_t),
        ('peak_paged_pool', ctypes.c_size_t),
        ('paged_pool', ctypes.c_size_t),
        ('peak_nonpaged_pool', ctypes.c_size_t),
        ('nonpaged_pool', ctypes.c_size_t),
        ('pagefile', ctypes.c_size_t),
        ('peak_pagefile', ctypes.c_size_t),
    ]


if kernel32:
    kernel32.OpenProcess.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
    kernel32.OpenProcess.restype = wintypes.HANDLE
    kernel32.CloseHandle.argtypes = (wintypes.HANDLE,)
    kernel32.CloseHandle.restype = wintypes.BOOL
    kernel32.GetProcessTimes.argtypes = (wintypes.HANDLE,) + (ctypes.POINTER(wintypes.FILETIME),) * 4
    kernel32.GetProcessTimes.restype = wintypes.BOOL
    kernel32.K32GetProcessMemoryInfo.argtypes = (
        wintypes.HANDLE, ctypes.POINTER(_ProcessMemoryCounters), wintypes.DWORD,
    )
    kernel32.K32GetProcessMemoryInfo.restype = wintypes.BOOL


@dataclass(frozen=True, slots=True)
class _CpuSample:
    pid: int
    created: int
    recorded_at: float
    total_ticks: int
    percent: float | None


_QUERY_LIMITED_INFORMATION = 0x1000
_TICKS_PER_SECOND = 10_000_000
_LOGICAL_CPUS = os.cpu_count() or 1
_sample_lock = Lock()
_previous_sample = None


def _public_pid():
    try:
        hostname_file = Path(settings.DATA_DIR) / 'public-web' / 'hostname.txt'
        hostname = hostname_file.read_text(encoding='ascii').strip()
        if not re.fullmatch(r'[a-z0-9-]+\.[a-z0-9-]+\.ts\.net', hostname):
            return None
        with closing(HTTPConnection('127.0.0.1', 8769, timeout=0.5)) as connection:
            connection.request('GET', '/api/health', headers={
                'Host': hostname,
                'X-Forwarded-Proto': 'https',
            })
            response = connection.getresponse()
            if response.status != 200:
                return None
            document = json.loads(response.read(512))
    except (OSError, HTTPException, ValueError):
        return None
    if not isinstance(document, dict) or document.get('service') != 'moya-rybalka' or document.get('ok') is not True:
        return None
    pid = document.get('pid')
    return pid if type(pid) is int and 0 < pid <= 0xFFFFFFFF else None


def _process_counters(pid):
    handle = kernel32.OpenProcess(_QUERY_LIMITED_INFORMATION, False, pid)
    if not handle:
        return None
    try:
        created, exited, kernel, user = (wintypes.FILETIME() for _ in range(4))
        if not kernel32.GetProcessTimes(
            handle, ctypes.byref(created), ctypes.byref(exited), ctypes.byref(kernel), ctypes.byref(user),
        ):
            return None
        memory = _ProcessMemoryCounters(size=ctypes.sizeof(_ProcessMemoryCounters))
        working_set = None
        if kernel32.K32GetProcessMemoryInfo(handle, ctypes.byref(memory), memory.size):
            working_set = memory.working_set
        return ticks(created), ticks(kernel) + ticks(user), working_set
    finally:
        kernel32.CloseHandle(handle)


def _cpu_percent(pid, created, total_ticks, now):
    global _previous_sample
    percent = None
    last = _previous_sample
    if last and (pid, created) == (last.pid, last.created):
        elapsed = now - last.recorded_at
        if elapsed < 0.25:
            return last.percent
        delta = total_ticks - last.total_ticks
        if elapsed <= 30 and delta >= 0:
            percent = round(min(100, 100 * delta / (_TICKS_PER_SECOND * elapsed * _LOGICAL_CPUS)), 1)
    _previous_sample = _CpuSample(pid, created, now, total_ticks, percent)
    return percent


def snapshot(pid=None):
    global _previous_sample
    result = {'pid': None, 'cpuPercent': None, 'memoryBytes': None}
    if not kernel32:
        return result
    if pid is None:
        pid = _public_pid()
    with _sample_lock:
        counters = _process_counters(pid) if pid is not None else None
        if counters is None:
            _previous_sample = None
            return result
        created, total_ticks, working_set = counters
        result.update(
            pid=pid,
            cpuPercent=_cpu_percent(pid, created, total_ticks, monotonic()),
            memoryBytes=working_set,
        )
    return result
