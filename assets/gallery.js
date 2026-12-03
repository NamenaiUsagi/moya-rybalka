(() => {
  'use strict';
  const photosUrl = '/api/gallery/photos';
  const defaultStorageBytes = 200 * 1024 * 1024;
  const storageErrorCodes = new Set(['media_quota', 'server_media_limit', 'server_disk_low']);
  const {photoBytes, preparePhoto, prepareVideo, videoAccept} = window.FishingImages;
  const initialCount = 16;
  const tripDateFormat = new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
  });
  const store = window.FishingStore;
  const sizeNumber = new Intl.NumberFormat('ru-RU', {maximumFractionDigits: 1});
  const formatSize = bytes => bytes > 0 && bytes < 1024 * 1024
    ? `${sizeNumber.format(Math.max(1, Math.round(bytes / 1024)))} КБ`
    : `${sizeNumber.format(bytes / (1024 * 1024))} МБ`;
  const rowBytes = row => row.sizeBytes ?? row.blob?.size ?? 0;
  const isVideo = row => row.kind === 'video';
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
  const request = item => new Promise((resolve, reject) => {
    item.onsuccess = () => resolve(item.result);
    item.onerror = () => reject(item.error);
  });
  const displayed = new Map();
  let opening;
  let user;
  let root;
  let mountVersion = 0;
  let paintVersion = 0;
  let limit = initialCount;
  let lastPull = 0;
  let running = false;
  let boardSignature = '';
  let preparing = false;

  function database() {
    if (!opening) opening = new Promise((resolve, reject) => {
      const req = indexedDB.open('moya-rybalka-gallery', 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore('photos', {keyPath: 'key'}).createIndex('scope', 'scope');
      };
      req.onsuccess = () => {
        req.result.onversionchange = () => {
          req.result.close();
          opening = null;
        };
        resolve(req.result);
      };
      req.onerror = () => {
        opening = null;
        reject(req.error);
      };
    });
    return opening;
  }

  async function access(mode, action) {
    const db = await database();
    const tx = db.transaction('photos', mode);
    const done = new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
      tx.onerror = () => {};
    });
    try {
      const value = await action(tx.objectStore('photos'));
      await done;
      return value;
    } catch (error) {
      try { tx.abort(); } catch {}
      await done.catch(() => {});
      throw error;
    }
  }

  const rows = scope => access('readonly', table => request(table.index('scope').getAll(scope)));
  const key = (scope, id) => `${scope}:${id}`;
  const usageKey = scope => `gallery-usage:${scope}`;
  const read = (scope, id) => access('readonly', table => request(table.get(key(scope, id))));
  async function update(scope, id, change) {
    return access('readwrite', async table => {
      const current = await request(table.get(key(scope, id)));
      const result = change(current);
      if (result === null) await request(table.delete(key(scope, id)));
      else if (result) await request(table.put({...result, scope, key: key(scope, id)}));
    });
  }

  async function sessionScope(id) {
    const profile = await store.getMeta(`profile:${id}`);
    return profile?.generation ? {
      id,
      generation: profile.generation,
      scope: JSON.stringify([profile.generation, id, profile.user?.email]),
    } : null;
  }

  async function hasPending(id, tripId) {
    const current = await sessionScope(id);
    return !!current && (await rows(current.scope)).some(row => row.op && (!tripId || row.tripId === tripId));
  }

  const hasPendingForTrip = (id, tripId) => hasPending(id, tripId);

  async function clearLocal(id) {
    if (user?.id === id) {
      user = null;
      mountVersion++;
      releaseImages();
    }
    const current = await sessionScope(id);
    if (!current) return;
    await access('readwrite', async table => {
      const originals = await request(table.index('scope').getAll(current.scope));
      for (const row of originals) {
        if (!row.op) await request(table.delete(row.key));
      }
    });
  }

  function uploadActions() {
    return `<div class="gallery-upload-actions">
        <button type="button" class="btn-secondary" data-gallery-add="photo">Добавить фото</button>
        <button type="button" class="btn-secondary" data-gallery-add="video" aria-describedby="gallery-video-hint">Добавить видео</button>
      </div>`;
  }

  function uploadFields() {
    return `<p class="gallery-upload-hint" id="gallery-video-hint">Видео MP4, WebM и MOV до 25 МБ.</p>
      <input type="file" multiple accept="image/*" data-gallery-files="photo" hidden>
      <input type="file" multiple accept="${videoAccept}" data-gallery-files="video" hidden>`;
  }

  function tripPanel(record) {
    if (!record || record.deleted) return '';
    return `<section class="panel gallery-root gallery-trip" data-gallery-root data-gallery-trip="${escape(record.id)}"
      data-gallery-title="${escape(record.data.place)}" data-gallery-date="${escape(record.data.date)}">
      <div class="gallery-section-head"><h2>Фото и видео</h2>${uploadActions()}</div>
      ${uploadFields()}
      <p class="gallery-status" data-gallery-status role="status"></p><div data-gallery-content></div>
    </section>`;
  }

  function pageContent() {
    return `<section class="gallery-root gallery-page" data-gallery-root><div class="gallery-heading">
      <div><h1>Галерея</h1><span class="gallery-count" data-gallery-count></span></div>
      ${uploadActions()}</div>
      ${uploadFields()}
      <section class="gallery-quota" aria-labelledby="gallery-quota-label">
        <div class="gallery-quota-summary"><span id="gallery-quota-label">Место для фото и видео</span><strong data-gallery-usage></strong></div>
        <meter data-gallery-meter value="0" min="0" max="${defaultStorageBytes}" aria-labelledby="gallery-quota-label" hidden></meter>
        <p>Общий объём для личной галереи и файлов, загруженных с устройства в каналы.</p>
        <p data-gallery-pending hidden></p>
      </section>
      <p class="gallery-status" data-gallery-status role="status"></p><div data-gallery-content></div>
    </section>`;
  }

  function status(message, error = false, target = root) {
    const element = target?.querySelector('[data-gallery-status]');
    if (!element) return;
    element.textContent = message;
    element.classList.toggle('gallery-error', error);
  }

  function releaseImages() {
    displayed.forEach(url => URL.revokeObjectURL(url));
    displayed.clear();
  }

  function localSource(row) {
    let source = displayed.get(row.id);
    if (!source && row.blob) {
      source = URL.createObjectURL(row.blob);
      displayed.set(row.id, source);
    }
    return source;
  }

  function cardPreview(row) {
    if (isVideo(row)) {
      const available = navigator.onLine || row.blob;
      return available
        ? `<button class="gallery-image gallery-video-cover" type="button" data-gallery-open="${escape(row.id)}"
          aria-label="Открыть видео: ${escape(row.caption || 'Видео с рыбалки')}">
          <span class="gallery-play-icon" aria-hidden="true"></span><span class="gallery-video-label">Видео</span></button>`
        : '<div class="gallery-image gallery-image-empty"><span>Видео доступно с интернетом</span></div>';
    }
    const source = localSource(row);
    const description = row.caption || 'Фото с рыбалки';
    return source
      ? `<button class="gallery-image" type="button" data-gallery-open="${escape(row.id)}"
        aria-label="Открыть фото: ${escape(description)}"><img src="${source}" alt="${escape(description)}" decoding="async">
        <span class="gallery-open-label" aria-hidden="true">Увеличить</span></button>`
      : `<div class="gallery-image gallery-image-empty"><span>${navigator.onLine ? 'Загрузка фото…' : 'Фото доступно с интернетом'}</span></div>`;
  }

  function mediaCard(row, includeTrip) {
    const notice = row.error || (row.op ? 'Ждёт отправки' : '');
    const tripDate = includeTrip && row.tripDate ? new Date(`${row.tripDate}T00:00:00Z`) : null;
    const size = rowBytes(row);
    return `<article class="gallery-card">
      ${cardPreview(row)}
      <div class="gallery-card-copy">
        ${row.caption ? `<p class="gallery-caption">${escape(row.caption)}</p>` : ''}
        ${(includeTrip && row.tripId) || size ? `<div class="gallery-trip-meta">
          ${includeTrip && row.tripId ? `<a class="gallery-trip-link" href="#/trip/${escape(row.tripId)}" data-go="/trip/${escape(row.tripId)}">${escape(row.tripName || 'Поездка')}</a>` : ''}
          ${tripDate && Number.isFinite(tripDate.getTime()) ? `<time datetime="${escape(row.tripDate)}">${tripDateFormat.format(tripDate)}</time>` : ''}
          ${size ? `<span class="gallery-file-size">${formatSize(size)}</span>` : ''}
        </div>` : ''}
        ${notice ? `<p class="gallery-photo-state${row.error ? ' gallery-error' : ''}">${escape(notice)}</p>` : ''}
        <div class="gallery-card-actions">
          ${storageErrorCodes.has(row.errorCode) ? `<button type="button" class="btn-quiet" data-gallery-retry="${escape(row.id)}">Повторить отправку</button>` : ''}
          <button type="button" class="btn-quiet" data-gallery-edit="${escape(row.id)}">${row.caption ? 'Изменить подпись' : 'Подписать'}</button>
          <button type="button" class="btn-quiet gallery-delete" data-gallery-remove="${escape(row.id)}">Удалить</button>
        </div>
      </div>
    </article>`;
  }

  async function visible(current, target) {
    const tripId = target?.dataset.galleryTrip;
    const [images, records] = await Promise.all([rows(current.scope), store.list(current.id)]);
    const deletedTrips = new Set(records.filter(record => record.deleted && !record.conflict).map(record => record.id));
    const sorted = images.filter(row => row.op !== 'delete' && !deletedTrips.has(row.tripId) && (!tripId || row.tripId === tripId))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return sorted;
  }

  async function paint(force = false) {
    if (!root || !user) return;
    const target = root;
    const current = user;
    const version = ++paintVersion;
    const media = await visible(current, target);
    if (version !== paintVersion || target !== root || current !== user || target.querySelector('dialog[open]')) return;
    const page = !target.dataset.galleryTrip;
    const shown = media.slice(0, limit);
    const videos = media.filter(isVideo).length;
    const photos = media.length - videos;
    const pendingBytes = media.reduce((sum, row) => sum + (row.op === 'upload' ? rowBytes(row) : 0), 0);
    if (page) paintUsage(target, current.quota, pendingBytes);
    const signature = JSON.stringify([navigator.onLine, photos, videos, shown.map(row => [
      row.id, row.kind, row.caption, row.tripId, row.tripName, row.tripDate, row.op, row.error, row.errorCode, rowBytes(row), !!row.blob,
    ])]);
    if (!force && boardSignature === signature) return;
    boardSignature = signature;
    releaseImages();
    const content = target.querySelector('[data-gallery-content]');
    const count = target.querySelector('[data-gallery-count]');
    if (count) count.textContent = [photos && `${photos} фото`, videos && `${videos} видео`].filter(Boolean).join(' · ');
    if (!media.length) {
      content.innerHTML = page
        ? `<div class="gallery-empty gallery-empty-page">
          <span class="gallery-empty-art" aria-hidden="true"></span>
          <h2>Здесь будут ваши фото и видео</h2>
          <p>Добавьте файлы из галереи телефона или с компьютера.</p>
        </div>`
        : '<p class="gallery-empty gallery-empty-trip">Здесь можно сохранить фото и видео с поездки.</p>';
      return;
    }
    content.innerHTML = `<div class="gallery-grid">${shown.map(row => mediaCard(row, page)).join('')}</div>
      ${media.length > shown.length ? '<button type="button" class="btn-secondary gallery-more" data-gallery-more>Показать ещё</button>' : ''}`;
  }

  function paintUsage(target, quota, pendingBytes) {
    const meter = target.querySelector('[data-gallery-meter]');
    const usage = target.querySelector('[data-gallery-usage]');
    usage.textContent = quota ? `${formatSize(quota.usedBytes)} из ${formatSize(quota.limitBytes)}`
      : `До ${formatSize(defaultStorageBytes)}`;
    meter.hidden = !quota;
    if (quota) {
      meter.max = quota.limitBytes;
      meter.value = quota.usedBytes;
    }
    const pending = target.querySelector('[data-gallery-pending]');
    pending.hidden = !pendingBytes;
    pending.textContent = pendingBytes ? `Ожидают отправки ${formatSize(pendingBytes)}` : '';
  }

  async function call(current, url, {method = 'GET', body, csrf, image = false, timeoutMs = 12000} = {}) {
    const headers = {'X-Gallery-User': current.id};
    if (csrf) headers['X-CSRFToken'] = csrf;
    if (body && !(body instanceof FormData)) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(body);
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, {
        method, body, headers, cache: 'no-store', signal: controller.signal, credentials: 'same-origin',
      });
      if (response.ok) return image ? await response.blob() : await response.json();
      const result = await response.json().catch(() => ({}));
      throw Object.assign(new Error(result.message || 'Не удалось связаться с галереей.'), {
        status: response.status, code: result.error,
      });
    } finally {
      clearTimeout(timeout);
    }
  }

  async function reconcile(scope, photos) {
    const remote = new Map(photos.map(photo => [photo.id, photo]));
    await access('readwrite', async table => {
      const local = await request(table.index('scope').getAll(scope));
      for (const row of local) {
        const photo = remote.get(row.id);
        remote.delete(row.id);
        if (row.op) continue;
        if (!photo) await request(table.delete(row.key));
        else if (row.updatedAt !== photo.updatedAt || row.tripName !== photo.tripName || row.tripDate !== photo.tripDate
          || row.kind !== photo.kind || row.contentType !== photo.contentType || row.sizeBytes !== photo.sizeBytes
          || row.tripId !== photo.tripId) {
          await request(table.put({...row, ...photo}));
        }
      }
      for (const photo of remote.values()) {
        await request(table.put({...photo, scope, key: key(scope, photo.id)}));
      }
    });
  }

  async function downloadVisible(current) {
    const target = root;
    if (!target || user !== current) return;
    const items = (await visible(current, target)).slice(0, limit).filter(row => !isVideo(row) && !row.blob && !row.op);
    for (let start = 0; start < items.length; start += 4) {
      if (target !== root || current !== user) return;
      await Promise.all(items.slice(start, start + 4).map(async row => {
        try {
          const blob = await call(current, `${photosUrl}/${row.id}/image`, {image: true});
          if (current === user && blob.type === 'image/jpeg' && blob.size <= photoBytes) {
            await update(current.scope, row.id, original => original && !original.blob && {...original, blob});
          }
        } catch {}
      }));
      await paint();
    }
  }

  async function send(current, row, csrf) {
    const endpoint = `${photosUrl}/${row.id}`;
    const options = {method: 'POST', csrf};
    if (row.op === 'upload') {
      const form = new FormData();
      form.append('photoId', row.id);
      if (row.tripId) form.append('tripId', row.tripId);
      form.append('caption', row.caption);
      const video = isVideo(row);
      const filename = ({'video/webm': 'video.webm', 'video/quicktime': 'video.mov'})[row.contentType] || 'video.mp4';
      form.append(video ? 'video' : 'image', row.blob, video ? filename : 'photo.jpg');
      const result = await call(current, photosUrl, {...options, body: form, timeoutMs: video ? 180000 : 12000});
      if (result.photo.caption === row.caption) return result;
    } else if (row.op === 'delete') {
      return call(current, `${endpoint}/delete`, {...options, body: {}});
    }
    return call(current, `${endpoint}/caption`, {...options, body: {caption: row.caption}});
  }

  async function synchronise(current, force) {
    const queued = (await rows(current.scope)).filter(row => row.op && !row.error);
    const pull = !!root && (force || Date.now() - lastPull >= 8000);
    if (!queued.length && !pull) return;
    const session = await window.FishingSync.api('/api/session');
    if (current !== user || session.user?.id !== current.id || session.generation !== current.generation) return;
    for (const row of queued) {
      if (current !== user) return;
      const live = await read(current.scope, row.id);
      if (live?.ticket !== row.ticket) continue;
      const trip = row.tripId ? await store.get(current.id, row.tripId) : null;
      if (trip?.deleted && !trip.conflict && row.op === 'upload') {
        await update(current.scope, row.id, latest => latest?.ticket === row.ticket ? null : undefined);
        continue;
      }
      try {
        const result = await send(current, row, session.csrf);
        await update(current.scope, row.id, latest => {
          if (latest?.ticket !== row.ticket) return;
          return row.op === 'delete' ? null : {...latest, ...result.photo, op: null, error: null, errorCode: null};
        });
      } catch (error) {
        if (error.code === 'trip_pending') continue;
        if (error.code === 'photo_deleted' || (error.code === 'photo_missing' && row.op === 'caption')) {
          await update(current.scope, row.id, latest => latest?.ticket === row.ticket ? null : undefined);
          continue;
        }
        if (![400, 409, 410, 413].includes(error.status)) throw error;
        await update(current.scope, row.id, latest => latest?.ticket === row.ticket && {
          ...latest, error: error.message, errorCode: error.code,
        });
      }
    }
    if (current !== user) return;
    if (pull || queued.length) {
      const remote = await call(current, `${photosUrl}?media=1`);
      if (current !== user) return;
      await reconcile(current.scope, remote.photos);
      if (Number.isFinite(remote.usedBytes) && remote.limitBytes > 0) {
        current.quota = {usedBytes: remote.usedBytes, limitBytes: remote.limitBytes};
        await store.setMeta(usageKey(current.scope), current.quota);
      }
      lastPull = Date.now();
    }
    await paint();
    await downloadVisible(current);
  }

  async function sync(force = false) {
    if (!user || running || !navigator.onLine || document.visibilityState === 'hidden') return;
    const current = user;
    running = true;
    try {
      if (navigator.locks) await navigator.locks.request(`moya-rybalka-gallery:${current.scope}`, {ifAvailable: true}, lock => {
        if (lock) return synchronise(current, force);
      });
      else await synchronise(current, force);
    } catch {
      // Metadata and pending changes remain available locally until the next attempt.
      await paint().catch(() => {});
    } finally {
      running = false;
    }
  }

  async function mount(account) {
    const target = account ? document.querySelector('[data-gallery-root]') : null;
    const version = ++mountVersion;
    const routeChanged = !!target && (!root || target.dataset.galleryTrip !== root.dataset.galleryTrip);
    if (target !== root) {
      releaseImages();
      boardSignature = '';
      if (target?.dataset.galleryTrip !== root?.dataset.galleryTrip || !root) limit = initialCount;
      root = target;
    }
    if (!account || user?.id !== account.id) {
      user = null;
      lastPull = 0;
    }
    if (!account) return;
    try {
      const scope = await sessionScope(account.id);
      if (version !== mountVersion || !scope) return;
      if (user?.scope !== scope.scope) {
        scope.quota = await store.getMeta(usageKey(scope.scope));
        if (version !== mountVersion) return;
        user = scope;
      }
      await paint();
      void sync(routeChanged);
    } catch {
      status('Не удалось открыть галерею на этом устройстве.', true, target);
    }
  }

  async function addFiles(files, kind, target, current) {
    if (preparing || !current || !files.length) return;
    const video = kind === 'video';
    preparing = true;
    const buttons = target.querySelectorAll('[data-gallery-add]');
    buttons.forEach(button => { button.disabled = true; });
    status(video ? 'Сохраняем видео на устройстве…' : 'Подготавливаем фотографии…', false, target);
    const tripId = target.dataset.galleryTrip || null;
    let saved = 0;
    let failure = '';
    try {
      let pendingBytes = (await rows(current.scope)).reduce((sum, row) =>
        sum + (row.op === 'upload' ? rowBytes(row) : 0), 0);
      for (const file of files) {
        if (user !== current) break;
        try {
          const blob = video ? prepareVideo(file) : await preparePhoto(file);
          if (user !== current) break;
          if (pendingBytes + blob.size > (current.quota?.limitBytes || defaultStorageBytes)) {
            failure = 'Слишком много файлов ждут отправки. Дождитесь синхронизации или удалите файлы из очереди.';
            break;
          }
          const id = crypto.randomUUID();
          const now = new Date().toISOString();
          await update(current.scope, id, () => ({
            id, tripId, tripName: target.dataset.galleryTitle || null, tripDate: target.dataset.galleryDate || null,
            createdAt: now, updatedAt: now, caption: '', blob, kind, contentType: blob.type, sizeBytes: blob.size,
            op: 'upload', ticket: crypto.randomUUID(),
          }));
          pendingBytes += blob.size;
          saved++;
        } catch (error) {
          if (error.name === 'QuotaExceededError') {
            failure = 'На устройстве не осталось места для файла.';
            break;
          }
          failure = error.message || 'Не удалось добавить файл.';
        }
      }
      if (target === root) {
        const success = saved ? (video ? 'Видео добавлено.' : 'Фотографии добавлены.') : '';
        status([success, failure].filter(Boolean).join(' '), !!failure, target);
        await paint();
      }
      void sync(true);
    } finally {
      preparing = false;
      buttons.forEach(button => { button.disabled = false; });
    }
  }

  function openDialog(content, photoId) {
    const target = root;
    if (!target || target.querySelector('dialog[open]')) return;
    const panel = document.createElement('dialog');
    panel.className = 'gallery-dialog';
    panel.setAttribute('aria-labelledby', 'gallery-dialog-title');
    panel.dataset.galleryDialog = photoId;
    panel.innerHTML = content;
    target.append(panel);
    panel.addEventListener('close', () => {
      panel.remove();
      void paint().catch(() => {});
    }, {once: true});
    panel.showModal();
    return panel;
  }

  function openMedia(row) {
    const video = isVideo(row);
    const source = localSource(row) || (video && navigator.onLine ? `${photosUrl}/${encodeURIComponent(row.id)}/image` : '');
    if (!source) return;
    const player = video
      ? '<video class="gallery-full gallery-player" controls playsinline preload="metadata" aria-label="Видео с рыбалки"></video><p class="gallery-error" data-gallery-player-error role="status" hidden></p>'
      : `<img class="gallery-full" src="${source}" alt="${escape(row.caption || 'Фото с рыбалки')}">`;
    const dialog = openDialog(`<h2 id="gallery-dialog-title">${video ? 'Видео' : 'Фотография'}</h2>
      ${player}${row.caption ? `<p class="gallery-caption">${escape(row.caption)}</p>` : ''}
      <div class="gallery-dialog-actions"><button type="button" class="btn-secondary" data-gallery-close>Закрыть</button></div>`, row.id);
    if (!video || !dialog) return;
    dialog.classList.add('gallery-video-dialog');
    const element = dialog.querySelector('video');
    element.addEventListener('error', () => {
      const message = dialog.querySelector('[data-gallery-player-error]');
      message.textContent = 'Видео не удалось воспроизвести. ';
      const download = document.createElement('a');
      download.href = source;
      download.download = ({'video/webm': 'video.webm', 'video/quicktime': 'video.mov'})[row.contentType] || 'video.mp4';
      download.textContent = 'Скачать видео';
      message.append(download);
      message.hidden = false;
    }, {once: true});
    dialog.addEventListener('close', () => {
      element.removeAttribute('src');
      element.load();
    }, {once: true});
    element.src = source;
  }

  async function editLocal(id, callback) {
    const current = user;
    if (!current) return;
    await update(current.scope, id, row => row && {
      ...row, ...callback(row), ticket: crypto.randomUUID(),
    });
    await paint();
    void sync(true);
  }

  document.addEventListener('click', async event => {
    const button = event.target.closest('button');
    if (!button || !root?.contains(button) || !user) return;
    const target = root;
    const current = user;
    try {
      if (button.hasAttribute('data-gallery-add')) {
        if (!preparing) target.querySelector(`[data-gallery-files="${button.dataset.galleryAdd}"]`).click();
      } else if (button.hasAttribute('data-gallery-more')) {
        limit += initialCount;
        await paint(true);
        void sync(true);
      } else if (button.hasAttribute('data-gallery-close')) {
        button.closest('dialog')?.close();
      } else if (button.dataset.galleryRetry) {
        await editLocal(button.dataset.galleryRetry, () => ({error: null, errorCode: null}));
      } else if (button.hasAttribute('data-gallery-confirm-remove')) {
        const dialog = button.closest('dialog');
        await editLocal(dialog.dataset.galleryDialog, () => ({op: 'delete', error: null, errorCode: null}));
        dialog.close();
      } else {
        const id = button.dataset.galleryEdit || button.dataset.galleryRemove || button.dataset.galleryOpen;
        if (!id) return;
        const row = await read(current.scope, id);
        if (!row || current !== user || target !== root) return;
        const video = isVideo(row);
        if (button.dataset.galleryOpen) {
          openMedia(row);
        } else if (button.dataset.galleryEdit) {
          openDialog(`<h2 id="gallery-dialog-title">Подпись к ${video ? 'видео' : 'фото'}</h2><form data-gallery-caption>
            <label for="gallery-caption">Подпись</label><textarea id="gallery-caption" name="caption" maxlength="160" rows="3">${escape(row.caption)}</textarea>
            <div class="gallery-dialog-actions"><button type="button" class="btn-secondary" data-gallery-close>Отмена</button>
              <button class="btn-primary" type="submit">Сохранить</button></div></form>`, id);
        } else {
          openDialog(`<h2 id="gallery-dialog-title">Удалить ${video ? 'видео' : 'фото'}?</h2><p>Файл больше не будет доступен в галерее, поездке и сообщениях, где им поделились.</p>
            <div class="gallery-dialog-actions"><button type="button" class="btn-secondary" data-gallery-close>Отмена</button>
              <button class="btn-danger" type="button" data-gallery-confirm-remove>Удалить</button></div>`, id);
        }
      }
    } catch {
      status('Не удалось выполнить действие с файлом.', true, target);
    }
  });

  document.addEventListener('change', event => {
    const input = event.target;
    if (!input.matches('[data-gallery-files]') || !root?.contains(input)) return;
    const files = Array.from(input.files);
    input.value = '';
    const target = root;
    void addFiles(files, input.dataset.galleryFiles, target, user).catch(() => status('Не удалось сохранить файлы.', true, target));
  });

  document.addEventListener('submit', async event => {
    const form = event.target;
    if (!form.matches('[data-gallery-caption]')) return;
    event.preventDefault();
    const panel = form.closest('dialog');
    const caption = form.elements.caption.value.trim();
    const submit = form.querySelector('button[type=submit]');
    submit.disabled = true;
    try {
      await editLocal(panel.dataset.galleryDialog, row => ({
        caption, op: row.op === 'upload' ? 'upload' : 'caption', error: null, errorCode: null,
      }));
      panel.close();
    } catch {
      status('Не удалось сохранить подпись.', true);
      submit.disabled = false;
    }
  });

  window.addEventListener('online', () => void sync(true));
  window.addEventListener('offline', () => void paint().catch(() => {}));
  document.addEventListener('visibilitychange', () => void sync());
  setInterval(() => void sync(), 3000);
  window.FishingGallery = {tripPanel, pageContent, mount, hasPending, hasPendingForTrip, clearLocal};
})();
