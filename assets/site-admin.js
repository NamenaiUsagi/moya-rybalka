
(() => {
  'use strict';

  const API = '/api/site-admin/';
  const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
  const dateTime = new Intl.DateTimeFormat('ru-RU', {dateStyle:'medium', timeStyle:'short'});
  const visibilityNames = {public:'Публичный', invite:'По приглашению'};
  const views = {
    users: {title:'Пользователи', search:'Поиск по почте или нику', empty:'Пользователи не найдены.'},
    clubs: {title:'Каналы', search:'Поиск по названию', empty:'Каналы не найдены.'},
    messages: {title:'Публикации', search:'Поиск по публикациям', empty:'Публикации не найдены.'},
    members: {title:'Подписчики', search:'Поиск по почте или нику', empty:'Подписчики не найдены.'},
  };
  let active;

  const content = () => `<section id="site-admin-page" class="site-admin page-enter" aria-labelledby="site-admin-title">
    <a class="site-admin-back" href="#/account" data-go="/account">← К аккаунту</a>
    <header class="site-admin-hero">
      <h1 id="site-admin-title">Управление сайтом</h1>
      <a class="site-admin-monitor" href="/account/monitor/">Мониторинг <span aria-hidden="true">↗</span></a>
    </header>
    <nav class="site-admin-tabs" aria-label="Разделы управления">
      <button type="button" data-admin-action="users" aria-pressed="true">Пользователи</button>
      <button type="button" data-admin-action="clubs" aria-pressed="false">Каналы</button>
    </nav>
    <div data-admin-view></div>
  </section>`;

  function stop() {
    if (!active) return;
    clearTimeout(active.searchTimer);
    active = null;
  }

  function live(context) {
    return active === context && context.root?.isConnected;
  }

  function panel(context, name) {
    return context.root.querySelector('[data-admin-' + name + ']');
  }

  function filter(context) {
    const key = context.club ? context.club.id + '/' + context.mode : context.mode + '/';
    if (!context.filters.has(key)) context.filters.set(key, {query:'', page:0});
    return context.filters.get(key);
  }

  function actionButton(action, id, name, style = 'btn-secondary') {
    return `<button type="button" class="${style}" data-admin-action="${action}" data-id="${esc(id)}">${esc(name)}</button>`;
  }

  function renderView(context, reveal = false) {
    const club = context.club;
    const mode = context.mode;
    const meta = views[mode];
    panel(context, 'action="users"').setAttribute('aria-pressed', String(mode === 'users'));
    panel(context, 'action="clubs"').setAttribute('aria-pressed', String(mode !== 'users'));

    panel(context, 'view').innerHTML = `
      ${club ? `<div class="site-admin-club">
        <button type="button" class="btn-link site-admin-club-back" data-admin-action="clubs">← К каналам</button>
        <div class="site-admin-club-heading">
          <div><h2>${esc(club.name)}</h2><p>${esc(visibilityNames[club.visibility] || '')}</p></div>
          ${actionButton('delete-club', club.id, 'Удалить канал', 'btn-danger')}
        </div>
        <nav class="site-admin-tabs site-admin-subtabs" aria-label="Управление каналом">
          <button type="button" data-admin-action="messages" aria-pressed="${mode === 'messages'}">Публикации</button>
          <button type="button" data-admin-action="members" aria-pressed="${mode === 'members'}">Подписчики</button>
        </nav>
      </div>` : ''}
      <section class="site-admin-card${reveal ? ' site-admin-card-reveal' : ''}" aria-labelledby="site-admin-list-title">
        <div class="site-admin-card-head">
          <h2 id="site-admin-list-title">${meta.title}</h2>
          <form data-admin-search-form role="search">
            <label class="visually-hidden" for="site-admin-search">${meta.search}</label>
            <input type="search" id="site-admin-search" data-admin-search value="${esc(filter(context).query)}" maxlength="100" placeholder="${meta.search}" autocomplete="off">
          </form>
        </div>
        <p class="site-admin-notice" data-admin-notice role="alert" hidden></p>
        <p class="site-admin-status" data-admin-status role="status" hidden></p>
        <ul class="site-admin-list" data-admin-list></ul>
        <div class="site-admin-pager" data-admin-pager hidden>
          <button type="button" class="btn-secondary" data-admin-action="previous">Назад</button>
          <span data-admin-page></span>
          <button type="button" class="btn-secondary" data-admin-action="next">Далее</button>
        </div>
      </section>`;
  }

  function datetime(value) {
    const date = new Date(value);
    return !value || Number.isNaN(date.valueOf()) ? '' : dateTime.format(date);
  }

  function listRow(mode, item) {
    if (mode === 'users' || mode === 'members') {
      const email = esc(item.email);
      const name = esc(item.nickname || item.email);
      const label = item.nickname ? `<p class="site-admin-secondary">${email}</p>` : '';
      const detail = mode === 'members'
        ? (item.isOwner ? '<span class="site-admin-label">Владелец</span>' : '')
        : `<span class="site-admin-label ${item.isActive ? 'site-admin-label-active' : 'site-admin-label-blocked'}">${item.isActive ? 'Активен' : 'Заблокирован'}</span>
          ${item.isAdmin ? '<span class="site-admin-label">Администратор</span>' : ''}
          ${item.isSelf ? '<span class="site-admin-label">Ваш аккаунт</span>' : ''}`;
      const actions = mode === 'members'
        ? (item.isOwner ? '' : actionButton('delete-member', item.id, 'Удалить подписчика', 'btn-danger'))
        : (item.isSelf ? '' : actionButton('toggle-user', item.id, item.isActive ? 'Заблокировать' : 'Разблокировать') +
          actionButton('delete-user', item.id, 'Удалить аккаунт', 'btn-danger'));
      return `<li class="site-admin-item">
        <div class="site-admin-item-copy"><h3>${name}</h3>${label}${detail ? `<div class="site-admin-badges">${detail}</div>` : ''}</div>
        ${actions ? `<div class="site-admin-actions">${actions}</div>` : ''}
      </li>`;
    }
    if (mode === 'clubs') {
      return `<li class="site-admin-item">
        <div class="site-admin-item-copy"><h3>${esc(item.name)}</h3>
          <p class="site-admin-secondary">${esc(visibilityNames[item.visibility] || '')}</p></div>
        <div class="site-admin-actions">${actionButton('open-club', item.id, 'Открыть')}</div>
      </li>`;
    }
    const time = datetime(item.createdAt);
    return `<li class="site-admin-item">
      <div class="site-admin-item-copy">
        <h3>${esc(item.author || 'Удалённый аккаунт')}</h3>
        ${time ? `<time class="site-admin-secondary" datetime="${esc(item.createdAt)}">${esc(time)}</time>` : ''}
        ${item.text || !item.sharedTrip ? `<p class="site-admin-message">${esc(item.text || item.mediaLabel)}</p>` : ''}
        ${item.sharedTrip ? `<div class="site-admin-trip">
          <span class="site-admin-secondary">Опубликованная поездка</span>
          <strong>${esc(item.sharedTrip.place)}</strong>
          ${item.sharedTrip.date ? `<span>${esc(item.sharedTrip.date)}</span>` : ''}
        </div>` : ''}
      </div>
      <div class="site-admin-actions">${actionButton('delete-message', item.id, 'Удалить публикацию', 'btn-danger')}</div>
    </li>`;
  }

  function message(context, field, value) {
    const target = panel(context, field);
    target.textContent = value;
    target.hidden = !value;
  }

  function showItems(context, items, hasMore) {
    const {page} = filter(context);
    context.items = items;
    context.hasMore = Boolean(hasMore);
    panel(context, 'list').innerHTML = items.map(item => listRow(context.mode, item)).join('');
    panel(context, 'pager').hidden = page === 0 && !hasMore;
    panel(context, 'action="previous"').disabled = page === 0;
    panel(context, 'action="next"').disabled = !hasMore;
    panel(context, 'page').textContent = 'Страница ' + (page + 1);
  }

  function errorMessage(error) {
    if (error.status === 401) return 'Войдите в аккаунт и откройте управление сайтом снова.';
    if (error.status === 403) return 'Доступ к управлению сайтом закрыт.';
    if (!error.status) return 'Связь с сервером прервалась. Попробуйте ещё раз.';
    return error.message;
  }

  function disablePanel(context, status) {
    showItems(context, [], false);
    panel(context, 'pager').hidden = true;
    panel(context, 'search').disabled = true;
    const deleteClub = panel(context, 'action="delete-club"');
    if (deleteClub) deleteClub.hidden = true;
    message(context, 'status', '');
    message(context, 'notice', status);
  }

  async function load(context) {
    const version = ++context.version;
    const {query, page} = filter(context);
    const endpoint = context.club ? 'clubs/' + encodeURIComponent(context.club.id) + '/' + context.mode : context.mode + '/';
    const current = () => live(context) && context.version === version;

    message(context, 'notice', '');
    message(context, 'status', 'Загружаем данные…');
    panel(context, 'list').setAttribute('aria-busy', 'true');
    showItems(context, [], false);
    panel(context, 'action="previous"').disabled = true;

    try {
      const params = new URLSearchParams({q:query.trim(), page});
      const data = await FishingSync.api(API + endpoint + '?' + params);
      if (!current()) return;
      showItems(context, data.items, data.hasMore);
      message(context, 'status', data.items.length ? '' : views[context.mode].empty);
    } catch (error) {
      if (!current()) return;
      if ([401, 403, 404].includes(error.status)) {
        disablePanel(context, errorMessage(error));
      } else {
        message(context, 'notice', errorMessage(error));
        message(context, 'status', '');
        panel(context, 'action="previous"').disabled = page === 0;
      }
    } finally {
      if (current()) panel(context, 'list').removeAttribute('aria-busy');
    }
  }

  function showMode(context, mode, club = null) {
    const focusInside = panel(context, 'view').contains(document.activeElement);
    clearTimeout(context.searchTimer);
    context.mode = mode;
    context.club = club;
    renderView(context, true);
    if (focusInside) panel(context, 'action="' + mode + '"').focus({preventScroll:true});
    void load(context);
  }

  function scheduleSearch(context, delay) {
    filter(context).query = panel(context, 'search').value;
    filter(context).page = 0;
    ++context.version;
    clearTimeout(context.searchTimer);
    context.searchTimer = setTimeout(() => {
      if (live(context)) void load(context);
    }, delay);
  }

  function operation(context, action, item) {
    if (!item) return null;

    const id = encodeURIComponent(item.id);
    const label = item.nickname || item.email;
    switch (action) {
      case 'toggle-user': {
        if (item.isSelf) return null;
        const active = !item.isActive;
        return {
          endpoint:'users/' + id + '/active',
          body:{active},
          title:active ? 'Разблокировать аккаунт?' : 'Заблокировать аккаунт?',
          detail:active ? label + ' снова сможет входить в приложение.' : label + ' потеряет доступ к аккаунту.',
          done:active ? 'Аккаунт разблокирован' : 'Аккаунт заблокирован',
        };
      }
      case 'delete-user':
        if (item.isSelf) return null;
        return {
          endpoint:'users/' + id + '/delete',
          title:'Удалить аккаунт?',
          detail:'Аккаунт ' + label + ', его поездки и созданные им каналы будут удалены.',
          done:'Аккаунт удалён',
        };
      case 'delete-club':
        return {
          endpoint:'clubs/' + id + '/delete',
          title:'Удалить канал?',
          detail:'Канал «' + item.name + '» и все его публикации будут удалены.',
          done:'Канал удалён',
        };
      case 'delete-member':
        if (item.isOwner) return null;
        return {
          endpoint:'clubs/' + encodeURIComponent(context.club.id) + '/members/' + id + '/delete',
          title:'Удалить подписчика?',
          detail:label + ' будет исключён из «' + context.club.name + '».',
          done:'Подписчик удалён',
        };
      case 'delete-message':
        return {
          endpoint:'clubs/' + encodeURIComponent(context.club.id) + '/messages/' + id + '/delete',
          title:'Удалить публикацию?',
          detail:'Публикация исчезнет из ленты канала «' + context.club.name + '».',
          done:'Публикация удалена',
        };
      default:
        return null;
    }
  }

  async function mutate(context, button, action, item) {
    const task = operation(context, action, item);
    if (!task || context.busy) return;
    context.busy = button.disabled = true;
    try {
      if (!await context.confirm(task.title, task.detail) || !live(context)) return;
      const session = await FishingSync.api('/api/session');
      if (!live(context)) return;
      if (session.user?.id !== context.user.id || session.user?.isAdmin !== true || !session.csrf) {
        ++context.version;
        disablePanel(context, 'Войдите в нужный аккаунт администратора.');
        return;
      }
      await FishingSync.api(API + task.endpoint, task.body || {}, session.csrf);
      if (!live(context)) return;
      context.notify(task.done);
      if (action === 'delete-club' && context.club?.id === item.id) {
        showMode(context, 'clubs');
      } else {
        clearTimeout(context.searchTimer);
        await load(context);
      }
    } catch (error) {
      if (!live(context)) return;
      if ([401,403].includes(error.status)) {
        ++context.version;
        disablePanel(context, errorMessage(error));
      } else {
        message(context, 'notice', errorMessage(error));
      }
    } finally {
      context.busy = button.disabled = false;
    }
  }

  function onClick(context, event) {
    const button = event.target.closest('button[data-admin-action]');
    if (!button || button.disabled) return;
    const {adminAction:action, id} = button.dataset;
    if (action === 'users' || action === 'clubs') {
      if (context.mode !== action || context.club) showMode(context, action);
    } else if (action === 'members' || action === 'messages') {
      if (context.club && context.mode !== action) showMode(context, action, context.club);
    } else if (action === 'previous' || action === 'next') {
      const state = filter(context);
      const page = state.page + (action === 'next' ? 1 : -1);
      if (page >= 0 && (action === 'previous' || context.hasMore)) {
        state.page = page;
        void load(context);
      }
    } else {
      const item = action === 'delete-club' ? context.club : context.items.find(entry => String(entry.id) === id);
      if (action === 'open-club') {
        if (item) showMode(context, 'messages', item);
      } else {
        void mutate(context, button, action, item);
      }
    }
  }

  function mount({user, notify, confirm}) {
    const root = document.getElementById('site-admin-page');
    if (!root || user?.isAdmin !== true) {stop();return;}
    if (active?.root === root && active.user.id === user.id) return;

    const previous = active?.user.id === user.id ? active : null;
    stop();
    const context = {
      root, user, notify, confirm, mode:previous?.mode || 'users', club:previous?.club || null,
      filters:previous?.filters || new Map(), items:[], version:0,
    };
    active = context;
    root.addEventListener('click', event => onClick(context, event));
    root.addEventListener('input', event => {
      if (event.target.matches('[data-admin-search]')) scheduleSearch(context, 240);
    });
    root.addEventListener('submit', event => {
      if (!event.target.matches('[data-admin-search-form]')) return;
      event.preventDefault();
      scheduleSearch(context, 0);
    });
    renderView(context);
    void load(context);
  }

  window.FishingSiteAdmin = {content, mount, stop};
})();

