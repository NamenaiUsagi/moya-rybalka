(() => {
  'use strict';

  const prefix = '/api/channels/';
  const galleryUrl = '/api/gallery/photos';
  const pickerPageSize = 36;
  const channelRoute = /^\/channels\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;
  const modes = {public: 'Публичный', invite: 'По приглашению'};
  const modeHelp = {
    public: 'Любой пользователь приложения может открыть канал и посмотреть публикации.',
    invite: 'Для доступа к публикациям нужен код от владельца.',
  };
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char =>
    ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'})[char]);
  const dateFormat = new Intl.DateTimeFormat('ru', {day:'numeric', month:'short', year:'numeric'});
  const timeFormat = new Intl.DateTimeFormat('ru', {day:'numeric', month:'short', hour:'2-digit', minute:'2-digit'});
  const sizeFormat = new Intl.NumberFormat('ru', {maximumFractionDigits:1});
  const dateText = value => dateFormat.format(new Date(value + 'T12:00:00'));
  const handles = route => route === '/channels' || channelRoute.test(route);
  const content = () => '<div id="clubs-page" class="clubs-page"></div>';
  const drafts = new Map();
  let scopeUserId, active;

  function leave() {
    if (active) {
      clearInterval(active.timer);
      clearTimeout(active.searchTimer);
      active = null;
    }
  }

  function stop() {
    leave();
    for (const draft of drafts.values()) {
      for (const file of draft.media.files) releasePreview(file);
    }
    drafts.clear();
    scopeUserId = null;
  }

  const live = context => active === context && context.root?.isConnected;
  const el = (context, name) => context.root.querySelector('[data-club-' + name + ']');
  const uuid = () => {
    if (crypto.randomUUID) return crypto.randomUUID();
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    const hex = [...bytes].map(value => value.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
  };

  function alert(context, message = '') {
    if (!live(context)) return;
    context.alert = message;
    const status = el(context, 'status');
    if (status) {
      status.textContent = message;
      status.hidden = !message;
    }
  }

  function connectionMessage(error) {
    if (error?.status === 401) return 'Войдите снова, чтобы открыть каналы.';
    if (error?.status === 413) return 'Файл превышает допустимый размер.';
    if (error?.code === 'timeout') return 'Сервер отвечает дольше обычного. Повторите действие.';
    if (error?.status) return error.message;
    return 'Сервер каналов недоступен. Попробуйте, когда появится связь.';
  }

  async function send(context, path, body, options) {
    const session = await FishingSync.api('/api/session');
    if (!live(context) || session.user?.id !== context.user.id) {
      throw Object.assign(new Error('Войдите в свой аккаунт, чтобы продолжить.'), {status:401});
    }
    return FishingSync.api(prefix + path, body, session.csrf, options);
  }

  const subscriberCount = count => {
    const n = Math.max(0, count - 1);
    const last = n % 10;
    const noun = n % 100 >= 11 && n % 100 <= 14 ? 'подписчиков'
      : last === 1 ? 'подписчик' : last >= 2 && last <= 4 ? 'подписчика' : 'подписчиков';
    return `${n} ${noun}`;
  };

  const clubCard = (club, joined) => {
    const headingId = 'club-title-' + escape(club.id) + (joined ? '-mine' : '-catalog');
    return `
    <article class="club-tile">
      <div class="club-tile-content">
        <p class="club-overline">${escape(modes[club.visibility])} · ${subscriberCount(club.memberCount)}</p>
        <h3 id="${headingId}">${escape(club.name)}</h3>
        ${club.description ? `<p>${escape(club.description)}</p>` : ''}
      </div>
      <a class="club-open" href="#/channels/${escape(club.id)}" data-go="/channels/${escape(club.id)}" aria-describedby="${headingId}">Открыть <span aria-hidden="true">→</span></a>
    </article>`;
  };

  const emptyMessage = message =>
    `<span class="club-empty-symbol" aria-hidden="true"></span><p>${escape(message)}</p>`;

  function drawCollection(context) {
    if (!context.data) return;
    const theirs = el(context, 'mine'), catalog = el(context, 'catalog');
    const mine = context.data.clubs.map(club => clubCard(club, true)).join('')
      || `<div class="club-empty">${emptyMessage('Создайте канал или подпишитесь на существующий.')}</div>`;
    const discovered = context.data.catalog.map(club => clubCard(club, false)).join('')
      || `<div class="club-empty">${emptyMessage(context.query ? 'По этому названию ничего не найдено.' : 'Публичных каналов пока нет.')}</div>`;
    for (const [container, markup] of [[theirs, mine], [catalog, discovered]]) {
      if (container.dataset.signature !== markup) {
        container.innerHTML = markup;
        container.dataset.signature = markup;
      }
    }
    el(context, 'previous').hidden = !context.catalogPage;
    el(context, 'next').hidden = !context.data.moreCatalog;
  }

  function renderCollection(context) {
    const fields = context.fields;
    context.root.innerHTML = `
      <header class="club-hero">
        <div><h1>Каналы</h1></div>
      </header>
      <div class="club-status" data-club-status role="status" hidden></div>
      <section class="club-section"><h2>Мои каналы</h2><div class="club-grid" data-club-mine><p class="club-empty">Загружаем список…</p></div></section>
      <div class="club-controls">
        <form class="club-box" data-club-form="create">
          <h2>Создать канал</h2>
          <div class="field"><label for="club-name">Название</label><input required maxlength="80" id="club-name" name="name" value="${escape(fields.name)}"></div>
          <div class="field"><label for="club-description">Описание <small class="muted">необязательно</small></label><textarea id="club-description" name="description" rows="2" maxlength="280">${escape(fields.description)}</textarea></div>
          <div class="field"><label for="club-visibility">Доступ к каналу</label><select id="club-visibility" name="visibility" aria-describedby="club-mode-help">${Object.entries(modes).map(([mode, label]) => `<option value="${mode}" ${mode === (fields.visibility || 'invite') ? 'selected' : ''}>${label}</option>`).join('')}</select></div>
          <p class="club-help" id="club-mode-help" data-club-mode>${modeHelp[fields.visibility || 'invite']}</p>
          <button type="submit" class="btn-primary" data-club-create-button>Создать</button>
        </form>
        <form class="club-box" data-club-form="join">
          <h2>Вступить по коду</h2>
          <div class="field"><label for="club-code">Код приглашения</label><input required maxlength="24" id="club-code" name="code" value="${escape(fields.code)}" autocomplete="off" autocapitalize="none" spellcheck="false"></div>
          <button type="submit" class="btn-secondary">Вступить</button>
        </form>
      </div>
      <section class="club-section">
        <div class="club-section-heading"><h2>Публичные каналы</h2><div class="field"><label class="club-visually-hidden" for="club-search">Поиск по названию</label><input type="search" id="club-search" value="${escape(context.query)}" placeholder="Поиск по названию" maxlength="80" data-club-search></div></div>
        <div class="club-grid" data-club-catalog></div>
        <div class="row club-pagination"><button type="button" class="btn-link" data-club-previous data-club-action="catalog-prev" hidden>Назад</button><button type="button" class="btn-link" data-club-next data-club-action="catalog-next" hidden>Дальше</button></div>
      </section>`;
    drawCollection(context);
  }

  function sharedMedia(attachment, trip = false) {
    const url = escape(attachment.url);
    const caption = escape(attachment.caption);
    const description = caption || (attachment.kind === 'video'
      ? (trip ? 'Видео из поездки' : 'Видео в сообщении')
      : (trip ? 'Фото из поездки' : 'Фото в сообщении'));
    const videoSuffix = {'video/mp4':'mp4', 'video/webm':'webm', 'video/quicktime':'mov'}[attachment.contentType];
    const preview = attachment.kind === 'video'
      ? `<video class="club-shared-asset" controls playsinline preload="none" src="${url}" aria-label="${description}"></video>`
      : `<a href="${url}" target="_blank" rel="noopener noreferrer"><img class="club-shared-asset" src="${url}" alt="${description}" loading="lazy" decoding="async"></a>`;
    const unavailable = attachment.kind === 'video'
      ? `<a href="${url}" download="${videoSuffix ? 'Видео.' + videoSuffix : ''}">Скачать видео</a>`
      : 'Вложение недоступно';
    return `<figure class="club-shared-media">
      <div class="club-shared-preview">${preview}<span class="club-media-unavailable" hidden>${unavailable}</span></div>
      ${caption ? `<figcaption>${caption}</figcaption>` : ''}
    </figure>`;
  }

  function sharedGallery(attachments, trip = false) {
    return attachments?.length
      ? `<div class="club-shared-gallery">${attachments.map(item => sharedMedia(item, trip)).join('')}</div>`
      : '';
  }

  function sharedCard(trip) {
    const caught = trip.catches.map(item => `
      <li>${escape(item.species)} · ${escape(item.quantity)} шт.${item.massKg ? ' · ' + Number(item.massKg).toLocaleString('ru') + ' кг' : ''}</li>`).join('');
    return `<div class="club-shared-trip">
      <p class="club-overline">Поездка · ${escape(dateText(trip.date))}</p>
      <h3>${escape(trip.place)}</h3>
      ${trip.hadCatch ? `<ul>${caught}</ul>` : '<p>Без улова</p>'}
      ${sharedGallery(trip.attachments, true)}
    </div>`;
  }

  const avatarInitial = name => [...name][0]?.toLocaleUpperCase('ru') || '?';
  const avatarPhoto = url => `<img class="club-avatar-photo" src="${escape(url)}" alt="" loading="lazy" decoding="async">`;
  const avatarHtml = (name, url) => `<span class="club-avatar" aria-hidden="true"><span>${escape(avatarInitial(name))}</span>${url ? avatarPhoto(url) : ''}</span>`;

  function updateAvatar(avatar, name, url) {
    avatar.firstElementChild.textContent = avatarInitial(name);
    const photo = avatar.querySelector('img');
    if (!url) photo?.remove();
    else if (!photo) avatar.insertAdjacentHTML('beforeend', avatarPhoto(url));
    else if (photo.getAttribute('src') !== url) {
      photo.hidden = false;
      photo.src = url;
    }
  }

  function messageHtml(context, message, entering = false) {
    const member = context.membersById.get(message.authorId);
    const name = member?.name ?? message.author;
    const own = message.authorId === context.user.id;
    const attachments = message.trip?.attachments ?? message.attachments;
    return `<article class="club-message${entering ? ' club-message-enter' : ''}">
      <div class="club-message-meta">
        <span class="club-person">${avatarHtml(name, member?.avatarUrl)}<strong data-club-author="${escape(message.authorId)}">${escape(name)}</strong></span>
        <time datetime="${escape(message.createdAt)}">${escape(timeFormat.format(new Date(message.createdAt)))}</time>
      </div>
      ${message.trip ? sharedCard(message.trip) : (message.text ? `<p>${escape(message.text)}</p>` : '') + sharedGallery(attachments)}
      ${own && context.data.club.isMember && message.deviceUpload ? `<button type="button" class="btn-link club-delete-attachment" data-club-action="delete-attachment" data-id="${escape(message.id)}">Удалить файл</button>` : ''}
      ${message.attachmentRemoved ? '<p class="club-help">Файл удалён</p>' : ''}
    </article>`;
  }

  function paintDetails(context) {
    const {club, members} = context.data;
    el(context, 'subscriber-count').textContent = subscriberCount(club.memberCount);
    const list = el(context, 'members');
    if (list) {
      const rendered = members.map(member => `<li>
        <span class="club-person">${avatarHtml(member.name, member.avatarUrl)}<span>${escape(member.name)}${member.isOwner ? ' <small>владелец</small>' : ''}</span></span>
        ${club.isOwner && !member.isOwner ? `<button type="button" class="btn-link" data-club-action="remove-member" data-id="${escape(member.id)}" aria-label="Удалить подписчика ${escape(member.name)}">Удалить</button>` : ''}
      </li>`).join('');
      if (list.dataset.signature !== rendered) {
        list.innerHTML = rendered;
        list.dataset.signature = rendered;
        for (const author of context.root.querySelectorAll('[data-club-author]')) {
          const member = context.membersById.get(author.dataset.clubAuthor);
          if (member) author.textContent = member.name;
          updateAvatar(author.parentElement.querySelector('.club-avatar'), author.textContent, member?.avatarUrl);
        }
      }
    }
    const code = el(context, 'code');
    if (code && code.value !== club.inviteCode) code.value = club.inviteCode;
    el(context, 'earlier').hidden = !context.older;
  }

  function fillShare(context) {
    const select = el(context, 'trips');
    if (!select) return;
    const choices = context.trips().filter(trip => trip.serverVersion && !trip.pending && !trip.conflict && !trip.syncError)
      .sort((left, right) => right.data.date.localeCompare(left.data.date));
    const options = choices.map(trip => `<option value="${escape(trip.id)}">${escape(dateText(trip.data.date))} · ${escape(trip.data.place)}</option>`).join('');
    if (select.dataset.signature !== options) {
      select.innerHTML = options;
      select.dataset.signature = options;
    }
    if (choices.some(trip => trip.id === context.fields.tripId)) select.value = context.fields.tripId;
    select.disabled = !choices.length;
    el(context, 'no-trips').hidden = !!choices.length;
    el(context, 'share-submit').disabled = !choices.length;
  }

  function releasePreview(item) {
    if (item.preview) URL.revokeObjectURL(item.preview);
  }

  const galleryFileUrl = item => `${galleryUrl}/${encodeURIComponent(item.id)}/image`;
  const galleryPreview = item => item.kind === 'video' ? '' : galleryFileUrl(item);

  function mediaThumbnail(kind, src) {
    return `<span class="club-media-thumb" aria-hidden="true">
      ${kind === 'video' ? '<span class="club-video-symbol"></span>' : '<span class="club-photo-symbol"></span>'}
      ${src ? `<img src="${escape(src)}" alt="" loading="lazy" decoding="async">` : ''}
    </span>`;
  }

  function paintComposer(context) {
    if (!live(context) || !el(context, 'composer-draft')) return;
    const {files, gallery, sending, status} = context.media;
    const items = [...gallery.map(item => ({...item, name:item.caption || item.tripName || (item.kind === 'video' ? 'Видео' : 'Фото'), src:galleryPreview(item), source:'gallery'})),
      ...files.map(item => ({...item, src:item.preview, source:'device'}))];
    const draft = el(context, 'composer-draft');
    const markup = items.map(({id, name, src, kind, source}) => `
      <li>${mediaThumbnail(kind, src)}<span class="club-draft-filename">${escape(name)}</span>
        <button class="btn-quiet club-draft-remove" type="button" data-club-action="remove-attachment"
          data-id="${escape(id)}" data-source="${source}" aria-label="Убрать файл ${escape(name)}" ${sending ? 'disabled' : ''}>×</button></li>`).join('');
    if (draft.dataset.signature !== markup) {
      draft.innerHTML = markup;
      draft.dataset.signature = markup;
    }
    draft.hidden = !items.length;
    context.root.querySelectorAll('[data-club-composer-control]').forEach(control => {control.disabled = sending;});
    const state = el(context, 'composer-status');
    state.textContent = status;
    state.hidden = !status;
  }

  function composerStatus(context, status = '') {
    context.media.status = status;
    paintComposer(active?.media === context.media ? active : context);
  }

  function setAttachmentMenu(context, open) {
    el(context, 'attachment-menu').hidden = !open;
    el(context, 'attachment-toggle').setAttribute('aria-expanded', String(open));
  }

  function addDeviceFiles(context, field) {
    const files = [...field.files];
    field.value = '';
    if (context.media.sending || !files.length) return;
    for (const file of files) {
      const video = FishingImages.isVideo(file);
      context.media.files.push({
        id:uuid(), name:file.name, kind:video ? 'video' : 'photo', file,
        preview:video || !file.type.startsWith('image/') ? '' : URL.createObjectURL(file),
      });
    }
    composerStatus(context);
  }

  function updatePickerSelection(context) {
    const {selected} = context.picker;
    el(context, 'picker-count').textContent = selected.size ? `Выбрано ${selected.size}` : '';
    el(context, 'picker-confirm').disabled = !selected.size && !context.media.gallery.length;
  }

  function pickerFileDetails(item) {
    const created = item.createdAt && Date.parse(item.createdAt);
    const date = Number.isFinite(created) ? dateFormat.format(created) : '';
    const size = item.sizeBytes >= 1024 * 1024 ? `${sizeFormat.format(item.sizeBytes / (1024 * 1024))} МБ`
      : item.sizeBytes > 0 ? `${Math.max(1,Math.round(item.sizeBytes / 1024))} КБ` : '';
    return [date, size].filter(Boolean).join(' · ');
  }

  function showPickerChoices(context) {
    const {items, selected, shown} = context.picker;
    el(context, 'picker-grid').innerHTML = items.slice(0, shown).map(item => {
      const label = item.caption || item.tripName || (item.kind === 'video' ? 'Видео' : 'Фото');
      const details = pickerFileDetails(item);
      return `<div class="club-picker-card">
        <label>
          <input type="checkbox" data-club-picker-item value="${escape(item.id)}" ${selected.has(item.id) ? 'checked' : ''}>
          ${mediaThumbnail(item.kind, galleryPreview(item))}
          <span class="club-picker-info"><span>${escape(label)}</span>${details ? `<small>${escape(details)}</small>` : ''}</span>
        </label>
        ${item.kind === 'video' ? `<button class="btn-link" type="button" data-club-action="preview-gallery-video" data-id="${escape(item.id)}">Смотреть</button>` : ''}
      </div>`;
    }).join('');
    el(context, 'picker-more').hidden = items.length <= shown;
    updatePickerSelection(context);
  }

  function closePickerVideo(context, restoreFocus = true) {
    const preview = el(context, 'picker-preview');
    if (!preview) return;
    preview.hidden = true;
    preview.replaceChildren();
    el(context, 'picker-list').hidden = false;
    if (restoreFocus) context.picker.previewButton?.focus();
  }

  function previewPickerVideo(context, button) {
    const item = context.picker.items.find(file => file.kind === 'video' && file.id === button.dataset.id);
    if (!item) return;
    context.picker.previewButton = button;
    const preview = el(context, 'picker-preview');
    preview.innerHTML = `<button class="btn-secondary" type="button" data-club-action="close-gallery-preview">Закрыть просмотр</button>
      ${sharedGallery([{...item,url:galleryFileUrl(item)}])}`;
    el(context, 'picker-list').hidden = true;
    preview.hidden = false;
    preview.querySelector('button').focus();
    preview.querySelector('video').play().catch(() => {});
  }

  async function openGalleryPicker(context) {
    const dialog = el(context, 'picker');
    if (dialog.open || context.media.sending) return;
    el(context, 'picker-grid').replaceChildren();
    el(context, 'picker-more').hidden = true;
    el(context, 'picker-count').textContent = '';
    el(context, 'picker-confirm').disabled = true;
    const status = el(context, 'picker-status');
    status.textContent = 'Загружаем галерею…';
    status.hidden = false;
    const picker = {items:[], selected:new Set(context.media.gallery.map(item => item.id)), shown:pickerPageSize};
    context.picker = picker;
    dialog.showModal();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    dialog.addEventListener('close', () => {
      controller.abort();
      if (live(context) && context.picker === picker) closePickerVideo(context, false);
    }, {once:true});
    try {
      const response = await fetch(galleryUrl + '?media=1', {
        headers:{'X-Gallery-User':context.user.id}, cache:'no-store', signal:controller.signal,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw Object.assign(new Error(data.message || 'Не удалось открыть галерею.'), {status:response.status});
      }
      if (!live(context) || !dialog.open || context.picker !== picker) return;
      picker.items = data.photos || [];
      if (picker.items.length) showPickerChoices(context);
      status.textContent = 'Здесь появятся фото и видео после загрузки в вашу галерею.';
      status.hidden = !!picker.items.length;
    } catch (error) {
      if (live(context) && dialog.open && context.picker === picker) {
        status.textContent = connectionMessage(error);
      }
    } finally {
      clearTimeout(timeout);
    }
  }

  function renderChannel(context) {
    const back = '<a class="club-back" href="#/channels" data-go="/channels">← Каналы</a>';
    if (!context.data) {
      context.root.innerHTML = `${back}<h1>Канал</h1><div class="club-status" data-club-status role="status">Загружаем канал…</div>`;
      return;
    }
    const {club} = context.data;
    const publicChannel = club.visibility === 'public';
    const subscription = club.isOwner ? '' : club.isMember
      ? '<button type="button" class="btn-secondary" data-club-action="leave-channel">Отписаться</button>'
      : publicChannel ? '<button type="button" class="btn-primary" data-club-action="join-public">Подписаться</button>' : '';
    const copyLink = publicChannel
      ? '<button type="button" class="btn-secondary" data-club-action="copy-link">Скопировать ссылку</button>' : '';
    const invite = club.isOwner && club.inviteCode ? `
      <div class="club-box club-invite">
        <div class="field"><label for="club-invite-code">Код приглашения</label><input id="club-invite-code" data-club-code readonly value="${escape(club.inviteCode)}"></div>
        <button type="button" class="btn-secondary" data-club-action="copy-code">Скопировать</button>
      </div>` : '';
    context.root.innerHTML = `${back}
      <header class="club-hero">
        <div><p class="club-overline">${escape(modes[club.visibility])} · <span data-club-subscriber-count></span></p><h1>${escape(club.name)}</h1>${club.description ? `<p>${escape(club.description)}</p>` : ''}</div>
      </header>
      <div class="club-status" data-club-status role="status" hidden></div>
      ${subscription || copyLink ? `<div class="club-channel-actions">${subscription}${copyLink}</div>` : ''}
      ${invite}
      ${club.isMember ? `<details class="club-box club-members" data-club-members-details ${context.membersOpen ? 'open' : ''}>
        <summary>Участники канала</summary>
        <ul data-club-members></ul>
      </details>` : ''}
      <section class="club-chat club-box" aria-labelledby="club-chat-title">
        <header class="club-chat-header"><h2 id="club-chat-title">Публикации</h2>
          ${club.isOwner ? `<button type="button" class="btn-secondary" data-club-action="toggle-share" aria-controls="club-share-form" aria-expanded="${context.shareOpen}">Поделиться поездкой</button>` : ''}
        </header>
        ${club.isOwner ? `<form id="club-share-form" class="club-share" data-club-form="share" ${context.shareOpen ? '' : 'hidden'}>
          <div class="field"><label for="club-trip">Поездка из дневника</label><select id="club-trip" name="tripId" data-club-trips required></select></div>
          <p class="club-help" data-club-no-trips hidden>Здесь появятся поездки после синхронизации дневника.</p>
          <p class="club-help">В канале появятся место, дата, улов, фото и видео с подписями из выбранной поездки.</p>
          <button type="submit" class="btn-primary" data-club-share-submit>Опубликовать</button>
        </form>` : ''}
        <div class="club-transcript" data-club-transcript tabindex="0" aria-label="Публикации канала">
          <button type="button" class="btn-link" data-club-action="earlier" data-club-earlier hidden>Предыдущие публикации</button>
          <div class="club-empty club-chat-empty" data-club-empty ${context.messages.length ? 'hidden' : ''}>${emptyMessage('Публикаций пока нет.')}</div>
          <div class="club-messages" data-club-messages role="log" aria-live="polite">${context.messages.map(item => messageHtml(context, item)).join('')}</div>
        </div>
        ${club.isOwner ? `<form class="club-composer" data-club-form="send">
          <ul class="club-composer-draft" data-club-composer-draft aria-label="Выбранные файлы" hidden></ul>
          <div class="club-attachment-menu" data-club-attachment-menu id="club-attachment-menu" hidden>
            <button class="btn-secondary" type="button" data-club-action="attach-device" data-club-composer-control>С устройства</button>
            <button class="btn-secondary" type="button" data-club-action="attach-gallery" data-club-composer-control>Из моей галереи</button>
            <input type="file" data-club-device-input accept="image/*,${window.FishingImages.videoAccept}" multiple hidden>
          </div>
          <button class="btn-secondary club-attachment-toggle" type="button" data-club-action="toggle-attachment" data-club-attachment-toggle data-club-composer-control
            aria-label="Прикрепить фото или видео" aria-expanded="false" aria-controls="club-attachment-menu"><span aria-hidden="true">+</span></button>
          <div class="field"><label class="club-visually-hidden" for="club-message">Публикация</label><textarea id="club-message" name="text" rows="2" maxlength="2000"
            data-club-composer-control placeholder="Новая публикация…">${escape(context.fields.text)}</textarea></div>
          <button class="btn-primary" data-club-composer-control type="submit">Опубликовать</button>
          <p class="club-help club-composer-status" data-club-composer-status role="status" hidden></p>
        </form>
        <dialog class="club-media-picker" aria-labelledby="club-picker-title" data-club-picker>
          <header><h2 id="club-picker-title">Моя галерея</h2><button class="btn-quiet club-picker-close" type="button"
            data-club-action="close-picker" aria-label="Закрыть выбор файлов">×</button></header>
          <div class="club-picker-body">
            <div data-club-picker-preview hidden></div>
            <div data-club-picker-list>
              <p class="club-help" data-club-picker-status role="status"></p>
              <div class="club-picker-grid" data-club-picker-grid></div>
              <button class="btn-link" data-club-action="more-media" data-club-picker-more type="button" hidden>Показать ещё</button>
            </div>
          </div>
          <footer><span class="club-help" data-club-picker-count aria-live="polite"></span>
            <button class="btn-primary" data-club-action="confirm-picker" data-club-picker-confirm type="button" disabled>Вложить выбранное</button></footer>
        </dialog>` : ''}
      </section>`;
    paintDetails(context);
    fillShare(context);
    paintComposer(context);
    const transcript = el(context, 'transcript');
    transcript.scrollTop = context.scroll ?? transcript.scrollHeight;
    const details = el(context, 'members-details');
    if (details) details.ontoggle = event => {context.membersOpen = event.target.open;};
    transcript.onscroll = () => {context.scroll = transcript.scrollTop;};
  }

  async function load(context, earlier = false, replaceMessages = false) {
    if (!live(context) || context.loading) return;
    if (!navigator.onLine) {
      context.networkError = true;
      alert(context, 'Для обновления каналов нужен интернет.');
      return;
    }
    context.loading = true;
    const path = context.id ? context.id + '/' : '';
    const firstId = replaceMessages ? null : context.messages[0]?.id;
    const lastId = replaceMessages ? null : context.messages.at(-1)?.id;
    const query = new URLSearchParams();
    if (context.id) {
      if (earlier && firstId) query.set('before', firstId);
      else if (lastId) query.set('after', lastId);
      if (context.data?.memberStamp) query.set('members', context.data.memberStamp);
    } else {
      query.set('q', context.query);
      query.set('page', context.catalogPage);
    }
    let again = false;
    let reloadMessages = false;
    try {
      const data = await FishingSync.api(prefix + path + '?' + query);
      if (!live(context)) return;
      if (data.viewer !== context.user.id) {
        stop();
        document.getElementById('clubs-page').textContent = 'Войдите в свой аккаунт, чтобы открыть каналы.';
        return;
      }
      if (!context.id && (context.query !== query.get('q') || context.catalogPage !== Number(query.get('page')))) {
        again = true;
        return;
      }
      const initial = !context.data;
      const membershipChanged = context.id && !initial && data.club.isMember !== context.data.club.isMember;
      if (context.id && !initial && !replaceMessages && data.club.moderationRevision !== context.data.club.moderationRevision) {
        reloadMessages = true;
        return;
      }
      if (context.id) {
        if (data.members === null) data.members = context.data.members;
        else context.membersById = new Map(data.members.map(member => [member.id, member]));
      }
      context.data = data;
      if (!context.id) drawCollection(context);
      else {
        if (!lastId || earlier) context.older = data.hasMore;
        if (replaceMessages) context.messages = data.messages;
        else if (earlier) context.messages.unshift(...data.messages);
        else context.messages.push(...data.messages);
        if (initial || membershipChanged) renderChannel(context);
        else {
          const transcript = el(context, 'transcript');
          const height = transcript.scrollHeight;
          const nearBottom = height - transcript.scrollTop - transcript.clientHeight < 65;
          const ownMessage = data.messages.some(message => message.authorId === context.user.id);
          if (replaceMessages) {
            el(context, 'messages').innerHTML = context.messages.map(item => messageHtml(context, item)).join('');
            el(context, 'empty').hidden = !!context.messages.length;
            if (nearBottom) transcript.scrollTop = transcript.scrollHeight;
          } else if (data.messages.length) {
            el(context, 'empty').hidden = true;
            el(context, 'messages').insertAdjacentHTML(earlier ? 'afterbegin' : 'beforeend',
              data.messages.map(item => messageHtml(context, item, !earlier && (nearBottom || ownMessage))).join(''));
            if (earlier) transcript.scrollTop += transcript.scrollHeight - height;
            else if (nearBottom || ownMessage) transcript.scrollTop = transcript.scrollHeight;
          }
          paintDetails(context);
          again = !!lastId && !earlier && data.hasMore;
        }
      }
      if (context.networkError) alert(context);
      context.networkError = false;
    } catch (error) {
      if (!live(context)) return;
      if (error.status === 401 || (context.id && error.code === 'club_not_found')) {
        context.data = null;
        context.messages = [];
        clearInterval(context.timer);
        if (context.id) renderChannel(context);
        else renderCollection(context);
      }
      context.networkError = true;
      alert(context, connectionMessage(error));
    } finally {
      context.loading = false;
      if (reloadMessages && live(context)) setTimeout(() => load(context, false, true), 0);
      else if (again && live(context) && !document.hidden) setTimeout(() => load(context), 0);
    }
  }

  function mount({route, user, trips, notify}) {
    if (!user) {stop();return;}
    if (scopeUserId !== user.id) {stop();scopeUserId = user.id;}
    if (!handles(route)) {leave();return;}
    const root = document.getElementById('clubs-page');
    if (!root) return;
    if (!active || active.route !== route) {
      leave();
      if (!drafts.has(route)) {
        drafts.set(route, {fields:{}, retries:new Map(), media:{files:[], gallery:[], sending:false, status:''}});
      }
      active = {route, user, trips, notify, id:route.match(channelRoute)?.[1], ...drafts.get(route),
        messages:[], catalogPage:0, query:'', shareOpen:false};
      const context = active;
      context.timer = setInterval(() => {
        if (!document.hidden) load(context);
      }, context.id ? 2500 : 15000);
    }
    const context = active;
    context.trips = trips;
    if (context.root === root) {
      if (context.data && context.id && context.shareOpen && !context.busy) fillShare(context);
      return;
    }
    context.root = root;
    context.root.addEventListener('input', event => onInput(context, event));
    context.root.addEventListener('change', event => onInput(context, event));
    context.root.addEventListener('click', event => onClick(context, event));
    context.root.addEventListener('submit', event => onSubmit(context, event));
    context.root.addEventListener('error', event => {
      if (event.target.matches('.club-avatar-photo')) event.target.hidden = true;
      if (event.target.matches('.club-media-thumb img')) event.target.hidden = true;
      if (event.target.matches('.club-shared-asset')) {
        const preview = event.target.closest('.club-shared-preview');
        (event.target.closest('a') || event.target).hidden = true;
        preview.querySelector('.club-media-unavailable').hidden = false;
      }
    }, true);
    if (context.id) renderChannel(context);
    else renderCollection(context);
    if (context.alert) alert(context, context.alert);
    if (!context.data) load(context);
  }

  function onInput(context, event) {
    const field = event.target;
    if (event.type === 'change' && field.matches('[data-club-device-input]')) {
      addDeviceFiles(context, field);
      return;
    }
    if (event.type === 'change' && field.matches('[data-club-picker-item]')) {
      const {selected} = context.picker;
      if (field.checked) selected.add(field.value);
      else selected.delete(field.value);
      updatePickerSelection(context);
      return;
    }
    if (field.matches('[data-club-search]') && event.type === 'input') {
      context.query = field.value.trim();
      context.catalogPage = 0;
      clearTimeout(context.searchTimer);
      context.searchTimer = setTimeout(() => load(context), 220);
    }
    const form = field.closest('[data-club-form]');
    if (!form || !field.name) return;
    if (context.fields[field.name] !== field.value) {
      context.fields[field.name] = field.value;
      context.retries.delete(form.dataset.clubForm);
    }
    if (field.name === 'visibility') el(context, 'mode').textContent = modeHelp[field.value];
  }

  async function perform(context, button, action, report = message => alert(context, message)) {
    if (context.busy) return;
    if (!navigator.onLine) {
      report('Подключитесь к интернету, чтобы выполнить действие.');
      return;
    }
    button.disabled = context.busy = true;
    report('');
    try {
      await action();
    } catch (error) {
      report(connectionMessage(error));
      if (error.code === 'club_not_found') load(context);
    } finally {
      button.disabled = context.busy = false;
      if (live(context) && context.id && context.data) fillShare(context);
    }
  }

  function afterMessage(context, text) {
    if (text && context.fields.text?.trim() === text) {
      delete context.fields.text;
      const current = active?.media === context.media ? active : null;
      if (current && live(current)) {
        const textarea = current.root.querySelector('#club-message');
        if (textarea?.value.trim() === text) textarea.value = '';
      }
    }
    if (live(context)) load(context);
  }

  async function sendMessage(context) {
    const media = context.media;
    if (media.sending) return;
    if (!context.fields.text?.trim() && !media.files.length && !media.gallery.length) {
      composerStatus(context, 'Напишите публикацию или прикрепите файл.');
      return;
    }
    media.sending = true;
    composerStatus(context, 'Публикуем…');
    try {
      if (media.gallery.length || !media.files.length) {
        const text = context.fields.text?.trim() || '';
        const mediaIds = media.gallery.map(item => item.id);
        const fingerprint = mediaIds.length ? mediaIds.join(',') : text;
        const retryKey = mediaIds.length ? 'send-gallery' : 'send';
        if (context.retries.get(retryKey)?.fingerprint !== fingerprint) {
          context.retries.set(retryKey, {fingerprint, nonce:uuid()});
        }
        const nonce = context.retries.get(retryKey).nonce;
        const result = await send(context, context.id + '/send', {text, nonce, mediaIds});
        media.gallery = [];
        context.retries.delete(retryKey);
        afterMessage(context, result.message.text);
      }
      for (const item of [...media.files]) {
        if (!live(context)) break;
        composerStatus(context, `Отправляем ${item.name}…`);
        const type = item.kind === 'video' ? 'video' : 'image';
        let blob;
        try {
          blob = type === 'video' ? await FishingImages.prepareVideo(item.file) : await FishingImages.preparePhoto(item.file);
        } catch (error) {
          throw Object.assign(new Error(`${item.name}. ${error.message}`), {status:400});
        }
        if (!live(context)) break;
        const body = new FormData();
        body.append('text', context.fields.text?.trim() || '');
        body.append('nonce', item.id);
        body.append(type, blob, type === 'image' ? 'photo.jpg' : item.name);
        const result = await send(context, context.id + '/upload', body, {timeoutMs:180_000});
        media.files = media.files.filter(file => file !== item);
        releasePreview(item);
        afterMessage(context, result.message.text);
      }
      composerStatus(context);
    } finally {
      media.sending = false;
      paintComposer(active?.media === media ? active : context);
    }
  }

  function onSubmit(context, event) {
    const form = event.target.closest('[data-club-form]');
    if (!form) return;
    event.preventDefault();
    const action = form.dataset.clubForm;
    const button = event.submitter || form.querySelector('button[type="submit"]');
    if (action === 'send') {
      perform(context, button, () => sendMessage(context), message => composerStatus(context, message));
      return;
    }
    const body = Object.fromEntries(new FormData(form));
    const path = ['create', 'join'].includes(action) ? action : context.id + '/' + action;
    const fingerprint = action + JSON.stringify(body);
    if (['create', 'share'].includes(action)) {
      if (context.retries.get(action)?.fingerprint !== fingerprint) {
        context.retries.set(action, {fingerprint, nonce:uuid()});
      }
      body.nonce = context.retries.get(action).nonce;
    }
    perform(context, button, async () => {
      if (action === 'share' && await window.FishingGallery?.hasPendingForTrip?.(context.user.id, body.tripId)) {
        alert(context, 'Дождитесь отправки фото и видео этой поездки, затем опубликуйте её.');
        return;
      }
      const result = await send(context, path, body);
      const sameDraft = scopeUserId === context.user.id && drafts.get(context.route)?.fields === context.fields;
      const stillCurrent = sameDraft && (!body.nonce || context.retries.get(action)?.nonce === body.nonce);
      if (stillCurrent) {
        const currentForm = active?.fields === context.fields ? el(active, `form="${action}"`) : null;
        for (const [key, value] of Object.entries(body)) {
          if (context.fields[key] === value) {
            delete context.fields[key];
            const field = currentForm?.elements[key];
            if (field?.value === value && field.tagName !== 'SELECT') field.value = '';
          }
        }
        context.retries.delete(action);
      }
      if (!live(context)) {
        if (active?.fields === context.fields) load(active);
        return;
      }
      if (action === 'create' || action === 'join') location.hash = '/channels/' + result.id;
      else {
        if (action === 'share' && context.shareOpen && stillCurrent) {
          context.shareOpen = false;
          context.root.querySelector('[data-club-form="share"]').hidden = true;
          context.root.querySelector('[data-club-action="toggle-share"]').setAttribute('aria-expanded', 'false');
        }
        load(context);
      }
    });
  }

  async function copyChannelValue(context, value, message, input) {
    try {
      await navigator.clipboard.writeText(value);
      if (live(context)) context.notify(message);
    } catch {
      if (!live(context)) return;
      if (input) {
        input.focus();
        input.select();
      } else {
        window.prompt('Ссылка на канал', value);
      }
    }
  }

  function onClick(context, event) {
    const button = event.target.closest('[data-club-action]');
    if (!button || button.disabled) return;
    const action = button.dataset.clubAction;
    if (action === 'toggle-attachment') {
      setAttachmentMenu(context, el(context, 'attachment-menu').hidden);
    } else if (action === 'attach-device') {
      setAttachmentMenu(context, false);
      el(context, 'device-input').click();
      el(context, 'attachment-toggle').focus();
    } else if (action === 'attach-gallery') {
      setAttachmentMenu(context, false);
      el(context, 'attachment-toggle').focus();
      openGalleryPicker(context);
    } else if (action === 'remove-attachment') {
      const source = button.dataset.source === 'device' ? 'files' : 'gallery';
      const item = context.media[source].find(file => file.id === button.dataset.id);
      if (item) {
        releasePreview(item);
        context.media[source] = context.media[source].filter(file => file !== item);
        composerStatus(context);
        el(context, 'attachment-toggle').focus();
      }
    } else if (action === 'close-picker') {
      el(context, 'picker').close();
    } else if (action === 'confirm-picker') {
      const {items, selected} = context.picker;
      context.media.gallery = items.filter(item => selected.has(item.id));
      el(context, 'picker').close();
      composerStatus(context);
    } else if (action === 'more-media') {
      context.picker.shown += pickerPageSize;
      showPickerChoices(context);
    } else if (action === 'preview-gallery-video') {
      previewPickerVideo(context, button);
    } else if (action === 'close-gallery-preview') {
      closePickerVideo(context);
    } else if (action === 'delete-attachment') {
      if (!window.confirm('Удалить этот файл из канала?')) return;
      perform(context, button, async () => {
        await send(context, context.id + '/messages/' + button.dataset.id + '/delete-attachment', {});
        if (live(context)) load(context);
      });
    } else if (action === 'copy-code') {
      const field = el(context, 'code');
      copyChannelValue(context, field.value, 'Код приглашения скопирован', field);
    } else if (action === 'copy-link') {
      const url = new URL('/#/channels/' + context.id, location.origin);
      copyChannelValue(context, url.href, 'Ссылка на канал скопирована');
    } else if (action === 'toggle-share') {
      context.shareOpen = !context.shareOpen;
      context.root.querySelector('[data-club-form="share"]').hidden = !context.shareOpen;
      button.setAttribute('aria-expanded', String(context.shareOpen));
      if (context.shareOpen) {fillShare(context);el(context, 'trips').focus();}
    } else if (action === 'remove-member') {
      if (!window.confirm('Удалить подписчика из канала?')) return;
      perform(context, button, async () => {
        await send(context, context.id + '/remove', {userId:button.dataset.id});
        if (live(context)) {context.notify('Подписчик удалён');load(context);}
      });
    } else if (action === 'join-public') {
      perform(context, button, async () => {
        await send(context, 'join', {id:context.id});
        if (live(context)) {
          context.notify('Вы подписались на канал');
          load(context);
        }
      });
    } else if (action === 'leave-channel') {
      const inviteOnly = context.data.club.visibility === 'invite';
      if (inviteOnly && !window.confirm('Отписаться от канала? Для повторного входа понадобится код.')) return;
      perform(context, button, async () => {
        await send(context, context.id + '/leave', {});
        if (live(context)) {
          context.notify('Вы отписались от канала');
          if (inviteOnly) location.hash = '/channels';
          else load(context);
        }
      });
    } else if (action === 'earlier') load(context, true);
    else if (action === 'catalog-prev' || action === 'catalog-next') {
      context.catalogPage += action === 'catalog-prev' ? -1 : 1;
      context.catalogPage = Math.max(0, context.catalogPage);
      load(context);
    }
  }

  window.addEventListener('online', () => {if (active) load(active);});
  window.addEventListener('offline', () => {if (active) load(active);});
  document.addEventListener('visibilitychange', () => {
    if (active && !document.hidden) load(active);
  });
  window.FishingClubs = {handles, content, mount, stop};
})();
