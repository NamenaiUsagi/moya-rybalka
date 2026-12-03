(() => {
  'use strict';

  const get = (id) => document.getElementById(id);
  const number = new Intl.NumberFormat('ru-RU');
  const decimal = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });
  const clock = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' });
  const timestamp = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const calendar = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
  const shortCalendar = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit' });
  const status = get('monitor-status');
  const error = get('monitor-error');
  const refreshButton = get('refresh-button');
  const endpoint = get('main').dataset.endpoint || '/monitor/data';
  const protectedMonitor = endpoint !== '/monitor/data';
  const grid = get('monitor-grid');
  const refreshInterval = 6000;
  let hasSnapshot = false;
  let accessLost = false;
  let inFlight = false;
  let timer;

  function element(tag, name, text) {
    const node = document.createElement(tag);
    if (name) node.className = name;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function timeNode(value, text) {
    const node = element('time', '', text);
    node.dateTime = value;
    return node;
  }

  function formatMs(value) {
    return Number.isFinite(value) ? decimal.format(value) + ' мс' : '—';
  }

  function formatBytes(value) {
    if (!Number.isFinite(value) || value < 0) return '—';
    if (value < 1024) return number.format(value) + ' Б';
    const units = ['КиБ', 'МиБ', 'ГиБ', 'ТиБ'];
    let index = 0;
    value /= 1024;
    while (value >= 1024 && index < units.length - 1) {
      value /= 1024;
      index++;
    }
    return decimal.format(value) + ' ' + units[index];
  }

  function renderVisits(visits, startedAt) {
    get('visits-today').textContent = number.format(visits.today);
    get('visits-week').textContent = number.format(visits.week);
    get('collection-time').hidden = !startedAt;
    if (startedAt) {
      const started = get('started-at');
      started.dateTime = startedAt;
      started.textContent = calendar.format(new Date(startedAt));
    }

    const maximum = Math.max(0, ...visits.days.map(({ count }) => count));
    const bars = get('visit-bars');
    get('visits-empty').hidden = maximum > 0;
    bars.hidden = maximum === 0;
    if (!maximum) return;

    const chart = visits.days.map(({ date, count }) => {
      const item = element('li');
      const day = new Date(date + 'T12:00:00');
      item.title = calendar.format(day) + ' · ' + number.format(count);
      const track = element('div', 'visit-track');
      track.setAttribute('aria-hidden', 'true');
      const bar = element('div', 'visit-fill');
      bar.style.setProperty('--bar-height', (count / maximum * 100) + '%');
      track.append(bar);
      item.append(element('span', 'visit-count', number.format(count)), track, timeNode(date, shortCalendar.format(day)));
      return item;
    });
    bars.replaceChildren(...chart);
  }

  function renderResource(name, value) {
    const available = Number.isFinite(value);
    get(name + '-value').textContent = available ? decimal.format(value) + ' %' : '—';
    const meter = get(name + '-meter');
    meter.hidden = !available;
    if (available) meter.value = Math.min(100, Math.max(0, value));
  }

  function renderMachine(machine) {
    renderResource('cpu', machine.cpuPercent);
    renderResource('memory', machine.memoryPercent);
    get('machine-empty').hidden = Number.isFinite(machine.cpuPercent) || Number.isFinite(machine.memoryPercent);
    const memoryDetail = get('memory-detail');
    memoryDetail.hidden = !Number.isFinite(machine.memoryUsedBytes) || !Number.isFinite(machine.memoryTotalBytes);
    if (!memoryDetail.hidden) {
      const used = decimal.format(machine.memoryUsedBytes / 1024 ** 3);
      const total = decimal.format(machine.memoryTotalBytes / 1024 ** 3);
      memoryDetail.textContent = used + ' из ' + total + ' ГиБ';
    }
  }

  function renderServer(server) {
    const { pid, cpuPercent, memoryBytes } = server ?? {};
    renderResource('server-cpu', cpuPercent);
    const memory = get('server-memory-value');
    memory.textContent = formatBytes(memoryBytes);

    const note = get('server-note');
    note.hidden = Number.isFinite(cpuPercent) && Number.isFinite(memoryBytes);
    if (!note.hidden) {
      if (!Number.isInteger(pid) || (!Number.isFinite(cpuPercent) && !Number.isFinite(memoryBytes))) {
        note.textContent = 'Показатели процесса пока недоступны.';
      } else if (!Number.isFinite(cpuPercent)) {
        note.textContent = 'Для замера нагрузки процессора нужно ещё одно обновление.';
      } else {
        note.textContent = 'Объём памяти процесса пока недоступен.';
      }
    }
  }

  function renderStorage(storage) {
    const metrics = get('storage-metrics');
    if (!metrics) return;
    const {
      usedBytes, limitBytes, diskFreeBytes, diskTotalBytes, reserveBytes, databaseBytes,
      diskGuardActive, practicalRemainingBytes
    } = storage ?? {};
    const available = Number.isFinite(usedBytes) && Number.isFinite(limitBytes) && limitBytes > 0;
    metrics.hidden = !available;
    get('storage-unavailable').hidden = available;
    if (!available) return;

    get('storage-value').textContent = formatBytes(usedBytes) + ' из ' + formatBytes(limitBytes);
    const meter = get('storage-meter');
    meter.value = Math.min(100, Math.max(0, usedBytes / limitBytes * 100));
    meter.setAttribute('aria-valuetext', get('storage-value').textContent);
    meter.hidden = false;

    const limitReached = usedBytes >= limitBytes;
    const diskUnavailable = diskGuardActive && !Number.isFinite(diskFreeBytes);
    const lowDisk = diskGuardActive && practicalRemainingBytes === 0;
    const uploadsPaused = limitReached || lowDisk || diskUnavailable;
    meter.dataset.full = String(uploadsPaused);
    const note = get('storage-limit-note');
    note.hidden = !uploadsPaused;
    if (limitReached) {
      note.textContent = 'Общий лимит достигнут. Добавление новых файлов приостановлено.';
    } else if (diskUnavailable) {
      note.textContent = 'Не удалось проверить свободное место. Добавление новых файлов приостановлено.';
    } else if (lowDisk) {
      note.textContent = 'На диске осталось мало свободного места. Добавление новых файлов приостановлено.';
    }

    for (const [suffix, bytes] of [
      ['gallery', storage.galleryBytes], ['chat', storage.chatBytes], ['avatars', storage.avatarBytes],
      ['photos', storage.photoBytes], ['videos', storage.videoBytes], ['reserve', reserveBytes],
      ['database', databaseBytes], ['available', practicalRemainingBytes]
    ]) {
      get('storage-' + suffix).textContent = formatBytes(bytes);
    }
    const diskFree = formatBytes(diskFreeBytes);
    get('storage-disk-free').textContent = Number.isFinite(diskFreeBytes) && Number.isFinite(diskTotalBytes)
      ? diskFree + ' из ' + formatBytes(diskTotalBytes)
      : diskFree;
    get('storage-available-row').hidden = !Number.isFinite(practicalRemainingBytes);
    get('storage-reserve-row').hidden = !diskGuardActive || !Number.isFinite(reserveBytes);
    get('storage-database-row').hidden = !Number.isFinite(databaseBytes);
    get('storage-database-note').hidden = !Number.isFinite(databaseBytes);
  }

  function renderTraffic(traffic) {
    get('traffic-requests').textContent = number.format(traffic.requests);
    get('traffic-mean').textContent = formatMs(traffic.averageMs);
    const errors = get('traffic-errors');
    errors.textContent = number.format(traffic.serverErrors);
    errors.dataset.hasErrors = String(traffic.serverErrors > 0);

    const maximum = Math.max(0, ...traffic.minutes.map(({ requests }) => requests));
    const bars = get('traffic-bars');
    bars.hidden = maximum === 0;
    get('traffic-empty').hidden = maximum > 0;
    get('traffic-details').hidden = maximum === 0;
    const first = traffic.minutes[0];
    const last = traffic.minutes.at(-1);
    for (const [id, minute] of [['traffic-start', first], ['traffic-end', last]]) {
      const label = get(id);
      label.hidden = !maximum || !minute;
      if (!label.hidden) {
        label.dateTime = minute.time;
        label.textContent = clock.format(new Date(minute.time));
      }
    }
    if (!maximum) return;

    const chart = traffic.minutes.map((minute) => {
      const bar = element('li', 'traffic-fill');
      bar.title = clock.format(new Date(minute.time)) + ' · ' + number.format(minute.requests) + ' запр.';
      bar.style.setProperty('--bar-height', (minute.requests / maximum * 100) + '%');
      if (minute.serverErrors > 0 && minute.requests > 0) {
        const errorBar = element('div', 'error-fill');
        errorBar.style.setProperty('--error-height', (minute.serverErrors / minute.requests * 100) + '%');
        bar.append(errorBar);
      }
      return bar;
    });
    bars.replaceChildren(...chart);

    const rows = traffic.minutes.map((minute) => {
      const row = element('tr');
      const timeCell = element('th');
      timeCell.scope = 'row';
      timeCell.append(timeNode(minute.time, clock.format(new Date(minute.time))));
      row.append(
        timeCell,
        element('td', '', number.format(minute.requests)),
        element('td', '', number.format(minute.serverErrors)),
        element('td', '', formatMs(minute.averageMs))
      );
      return row;
    });
    get('traffic-table').replaceChildren(...rows);
  }

  function showSnapshot(snapshot) {
    renderVisits(snapshot.visits, snapshot.startedAt);
    renderServer(snapshot.server);
    renderStorage(snapshot.storage);
    renderMachine(snapshot.machine);
    renderTraffic(snapshot.traffic);
    const updated = get('updated-at');
    updated.dateTime = snapshot.updatedAt;
    updated.textContent = timestamp.format(new Date(snapshot.updatedAt));
    get('refresh-time').hidden = false;
  }

  function setStatus(state, text) {
    if (status.dataset.state === state) return;
    status.dataset.state = state;
    status.textContent = text;
  }

  async function refresh() {
    if (inFlight || document.hidden || accessLost) return;
    clearTimeout(timer);
    inFlight = true;
    refreshButton.disabled = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const response = await fetch(endpoint, {
        cache: 'no-store',
        credentials: 'same-origin',
        signal: controller.signal
      });
      if (protectedMonitor && [401, 403, 404].includes(response.status)) {
        accessLost = true;
        grid.replaceChildren();
        grid.hidden = true;
        get('refresh-time').hidden = true;
        setStatus('error', 'Нет доступа');
        error.textContent = 'Откройте мониторинг из аккаунта администратора.';
        error.hidden = false;
        return;
      }
      if (!response.ok) throw new Error('Ошибка загрузки');
      showSnapshot(await response.json());
      grid.hidden = protectedMonitor && document.hidden;
      hasSnapshot = true;
      error.hidden = true;
      setStatus('ready', 'Данные получены');
    } catch {
      setStatus('error', 'Ошибка обновления');
      if (error.hidden) {
        error.textContent = hasSnapshot
          ? 'Не удалось обновить показатели. На экране данные последней успешной проверки.'
          : 'Не удалось получить показатели. Следующая проверка запустится автоматически.';
        error.hidden = false;
      }
    } finally {
      clearTimeout(timeout);
      inFlight = false;
      refreshButton.disabled = accessLost;
      if (!document.hidden && !accessLost) timer = setTimeout(refresh, refreshInterval);
    }
  }

  refreshButton.addEventListener('click', refresh);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      clearTimeout(timer);
      if (protectedMonitor) grid.hidden = true;
    } else refresh();
  });
  if (protectedMonitor) {
    window.addEventListener('pagehide', () => {
      clearTimeout(timer);
      grid.hidden = true;
    });
    window.addEventListener('pageshow', event => {
      if (event.persisted) refresh();
    });
  }
  refresh();
})();
