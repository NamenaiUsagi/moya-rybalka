(() => {
  'use strict';
  const store = FishingStore, api = FishingSync.api, $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
  const clone = value => JSON.parse(JSON.stringify(value));
  const tripLimits = {place:200, gear:1000, quantity:9999, massKg:9999.999};
  const foregroundSyncInterval = 3000;
  const mailRequestTimeout = 30_000;
  const APP_BUILD = 'v38';
  const offlineMapsRoute = '/offline-maps';
  const offlineMapDownloadRoute = '/offline-maps/download';
  const mapFiles = new Map();
  const icons = {
    diary:'M5 4h13a2 2 0 0 1 2 2v14H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM8 4v16M11 8h5M11 12h5',
    gallery:'M3 5h18v14H3ZM3 16l5-5 4 4 3-3 6 6M16 9h.01',
    map:'M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3V6ZM9 3v15m6-12v15',
    clubs:'M3 4h18v12H9l-5 4v-4H3ZM7 9h10M7 12h6',
    chart:'M4 19V5M4 19h16M8 15v-4M13 15V7M18 15v-7',
    user:'M20 21v-2a6 6 0 0 0-6-6h-4a6 6 0 0 0-6 6v2M16 6a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
    fish:'M2 12c5-8 11-8 16 0-5 7-11 7-16 0ZM18 12l4-4v8l-4-4M7 10h.01M10 6l2-3 3 4',
    plus:'M12 5v14M5 12h14', search:'m21 21-5-5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z',
    filter:'M4 6h16M7 12h10M10 18h4', arrow:'M5 12h14m-6-6 6 6-6 6', back:'M19 12H5m6-6-6 6 6 6',
    pin:'M20 10c0 6-8 11-8 11S4 16 4 10a8 8 0 1 1 16 0ZM15 10a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
    calendar:'M5 4h14a2 2 0 0 1 2 2v14H3V6a2 2 0 0 1 2-2ZM7 2v4M17 2v4M3 10h18',
    check:'m5 12 4 4L19 6', close:'m6 6 12 12M18 6 6 18', down:'m6 9 6 6 6-6',
    edit:'m15 5 4 4M4 20l5-1L20 8a2 2 0 0 0-4-4L5 15l-1 5Z',
    repeat:'m17 2 4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4m14-1v2a3 3 0 0 1-3 3H3',
    trash:'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7',
    cloud:'M7 18a5 5 0 0 1-1-10 6 6 0 0 1 11-2 6 6 0 0 1 1 12M12 11v10m-3-3 3 3 3-3',
    clock:'M12 7v5l3 2M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z',
    scale:'M5 5h14v15H5zM8 5V3h8v2M9 10h6M12 10v3',
    gear:'M5 20 19 4M6 9l3-3 3 3-3 3-3-3ZM15 3l6 6M4 21l4-1-3-3-1 4Z',
    sun:'M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1 1M18 18l1 1M5 19l1-1M18 6l1-1M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0Z',
    note:'M5 3h14v18H5zM8 8h8M8 12h8M8 16h5',
    lock:'M5 10h14v11H5zM8 10V6a4 4 0 0 1 8 0v4M12 14v3',
    exit:'M9 5H4v14h5M14 8l4 4-4 4M8 12h13',
    download:'M12 3v12m-4-4 4 4 4-4M4 16v5h16v-5',
    phone:'M7 2h10v20H7zM10 18h4',
    mail:'M4 6h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1Zm-1 2 9 6 9-6',
    eye:'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
    alert:'M12 3 2 21h20L12 3ZM12 9v5M12 17h.01',
    location:'M12 2v3M12 19v3M2 12h3M19 12h3M19 12a7 7 0 1 1-14 0 7 7 0 0 1 14 0ZM14 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z',
  };
  const icon = (name, extra='') => `<svg class="icon ${extra}" viewBox="0 0 24 24" aria-hidden="true"><path d="${icons[name] || icons.diary}"/></svg>`;
  const today = () => { const d=new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; };
  const timezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const dateText = (value, options={day:'numeric',month:'long',year:'numeric'}) => new Date(value+'T12:00:00').toLocaleDateString('ru-RU',options);
  const number = value => Number(value || 0).toLocaleString('ru-RU',{maximumFractionDigits:3});
  const plural = (n,a,b,c) => n%100>=11&&n%100<=14?c:n%10===1?a:n%10>=2&&n%10<=4?b:c;
  const qtyText = n => `${number(n)} ${plural(n,'рыба','рыбы','рыб')}`;
  const profileName = user => user.nickname || user.email;
  const isAuthRoute = r => ['/login','/register','/forgot'].includes(r) || r.startsWith('/reset/');
  const installedDisplay = window.matchMedia('(display-mode: standalone), (display-mode: fullscreen), (display-mode: minimal-ui), (display-mode: window-controls-overlay)');
  let state = {user:null,records:[],draft:null,sync:'syncing',syncMessage:'',offlineReady:false,offlineError:false,passwordReset:false,route:'/diary',limit:20};
  let filters = {q:'',from:'',to:'',catch:'all'}, statsYear='all', toastTimer, refreshTimer, retryTimer, retryDelay=5000;
  let editorId=null, editorBase, formDirty=false, draftPromise=Promise.resolve(), draftFailure=false, viewSequence=0;
  let deferredInstall = null, installedOnPage = false;
  let authCode = null, authEmailInput = '', authCodeTimer;
  let renderedScreen;
  let offlineStatus, workerRegistration, workerUpdate, lastWorkerUpdate = 0;
  let pendingChannel = '';
  const active = () => state.records.filter(t => !t.deleted);
  const find = id => state.records.find(t=>t.id===id);
  const pending = () => state.records.filter(t=>t.pending || t.conflict || t.syncError).length;
  const conflicts = () => state.records.filter(t=>t.conflict);

  function waterArt(cls='') {
    return `<svg class="${cls}" viewBox="0 0 400 100" fill="none" aria-hidden="true"><path d="M-20 35C60 4 140 68 230 34S370 4 430 36M-40 56C50 18 160 92 250 55S360 31 430 57M-20 78C40 52 130 109 240 80S365 52 420 82" stroke="currentColor" stroke-width="1"/></svg>`;
  }
  function lakeArt() {
    return `<svg class="lake-art" viewBox="0 0 480 230" fill="none" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><path d="M70 135 145 88 216 128 287 74 392 127 480 98v132H0Z" fill="#d1ddc5"/><path d="m124 150 89-44 107 35 81-32 79 33v88H0Z" fill="#b9cfac"/><path d="M0 153c97-27 138 35 250 8s156-24 230-4v73H0Z" fill="#dfe9d7"/><path d="M0 185c130-30 190 29 295 1s145-8 185 2v42H0Z" fill="#d3e2d0"/><g stroke="#a4b99a" stroke-linecap="round"><path class="ripple" d="M115 183h67m42 0h45m75 0h55M82 207h103m46 0h115m33 0h70"/><path class="ripple r2" d="M60 168h60m18 0h45m146 0h95M102 220h105m65 0h75"/></g><g fill="#7f9f76"><path d="m400 67 20-43 20 43h-40Zm-7 24 27-57 27 57h-54Z"/><path d="m444 105 18-39 18 39h-36Zm-6 20 24-52 24 52h-48Z"/><path d="m366 111 14-31 14 31h-28Zm-5 17 19-42 19 42h-38Z"/></g><path d="M420 90v45M462 123v24M380 127v15" stroke="#7f9f76" stroke-width="3"/><g class="boat"><path d="M273 160h76c-14 20-62 20-76 0Z" fill="#688e70"/><path d="M292 154c0-13 10-14 17-8l7 12" stroke="#547f64" stroke-width="5" stroke-linecap="round"/><circle cx="299" cy="135" r="6" fill="#547f64"/><path d="m310 148 32-37 17 4" stroke="#789778" stroke-width="1.8" stroke-linecap="round"/><path d="m359 115-6 38" stroke="#a3b695" stroke-width=".8"/><path d="M278 181h64" stroke="#afc3a3" stroke-linecap="round"/></g><circle cx="324" cy="39" r="22" fill="#f3efd9" opacity=".9"/></svg>`;
  }
  function emptyArt() {
    return `<svg class="empty-illustration" viewBox="0 0 150 100" fill="none" aria-hidden="true"><path d="M16 61c29-43 60-43 89 0-29 35-60 35-89 0Zm89 0 25-20v40l-25-20Z" stroke="currentColor" stroke-width="1.7"/><circle cx="39" cy="55" r="2" fill="currentColor"/><path d="M48 26 66 10l12 21M19 89c35-12 64 12 111 0" stroke="currentColor" stroke-width="1.2"/><path d="M90 13h30m-15-8v16" stroke="#c4cdb9"/></svg>`;
  }
  function notify(text, error=false) {
    const toast=$('#toast'); clearTimeout(toastTimer);
    toast.innerHTML=icon(error?'alert':'check')+`<span>${esc(text)}</span>`; toast.hidden=false;
    toastTimer=setTimeout(()=>toast.hidden=true,error?6500:4000);
  }
  const appIsInstalled = () => installedOnPage || installedDisplay.matches || navigator.standalone === true;

  function installButton(className) {
    return `<button type="button" class="${className}" data-action="install" aria-haspopup="dialog" ${appIsInstalled() ? 'hidden' : ''}>
      ${icon('download','sm')}Установить приложение</button>`;
  }

  function updateInstallButtons() {
    const installed = appIsInstalled();
    $$('[data-action="install"]').forEach(button => { button.hidden = installed; });
  }

  function showInstallHelp() {
    const modal = $('#modal');
    if (modal.open) return;
    const agent = navigator.userAgent;
    const appleMobile = /iPhone|iPad|iPod/i.test(agent)
      || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const android = /Android/i.test(agent) || navigator.userAgentData?.platform === 'Android';
    const steps = appleMobile ? [
      'Откройте эту страницу в Safari.',
      'Нажмите «Поделиться», прокрутите список действий вниз и выберите «На экран „Домой“».',
      'Если есть переключатель «Открыть как веб-приложение», включите его. Затем нажмите «Добавить».',
      'Откройте дневник с новой иконки при подключении к интернету. При необходимости войдите и проверьте готовность офлайн-режима в аккаунте.',
    ] : android ? [
      'Откройте эту страницу в Chrome.',
      'Нажмите ⋮ рядом с адресной строкой и выберите «Установить и создать ярлык» или «Добавить на главный экран».',
      'Подтвердите добавление значка «Моя рыбалка».',
    ] : [
      'Откройте меню браузера или нажмите значок установки в адресной строке.',
      'Выберите «Установить приложение» и подтвердите установку.',
    ];
    modal.innerHTML = `<h2 id="modal-title">Установить приложение</h2>
      <ol class="install-steps">${steps.map(step => `<li>${esc(step)}</li>`).join('')}</ol>
      <div class="actions"><button type="button" class="btn-primary" data-action="dialog-close" autofocus>Понятно</button></div>`;
    modal.showModal();
  }

  async function installApp(button) {
    if (appIsInstalled()) return;
    const request = deferredInstall;
    deferredInstall = null;
    if (request) {
      button.disabled = true;
      try {
        await request.prompt();
        return;
      } catch {
        // The browser may reject installation after the prompt event has fired.
      } finally {
        button.disabled = false;
      }
    }
    showInstallHelp();
  }

  function dialog(title, text, choices, danger=false) {
    return new Promise(resolve=>{
      const modal=$('#modal');
      if(modal.open) modal.close();
      modal.innerHTML=`<div class="dialog-icon ${danger?'danger':''}">${icon(danger?'trash':'note')}</div><h2 id="modal-title">${esc(title)}</h2><p>${esc(text)}</p><div class="actions">${choices.map((c,i)=>`<button type="button" class="${c.class||'btn-secondary'}" data-choice="${i}">${esc(c.label)}</button>`).join('')}</div>`;
      const finish=value=>{modal.removeEventListener('cancel',cancel);modal.close();resolve(value);};
      const cancel=e=>{e.preventDefault();finish(null);};
      modal.addEventListener('cancel',cancel);
      modal.querySelectorAll('[data-choice]').forEach(b=>b.onclick=()=>finish(choices[Number(b.dataset.choice)].value));
      modal.showModal(); modal.querySelector('button').focus();
    });
  }
  async function go(path, {replace=false}={}) {
    if (path === offlineMapsRoute && state.route === offlineMapsRoute && location.hash === '#' + path) return;
    if(formDirty && state.route.startsWith('/edit') || formDirty && state.route==='/new') {
      const choice=await dialog('Вернуться позже?', 'Черновик останется на этом устройстве. Его можно продолжить из дневника.', [{label:'Продолжить заполнение',value:false},{label:'Выйти из формы',value:true,class:'btn-primary'}]);
      if(!choice) return;
      await draftPromise; formDirty=false;
    }
    if(replace) location.replace('#'+path); else if(location.hash==='#'+path) await showRoute(); else location.hash=path;
  }
  function globalStatus() {
    if(state.sync==='auth') return {class:'attention',text:'Нужно войти снова'};
    if(state.sync==='attention' || conflicts().length) return {class:'attention',text:'Нужно ваше решение'};
    if(state.sync==='offline') return {class:'offline',text:'Работаем без связи'};
    if(state.sync==='syncing' && pending()) return {class:'syncing',text:'Сохраняем изменения'};
    if(pending()) return {class:'pending',text:'Сохранено на устройстве'};
    return {class:'',text:'Всё сохранено'};
  }
  function statusHtml() {const s=globalStatus();return `<div class="global-status ${s.class}" role="status" title="${esc(s.text)}"><span class="status-dot"></span><span>${s.text}</span></div>`;}
  function profileAvatar(user) {
    return `<span class="avatar" data-profile-avatar aria-hidden="true"><span data-profile-initial>${esc([...profileName(user)][0])}</span></span>`;
  }
  function paintProfileAvatars() {
    const url = state.user.avatarUrl || '';
    for (const avatar of $$('[data-profile-avatar]')) {
      if ((avatar.dataset.avatarUrl || '') === url) continue;
      avatar.dataset.avatarUrl = url;
      avatar.querySelector('img')?.remove();
      if (!url) continue;
      const image = document.createElement('img');
      image.alt = '';
      image.hidden = true;
      image.addEventListener('load', () => {image.hidden = false;}, {once: true});
      avatar.append(image);
      image.src = url;
    }
  }
  function offlineReadiness() {
    if (state.offlineReady) return offlineStatus.build === APP_BUILD ? 'Можно работать без интернета' : 'Загружено обновление';
    if (state.offlineError) return 'Подготовка не удалась. Откройте дневник снова с интернетом.';
    return navigator.onLine ? 'Подготавливаем работу без интернета…' : 'Подключитесь к интернету для подготовки.';
  }

  function updateChrome() {
    const holder=$('#sync-status'); if(holder) holder.innerHTML=statusHtml();
    if (state.user) {
      const name = profileName(state.user);
      $$('[data-profile-name]').forEach(element => {element.textContent = name;});
      $$('[data-profile-initial]').forEach(element => {element.textContent = [...name][0];});
      paintProfileAvatars();
      const avatarAction = $('[data-avatar-action]');
      if (avatarAction) avatarAction.textContent = state.user.avatarUrl ? 'Изменить аватарку' : 'Добавить аватарку';
      const removeAvatar = $('[data-remove-avatar]');
      if (removeAvatar) removeAvatar.hidden = !state.user.avatarUrl;
      const email = $('#profile-email');
      if (email) email.hidden = !state.user.nickname;
    }
    const offline=$('#offline-readiness'); if(offline) offline.textContent=offlineReadiness();
    paintOfflineDiagnostics();
  }
  function paintOfflineDiagnostics() {
    const worker = $('[data-offline-worker-build]');
    if (!worker) return;
    worker.textContent = offlineStatus?.build ?? 'Версия не определена';
    $('[data-offline-diary]').textContent = offlineStatus ? (offlineStatus.diary ? 'Готов' : 'Файлы загружены частично') : 'Ожидает проверки';
    $('[data-offline-maps]').textContent = offlineStatus ? (offlineStatus.maps ? 'Готовы' : 'Файлы загружены частично') : 'Ожидают проверки';
  }

  function showOfflineDiagnostics() {
    const modal = $('#modal');
    const standalone = installedDisplay.matches || navigator.standalone === true;
    modal.innerHTML = `<h2 id="modal-title">Проверка офлайн-запуска</h2>
      <dl class="detail-info">
        <div><dt>Версия на экране</dt><dd data-offline-page-build>${APP_BUILD}</dd></div>
        <div><dt>Версия для офлайн-запуска</dt><dd data-offline-worker-build></dd></div>
        <div><dt>Подготовка дневника</dt><dd data-offline-diary></dd></div>
        <div><dt>Файлы карты</dt><dd data-offline-maps></dd></div>
        <div><dt>Открыто</dt><dd data-offline-launch>${standalone ? 'С экрана «Домой»' : 'Во вкладке браузера'}</dd></div>
      </dl>
      <p data-offline-update-status role="status"></p>
      <div class="actions">
        <button class="btn-secondary" type="button" data-action="dialog-close">Закрыть</button>
        <button class="btn-primary" type="button" data-action="refresh-app">Обновить приложение</button>
      </div>`;
    paintOfflineDiagnostics();
    modal.showModal();
    void updateOfflineReadiness();
  }

  function shell(content, title='Дневник') {
    const isClubs = FishingClubs.handles(state.route);
    const isGallery = state.route === '/gallery';
    const isOfflineMaps = state.route === offlineMapsRoute;
    const isStats = state.route === '/stats';
    const isAccount = ['/account', '/password', '/nickname', '/avatar', '/admin-account'].includes(state.route);
    const links = [
      ['/diary', 'diary', 'Дневник', !isClubs && !isGallery && !isOfflineMaps && !isStats && !isAccount],
      [offlineMapsRoute, 'map', 'Офлайн-карты', isOfflineMaps],
      ['/gallery', 'gallery', 'Галерея', isGallery],
      ['/channels', 'clubs', 'Каналы', isClubs],
      ['/stats', 'chart', 'Статистика', isStats],
      ['/account', 'user', 'Аккаунт', isAccount],
    ];
    const name = profileName(state.user);
    return `<div class="app-shell"><aside class="sidebar"><a class="brand" href="#/diary" data-go="/diary"><img src="/assets/icon.svg" alt="" width="42" height="42"><div><strong>Моя рыбалка</strong><span>Личный дневник</span></div></a><p class="nav-label">Ваше пространство</p><nav class="main-nav" aria-label="Основная навигация">${links.map(([path,i,label,selected])=>`<button type="button" class="nav-item ${selected?'active':''}" data-go="${path}" aria-label="${label}" ${selected?'aria-current="page"':''}>${icon(i)}<span>${label.replace('-', '-<wbr>')}</span>${path==='/diary'&&conflicts().length?'<span class="nav-dot"></span>':''}</button>`).join('')}</nav><div class="sidebar-end">${waterArt('sidebar-water')}<p>У каждого места<br>своя история.</p><button class="sidebar-profile" type="button" data-go="/account">${profileAvatar(state.user)}<span class="profile-copy"><strong data-profile-name>${esc(name)}</strong><small>Личный аккаунт</small></span></button></div></aside><div class="workspace"><header class="topbar"><div class="breadcrumb">Моя рыбалка<span>/</span>${esc(title)}</div><div class="mobile-brand"><img src="/assets/icon.svg" alt="" width="33" height="33">Моя рыбалка</div><div class="row"><span class="topbar-date">${dateText(today(),{day:'numeric',month:'long'})}</span><div id="sync-status">${statusHtml()}</div></div></header><main class="main-content" id="main" tabindex="-1">${content}</main></div></div>`;
  }
  function syncBanner() {
    if(state.sync==='auth') return `<div class="banner"><div><strong>Нужно войти снова</strong><p>Записи на устройстве сохранены. После входа они отправятся автоматически.</p></div><button type="button" class="btn-link" data-go="/login">Войти ${icon('arrow','sm')}</button></div>`;
    if(state.sync==='attention') return `<div class="banner"><div><strong>Нужно сверить дневник</strong><p>${esc(state.syncMessage||'Записи на устройстве сохранены. Скачайте копию перед восстановлением связи.')}</p></div><button class="btn-link" type="button" data-action="export">Скачать копию</button></div>`;
    if(conflicts().length) return `<div class="banner"><div><strong>У поездки появились разные варианты</strong><p>Выберите, какой оставить. Остальные записи сохраняются как обычно.</p></div><button type="button" class="btn-link" data-go="/conflict/${conflicts()[0].id}">Посмотреть ${icon('arrow','sm')}</button></div>`;
    if(state.records.some(t=>t.syncError)) return `<div class="banner"><div><strong>Одну из записей нужно проверить</strong><p>Она сохранена на устройстве. Откройте её и исправьте выделенные данные.</p></div><button class="btn-link" data-go="/trip/${state.records.find(t=>t.syncError).id}">Открыть</button></div>`;
    return '';
  }
  function totals(records) {
    const rows=records.flatMap(t=>t.data.catches||[]), count=rows.reduce((n,r)=>n+r.quantity,0);
    const massGrams=rows.filter(r=>r.massKg!=null&&r.massKg!=='').reduce((n,r)=>n+Math.round(Number(r.massKg)*1000),0);
    return {trips:records.length,count,mass:massGrams/1000,known:rows.filter(r=>r.massKg!=null&&r.massKg!=='').length,rows:rows.length,empty:records.filter(t=>!t.data.hadCatch).length};
  }
  function miniStats(records) {
    const t=totals(records);
    return `<div class="stats-strip" aria-label="Итоги дневника">${[['diary',number(t.trips),'',plural(t.trips,'Поездка','Поездки','Поездок')],['fish',number(t.count),'',plural(t.count,'Поймана рыба','Пойманы рыбы','Поймано рыб')],['scale',number(t.mass),'кг','Известная масса']].map(([i,n,u,l])=>`<div class="mini-stat"><div class="stat-icon">${icon(i)}</div><div><strong class="stat-value">${n}${u?`<span class="unit">${u}</span>`:''}</strong><span class="stat-label">${l}</span></div></div>`).join('')}</div>`;
  }
  function filterRecords(records) {
    const q=filters.q.trim().toLocaleLowerCase('ru-RU');
    return records.filter(t=>{
      const d=t.data;
      return (!filters.from||d.date>=filters.from)&&(!filters.to||d.date<=filters.to)&&(filters.catch==='all'||d.hadCatch===(filters.catch==='yes'))&&(!q||[d.place,d.gear,d.weather,d.notes,...(d.catches||[]).map(r=>r.species)].join(' ').toLocaleLowerCase('ru-RU').includes(q));
    });
  }
  function tripCard(record,index) {
    const d=record.data, {count,mass,known,rows}=totals([record]);
    const species=[...new Set((d.catches||[]).map(r=>r.species))].join(', ');
    const summary=[species,d.gear||d.notes].filter(Boolean).join(' · ');
    const excerpt=summary.length>105?summary.slice(0,104).trimEnd()+'…':summary;
    const status=record.conflict?`<span class="trip-state conflict">${icon('alert')}Разные варианты</span>`:record.syncError?`<span class="trip-state conflict">${icon('alert')}Проверьте запись</span>`:record.pending?`<span class="trip-state">${icon('clock')}На устройстве</span>`:'';
    return `<a class="trip-card trip-open" href="#/trip/${esc(record.id)}" style="--delay:${Math.min(index,4)*20}ms"
      aria-label="Открыть поездку ${esc(d.place)}, ${dateText(d.date)}">
      <div class="trip-cover">${waterArt()}<time class="date-tile" datetime="${esc(d.date)}"><strong>${new Date(d.date+'T12:00:00').getDate()}</strong><span>${dateText(d.date,{month:'short'}).replace('.','')}</span></time>${status}</div>
      <div class="trip-body">
        <h2 class="trip-title">${esc(d.place)}</h2>
        ${excerpt?`<p class="trip-subtitle">${esc(excerpt)}</p>`:''}
        <div class="trip-footer">
          <div class="trip-metrics"><span class="trip-catch ${count?'':'empty-catch'}">${icon('fish','sm')}${count?qtyText(count):'Без улова'}</span>
          ${rows&&known===rows?`<span class="trip-catch">${icon('scale','sm')}${number(mass)} кг</span>`:''}</div>
          <span class="trip-arrow">${icon('arrow')}</span>
        </div>
      </div>
    </a>`;
  }
  function diaryHero(recent, addTrip) {
    if (!recent) return `<section class="hero" aria-label="Личный дневник"><div class="hero-copy">
      <h2>Пока нет поездок</h2><p>Запишите место, улов и детали первой рыбалки.</p>${addTrip}
    </div>${lakeArt()}</section>`;
    const { data } = recent;
    const { count } = totals([recent]);
    return `<section class="hero hero-latest" aria-label="Последняя поездка">
      <div class="hero-copy">
        <p class="hero-label">Последняя поездка</p>
        <h2>${esc(data.place)}</h2>
        <div class="hero-meta">
          <time datetime="${esc(data.date)}">${icon('calendar','sm')}${dateText(data.date)}</time>
          <span>${icon('fish','sm')}${count?qtyText(count):'Без улова'}</span>
        </div>
        <button type="button" class="btn-secondary hero-trip-link" data-go="/trip/${recent.id}">
          Открыть поездку ${icon('arrow','sm')}
        </button>
      </div>${lakeArt()}
    </section>`;
  }
  function offlineMapGuideText(hasMaps) {
    if (hasMaps) return ['Офлайн-карта на устройстве', 'В скачанном районе реки и дороги видны без интернета.'];
    return ['Подготовьте карту к поездке', navigator.onLine
      ? 'Скачайте нужный район заранее. Без интернета подробная карта доступна только в скачанных районах.'
      : 'Подключитесь к интернету, чтобы скачать подробную карту нужного района.'];
  }

  function offlineMapGuide() {
    const [title, description] = offlineMapGuideText(false);
    return `<section class="offline-map-guide" data-offline-map-guide aria-labelledby="offline-map-guide-title">
      <span class="offline-map-guide-icon">${icon('map')}</span>
      <div class="offline-map-guide-copy">
        <h2 id="offline-map-guide-title">${title}</h2>
        <p data-offline-map-guide-text>${description}</p>
      </div>
      <button type="button" class="btn-primary" data-action="prepare-offline-map">
        ${icon('download','sm')}<span>${navigator.onLine ? 'Скачать карту' : 'Офлайн-карты'}</span>
      </button>
    </section>`;
  }

  function paintOfflineMapGuide(guide) {
    const [title, description] = offlineMapGuideText(guide.dataset.hasMaps === 'true');
    const action = guide.querySelector('[data-action="prepare-offline-map"]');
    guide.querySelector('h2').textContent = title;
    guide.querySelector('[data-offline-map-guide-text]').textContent = description;
    action.querySelector('span').textContent = navigator.onLine ? 'Скачать карту' : 'Офлайн-карты';
    action.querySelector('.icon').hidden = !navigator.onLine;
  }

  function loadMapFile(path, kind = 'script') {
    if (mapFiles.has(path)) return mapFiles.get(path);
    const loaded = new Promise((resolve, reject) => {
      const element = document.createElement(kind);
      const finish = successful => {
        clearTimeout(timeout);
        element.onload = element.onerror = null;
        if (successful) resolve();
        else {
          element.remove();
          reject(new Error('Не удалось загрузить карту.'));
        }
      };
      const timeout = setTimeout(() => finish(false), 8000);
      element.onload = () => finish(true);
      element.onerror = () => finish(false);
      if (kind === 'link') {
        element.rel = 'stylesheet';
        element.href = path;
      } else {
        element.src = path;
      }
      document.head.append(element);
    }).catch(error => {
      mapFiles.delete(path);
      throw error;
    });
    mapFiles.set(path, loaded);
    return loaded;
  }

  function loadOfflineAreaStore() {
    return window.FishingOfflineAreas ? Promise.resolve() : loadMapFile('/assets/offline-areas.js');
  }

  async function mountMap(host, attach, unavailable) {
    if (!host?.isConnected) return;
    host.innerHTML = '<p class="hint" role="status">Открываем карту…</p>';
    try {
      await Promise.all([
        ...['/assets/vendor/leaflet/leaflet.css', '/assets/places.css'].map(path =>
          $(`link[href="${path}"]`) ? mapFiles.get(path) : loadMapFile(path, 'link')),
        window.L || loadMapFile('/assets/vendor/leaflet/leaflet.js'),
        loadOfflineAreaStore(),
        window.FishingOfflineMap || loadMapFile('/assets/offline-map-controls.js'),
        window.FishingPlaces || loadMapFile('/assets/places.js'),
      ]);
      if (host.isConnected) attach(window.FishingPlaces);
    } catch {
      if (!host.isConnected) return;
      host.innerHTML = `<p class="hint" role="status">${unavailable}</p>
        <button type="button" class="btn-link">Открыть карту снова</button>`;
      host.querySelector('button').onclick = () => void mountMap(host, attach, unavailable);
    }
  }

  async function loadOfflineMapGuide(guide) {
    try {
      await loadOfflineAreaStore();
      if (!guide.isConnected) return;
      const maps = await FishingOfflineAreas.list();
      if (!guide.isConnected) return;
      guide.dataset.hasMaps = String(maps.length > 0);
    } catch { /* The download entry stays available if local storage cannot be read. */ }
    if (guide.isConnected) paintOfflineMapGuide(guide);
  }

  function diaryContent() {
    const records = active().sort((a,b) => b.data.date.localeCompare(a.data.date) ||
      (b.updatedAt||'').localeCompare(a.updatedAt||''));
    const items = filterRecords(records);
    const draft = state.draft;
    const addTrip = `<button type="button" class="btn-primary" data-action="new" aria-label="Добавить поездку">${icon('plus')}<span class="btn-text">Добавить поездку</span></button>`;
    return `<div class="page-enter diary-page ${records.length?'has-trips':''}">
      <div class="page-heading"><h1>Дневник рыбалок</h1>${records.length?addTrip:''}
        ${installButton('btn-secondary diary-install-button')}</div>
      ${syncBanner()}
      ${offlineMapGuide()}
      ${draft?`<div class="banner sage">
        <div><strong>Остался незавершённый черновик</strong><p>${esc(draft.data.place||'Новая поездка')}</p></div>
        <button type="button" class="btn-link" data-action="resume">Продолжить ${icon('arrow','sm')}</button>
      </div>`:''}
      ${diaryHero(records[0], addTrip)}
      ${records.length?`${miniStats(records)}
      <section aria-labelledby="trips-heading">
        <div class="diary-toolbar">
          <h2 class="section-label" id="trips-heading">Ваши поездки <small>${items.length}</small></h2>
          <div class="toolbar-actions">
            <div class="searchbox">${icon('search','sm')}<input id="diary-search" type="search" value="${esc(filters.q)}"
              placeholder="Место, рыба или заметка" aria-label="Поиск по дневнику" maxlength="150" autocomplete="off"></div>
            <button type="button" class="filter-btn ${filters.from||filters.to?'is-set':''}" data-action="period">${icon('calendar','sm')}Период</button>
          </div>
        </div>
        <div class="chips" role="group" aria-label="Результат поездки">
          ${[['all','Все поездки'],['yes','С уловом'],['no','Без улова']].map(([value,label])=>`<button type="button" class="chip ${filters.catch===value?'active':''}"
            id="diary-filter-${value}" data-catch-filter="${value}" aria-pressed="${filters.catch===value}">${label}</button>`).join('')}
        </div>
        ${filters.from||filters.to?`<div class="active-period">
          ${filters.from?dateText(filters.from,{day:'numeric',month:'short',year:'numeric'}):'Начало дневника'} — ${filters.to?dateText(filters.to,{day:'numeric',month:'short',year:'numeric'}):'сегодня'}
          <button type="button" aria-label="Убрать период" data-action="clear-period">${icon('close','sm')}</button>
        </div>`:''}
        ${items.length?`<div class="trip-grid" data-diary-results>${items.slice(0,state.limit).map(tripCard).join('')}</div>
          ${items.length>state.limit?'<button type="button" class="btn-secondary load-more" data-action="more">Показать ещё</button>':''}`
          :`<div class="empty-state" data-diary-results>${emptyArt()}<h2>Ничего не найдено</h2>
          <p>Попробуйте другое место, вид рыбы или период.</p>
          <button type="button" class="btn-secondary" data-action="reset-filters">Сбросить фильтры</button></div>`}
      </section>`:''}
    </div>`;
  }
  function detailContent(record) {
    if(!record) return missingContent();
    if(record.deleted) return record.conflict?conflictContent(record):missingContent();
    const d=record.data, total=totals([record]);
    return `<div class="page-enter"><button class="back" type="button" data-go="/diary">${icon('back','sm')}К дневнику</button>${record.conflict?`<div class="banner"><div><strong>Эту поездку изменили на другом устройстве</strong><p>Ваш вариант сохранён. Сравните записи и выберите нужную.</p></div><button class="btn-link" data-go="/conflict/${record.id}">Сравнить</button></div>`:syncBanner()}${record.syncError?`<div class="error-summary">${esc(record.syncError)}</div>`:''}<div class="detail-heading"><p class="eyebrow">${dateText(d.date)}</p><h1>${esc(d.place)}</h1><div class="detail-meta"><span>${icon('fish','sm')}${total.count?qtyText(total.count):'Без улова'}</span>${d.latitude!=null?`<span>${icon('pin','sm')}Место сохранено</span>`:''}<span>${icon(record.pending?'clock':'check','sm')}${record.pending?'Сохранено на устройстве':'Всё сохранено'}</span></div>${waterArt('detail-water')}</div><div class="detail-grid"><section class="panel"><h2>Улов</h2>${d.hadCatch?`${d.catches.map(r=>`<div class="catch-row"><div class="catch-species"><span class="fish-mark">${icon('fish','sm')}</span><div><strong>${esc(r.species)}</strong><small>${number(r.quantity)} ${plural(r.quantity,'штука','штуки','штук')}</small></div></div><span class="catch-mass ${r.massKg==null?'unknown':''}">${r.massKg!=null?number(r.massKg)+' кг':'Масса не указана'}</span></div>`).join('')}<div class="catch-total"><div><strong>${number(total.count)}</strong><span>${plural(total.count,'рыба','рыбы','рыб')} всего</span></div><div><strong>${number(total.mass)} <small>кг</small></strong><span>известная масса</span></div></div>${total.known<total.rows?`<p class="hint">Масса указана в ${total.known} из ${total.rows} ${plural(total.rows,'записи','записей','записей')} улова. Это не масса всего улова.</p>`:''}`:`${emptyArt()}<p class="muted small">В этот раз без улова. Поездка всё равно остаётся в дневнике.</p>`}</section><section class="panel"><h2>Детали поездки</h2><dl class="detail-info">${[['sun','Погода',d.weather],['gear','Снасти',d.gear],['note','Заметки',d.notes]].map(([i,l,v])=>`<div ${i==='note'?'class="full"':''}><dt>${icon(i,'sm')}${l}</dt><dd class="${v?'':'muted'}">${esc(v||(i==='sun'?'Не указана':i==='note'?'Нет заметок':'Не указаны'))}</dd></div>`).join('')}${d.latitude!=null?`<div class="full"><dt>${icon('pin','sm')}Координаты места</dt><dd>${Number(d.latitude).toLocaleString('ru-RU',{maximumFractionDigits:7})}°, ${Number(d.longitude).toLocaleString('ru-RU',{maximumFractionDigits:7})}°</dd></div>`:''}</dl></section></div>${FishingGallery.tripPanel(record)}<div class="detail-actions"><button type="button" class="btn-primary" data-edit="${record.id}">${icon('edit','sm')}Изменить поездку</button><button type="button" class="btn-secondary" data-repeat="${record.id}">${icon('repeat','sm')}Повторить поездку</button><button type="button" class="btn-secondary" data-go="/diary">К дневнику</button><button type="button" class="btn-danger" data-delete="${record.id}">${icon('trash','sm')}Удалить</button></div></div>`;
  }
  function field(name,label,value='',options={}) {
    const {type='text',placeholder='',max=500,optional=false,area=false,extra=''}=options;
    return `<div class="field"><label for="${name}">${label}${optional?'<span class="optional-label">необязательно</span>':''}</label>${area?`<textarea id="${name}" name="${name}" maxlength="${max}" placeholder="${esc(placeholder)}" ${extra}>${esc(value)}</textarea>`:`<input id="${name}" name="${name}" type="${type}" value="${esc(value)}" placeholder="${esc(placeholder)}" maxlength="${max}" ${extra}>`}<p class="field-error" data-error-for="${name}" hidden></p></div>`;
  }
  function catchFields(rows) {
    return rows.map((r,i)=>`<div class="catch-edit" data-catch-row="${i}"><div class="catch-top"><strong>Улов ${i+1}</strong><button class="icon-btn" type="button" data-remove-catch="${i}" aria-label="Убрать запись улова ${i+1}">${icon('close','sm')}</button></div><div class="catch-fields"><div class="species-field">${field(`catches.${i}.species`,'Вид рыбы',r.species,{max:100,placeholder:'Например, окунь',extra:'list="species-suggestions"'})}</div>${field(`catches.${i}.quantity`,'Количество',r.quantity||'',{type:'text',max:5,placeholder:'Штук',extra:'inputmode="numeric"'})}${field(`catches.${i}.massKg`,'Общая масса, кг',r.massKg??'',{max:9,placeholder:'Не измеряли',extra:'inputmode="decimal"'})}</div></div>`).join('');
  }
  const blankTrip = () => ({place:'',date:today(),hadCatch:null,catches:[{species:'',quantity:'',massKg:null}],weather:'',gear:'',notes:'',latitude:null,longitude:null,timezone:timezone()});
  function tripMapFields(data) {
    return `<div data-trip-map></div>
      <div class="geo-area">
        <div class="geo-actions">
          <button class="btn-link" id="remove-coordinates" type="button" data-action="remove-geo" ${data.latitude==null?'hidden':''}>Убрать точку</button>
        </div>
        <p class="geo-note" id="geo-status" role="status">${data.latitude!=null?'Точка выбрана':''}</p>
        <details class="geo-manual" ${data.latitude!=null&&data.longitude!=null?'open':''}><summary>Указать координаты вручную</summary>
          <div class="form-grid">
            ${field('latitude','Широта',data.latitude??'',{max:14,placeholder:'От −90 до 90',extra:'inputmode="decimal"'})}
            ${field('longitude','Долгота',data.longitude??'',{max:14,placeholder:'От −180 до 180',extra:'inputmode="decimal"'})}
          </div>
        </details>
      </div>`;
  }
  function editorContent(record, draft) {
    const editing=!!record, data=draft?.data||clone(record?.data||blankTrip());
    editorId=record?.id||draft?.id||crypto.randomUUID(); editorBase=draft?.base||(record?clone(record):undefined);
    formDirty=!!draft;
    if(!data.catches.length) data.catches=[{species:'',quantity:'',massKg:null}];
    const optionalOpen=!!(data.weather||data.gear||data.notes);
    return `<div class="form-layout page-enter"><button class="back" type="button" data-go="${editing?'/trip/'+record.id:'/diary'}">${icon('back','sm')}${editing?'К поездке':'К дневнику'}</button><div class="form-intro"><div class="heading-kicker"><p class="eyebrow">${editing?'Ваша запись':'Новая история'}</p></div><h1>${editing?'Изменить поездку':'Как прошла рыбалка?'}</h1><p>Место, дата и результат — всё, что нужно. Остальное можно добавить позже.</p></div><form id="trip-form" novalidate><div class="error-summary" id="form-errors" role="alert" tabindex="-1"></div><section class="panel form-section"><div class="form-section-title"><span class="form-section-icon">${icon("pin","sm")}</span><h2>О поездке</h2></div><div class="form-grid">${field('place','Место рыбалки',data.place,{max:tripLimits.place,placeholder:'Водоём или любимое место',extra:'autocomplete="off" required'})}${field('date','Дата поездки',data.date,{type:'date',extra:`min="1900-01-01" max="${today()}" required`})}</div>${tripMapFields(data)}<fieldset class="result-choice"><legend>Результат рыбалки</legend><div class="result-options"><label class="result-option"><input name="hadCatch" type="radio" value="yes" ${data.hadCatch===true?'checked':''}><span>${icon('fish')}<span>Есть улов<small>Запишем, что поймали</small></span></span></label><label class="result-option"><input name="hadCatch" type="radio" value="no" ${data.hadCatch===false?'checked':''}><span>${icon('sun')}<span>Без улова<small>Просто хороший день</small></span></span></label></div><p class="field-error" data-error-for="hadCatch" hidden></p></fieldset></section><section class="panel form-section" id="catch-section" ${data.hadCatch!==true?'hidden':''}><div class="form-section-title"><span class="form-section-icon">${icon("fish","sm")}</span><h2>Что удалось поймать</h2></div><p class="hint" style="margin:-10px 0 20px">Укажите количество рыб каждого вида. Масса — за всех рыб в одной записи, её можно пропустить.</p><p class="field-error" data-error-for="catches" hidden></p><div id="catch-rows">${catchFields(data.catches)}</div><button type="button" class="add-catch" data-action="add-catch">${icon('plus','sm')}Добавить улов</button></section><details class="panel optional-section form-section" ${optionalOpen?'open':''}><summary><span>Погода, снасти и заметки<small>Добавьте детали, если хочется их запомнить</small></span>${icon('down')}</summary><div class="optional-body"><div class="stack">${field('weather','Погода',data.weather,{area:true,max:500,placeholder:'Например, пасмурно, +12 °C, слабый ветер'})}${field('gear','Снасти',data.gear,{area:true,max:tripLimits.gear,placeholder:'Чем ловили и какая приманка сработала'})}${field('notes','Заметки',data.notes,{area:true,max:5000,placeholder:'Что стоит вспомнить перед следующей поездкой'})}</div></div></details><div class="form-savebar"><span class="draft-note">${icon('check','sm')}<span id="draft-state">Черновик остаётся на устройстве</span></span><div class="actions"><button class="btn-secondary" type="button" data-action="cancel-edit">Отмена</button><button class="btn-primary" type="submit">${icon('check','sm')}Сохранить поездку</button></div></div></form><datalist id="species-suggestions">${['Окунь','Щука','Карась','Карп','Лещ','Плотва','Судак','Форель','Хариус','Горбуша'].map(v=>`<option value="${v}"></option>`).join('')}</datalist></div>`;
  }
  function readTrip() {
    const form=$('#trip-form'); if(!form) return null;
    const f=name=>form.elements.namedItem(name)?.value?.trim()||'';
    const result=form.querySelector('input[name="hadCatch"]:checked')?.value;
    return {place:f('place'),date:f('date'),hadCatch:result==='yes'?true:result==='no'?false:null,catches:result==='yes'?$$('[data-catch-row]').map((_,i)=>({species:f(`catches.${i}.species`),quantity:f(`catches.${i}.quantity`),massKg:f(`catches.${i}.massKg`)||null})):[],weather:f('weather')||null,gear:f('gear')||null,notes:f('notes')||null,latitude:f('latitude')||null,longitude:f('longitude')||null,timezone:timezone()};
  }
  function validateTrip(data) {
    const errors={};
    if(!data.place) errors.place='Укажите место рыбалки.';
    else if(data.place.length>tripLimits.place) errors.place=`Не больше ${tripLimits.place} символов.`;
    if(!/^\d{4}-\d{2}-\d{2}$/.test(data.date)||data.date>today()||data.date<'1900-01-01') errors.date='Укажите дату с 1900 года, не позднее сегодняшней.';
    if(typeof data.hadCatch!=='boolean') errors.hadCatch='Выберите результат рыбалки.';
    if(data.hadCatch&&!data.catches.length) errors.catches='Добавьте хотя бы одну запись улова.';
    if(data.catches.length>100) errors.catches='Не больше 100 записей улова.';
    data.catches.forEach((r,i)=>{
      if(!r.species||r.species.length>100) errors[`catches.${i}.species`]='Укажите вид рыбы, не больше 100 символов.';
      if(!/^\d+$/.test(String(r.quantity))||Number(r.quantity)<1||Number(r.quantity)>tripLimits.quantity) errors[`catches.${i}.quantity`]='Укажите целое количество от 1 до 9 999.';
      else r.quantity=Number(r.quantity);
      if(r.massKg!==null) {
        if(!/^\d{1,5}([.,]\d{1,3})?$/.test(r.massKg)||Number(r.massKg.replace(',','.'))<=0||Number(r.massKg.replace(',','.'))>tripLimits.massKg) errors[`catches.${i}.massKg`]='Укажите массу от 0,001 до 9 999,999 кг, до трёх знаков после запятой.';
        else r.massKg=Number(r.massKg.replace(',','.')).toFixed(3);
      }
    });
    for(const [name,max] of [['weather',500],['gear',tripLimits.gear],['notes',5000]]) if((data[name]||'').length>max) errors[name]=`Не больше ${max} символов.`;
    for(const [name,max] of [['latitude',90],['longitude',180]]) {
      if(data[name]!==null) {
        const n=Number(String(data[name]).replace(',','.'));
        if(!Number.isFinite(n)||Math.abs(n)>max) errors[name]=`Число от −${max} до ${max}.`;
        else data[name]=n.toFixed(7);
      }
    }
    if((data.latitude===null)!==(data.longitude===null)) errors.latitude='Укажите обе координаты или уберите их.';
    return errors;
  }
  function clearErrors(form) {
    form.querySelectorAll('[data-error-for]').forEach(e=>{e.textContent='';e.hidden=true;});
    form.querySelectorAll('[aria-invalid]').forEach(e=>{e.removeAttribute('aria-invalid');e.removeAttribute('aria-describedby');});
    form.querySelector('.error-summary').textContent='';
  }
  function showErrors(form, message, fields={}) {
    clearErrors(form);
    const summary=form.querySelector('.error-summary'); summary.textContent=message;
    for(const [name,text] of Object.entries(fields)) {
      const error=[...form.querySelectorAll('[data-error-for]')].find(e=>e.dataset.errorFor===name);
      if(error){error.textContent=text;error.hidden=false;error.id='error-'+name.replaceAll('.','-');}
      const input=form.elements.namedItem(name);
      if(input instanceof Element){input.setAttribute('aria-invalid','true');if(error)input.setAttribute('aria-describedby',error.id);input.closest('details')?.setAttribute('open','');}
      if(name.startsWith('catches')) $('#catch-section')?.removeAttribute('hidden');
    }
    const first=form.querySelector('[aria-invalid=true]');
    (first||summary).focus(); (first||summary).scrollIntoView({block:'center',behavior:'smooth'});
  }
  function saveDraft() {
    const data=readTrip(); if(!data||!state.user) return;
    formDirty=true;
    const draft={id:editorId,editingId:state.route.startsWith('/edit/')?editorId:null,base:editorBase,data,updatedAt:new Date().toISOString()};
    state.draft=draft;
    draftPromise=draftPromise.catch(()=>{}).then(()=>store.setMeta(`draft:${state.user.id}`,draft)).catch(()=>{
      if(!draftFailure){notify('Черновик не сохранился. Проверьте свободное место и сохраните поездку перед закрытием.',true);draftFailure=true;}
      const label=$('#draft-state');if(label)label.textContent='Не удалось сохранить черновик';
    });
  }
  async function submitTrip(form) {
    const data=readTrip(), errors=validateTrip(data);
    if(Object.keys(errors).length){showErrors(form,'Проверьте выделенные поля.',errors);return;}
    const button=form.querySelector('[type=submit]'); button.disabled=true;
    try {
      await draftPromise;
      await store.save(state.user.id,editorId,data,false,editorBase);
      state.draft=null;formDirty=false;draftFailure=false;
      notify('Поездка сохранена');
      await refreshData(false); await go('/trip/'+editorId); scheduleSync();
    } catch(error) {showErrors(form,error.name==='QuotaExceededError'?'Недостаточно места на устройстве. Освободите место и повторите сохранение.':error.message||'Не удалось сохранить поездку. Не закрывайте форму.');}
    finally {button.disabled=false;}
  }
  async function startEditor({id=null, repeatFrom=null}={}) {
    const userId=state.user?.id;
    if(!userId)return;
    const record=id?find(id):null;
    if(record?.conflict){go('/conflict/'+id);return;}
    const draftKey=`draft:${userId}`;
    const draft=await store.getMeta(draftKey);
    if(draft && (repeatFrom || (draft.editingId||null)!==id)) {
      const choice=await dialog(
        'Продолжить черновик?',
        `У вас осталась незавершённая запись «${draft.data.place||'Новая поездка'}».`,
        [{label:'Продолжить её',value:'resume',class:'btn-primary'},{label:repeatFrom?'Заменить черновик':'Начать другую',value:'new'}]
      );
      if(choice===null||state.user?.id!==userId)return;
      if(choice==='resume'){await go(draft.editingId?'/edit/'+draft.editingId:'/new');return;}
      if(!repeatFrom){await store.setMeta(draftKey,null);state.draft=null;}
    }
    if(repeatFrom){
      const previous=await store.get(userId,repeatFrom);
      if(state.user?.id!==userId)return;
      if(!previous||previous.deleted){notify('Поездка не найдена.',true);return;}
      const {place,latitude,longitude,gear}=previous.data;
      const repeatedDraft={
        id:crypto.randomUUID(),
        editingId:null,
        data:{...blankTrip(),place,latitude:latitude??null,longitude:longitude??null,gear:gear??''},
        updatedAt:new Date().toISOString()
      };
      await store.setMeta(draftKey,repeatedDraft);
      state.draft=repeatedDraft;
    }
    await go(id?'/edit/'+id:'/new');
  }
  async function removeTrip(id) {
    const record=find(id); if(!record)return;
    if(record.conflict){go('/conflict/'+id);return;}
    const yes=await dialog('Удалить поездку?',`«${record.data.place}» исчезнет из дневника на всех ваших устройствах после соединения с сервером.`,[{label:'Оставить',value:false},{label:'Удалить',value:true,class:'btn-danger'}],true);
    if(!yes)return;
    try {await store.save(state.user.id,id,null,true,record);await refreshData(false);notify('Поездка удалена');await go('/diary');scheduleSync();}
    catch(error){notify(error.message||'Не удалось удалить поездку. Попробуйте ещё раз.',true);}
  }
  function statsContent() {
    const records=active().filter(t=>statsYear==='all'||t.data.date.startsWith(statsYear)), t=totals(records);
    const years=[...new Set(active().map(r=>r.data.date.slice(0,4)))].sort().reverse();
    if(!years.includes(String(new Date().getFullYear())))years.unshift(String(new Date().getFullYear()));
    const species=new Map(); records.flatMap(r=>r.data.catches||[]).forEach(r=>{const k=r.species.toLocaleLowerCase('ru-RU');const v=species.get(k)||{label:r.species,count:0};v.count+=r.quantity;species.set(k,v);});
    const ranks=[...species.values()].sort((a,b)=>b.count-a.count).slice(0,6), maxRank=ranks[0]?.count||1;
    const latest=statsYear==='all'?new Date(today()+'T12:00:00'):new Date(Number(statsYear),11,15);
    const monthCount=statsYear==='all'?6:12;
    const months=Array.from({length:monthCount},(_,i)=>{const d=new Date(latest.getFullYear(),latest.getMonth()-monthCount+1+i,15), key=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;return {label:d.toLocaleDateString('ru-RU',{month:'short'}).replace('.',''),count:records.filter(r=>r.data.date.startsWith(key)).length};});
    const maxMonth=Math.max(1,...months.map(m=>m.count));
    return `<div class="page-enter stats-page"><div class="page-heading"><div><div class="heading-kicker"><p class="eyebrow">Что осталось в дневнике</p></div><h1>Статистика</h1><p>Итоги сохранённых поездок.</p></div><div><label class="visually-hidden" for="stats-year">Год статистики</label><select id="stats-year" style="font-size:12px;min-height:43px"><option value="all">За всё время</option>${years.map(y=>`<option value="${y}" ${statsYear===y?'selected':''}>${y} год</option>`).join('')}</select></div></div>${syncBanner()}<div class="stat-cards">${[['diary',t.trips,'Поездок'],['fish',t.count,'Поймано рыб'],['scale',number(t.mass)+' кг','Известная масса'],['sun',t.empty,'Поездок без улова']].map(([i,n,l])=>`<div class="stat-card">${icon(i)}<strong>${esc(n)}</strong><small>${l}</small></div>`).join('')}</div><div class="stats-grid"><section class="panel"><div class="chart-heading"><h2>Поездки по месяцам</h2><span class="small">${statsYear==='all'?'Последние 6 месяцев':statsYear+' год'}</span></div><div class="bar-chart ${monthCount===12?'year-chart':''}" role="img" aria-label="${months.map(m=>m.label+': '+m.count).join(', ')}">${months.map((m,i)=>`<div class="month-bar${m.count?" has-value":""}"><span class="bar-value">${m.count}</span><div class="bar" style="height:${Math.max(2,m.count/maxMonth*150)}px;--delay:${i*.06}s"></div></div>`).join('')}</div><div class="chart-labels ${monthCount===12?'year-chart':''}" aria-hidden="true">${months.map(m=>`<span>${m.label}</span>`).join('')}</div></section><section class="panel"><div class="chart-heading"><h2>Чаще в улове</h2><span class="small">По количеству рыб</span></div>${ranks.length?ranks.map(r=>`<div class="species-rank"><div class="rank-head"><span>${esc(r.label)}</span><span>${qtyText(r.count)}</span></div><div class="rank-track"><span style="width:${r.count/maxRank*100}%"></span></div></div>`).join(''):`<p class="muted small">Здесь появятся виды рыб после первой поездки с уловом.</p>`}</section></div><p class="hint" style="margin-top:20px">${t.rows?`Масса указана в ${t.known} из ${t.rows} записей улова. Неизвестная масса не считается нулевой.`:'В дневнике пока нет записей улова с указанной массой.'}${pending()?' Несохранённые на сервере поездки также входят в эти итоги.':''}</p></div>`;
  }
  function accountManagement() {
    if (!state.user.isAdmin) return '';
    return `<section class="panel account-management" aria-labelledby="account-management-title">
      <div><h2 id="account-management-title">Управление сайтом</h2>
      <p>Пользователи, каналы, публикации и нагрузка на сервер.</p></div>
      <div class="account-management-actions">
        <button class="btn-primary" type="button" data-go="/admin-account">Открыть управление</button>
        <a class="btn-secondary" href="/account/monitor/">Мониторинг</a>
      </div>
    </section>`;
  }
  function accountContent() {
    const profile=state.user, p=pending(), name=profileName(profile);
    return `<div class="account-layout page-enter"><div class="page-heading"><div><div class="heading-kicker"><p class="eyebrow">Всё под рукой</p></div><h1>Ваш аккаунт</h1><p>Дневник, который принадлежит только вам.</p></div></div>${syncBanner()}<div class="panel account-card">${profileAvatar(profile)}<div><h2 data-profile-name>${esc(name)}</h2><p id="profile-email" ${profile.nickname?'':'hidden'}>${esc(profile.email)}</p><p>В дневнике с ${new Date(profile.joined).toLocaleDateString('ru-RU',{day:'numeric',month:'long',year:'numeric'})}</p></div></div>${accountManagement()}<div class="account-list"><div class="account-line"><div class="account-line-copy">${icon('user')}<div><strong>Ник</strong><small>Так вас видят в каналах.</small></div></div><button class="btn-link" type="button" data-go="/nickname">Изменить ник</button></div><div class="account-line"><div class="account-line-copy">${icon('gallery')}<div><strong>Аватарка</strong><small>Фото рядом с вашим ником.</small></div></div><button class="btn-link" type="button" data-go="/avatar" data-avatar-action>${profile.avatarUrl?'Изменить аватарку':'Добавить аватарку'}</button></div><div class="account-line"><div class="account-line-copy">${icon('cloud')}<div><strong>${p?'Есть изменения на устройстве':'Все поездки сохранены'}</strong><small>${state.sync==='offline'?'Соединение восстановится — изменения отправятся сами.':p?'Изменения отправятся автоматически, когда будет связь.':'Изменения между устройствами передаются автоматически.'}</small></div></div></div><div class="account-line"><div class="account-line-copy">${icon('phone')}<div><strong>Дневник без интернета</strong><small id="offline-readiness" role="status">${offlineReadiness()}</small></div></div><div class="actions">
      <button type="button" class="btn-link" data-action="offline-diagnostics" aria-haspopup="dialog">Проверить офлайн-запуск</button>
      ${installButton('btn-link account-install-button')}</div></div><div class="account-line"><div class="account-line-copy">${icon('lock')}<div><strong>Пароль</strong><small>Вы можете изменить его в любой момент.</small></div></div><button class="btn-link" type="button" data-go="/password">Изменить</button></div><div class="account-line"><div class="account-line-copy">${icon('download')}<div><strong>Копия дневника</strong><small>Скачайте свои поездки отдельным файлом.</small></div></div><button class="btn-link" type="button" data-action="export">Скачать</button></div></div><div class="account-footer"><span>Ваши записи доступны только в вашем аккаунте.</span><button type="button" class="btn-danger" data-action="logout">${icon('exit','sm')}Выйти из аккаунта</button></div></div>`;
  }
  function compareInfo(snapshot, local=false) {
    if(snapshot.deleted)return `<p class="muted small">Поездка удалена${local?' на этом устройстве':' на другом устройстве'}.</p>`;
    const d=snapshot.data;
    return `<dl class="compare-info"><dt>Место и дата</dt><dd>${esc(d.place)}<br>${dateText(d.date)}</dd><dt>Результат</dt><dd>${d.hadCatch?(d.catches||[]).map(c=>`${esc(c.species)} — ${c.quantity} шт.${c.massKg!=null?', '+number(c.massKg)+' кг':''}`).join('<br>'):'Без улова'}</dd>${[['Погода',d.weather],['Снасти',d.gear],['Заметки',d.notes],['Координаты',d.latitude!=null?`${d.latitude}, ${d.longitude}`:null]].map(([label,value])=>`<dt>${label}</dt><dd>${esc(value||'Не указаны')}</dd>`).join('')}</dl>`;
  }
  function conflictContent(record) {
    if(!record?.conflict)return missingContent();
    const remote=record.conflict.server;
    return `<div class="page-enter"><button class="back" data-go="/diary">${icon('back','sm')}К дневнику</button><div class="form-intro"><div class="heading-kicker"><p class="eyebrow">Сохраним нужное</p></div><h1>Какой вариант оставить?</h1><p>Эту поездку изменили на двух устройствах. Сравните записи — ни один вариант не потеряется, пока вы не выберете.</p></div><div class="conflict-compare"><section class="panel"><span class="compare-tag">Ваши изменения</span><h2>На этом устройстве</h2>${compareInfo(record,true)}<button class="btn-primary" data-resolve="local" data-id="${record.id}">Оставить этот вариант</button></section><section class="panel"><span class="compare-tag">Сохранено в аккаунте</span><h2>На другом устройстве</h2>${compareInfo(remote)}<button class="btn-secondary" data-resolve="remote" data-id="${record.id}">Оставить этот вариант</button></section></div>${!record.deleted&&!remote.deleted?`<button class="btn-secondary" data-resolve="both" data-id="${record.id}">${icon('plus','sm')}Сохранить оба как две поездки</button>`:''}</div>`;
  }
  function missingContent(){return `<div class="empty-state">${emptyArt()}<h1>Поездка не найдена</h1><p>Возможно, её удалили на другом устройстве.</p><button class="btn-primary" data-go="/diary">К дневнику</button></div>`;}
  function passwordField(name,label,autocomplete='new-password') {
    return `<div class="field"><label for="${name}">${label}</label><div class="password-wrap"><input id="${name}" name="${name}" type="password" autocomplete="${autocomplete}" maxlength="256" required><button type="button" class="icon-btn" data-toggle-password="${name}" aria-label="Показать пароль" aria-pressed="false">${icon('eye','sm')}</button></div><p class="field-error" data-error-for="${name}" hidden></p></div>`;
  }
  function authCodeContent(challenge) {
    return `<button class="back auth-back" type="button" data-action="auth-code-back">${icon('back','sm')}Изменить данные</button>
      <span class="auth-code-symbol">${icon("mail")}</span>
      <h1>Проверьте почту</h1>
      <p class="auth-intro">Код отправлен на <strong class="auth-code-email">${esc(challenge.email)}</strong>. Введите его, чтобы ${challenge.mode === 'register' ? 'создать аккаунт' : 'войти в дневник'}.</p>
      <form id="auth-code-form" novalidate>
        <div class="error-summary" role="alert" tabindex="-1"></div>
        ${field('code', 'Код из письма', '', {
          max: 6,
          extra: 'inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" required',
        })}
        <p class="auth-code-hint" role="status" data-code-status></p>
        <button class="btn-primary auth-submit" type="submit">Подтвердить код${icon('arrow','sm')}</button>
        <div class="auth-code-resend">
          <button class="btn-link" type="button" data-action="auth-code-resend">Отправить код ещё раз</button>
          <span class="auth-code-hint" data-code-countdown></span>
        </div>
      </form>`;
  }
  function authContent(route) {
    const register=route==='/register', forgot=route==='/forgot', reset=route.startsWith('/reset/');
    const mode=register?'register':forgot?'forgot':reset?'reset':'login';
    const title=register?'Начнём ваш дневник':forgot?'Вернёмся к дневнику':reset?'Новый пароль':'С возвращением';
    const intro=register?'Создайте аккаунт — поездки и любимые места будут доступны на ваших устройствах.':forgot?'Укажите почту аккаунта. Отправим ссылку для смены пароля.':reset?'Придумайте надёжный пароль длиной от 12 символов.':'Войдите, чтобы продолжить свою историю.';
    const credentials = ` ${forgot||reset?'<button class="back auth-back" type="button" data-go="/login">'+icon('back','sm')+'К входу</button>':''}
      <h1>${title}</h1><p class="auth-intro">${intro}</p>
      <form id="auth-form" data-mode="${mode}" novalidate>
        <div class="error-summary" role="alert" tabindex="-1"></div>
        ${!reset?field('email','Электронная почта',authEmailInput||state.user?.email||'',{type:'email',max:254,placeholder:'name@example.ru',extra:'autocomplete="email" required'}):''}
        ${!forgot?passwordField('password','Пароль',register||reset?'new-password':'current-password'):''}
        ${register||reset?passwordField('passwordAgain','Повторите пароль'):''}
        ${register?'<p class="hint" style="margin-top:-9px">От 12 символов. Используйте буквы и цифры.</p>':''}
        ${mode==='login'?`<div class="row between" id="password-reset-link" ${state.passwordReset?'':'hidden'}><span></span><button class="btn-link small" type="button" data-go="/forgot">Забыли пароль?</button></div>`:''}
        <button class="btn-primary auth-submit" type="submit">${register?'Создать аккаунт':forgot?'Получить ссылку':reset?'Сохранить пароль':'Войти в дневник'}${icon('arrow','sm')}</button>
      </form>
      ${!forgot&&!reset?`<p class="auth-switch">${register?'Уже есть аккаунт?':'Ещё нет аккаунта?'}<button class="btn-link" type="button" data-go="${register?'/login':'/register'}">${register?'Войти':'Создать'}</button></p>`:''}
      <p class="auth-foot" id="auth-offline-hint" ${navigator.onLine || state.user ? 'hidden' : ''}>Подключитесь к интернету для первого входа на этом устройстве. После входа дневник будет доступен без связи.</p>`;
    return `<div class="auth-page">
      <section class="auth-story">
        <div class="brand"><img src="/assets/icon.svg" alt="" width="42" height="42"><div><strong>Моя рыбалка</strong><span>Личный дневник</span></div></div>
        <div class="auth-story-body"><p class="eyebrow">Ближе к воде. Ближе к себе.</p><h1>Хорошие места.<br>Ваши истории.</h1><p>Запоминайте, где клевало,<br>что сработало и почему<br>хочется вернуться.</p></div>
        ${lakeArt()}<div class="auth-story-foot">Всё важное с рыбалки — в одном месте.</div>
      </section>
      <main class="auth-form-wrap" id="main"><div class="auth-form-box page-enter">
        <div class="auth-mobile-brand"><img src="/assets/icon.svg" alt="" width="38" height="38">Моя рыбалка</div>
        ${mode === 'login' && !authCode ? installButton('btn-secondary auth-install-button') : ''}
        ${authCode?.mode === mode ? authCodeContent(authCode) : credentials}
      </div></main>
    </div>`;
  }
  function nicknameContent() {
    return `<div class="form-layout page-enter" style="max-width:520px">
      <button type="button" class="back" data-go="/account">${icon('back','sm')}К аккаунту</button>
      <div class="form-intro"><h1>Изменить ник</h1><p>Этот ник отображается в каналах.</p></div>
      <div class="panel"><form id="nickname-form" novalidate>
        <div class="error-summary" role="alert" tabindex="-1"></div>
        ${field('nickname', 'Ник', state.user.nickname || '', {
          max: 96, placeholder: 'Например, Рыбак с Олы',
          extra: 'autocomplete="nickname" aria-describedby="nickname-hint"',
        })}
        <p class="hint" id="nickname-hint">До 48 символов. Если поле пустое, в чате будет имя до знака @ из вашей почты.</p>
        <button type="submit" class="btn-primary wide" style="margin-top:22px">Сохранить ник</button>
      </form></div>
    </div>`;
  }
  async function nicknameSubmit(form) {
    clearErrors(form);
    const nickname = form.elements.nickname.value.trim().normalize('NFC');
    if ([...nickname].length > 48) {
      showErrors(form, 'Ник слишком длинный.', {nickname: 'Не больше 48 символов.'});
      return;
    }
    const userId = state.user.id;
    const button = form.querySelector('[type=submit]');
    button.disabled = true;
    try {
      const session = await api('/api/session');
      if (session.user?.id !== userId) {
        showErrors(form, 'Войдите в нужный аккаунт и попробуйте снова.');
        return;
      }
      const result = await api('/api/profile/nickname', {userId, nickname}, session.csrf);
      await store.updateUser({id: userId, nickname: result.user.nickname});
      const account = await store.getMeta('activeUser');
      if (account?.id !== userId || state.user?.id !== userId) return;
      state.user = account;
      updateChrome();
      if (form.isConnected) await go('/account');
      notify(nickname ? 'Ник сохранён' : 'Ник убран');
    } catch (error) {
      if (form.isConnected) showErrors(form, error.status ? error.message : 'Нужна связь с сервером. Попробуйте позже.', error.fields || {});
    } finally {
      button.disabled = false;
    }
  }
  function avatarContent() {
    return `<div class="form-layout page-enter" style="max-width:520px">
      <button type="button" class="back" data-go="/account">${icon('back','sm')}К аккаунту</button>
      <div class="form-intro"><h1>Аватарка</h1><p>Это фото появится рядом с вашим ником в каналах.</p></div>
      <div class="panel"><form id="avatar-form" novalidate>
        <div class="error-summary" role="alert" tabindex="-1"></div>
        <div class="avatar-preview">${profileAvatar(state.user)}</div>
        <div class="field"><label for="avatar-image">Выберите фото</label>
          <input type="file" id="avatar-image" name="image" accept="image/jpeg,image/png,image/webp,image/gif,image/avif,image/heic,image/heif">
          <p class="field-error" data-error-for="image" hidden></p>
        </div>
        <p class="hint">До 25 МБ. В аватарке будет виден центр снимка.</p>
        <div class="actions">
          <button type="submit" class="btn-primary" value="save">Сохранить аватарку</button>
          <button type="submit" class="btn-secondary" value="remove" data-remove-avatar ${state.user.avatarUrl?'':'hidden'}>Убрать аватарку</button>
        </div>
      </form></div>
    </div>`;
  }
  async function avatarSubmit(form, removing) {
    clearErrors(form);
    const file = form.elements.image.files[0];
    if (!removing && !file) {
      showErrors(form, 'Выберите фото.', {image: 'Добавьте файл изображения.'});
      return;
    }
    const userId = state.user.id;
    const buttons = [...form.querySelectorAll('[type=submit]')];
    buttons.forEach(button => {button.disabled = true;});
    try {
      let payload = {userId};
      if (!removing) {
        try {
          const image = await FishingImages.prepare(file, {square: true, sizes: [[256, .88], [256, .74]], maxBytes: 192 * 1024});
          payload = new FormData();
          payload.append('userId', userId);
          payload.append('image', image, 'avatar.jpg');
        } catch (error) {
          showErrors(form, error.message, {image: 'Выберите другой файл.'});
          return;
        }
      }
      const session = await api('/api/session');
      if (session.user?.id !== userId) {
        showErrors(form, 'Войдите в нужный аккаунт и попробуйте снова.');
        return;
      }
      const endpoint = removing ? '/api/profile/avatar/remove' : '/api/profile/avatar';
      const result = await api(endpoint, payload, session.csrf);
      await store.updateUser({id: userId, avatarUrl: result.user.avatarUrl});
      const account = await store.getMeta('activeUser');
      if (account?.id !== userId || state.user?.id !== userId) return;
      state.user = account;
      updateChrome();
      if (form.isConnected) await go('/account');
      notify(removing ? 'Аватарка убрана' : 'Аватарка сохранена');
    } catch (error) {
      if (form.isConnected) showErrors(form, error.status ? error.message : 'Нужна связь с сервером. Попробуйте позже.', error.fields || {});
    } finally {
      buttons.forEach(button => {button.disabled = false;});
    }
  }
  function changePasswordContent() {
    return `<div class="form-layout page-enter" style="max-width:520px"><button class="back" data-go="/account">${icon('back','sm')}К аккаунту</button><div class="form-intro"><h1>Изменить пароль</h1><p>После сохранения потребуется войти заново на всех устройствах.</p></div><div class="panel"><form id="password-form" novalidate><div class="error-summary" role="alert" tabindex="-1"></div>${passwordField('currentPassword','Текущий пароль','current-password')}${passwordField('password','Новый пароль')}${passwordField('passwordAgain','Повторите новый пароль')}<p class="hint">Не меньше 12 символов.</p><button type="submit" class="btn-primary wide" style="margin-top:22px">Сохранить пароль</button></form></div></div>`;
  }
  async function completeAuthentication(response, mode) {
    await store.activate(response.user, response.generation);
    state.user = response.user;
    authCode = null;
    authEmailInput = '';
    formDirty = false;
    await refreshData(false);
    const destination = pendingChannel || '/diary';
    pendingChannel = '';
    await go(destination);
    notify(mode === 'register' ? 'Добро пожаловать в ваш дневник' : 'Вы вошли в дневник');
    scheduleSync();
  }
  function authFormCurrent(form, route, sequence) {
    return form.isConnected && state.route === route && location.hash === '#' + route && viewSequence === sequence;
  }
  function showAuthCode(response, mode, email) {
    const now = Date.now();
    authCode = {
      challengeId: response.challengeId,
      mode, email,
      expiresAt: now + response.codeExpiresIn * 1000,
      resendAt: now + response.resendIn * 1000,
      busy: false,
      exhausted: false,
      invalid: false,
    };
    renderCurrent();
    $('#code')?.focus();
  }
  function updateAuthCodeControls(form, challenge) {
    const now = Date.now();
    const expired = now >= challenge.expiresAt;
    const secondsUntilResend = Math.max(0, Math.ceil((challenge.resendAt - now) / 1000));
    form.elements.code.readOnly = challenge.busy;
    form.querySelector('[type=submit]').disabled = challenge.busy || expired || challenge.exhausted || challenge.invalid;
    const resendButton = form.querySelector('[data-action="auth-code-resend"]');
    resendButton.disabled = challenge.busy || secondsUntilResend > 0 || challenge.invalid;
    resendButton.textContent = challenge.sending ? 'Отправляем новый код…' : 'Отправить код ещё раз';
    $('.auth-back[data-action="auth-code-back"]').disabled = challenge.busy;
    const countdown = form.querySelector('[data-code-countdown]');
    countdown.textContent = secondsUntilResend && !challenge.invalid ? `Через ${secondsUntilResend} с.` : '';
    const status = form.querySelector('[data-code-status]');
    const message = expired && !challenge.invalid && !challenge.exhausted ? 'Срок действия кода истёк. Запросите новый код.' : '';
    if (status.textContent !== message) status.textContent = message;
  }
  function backFromAuthCode() {
    if (!authCode || authCode.busy) return;
    authEmailInput = authCode.email;
    authCode = null;
    renderCurrent();
    $('#email')?.focus();
  }
  async function authCodeRequest(form, resend = false) {
    const challenge = authCode;
    if (!form || !challenge || challenge.busy || challenge.invalid) return;
    if (resend ? Date.now() < challenge.resendAt : Date.now() >= challenge.expiresAt || challenge.exhausted) return;

    clearErrors(form);
    const code = form.elements.code.value.trim();
    if (!resend && !/^[0-9]{6}$/.test(code)) {
      showErrors(form, 'Проверьте код.', {code: 'Введите шесть цифр из письма.'});
      return;
    }

    const route = state.route, sequence = viewSequence;
    const current = () => authCode === challenge && authFormCurrent(form, route, sequence);
    const payload = {challengeId: challenge.challengeId};
    if (!resend) payload.code = code;
    challenge.busy = true;
    challenge.sending = resend;
    updateAuthCodeControls(form, challenge);
    try {
      const session = await api('/api/session');
      if (!current()) return;
      const response = await api(
        resend ? '/api/auth/code/resend' : '/api/auth/code', payload, session.csrf,
        resend ? { timeoutMs: mailRequestTimeout } : undefined,
      );
      if (!current()) return;
      if (resend) {
        showAuthCode(response, challenge.mode, challenge.email);
        notify('Новый код отправлен.');
      } else {
        await completeAuthentication(response, challenge.mode);
      }
    } catch (error) {
      if (!current()) return;
      if (error.code === 'expired') challenge.expiresAt = 0;
      if (error.code === 'attempts') challenge.exhausted = true;
      if (error.code === 'challenge') challenge.invalid = true;
      showErrors(form, error.status || error.code === 'timeout' ? error.message : 'Нет соединения с сервером.', error.fields || {});
    } finally {
      challenge.busy = false;
      challenge.sending = false;
      if (current()) updateAuthCodeControls(form, challenge);
    }
  }
  async function authSubmit(form) {
    const mode=form.dataset.mode, payload=Object.fromEntries(new FormData(form));
    const button=form.querySelector('[type=submit]');
    if(button.disabled) return;
    const route=state.route, sequence=viewSequence;
    const current=()=>authFormCurrent(form,route,sequence);
    clearErrors(form);
    if(mode!=='reset'&&(!payload.email||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.email))) {showErrors(form,'Проверьте адрес почты.',{email:'Введите адрес вашей почты.'});return;}
    if(['register','reset'].includes(mode)&&payload.password.length<12){showErrors(form,'Пароль слишком короткий.',{password:'Не меньше 12 символов.'});return;}
    if(['register','reset'].includes(mode)&&payload.password!==payload.passwordAgain){showErrors(form,'Пароли не совпадают.',{passwordAgain:'Введите тот же пароль.'});return;}
    if(state.user&&pending()&&payload.email&&payload.email.trim().toLowerCase()!==state.user.email) {showErrors(form,`Сначала войдите в ${state.user.email}, чтобы отправить сохранённые поездки.`);return;}
    button.disabled=true;
    let previousButtonContent;
    try {
      const session=await api('/api/session');
      if(!current()) return;
      let url='/api/'+mode;
      if(mode==='forgot')url='/api/password/reset';
      if(mode==='reset'){const parts=route.split('/');payload.uid=parts[2];payload.token=parts[3];url='/api/password/confirm';}
      const sendsMail = mode === 'forgot' || (mode !== 'reset' && session.emailVerification);
      if (sendsMail) {
        previousButtonContent = button.innerHTML;
        button.textContent = mode === 'forgot' ? 'Отправляем письмо…' : 'Отправляем код…';
      }
      const response = await api(url, payload, session.csrf, sendsMail ? { timeoutMs: mailRequestTimeout } : undefined);
      if(!current()) return;
      if(mode==='forgot'){notify(response.message);previousButtonContent=null;button.textContent='Отправить ещё раз';return;}
      if(mode==='reset'){await store.deactivate();state.user=null;notify('Пароль сохранён. Войдите с новым паролем.');await go('/login');return;}
      if(response.challengeId){showAuthCode(response,mode,payload.email.trim().toLowerCase());return;}
      await completeAuthentication(response,mode);
    } catch(error) {
      if(current())showErrors(form,error.status||error.code==='timeout'?error.message:'Нет соединения с сервером. Для входа нужна связь.',error.fields||{});
    } finally {
      button.disabled = false;
      if (previousButtonContent != null) button.innerHTML = previousButtonContent;
    }
  }
  async function passwordSubmit(form) {
    if(pending()){showErrors(form,'Сначала дождитесь сохранения поездок и разрешите разные варианты записей.');return;}
    const data=Object.fromEntries(new FormData(form));
    if(data.password.length<12){showErrors(form,'Пароль слишком короткий.',{password:'Не меньше 12 символов.'});return;}
    if(data.password!==data.passwordAgain){showErrors(form,'Пароли не совпадают.',{passwordAgain:'Введите тот же пароль.'});return;}
    const button=form.querySelector('[type=submit]');button.disabled=true;
    try {const session=await api('/api/session');await api('/api/password/change',data,session.csrf);await store.deactivate();state.user=null;state.records=[];await go('/login');notify('Пароль сохранён. Войдите с новым паролем.');}
    catch(error){showErrors(form,error.status?error.message:'Нужна связь с сервером. Попробуйте позже.',error.fields||{});}
    finally{button.disabled=false;}
  }
  async function signOut() {
    if(state.draft){await dialog('Остался незавершённый черновик','Сохраните поездку или отмените её заполнение перед выходом из аккаунта.',[{label:'Вернуться в дневник',value:true,class:'btn-primary'}]);await go('/diary');return;}
    if(pending()){await dialog('Сначала сохраним поездки','На устройстве есть неотправленные изменения или разные варианты записи. Дождитесь соединения и завершите их сохранение перед выходом.',[{label:'Остаться в дневнике',value:true,class:'btn-primary'}]);return;}
    if (await FishingGallery.hasPending(state.user.id)) {
      await dialog('Сначала сохраним фотографии', 'Откройте галерею, чтобы проверить, какие фотографии ждут отправки.', [{label:'Остаться',value:true,class:'btn-primary'}]);
      return;
    }
    const yes=await dialog('Выйти из аккаунта?', 'Ваши поездки останутся в аккаунте. Для следующего входа потребуется соединение с сервером.',[{label:'Остаться',value:false},{label:'Выйти',value:true,class:'btn-primary'}]);
    if(!yes)return;
    try {const session=await api('/api/session');await api('/api/logout',{},session.csrf);await FishingGallery.clearLocal(state.user.id);await store.deactivate(true);state.user=null;state.records=[];formDirty=false;await go('/login');notify('Вы вышли из аккаунта');}
    catch(error){notify(error.status||error.message?.startsWith('Появились')?error.message:'Для безопасного выхода нужна связь с сервером. Попробуйте, когда она появится.',true);}
  }
  async function periodDialog() {
    const modal=$('#modal');
    modal.innerHTML=`<h2 id="modal-title">Выберите период</h2><p>Покажем поездки за нужные даты.</p><form id="period-form" novalidate><div class="error-summary" style="margin-top:15px" role="alert" tabindex="-1"></div><div class="form-grid">${field('period-from','С даты',filters.from,{type:'date',extra:'min="1900-01-01"'})}${field('period-to','По дату',filters.to,{type:'date',extra:'min="1900-01-01"'})}</div><div class="actions"><button type="button" class="btn-quiet" data-action="dialog-close">Отмена</button><button class="btn-primary" type="submit">Показать поездки</button></div></form>`;
    modal.showModal();$('#period-from').focus();
  }
  async function exportDiary() {
    const data={format:'moya-rybalka-backup',version:1,createdAt:new Date().toISOString(),email:state.user.email,trips:state.records.filter(t=>!t.deleted||t.conflict).map(t=>({id:t.id,...t.data,deleted:t.deleted,hasUnsentChanges:t.pending,otherVariant:t.conflict?.server||null}))};
    const blob=new Blob([JSON.stringify(data,null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=`Моя_рыбалка_${today()}.json`;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);notify('Копия дневника скачана');
  }
  async function refreshData(render=true) {
    if(!state.user)return;
    const records=await store.list(state.user.id), draft=await store.getMeta(`draft:${state.user.id}`);
    const changed=JSON.stringify(records)!==JSON.stringify(state.records);
    state.records=records;state.draft=draft;
    const route = state.route;
    const shouldRender = render && changed && !['/new', '/password', '/nickname', '/avatar', '/gallery', '/admin-account', offlineMapsRoute].includes(route)
      && !FishingClubs.handles(route) && !route.startsWith('/edit/') && !isAuthRoute(route);
    const photoDialog = $('.gallery-dialog[open]');
    if (shouldRender && !photoDialog) renderCurrent(true);
    else {
      updateChrome();
      if (shouldRender && photoDialog && !photoDialog.dataset.refreshTrip) {
        photoDialog.dataset.refreshTrip = 'true';
        photoDialog.addEventListener('close', () => {
          if (route === state.route) renderCurrent(true);
        }, {once:true});
      }
    }
  }
  function renderCurrent(preserve=false, revealSelector='', {startMapDownload=false}={}) {
    try { window.FishingPlaces?.detach?.(); } catch { /* A map must not block opening the diary. */ }
    $('#app').classList.toggle('is-refreshing', preserve);
    clearInterval(authCodeTimer);
    const authRoute = isAuthRoute(state.route);
    const route = state.user || authRoute ? state.route : '/login';
    const screen = authRoute && authCode ? route + ':code' : route;
    const entering = screen !== renderedScreen;
    renderedScreen = screen;
    if(!state.user||authRoute){
      $('#app').innerHTML=authContent(route);
      $('#main').setAttribute('tabindex','-1');
      if (entering) $('.auth-form-box').classList.add('motion-page');
      const codeForm = $('#auth-code-form');
      document.title=(codeForm?'Подтверждение почты':state.route==='/register'?'Регистрация':state.route==='/forgot'?'Восстановление доступа':state.route.startsWith('/reset/')?'Новый пароль':'Вход')+' — Моя рыбалка';
      if(codeForm){
        const challenge = authCode;
        updateAuthCodeControls(codeForm, challenge);
        authCodeTimer = setInterval(() => updateAuthCodeControls(codeForm, challenge), 1000);
      }
      FishingGallery.mount(null);
      FishingClubs.stop();
      FishingSiteAdmin.stop();
      return;
    }
    const focus=document.activeElement,focusId=focus?.id,start=focus?.selectionStart,end=focus?.selectionEnd,scroll=window.scrollY;
    let content,title='Дневник';
    if(state.route==='/stats'){content=statsContent();title='Статистика';}
    else if (state.route === '/gallery') {content=FishingGallery.pageContent();title='Галерея';}
    else if (state.route === offlineMapsRoute) {
      title = 'Офлайн-карты';
      content = `<div class="offline-maps-page">
        <div class="page-heading"><h1>Офлайн-карты</h1></div>
        <section class="panel offline-maps-panel" data-offline-maps-host aria-label="Просмотр и скачивание карт"></section>
      </div>`;
    }
    else if (FishingClubs.handles(state.route)) {content=FishingClubs.content();title='Каналы';}
    else if(state.route==='/account'){content=accountContent();title='Аккаунт';}
    else if (state.route === '/admin-account') {
      title = 'Управление сайтом';
      content = state.user.isAdmin ? FishingSiteAdmin.content() : `<div class="panel">
        <h1>Управление сайтом</h1><p>Этот раздел доступен из аккаунта администратора.</p>
        <button type="button" class="btn-secondary" data-go="/account">В аккаунт</button>
      </div>`;
    }
    else if (state.route === '/avatar') {content=avatarContent();title='Аватарка';}
    else if (state.route === '/nickname') {content=nicknameContent();title='Ник';}
    else if(state.route==='/password'){content=changePasswordContent();title='Новый пароль';}
    else if(state.route.startsWith('/trip/')){content=detailContent(find(state.route.split('/')[2]));title='Поездка';}
    else if(state.route.startsWith('/conflict/')){content=conflictContent(find(state.route.split('/')[2]));title='Сравнение записей';}
    else if(state.route==='/new'||state.route.startsWith('/edit/')){
      const id=state.route.startsWith('/edit/')?state.route.split('/')[2]:null,record=id?find(id):null;
      if(id&&(!record||record.deleted||record.conflict)) content=record?.conflict?conflictContent(record):missingContent();
      else content=editorContent(record,state.draft&&(state.draft.editingId||null)===id?state.draft:null);
      title=id?'Изменение поездки':'Новая поездка';
    } else content=diaryContent();
    $('#app').innerHTML=shell(content,title);
    if (entering) $('#main').classList.add('motion-page');
    if (revealSelector) $(revealSelector)?.classList.add('motion-tab-content');
    if (!preserve && focus?.closest('nav.main-nav')) {
      $('.main-nav [aria-current="page"]')?.focus({preventScroll:true});
    }
    paintProfileAvatars();
    const tripForm = $('#trip-form');
    if (tripForm) {
      $$('[data-catch-row] input[name$=".species"]').forEach(e=>e.setAttribute('list','species-suggestions'));
      void mountMap(tripForm.querySelector('[data-trip-map]'), places => places.attach(tripForm, {
        history: active()
          .sort((first, second) => (second.updatedAt || '').localeCompare(first.updatedAt || ''))
          .map(({data: {place, latitude, longitude}}) => ({place, latitude, longitude})),
        locateByDefault: state.route === '/new',
      }), 'Карта пока не открылась. Координаты можно указать вручную.');
    }
    const mapGuide = $('[data-offline-map-guide]');
    if (mapGuide) void loadOfflineMapGuide(mapGuide);
    if (state.route === offlineMapsRoute) {
      const mapHost = $('[data-offline-maps-host]');
      void mountMap(mapHost, places => places.attachMapPage(mapHost, {startDownload: startMapDownload}),
        'Карты пока недоступны на устройстве. Попробуйте открыть их снова при подключении к интернету.');
    }
    FishingGallery.mount(state.user);
    FishingClubs.mount({route: state.route, user: state.user, trips: active, notify});
    if (state.route === '/admin-account' && state.user.isAdmin) {
      FishingSiteAdmin.mount({
        user: state.user,
        notify,
        confirm: (title, message) => dialog(title, message, [
          {label:'Отмена',value:false},
          {label:'Подтвердить',value:true,class:'btn-danger'},
        ], true),
      });
    } else FishingSiteAdmin.stop();
    if(preserve){if(focusId){const replacement=document.getElementById(focusId);replacement?.focus({preventScroll:true});try{replacement?.setSelectionRange(start,end);}catch{}}window.scrollTo(0,scroll);}
    document.title=`${title} — Моя рыбалка`;
  }
  async function showRoute({restoreSession=false, localDataReady=false}={}) {
    const sequence=++viewSequence;
    await draftPromise;
    const requestedRoute = location.hash.slice(1) || '/diary';
    const startMapDownload = requestedRoute === offlineMapDownloadRoute;
    const route = startMapDownload ? offlineMapsRoute : requestedRoute.replace(/^\/clubs(?=\/|$)/, '/channels');
    if(route!==state.route){authCode=null;authEmailInput='';clearInterval(authCodeTimer);}
    state.route=route.startsWith('/')?route:'/diary';formDirty=false;
    if (state.user && state.route === '/login' && !navigator.onLine) state.route = '/diary';
    if (!state.user && !isAuthRoute(state.route)) {
      if (FishingClubs.handles(state.route)) pendingChannel = state.route;
      state.route = '/login';
    }
    if (state.route !== requestedRoute) history.replaceState(null, '', '#' + state.route);
    if(state.user && !localDataReady)await refreshData(false);
    if(sequence!==viewSequence)return;
    renderCurrent(false, '', {startMapDownload});window.scrollTo({top:0, behavior:'instant'});
    if (state.route === '/login' && navigator.onLine) {
      const destination = restoreSession && !state.user && !isAuthRoute(route) ? route : null;
      void checkBrowserSession(destination);
    }
  }
  async function checkBrowserSession(destination = null) {
    const sequence = viewSequence;
    try {
      const session = await api('/api/session');
      state.passwordReset = !!session.passwordReset;
      const resetLink = $('#password-reset-link');
      if (resetLink) resetLink.hidden = !state.passwordReset;
      void reportPublicVisit(session);
      if (!destination || !session.user || state.user || sequence !== viewSequence || authCode
        || $('#auth-form button[type=submit]')?.disabled) return;
      await store.activate(session.user, session.generation);
      state.user = session.user;
      pendingChannel = '';
      await go(destination.startsWith('/') ? destination : '/diary', {replace: true});
      scheduleSync();
    } catch { /* The local diary and sign-in form stay available while the server is unreachable. */ }
  }

  function scheduleSync(delay=80) {
    clearTimeout(retryTimer);
    retryTimer=setTimeout(async()=>{
      try {await FishingSync.run();retryDelay=5000;}
      catch{retryTimer=setTimeout(()=>scheduleSync(0),retryDelay);retryDelay=Math.min(30000,retryDelay*2);registerBackground();}
    },delay);
  }
  async function registerBackground() {
    try {const registration=await navigator.serviceWorker.ready;if('sync'in registration)await registration.sync.register('fishing-diary');}catch{}
  }
  async function handleChange(event) {
    const data=event.detail||event.data;if(!data)return;
    if(data.type==='sync'&&data.userId===state.user?.id){
      const previous=state.sync;
      if(data.state==='syncing'&&['offline','auth','attention'].includes(previous))return;
      state.sync=data.state;state.syncMessage=data.message||'';updateChrome();
      if(previous!==data.state&&(['auth','attention'].includes(data.state)||['auth','attention'].includes(previous)&&data.state==='online')&&!isAuthRoute(state.route)&&!['/new','/password','/nickname','/avatar','/admin-account',offlineMapsRoute].includes(state.route)&&!state.route.startsWith('/edit/'))renderCurrent(true);
    }
    if(data.type==='data'&&data.userId===state.user?.id){clearTimeout(refreshTimer);refreshTimer=setTimeout(()=>refreshData(),80);}
    if(data.type==='identity'){
      const user=await store.getMeta('activeUser');
      if(user?.id!==state.user?.id){state.user=user;state.records=[];formDirty=false;await showRoute();if(user)scheduleSync();}
      else if (user && !store.sameProfile(user, state.user)) {
        const adminChanged = Boolean(user.isAdmin) !== Boolean(state.user.isAdmin);
        state.user = user;
        if (adminChanged && ['/account','/admin-account'].includes(state.route)) renderCurrent(true);
        else updateChrome();
      }
    }
  }
  document.addEventListener('click',async event=>{
    if(event.target.closest('.skip')){event.preventDefault();$('#main')?.focus();return;}
    const button=event.target.closest('button,[data-go]');if(!button||button.disabled)return;
    try {
      if(button.dataset.go){event.preventDefault();await go(button.dataset.go);return;}
      if(button.dataset.edit){await startEditor({id:button.dataset.edit});return;}
      if(button.dataset.repeat){
        button.disabled=true;
        try{await startEditor({repeatFrom:button.dataset.repeat});}
        finally{button.disabled=false;}
        return;
      }
      if(button.dataset.delete){await removeTrip(button.dataset.delete);return;}
      if(button.dataset.catchFilter){
        const filterChanged = filters.catch !== button.dataset.catchFilter;
        filters.catch=button.dataset.catchFilter;state.limit=20;
        renderCurrent(true, filterChanged ? '[data-diary-results]' : '');
        return;
      }
      if(button.dataset.togglePassword){const input=document.getElementById(button.dataset.togglePassword),show=input.type==='password';input.type=show?'text':'password';button.setAttribute('aria-label',show?'Скрыть пароль':'Показать пароль');button.setAttribute('aria-pressed',String(show));return;}
      if(button.dataset.removeCatch!==undefined){
        const i=Number(button.dataset.removeCatch),rows=readTrip().catches;rows.splice(i,1);$('#catch-rows').innerHTML=catchFields(rows);saveDraft();$('#catch-section .add-catch').focus();return;
      }
      if(button.dataset.resolve){
        const yes=await dialog('Сохранить выбранный вариант?',button.dataset.resolve==='both'?'В дневнике будут две отдельные поездки.':'Выбранный вариант заменит другую запись после соединения с сервером.',[{label:'Вернуться к сравнению',value:false},{label:'Сохранить',value:true,class:'btn-primary'}]);
        if(yes){await store.resolve(state.user.id,button.dataset.id,button.dataset.resolve);await refreshData(false);await go('/diary');notify('Ваш выбор сохранён');scheduleSync();}return;
      }
      switch(button.dataset.action){
        case 'auth-code-back':backFromAuthCode();break;
        case 'auth-code-resend':await authCodeRequest($('#auth-code-form'),true);break;
        case 'reload':location.reload();break;
        case 'new':await startEditor();break;
        case 'resume':if(state.draft)await go(state.draft.editingId?'/edit/'+state.draft.editingId:'/new');break;
        case 'more':state.limit+=20;renderCurrent(true);break;
        case 'reset-filters':filters={q:'',from:'',to:'',catch:'all'};state.limit=20;renderCurrent(true, '[data-diary-results]');break;
        case 'period':await periodDialog();break;
        case 'clear-period':filters.from='';filters.to='';state.limit=20;renderCurrent(true, '[data-diary-results]');break;
        case 'dialog-close':$('#modal').close();break;
        case 'add-catch':{
          const rows=readTrip().catches;if(rows.length>=100){notify('В поездке может быть не больше 100 записей улова.',true);break;}
          rows.push({species:'',quantity:'',massKg:null});$('#catch-rows').innerHTML=catchFields(rows);
          $('#catch-rows').lastElementChild.classList.add('motion-item');
          saveDraft();document.getElementById(`catches.${rows.length-1}.species`).focus();break;
        }
        case 'cancel-edit':{
          const discard=await dialog('Отменить заполнение?', 'Несохранённый черновик этой поездки будет удалён. Сама поездка, если вы её редактировали, останется прежней.',[{label:'Продолжить',value:false},{label:'Отменить',value:true}]);
          if(discard){await draftPromise;await store.setMeta(`draft:${state.user.id}`,null);state.draft=null;formDirty=false;await go('/diary');}break;
        }
        case 'remove-geo': {
          const form = $('#trip-form');
          form.elements.latitude.value = '';
          form.elements.longitude.value = '';
          form.elements.latitude.dispatchEvent(new Event('input', {bubbles:true}));
          break;
        }
        case 'logout':await signOut();break;
        case 'export':await exportDiary();break;
        case 'install':await installApp(button);break;
        case 'offline-diagnostics':showOfflineDiagnostics();break;
        case 'refresh-app':await refreshApp(button);break;
        case 'prepare-offline-map':await go(navigator.onLine ? offlineMapDownloadRoute : offlineMapsRoute);break;
      }
    }catch(error){notify(error.message||'Не удалось выполнить действие. Попробуйте ещё раз.',true);}
  });
  document.addEventListener('input',event=>{
    if(event.target.id==='diary-search'){filters.q=event.target.value;state.limit=20;clearTimeout(refreshTimer);refreshTimer=setTimeout(()=>renderCurrent(true),120);}
    if(event.target.closest('#trip-form'))saveDraft();
  });
  document.addEventListener('change',event=>{
    if(event.target.name==='hadCatch'){$('#catch-section').hidden=event.target.value!=='yes';saveDraft();}
    if(event.target.id==='stats-year'){statsYear=event.target.value;renderCurrent(true, '.stats-grid');}
  });
  document.addEventListener('submit',async event=>{
    event.preventDefault();const form=event.target;
    if(form.id==='trip-form')await submitTrip(form);
    if(form.id==='auth-form')await authSubmit(form);
    if(form.id==='auth-code-form')await authCodeRequest(form);
    if(form.id==='avatar-form')await avatarSubmit(form, event.submitter?.value === 'remove');
    if(form.id==='nickname-form')await nicknameSubmit(form);
    if(form.id==='password-form')await passwordSubmit(form);
    if(form.id==='period-form'){
      const from=form.elements['period-from'].value,to=form.elements['period-to'].value;
      if(from&&to&&from>to){showErrors(form,'Дата начала должна быть не позднее даты окончания.',{'period-to':'Проверьте порядок дат.'});return;}
      filters.from=from;filters.to=to;state.limit=20;$('#modal').close();renderCurrent(true, '[data-diary-results]');
    }
  });
  function updateOfflineMapGuideConnection() {
    const guide = $('[data-offline-map-guide]');
    if (guide) paintOfflineMapGuide(guide);
  }
  window.addEventListener('online', updateOfflineMapGuideConnection);
  window.addEventListener('offline', updateOfflineMapGuideConnection);
  window.addEventListener('hashchange',showRoute);
  window.addEventListener('online', () => {
    $$('[data-profile-avatar]').forEach(avatar => {
      if (avatar.querySelector('img')?.hidden) delete avatar.dataset.avatarUrl;
    });
    if(state.user) paintProfileAvatars();
    checkAppUpdateInBackground();
    updateChrome();
    const hint = $('#auth-offline-hint');
    if (hint) hint.hidden = true;
    if (state.route === '/login') void checkBrowserSession(state.user ? null : pendingChannel || '/diary');
    scheduleSync(0);
    if(state.route !== '/login') void reportPublicVisit();
  });
  window.addEventListener('offline', () => {
    state.sync = 'offline';
    updateChrome();
    const hint = $('#auth-offline-hint');
    if (hint && !state.user) hint.hidden = false;
    registerBackground();
  });
  window.addEventListener('focus',()=>{if(state.user)scheduleSync(100);});
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    checkAppUpdateInBackground();
    if (state.user) scheduleSync(0);
    void reportPublicVisit();
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted) checkAppUpdateInBackground();
  });
  window.addEventListener('fishing-change',handleChange);
  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    deferredInstall = event;
  });
  window.addEventListener('appinstalled', () => {
    installedOnPage = true;
    deferredInstall = null;
    updateInstallButtons();
  });
  installedDisplay.addEventListener?.('change', updateInstallButtons);
  try{const channel=new BroadcastChannel('moya-rybalka-events');channel.onmessage=handleChange;}catch{}
  setInterval(()=>{
    if(state.user&&state.sync==='online'&&navigator.onLine&&document.visibilityState==='visible')scheduleSync(0);
  },foregroundSyncInterval);
  async function reportPublicVisit(session) {
    if (location.protocol !== 'https:' || !navigator.onLine || document.hidden) return;
    const report = async () => {
      const key = 'moya-rybalka:last-public-visit';
      const now = Date.now();
      const elapsed = now - Number(localStorage.getItem(key));
      if (elapsed >= 0 && elapsed < 30 * 60 * 1000) return;
      const csrf = session?.csrf || (await api('/api/session')).csrf;
      await api('/api/monitor/visit', {}, csrf);
      localStorage.setItem(key, String(now));
    };
    try {
      if (navigator.locks) await navigator.locks.request('moya-rybalka:public-visit', report);
      else await report();
    } catch {
      // Statistics never block access to the diary.
    }
  }
  function readOfflineStatus(controller) {
    if (!controller) return Promise.resolve(null);
    return new Promise(resolve => {
      const {port1, port2} = new MessageChannel();
      const finish = status => {
        clearTimeout(timeout);
        port1.close();
        resolve(status?.build ? status : null);
      };
      const timeout = setTimeout(() => finish(null), 3500);
      port1.onmessage = event => finish(event.data);
      try { controller.postMessage({type: 'OFFLINE_CHECK'}, [port2]); }
      catch { port2.close(); finish(null); }
    });
  }

  async function updateOfflineReadiness() {
    const workers = navigator.serviceWorker;
    const controller = workers?.controller;
    const status = await readOfflineStatus(controller);
    if (workers?.controller !== controller) return;
    offlineStatus = status;
    state.offlineReady = status?.diary === true;
    state.offlineError = !!controller && !state.offlineReady;
    updateChrome();
    if (state.offlineReady) {
      navigator.storage?.persist?.().catch(() => {});
      registerBackground();
    }
  }

  function offlineInstallFailed() {
    if (navigator.serviceWorker?.controller) return;
    state.offlineError = true;
    updateChrome();
  }

  function watchOfflineInstallation(registration) {
    const watch = () => {
      const worker = registration.installing;
      worker?.addEventListener('statechange', () => {
        if (worker.state === 'redundant') offlineInstallFailed();
      });
    };
    watch();
    registration.addEventListener('updatefound', watch);
  }

  function checkAppUpdate(force = false) {
    const workers = navigator.serviceWorker;
    if (!workers || !navigator.onLine) return Promise.resolve(null);
    if (workerUpdate) return workerUpdate;
    if (!force && workerRegistration && Date.now() - lastWorkerUpdate < 60_000) {
      return Promise.resolve(workerRegistration);
    }
    lastWorkerUpdate = Date.now();
    workerUpdate = (async () => {
      if (!workerRegistration) {
        const previous = await workers.getRegistration();
        workerRegistration = await workers.register('/sw.js', {updateViaCache: 'none'});
        watchOfflineInstallation(workerRegistration);
        if (!previous) return workerRegistration;
      }
      await workerRegistration.update();
      return workerRegistration;
    })().finally(() => { workerUpdate = null; });
    return workerUpdate;
  }

  function checkAppUpdateInBackground() {
    void checkAppUpdate().catch(offlineInstallFailed);
  }

  function waitForAppController(worker) {
    if (!worker) return Promise.resolve();
    const workers = navigator.serviceWorker;
    return new Promise((resolve, reject) => {
      const finish = error => {
        clearTimeout(timeout);
        worker.removeEventListener('statechange', check);
        workers.removeEventListener('controllerchange', check);
        if (error) reject(error);
        else resolve();
      };
      const check = () => {
        if (workers.controller === worker) finish();
        else if (worker.state === 'redundant') finish(new Error('Обновление не установилось.'));
      };
      const timeout = setTimeout(() => finish(new Error('Обновление ещё устанавливается. Попробуйте чуть позже.')), 16000);
      worker.addEventListener('statechange', check);
      workers.addEventListener('controllerchange', check);
      check();
    });
  }

  async function refreshApp(button) {
    const message = $('[data-offline-update-status]');
    if (!navigator.onLine) {
      message.textContent = 'Для обновления подключитесь к интернету.';
      return;
    }
    button.disabled = true;
    message.textContent = 'Проверяем обновление…';
    let timer;
    try {
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Сервер долго отвечает. Попробуйте чуть позже.')), 16000);
      });
      const registration = await Promise.race([checkAppUpdate(true), deadline]);
      if (!registration) throw new Error('В этом браузере обновление недоступно.');
      await waitForAppController(registration.installing || registration.waiting || registration.active);
      const status = await readOfflineStatus(navigator.serviceWorker.controller);
      if (!status?.diary) throw new Error('Подготовка офлайн-запуска ещё не завершена.');
      await draftPromise;
      if (draftFailure) throw new Error('Сначала сохраните черновик поездки.');
      if (button.isConnected && $('#modal').open) location.reload();
    } catch (error) {
      if (button.isConnected) message.textContent = error.message || 'Не удалось обновить приложение.';
    } finally {
      clearTimeout(timer);
      button.disabled = false;
    }
  }

  function prepareOfflineApp() {
    const workers = navigator.serviceWorker;
    if (!workers) {
      state.offlineError = true;
      return;
    }
    workers.addEventListener('controllerchange', () => { void updateOfflineReadiness(); });
    void updateOfflineReadiness();
    checkAppUpdateInBackground();
  }

  async function start() {
    try { prepareOfflineApp(); } catch { state.offlineError = true; }
    try {
      const {user, records, draft} = await store.readDiaryOnStartup();
      Object.assign(state, {user, records, draft});
      if (!navigator.onLine) state.sync = 'offline';
      await showRoute({restoreSession: true, localDataReady: true});
      if(state.user) {
        if (state.route !== '/login') void reportPublicVisit();
        scheduleSync(0);
      }
    } catch (error) {
      const message = error.name === 'TimeoutError'
        ? 'Хранилище на телефоне слишком долго отвечает. Попробуйте открыть дневник снова.'
        : 'Попробуйте открыть дневник снова. Если проблема повторится, проверьте, разрешено ли браузеру хранить данные сайта.';
      $('#app').innerHTML = `<main class="empty-state" style="margin:40px auto;max-width:600px">
        <h1>Не удалось открыть сохранённые записи</h1><p>${message}</p>
        <button class="btn-primary" type="button" data-action="reload">Открыть снова</button></main>`;
    }
  }
  start();
})();
