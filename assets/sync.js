(() => {
  'use strict';
  const store = globalThis.FishingStore;
  let running = false;
  async function api(url, body, csrf = '', { timeoutMs = 10_000 } = {}) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers = body ? {'X-CSRFToken': csrf} : {};
      const multipart = body instanceof FormData;
      if (body && !multipart) headers['Content-Type'] = 'application/json';
      const response = await fetch(url, {
        method: body ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store',
        signal: controller.signal, headers, body: multipart ? body : body ? JSON.stringify(body) : undefined,
      });
      const result = await response.json().catch(error => {
        if (controller.signal.aborted) throw error;
        return {};
      });
      if (!response.ok) { const error = new Error(result.message || 'Не удалось связаться с сервером. Попробуем снова автоматически.'); error.status = response.status; error.code = result.error; error.fields = result.fields; throw error; }
      return result;
    } catch (error) {
      if (!controller.signal.aborted) throw error;
      const timeoutError = new Error('Сервер отвечает дольше обычного.', { cause: error });
      timeoutError.code = 'timeout';
      throw timeoutError;
    } finally { clearTimeout(timeout); }
  }
  const status = (state, userId, message = '') => store.emit('sync', {state, userId, message});
  async function perform() {
    const user = await store.getMeta('activeUser');
    if (!user) return;
    const userId = user.id;
    status('syncing', userId);
    try {
      const session = await api('/api/session');
      if (!session.user || session.user.id !== userId) { const e = new Error('Войдите снова, чтобы отправить записи.'); e.code = 'auth'; throw e; }
      const profile = await store.getMeta(`profile:${userId}`);
      if (profile.generation !== session.generation) { const e = new Error('Нужно сверить дневник с сервером. Записи на устройстве сохранены.'); e.code = 'reset_required'; throw e; }
      if (!store.sameProfile(session.user, user)) await store.updateUser(session.user, user);
      const blocked = new Set();
      for (let n = 0; n < 500; n++) {
        if ((await store.getMeta('activeUser'))?.id !== userId) return;
        const operations = await store.operations(userId);
        const op = operations.find(item => !item.error && !blocked.has(item.tripKey));
        if (!op) break;
        try {
          const reply = await api('/api/operations', op.body, session.csrf);
          if (reply.generation !== profile.generation) { const e = new Error('Нужно сверить дневник. Ваши записи сохранены.'); e.code = 'reset_required'; throw e; }
          await store.acknowledge(op, reply);
          if (reply.status === 'conflict') blocked.add(op.tripKey);
        } catch (error) {
          if (error.status === 400) { await store.markError(op, error.message); blocked.add(op.tripKey); }
          else throw error;
        }
      }
      let hasMore = true;
      while (hasMore) {
        if ((await store.getMeta('activeUser'))?.id !== userId) return;
        const current = await store.getMeta(`profile:${userId}`);
        const page = await api(`/api/changes?after=${current.cursor}&generation=${encodeURIComponent(current.generation)}&limit=100`);
        await store.receive(userId, page);
        hasMore = page.hasMore;
      }
      status('online', userId);
    } catch (error) {
      const kind = error.code === 'auth' || error.status === 401 || error.code === 'csrf' ? 'auth' : error.code === 'reset_required' || error.code === 'operation_reused' ? 'attention' : 'offline';
      status(kind, userId, error.message);
      if (kind === 'offline') throw error;
    }
  }
  async function run() {
    if (running) return;
    running = true;
    try {
      if (globalThis.navigator?.locks) await navigator.locks.request('moya-rybalka-sync', {ifAvailable: true}, lock => lock ? perform() : undefined);
      else {
        const owner = crypto.randomUUID();
        if (await store.lease(owner)) {
          const renew = setInterval(() => store.lease(owner).catch(() => {}), 10000);
          try { await perform(); } finally { clearInterval(renew); await store.release(owner); }
        }
      }
    } finally { running = false; }
  }
  globalThis.FishingSync = {api, run};
})();
