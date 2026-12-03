(() => {
  'use strict';

  const databaseName = 'moya-rybalka-offline-areas';
  let opening;

  function open() {
    if (!opening) {
      opening = new Promise((resolve, reject) => {
        const request = indexedDB.open(databaseName, 1);
        request.onupgradeneeded = () => {
          const db = request.result;
          db.createObjectStore('areas', {keyPath: 'key'}).createIndex('account', 'account');
          db.createObjectStore('payloads', {keyPath: 'key'});
        };
        request.onsuccess = () => {
          const db = request.result;
          db.onversionchange = () => { db.close(); opening = null; };
          resolve(db);
        };
        request.onerror = () => reject(request.error);
      }).catch(() => {
        opening = null;
        throw new Error('Браузер не смог открыть хранилище офлайн-карт.');
      });
    }
    return opening;
  }

  function read(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function transact(names, mode, use, signal) {
    const db = await open();
    if (signal?.aborted) throw new DOMException('Загрузка отменена.', 'AbortError');
    const tx = db.transaction(names, mode);
    const cancel = () => { try { tx.abort(); } catch {} };
    signal?.addEventListener('abort', cancel, {once: true});
    const finished = new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error || new Error('Изменения офлайн-карт не сохранились.'));
    });
    const stores = Object.fromEntries(names.map(name => [name, tx.objectStore(name)]));
    try {
      const result = await use(stores);
      await finished;
      return result;
    } catch (error) {
      cancel();
      await finished.catch(() => {});
      if (signal?.aborted) throw new DOMException('Загрузка отменена.', 'AbortError');
      if (error.name === 'QuotaExceededError') {
        throw new Error('Недостаточно места для карты. Освободите память на устройстве или выберите меньший участок.');
      }
      throw error;
    } finally {
      signal?.removeEventListener('abort', cancel);
    }
  }

  async function currentAccount() {
    const user = await window.FishingStore.getMeta('activeUser');
    return user ? JSON.stringify([user.id, user.email]) : null;
  }

  const keyFor = (account, id) => JSON.stringify([account, id]);
  const lastOpenedKey = account => `offline-map-last-opened:${account}`;
  const publicArea = ({key, account, ...area}) => area;

  function boundsOf(bbox) {
    if (!Array.isArray(bbox) || bbox.length !== 4 || !bbox.every(Number.isFinite)) {
      throw new Error('Выберите участок на карте.');
    }
    const [west, south, east, north] = bbox;
    if (west < -180 || east > 180 || south < -90 || north > 90 || west >= east || south >= north) {
      throw new Error('Сместите карту или приблизьте нужный участок.');
    }
    return bbox;
  }

  async function decode(blob) {
    try {
      const data = JSON.parse(await blob.text());
      if (data.type !== 'FeatureCollection' || !Array.isArray(data.features)) throw new Error();
      boundsOf(data.bbox);
      return data;
    } catch {
      throw new Error('Не удалось прочитать данные карты. Попробуйте скачать участок снова.');
    }
  }

  async function download(bbox, signal) {
    if (signal?.aborted) throw new DOMException('Загрузка отменена.', 'AbortError');
    if (!navigator.onLine) throw new Error('Подключитесь к интернету, чтобы скачать участок.');
    const [west, south, east, north] = bbox;
    const query = new URLSearchParams({west, south, east, north});
    try {
      const response = await fetch('/api/places/offline-area?' + query, {
        signal,
        cache: 'no-store',
      });
      if (!response.ok) {
        const problem = await response.json().catch(() => null);
        throw new Error(problem?.message || 'Карта пока недоступна. Попробуйте позже.');
      }
      return await response.blob();
    } catch (error) {
      if (signal?.aborted) throw new DOMException('Загрузка отменена.', 'AbortError');
      if (error instanceof TypeError) throw new Error('Связь прервалась. После подключения попробуйте скачать участок снова.');
      throw error;
    }
  }

  async function list() {
    const account = await currentAccount();
    if (!account) return [];
    const areas = await transact(['areas'], 'readonly', ({areas}) => read(areas.index('account').getAll(account)));
    return areas.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(publicArea);
  }

  async function save({bbox, label}, {signal} = {}) {
    const account = await currentAccount();
    if (!account) throw new Error('Войдите, чтобы сохранять участки карты.');
    const blob = await download(boundsOf(bbox), signal);
    const data = await decode(blob);
    const id = data.bbox.join(',');
    const key = keyFor(account, id);
    const area = {
      key, account, id, bbox: data.bbox,
      label: String(label ?? '').trim().slice(0, 80) || 'Участок карты',
      createdAt: new Date().toISOString(), sizeBytes: blob.size,
    };
    await transact(['areas', 'payloads'], 'readwrite', async ({areas, payloads}) => {
      await read(payloads.put({key, blob}));
      await read(areas.put(area));
    }, signal);
    return publicArea(area);
  }

  async function get(id) {
    const account = await currentAccount();
    if (!account) return null;
    const key = keyFor(account, id);
    const [area, payload] = await transact(['areas', 'payloads'], 'readonly', ({areas, payloads}) => (
      Promise.all([read(areas.get(key)), read(payloads.get(key))])
    ));
    return area && payload ? {...publicArea(area), data: await decode(payload.blob)} : null;
  }

  async function remove(id) {
    const account = await currentAccount();
    if (!account) return false;
    const key = keyFor(account, id);
    return transact(['areas', 'payloads'], 'readwrite', async ({areas, payloads}) => {
      if (!await read(areas.getKey(key))) return false;
      await read(areas.delete(key));
      await read(payloads.delete(key));
      return true;
    });
  }

  async function lastOpened() {
    const account = await currentAccount();
    return account ? window.FishingStore.getMeta(lastOpenedKey(account)) : null;
  }

  async function rememberOpened(id) {
    const account = await currentAccount();
    if (account) await window.FishingStore.setMeta(lastOpenedKey(account), id);
  }

  window.FishingOfflineAreas = {list, save, get, remove, lastOpened, rememberOpened};
})();
