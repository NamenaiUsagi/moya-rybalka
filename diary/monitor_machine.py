import ctypes
import sys
from ctypes import wintypes
from threading import Lock
from time import monotonic


class MemoryStatus(ctypes.Structure):
    _fields_ = [
        ('length', wintypes.DWORD),
        ('load', wintypes.DWORD),
        ('total_physical', ctypes.c_ulonglong),
        ('available_physical', ctypes.c_ulonglong),
        ('total_page', ctypes.c_ulonglong),
        ('available_page', ctypes.c_ulonglong),
        ('total_virtual', ctypes.c_ulonglong),
        ('available_virtual', ctypes.c_ulonglong),
        ('available_extended_virtual', ctypes.c_ulonglong),
    ]


kernel32 = ctypes.WinDLL('kernel32') if sys.platform == 'win32' else None
if kernel32:
    kernel32.GetSystemTimes.argtypes = (ctypes.POINTER(wintypes.FILETIME),) * 3
    kernel32.GetSystemTimes.restype = wintypes.BOOL
    kernel32.GlobalMemoryStatusEx.argtypes = (ctypes.POINTER(MemoryStatus),)
    kernel32.GlobalMemoryStatusEx.restype = wintypes.BOOL

_cpu_lock = Lock()
_previous_cpu = None


def ticks(filetime):
    return (filetime.dwHighDateTime << 32) | filetime.dwLowDateTime


def cpu_percent():
    global _previous_cpu
    with _cpu_lock:
        now = monotonic()
        if _previous_cpu and now - _previous_cpu[0] < 0.25:
            return _previous_cpu[3]
        idle, kernel, user = (wintypes.FILETIME() for _ in range(3))
        if not kernel32.GetSystemTimes(ctypes.byref(idle), ctypes.byref(kernel), ctypes.byref(user)):
            return None
        idle_ticks, total_ticks = ticks(idle), ticks(kernel) + ticks(user)
        value = None
        if _previous_cpu and now - _previous_cpu[0] <= 30:
            total_delta = total_ticks - _previous_cpu[2]
            idle_delta = idle_ticks - _previous_cpu[1]
            if 0 <= idle_delta <= total_delta and total_delta > 0:
                value = round(100 * (total_delta - idle_delta) / total_delta, 1)
        _previous_cpu = (now, idle_ticks, total_ticks, value)
        return value


def snapshot():
    result = dict(cpuPercent=None, memoryPercent=None, memoryUsedBytes=None, memoryTotalBytes=None)
    if not kernel32:
        return result
    result['cpuPercent'] = cpu_percent()
    memory = MemoryStatus(length=ctypes.sizeof(MemoryStatus))
    if kernel32.GlobalMemoryStatusEx(ctypes.byref(memory)) and memory.total_physical:
        used = memory.total_physical - memory.available_physical
        result.update(
            memoryPercent=round(100 * used / memory.total_physical, 1),
            memoryUsedBytes=used,
            memoryTotalBytes=memory.total_physical,
        )
    return result
