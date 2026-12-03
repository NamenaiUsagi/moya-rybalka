/* Local saves and their outgoing operations share a single IndexedDB transaction. */
(() => {
  'use strict';
  const DB = 'moya-rybalka', VERSION = 1;
  let opening;
  const clone = value => value == null ? value : JSON.parse(JSON.stringify(value));
  const request = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
  function open() {
    if (opening) return opening;
    const connection = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB, VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore('meta', {keyPath: 'key'});
        const trips = db.createObjectStore('trips', {keyPath: 'key'});
        trips.createIndex('userId', 'userId');
        const ops = db.createObjectStore('operations', {keyPath: 'id'});
        ops.createIndex('userId', 'userId');
        ops.createIndex('tripKey', 'tripKey');
      };
      req.onsuccess = () => {
        const db = req.result;
        const forget = () => { if (opening === connection) opening = null; };
        db.onclose = forget;
        db.onversionchange = () => { db.close(); forget(); };
        if (opening !== connection) db.close();
        resolve(db);
      };
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error('Закройте другие вкладки приложения и откройте его снова.'));
    });
    opening = connection;
    void connection.catch(() => { if (opening === connection) opening = null; });
    return connection;
  }
  async function tx(names, mode, fn) {
    const db = await open(), transaction = db.transaction(names, mode);
    const done = new Promise((resolve, reject) => { transaction.oncomplete = resolve; transaction.onabort = () => reject(transaction.error || new Error('Не удалось сохранить запись.')); transaction.onerror = () => {}; });
    const stores = Object.fromEntries(names.map(name => [name, transaction.objectStore(name)]));
    try { const result = await fn(stores); await done; return result; }
    catch (error) { try { transaction.abort(); } catch {} await done.catch(() => {}); throw error; }
  }
  const key = (userId, id) => `${userId}:${id}`;
  const profileKey = id => `profile:${id}`;
  const getMeta = async name => tx(['meta'], 'readonly', async s => (await request(s.meta.get(name)))?.value ?? null);
  const setMeta = async (name, value) => tx(['meta'], 'readwrite', s => request(s.meta.put({key: name, value})));

  async function readDiaryOnStartup() {
    for (let attempt = 0; ; attempt++) {
      let timer;
      const read = tx(['meta', 'trips'], 'readonly', async stores => {
        const user = (await request(stores.meta.get('activeUser')))?.value ?? null;
        if (!user) return {user, records: [], draft: null};
        const [records, draft] = await Promise.all([
          request(stores.trips.index('userId').getAll(user.id)),
          request(stores.meta.get(`draft:${user.id}`)),
        ]);
        return {user, records, draft: draft?.value ?? null};
      });
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new DOMException('Дневник не смог прочитать записи на устройстве.', 'TimeoutError')), 3500);
      });

      try {
        return await Promise.race([read, deadline]);
      } catch (error) {
        if (attempt || !['TimeoutError', 'UnknownError', 'InvalidStateError', 'AbortError'].includes(error.name)) throw error;
        // A paused or lost browser connection can leave the pending request without any events.
        const staleConnection = opening;
        opening = null;
        void staleConnection?.then(db => db.close(), () => {});
      } finally {
        clearTimeout(timer);
      }
    }
  }
  let channel;
  function emit(type, detail = {}) {
    try { channel ??= new BroadcastChannel('moya-rybalka-events'); channel.postMessage({type, ...detail}); } catch {}
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('fishing-change', {detail: {type, ...detail}}));
  }
  async function activate(user, generation) {
    await tx(['meta'], 'readwrite', async s => {
      const record = await request(s.meta.get(profileKey(user.id)));
      await request(s.meta.put({key: profileKey(user.id), value: {...(record?.value || {cursor: 0, generation, sequence: 0}), user}}));
      await request(s.meta.put({key: 'activeUser', value: user}));
    });
    emit('identity');
  }
  const sameProfile = (left, right) => (left.nickname || '') === (right.nickname || '')
    && (left.avatarUrl || null) === (right.avatarUrl || null)
    && Boolean(left.isAdmin) === Boolean(right.isAdmin);
  async function updateUser(user, previous) {
    const changed = await tx(['meta'], 'readwrite', async s => {
      const active = (await request(s.meta.get('activeUser')))?.value;
      if (active?.id !== user.id) return false;
      const updated = {...active, ...user};
      if (sameProfile(active, updated) || (previous && !sameProfile(active, previous))) return false;
      const key = profileKey(user.id);
      const profile = (await request(s.meta.get(key)))?.value;
      if (!profile) return false;
      await request(s.meta.put({key, value: {...profile, user: updated}}));
      await request(s.meta.put({key: 'activeUser', value: updated}));
      return true;
    });
    if (changed) emit('identity');
    return changed;
  }
  async function deactivate(purge = false) {
    if (!purge) await setMeta('activeUser', null);
    else await tx(['meta', 'trips', 'operations'], 'readwrite', async s => {
      const user = (await request(s.meta.get('activeUser')))?.value;
      if (user) {
        const records = await request(s.trips.index('userId').getAll(user.id));
        const ops = await request(s.operations.index('userId').getAll(user.id));
        if (ops.length || records.some(r => r.pending || r.conflict || r.syncError)) throw new Error('Появились новые изменения. Войдите снова и дождитесь их сохранения.');
        if ((await request(s.meta.get(`draft:${user.id}`)))?.value) throw new Error('Сначала сохраните или отмените незавершённый черновик.');
        for (const record of records) await request(s.trips.delete(record.key));
        await request(s.meta.delete(profileKey(user.id)));
        await request(s.meta.delete(`draft:${user.id}`));
      }
      await request(s.meta.put({key: 'activeUser', value: null}));
    });
    emit('identity');
  }
  async function list(userId) { return tx(['trips'], 'readonly', s => request(s.trips.index('userId').getAll(userId))); }
  async function get(userId, id) { return tx(['trips'], 'readonly', s => request(s.trips.get(key(userId, id)))); }
  async function operations(userId) {
    const items = await tx(['operations'], 'readonly', s => request(s.operations.index('userId').getAll(userId)));
    return items.sort((a, b) => a.sequence - b.sequence);
  }
  async function removeOps(s, tripKey) {
    const ops = await request(s.operations.index('tripKey').getAll(tripKey));
    for (const op of ops) await request(s.operations.delete(op.id));
    return ops;
  }
  async function enqueue(s, profile, record, kind, baseVersion) {
    profile.sequence = (profile.sequence || 0) + 1;
    const id = crypto.randomUUID();
    const body = {operationId: id, tripId: record.id, baseVersion, kind, generation: profile.generation};
    if (kind === 'save') body.data = clone(record.data);
    await request(s.operations.put({id, userId: record.userId, tripKey: record.key, localRevision: record.localRevision, sequence: profile.sequence, body}));
    await request(s.meta.put({key: profileKey(record.userId), value: profile}));
  }
  function fingerprint(record) {
    if (!record) return null;
    const d = record.data || {};
    return JSON.stringify([record.deleted, d.place, d.date, d.hadCatch, d.weather || null, d.gear || null, d.notes || null, d.latitude == null ? null : Number(d.latitude), d.longitude == null ? null : Number(d.longitude), (d.catches || []).map(r => [r.species, r.quantity, r.massKg == null ? null : Number(r.massKg)])]);
  }
  async function save(userId, id, data, deleting = false, expected) {
    const result = await tx(['meta', 'trips', 'operations'], 'readwrite', async s => {
      const tripKey = key(userId, id), old = await request(s.trips.get(tripKey));
      if (expected && fingerprint(expected) !== fingerprint(old)) throw new Error('Эту поездку успели изменить. Ваш черновик сохранён. Откройте актуальную запись перед сохранением.');
      if (old?.conflict) throw new Error('Сначала выберите, какой вариант поездки оставить.');
      let pending = await request(s.operations.index('tripKey').getAll(tripKey));
      if (old?.syncError) { await removeOps(s, tripKey); pending = []; }
      const profile = (await request(s.meta.get(profileKey(userId))))?.value;
      if (!profile) throw new Error('Сначала войдите в аккаунт.');
      const record = {key: tripKey, id, userId, data: clone(data ?? old?.data), serverVersion: old?.serverVersion || 0, localRevision: (old?.localRevision || 0) + 1, pending: true, deleted: deleting, updatedAt: new Date().toISOString(), conflict: null, syncError: null};
      await enqueue(s, profile, record, deleting ? 'delete' : 'save', record.serverVersion + pending.length);
      await request(s.trips.put(record));
      await request(s.meta.delete(`draft:${userId}`));
      return record;
    });
    emit('data', {userId});
    return result;
  }
  function fromSnapshot(userId, snapshot, old = {}) {
    return {key: key(userId, snapshot.id), id: snapshot.id, userId, data: clone(snapshot.data ?? old.data), serverVersion: snapshot.version, localRevision: old.localRevision || 0, pending: false, deleted: snapshot.deleted, updatedAt: snapshot.updatedAt, conflict: null, syncError: null};
  }
  async function acknowledge(op, response) {
    await tx(['trips', 'operations'], 'readwrite', async s => {
      if (!await request(s.operations.get(op.id))) return;
      const record = await request(s.trips.get(op.tripKey));
      if (!record) return;
      if (response.status === 'conflict') {
        record.conflict = {server: response.trip};
        record.pending = true;
        await removeOps(s, op.tripKey);
      } else {
        await request(s.operations.delete(op.id));
        const remaining = await request(s.operations.index('tripKey').getAll(op.tripKey));
        record.serverVersion = response.trip.version;
        if (!remaining.length && record.localRevision === op.localRevision) Object.assign(record, fromSnapshot(op.userId, response.trip, record));
        else record.pending = true;
      }
      await request(s.trips.put(record));
    });
    emit('data', {userId: op.userId});
  }
  async function receive(userId, page) {
    await tx(['meta', 'trips', 'operations'], 'readwrite', async s => {
      const profile = (await request(s.meta.get(profileKey(userId)))).value;
      if (profile.generation !== page.generation) throw new Error('Дневник требует сверки. Локальные записи сохранены.');
      for (const item of page.changes) {
        const snapshot = item.trip, tripKey = key(userId, snapshot.id), old = await request(s.trips.get(tripKey));
        if (old && snapshot.version <= old.serverVersion) continue;
        if (old?.pending || old?.conflict) {
          if (!old.conflict || snapshot.version >= old.conflict.server.version) old.conflict = {server: snapshot};
          old.pending = true;
          await removeOps(s, tripKey);
          await request(s.trips.put(old));
        } else await request(s.trips.put(fromSnapshot(userId, snapshot, old)));
      }
      profile.cursor = page.cursor;
      profile.lastSync = new Date().toISOString();
      await request(s.meta.put({key: profileKey(userId), value: profile}));
    });
    emit('data', {userId});
  }
  async function markError(op, message) {
    await tx(['trips', 'operations'], 'readwrite', async s => {
      const stored = await request(s.operations.get(op.id));
      if (stored) { stored.error = message; await request(s.operations.put(stored)); }
      const trip = await request(s.trips.get(op.tripKey));
      if (trip) { trip.syncError = message; await request(s.trips.put(trip)); }
    });
    emit('data', {userId: op.userId});
  }
  async function resolve(userId, id, choice) {
    await tx(['trips', 'operations', 'meta'], 'readwrite', async s => {
      const tripKey = key(userId, id), record = await request(s.trips.get(tripKey));
      if (!record?.conflict) return;
      const remote = record.conflict.server;
      const profile = (await request(s.meta.get(profileKey(userId)))).value;
      await removeOps(s, tripKey);
      if (choice === 'remote' || choice === 'both') {
        await request(s.trips.put(fromSnapshot(userId, remote, record)));
        if (choice === 'both' && !record.deleted) {
          const newId = crypto.randomUUID();
          const extra = {...record, key: key(userId, newId), id: newId, serverVersion: 0, localRevision: 1, pending: true, conflict: null, syncError: null};
          await enqueue(s, profile, extra, 'save', 0);
          await request(s.trips.put(extra));
        }
      } else {
        record.conflict = null; record.syncError = null; record.serverVersion = remote.version;
        record.localRevision += 1; record.pending = true;
        await enqueue(s, profile, record, record.deleted ? 'delete' : 'save', remote.version);
        await request(s.trips.put(record));
      }
    });
    emit('data', {userId});
  }
  async function lease(owner) {
    return tx(['meta'], 'readwrite', async s => {
      const old = (await request(s.meta.get('syncLease')))?.value;
      if (old && old.owner !== owner && old.until > Date.now()) return false;
      await request(s.meta.put({key: 'syncLease', value: {owner, until: Date.now() + 30000}}));
      return true;
    });
  }
  async function release(owner) {
    return tx(['meta'], 'readwrite', async s => {
      if ((await request(s.meta.get('syncLease')))?.value?.owner === owner) await request(s.meta.delete('syncLease'));
    });
  }
  globalThis.FishingStore = {open, readDiaryOnStartup, getMeta, setMeta, activate, sameProfile, updateUser, deactivate, list, get, save, operations, acknowledge, receive, markError, resolve, emit, lease, release};
})();
