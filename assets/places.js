(() => {
  'use strict';

  // Starting points on mapped waterways in the Magadan region.
  const localWaterways = [
    ['Река Ола', [59.58264, 151.27400]], // https://www.openstreetmap.org/way/161511607
    ['Река Армань', [59.67086, 150.10873]], // https://www.openstreetmap.org/way/1283390067
    ['Река Тауй', [59.75492, 148.69665]], // https://www.openstreetmap.org/way/144009368
    ['Река Хасын', [60.11017, 150.94635]], // https://www.openstreetmap.org/way/137980039
    ['Река Яна', [59.73966, 149.37820]], // https://www.openstreetmap.org/way/188454487
    ['Река Колыма', [62.88857, 152.42281]], // https://www.openstreetmap.org/way/146580508
    ['Река Бохапча', [62.10642, 150.60526]], // https://www.openstreetmap.org/way/28268547
  ];
  const magadan = [59.565, 150.814];
  const pointZoom = 15;
  const overviewZoom = 11;
  const overviewUrl = '/assets/offline-map.geojson';
  const tileUrl = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
  const overviewStyles = {
    land: {color: '#b0bcb2', weight: 1, fillColor: '#f2efe9', fillOpacity: 1},
    lake: {color: '#85b3c5', weight: 1, fillColor: '#aad3df', fillOpacity: 1},
    river: {color: '#81b4c9', weight: 1.1, opacity: .85},
  };
  const normalize = name => name.toLocaleLowerCase('ru-RU').replaceAll('ё', 'е')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  let requestedInitialPermission = false;
  let overviewData;

  function loadOverview() {
    if (!overviewData) {
      overviewData = fetch(overviewUrl).then(response => {
        if (!response.ok) throw new Error('Offline map download failed');
        return response.json();
      }).catch(error => {
        overviewData = null;
        throw error;
      });
    }
    return overviewData;
  }

  function parsePoint(latitude, longitude) {
    if (latitude == null || longitude == null || !String(latitude).trim() || !String(longitude).trim()) return null;
    const lat = Number(String(latitude).replace(',', '.'));
    const lng = Number(String(longitude).replace(',', '.'));
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
    return [lat, lng];
  }

  function attachSuggestions(input, history, onChoose) {
    const names = new Map(localWaterways.map(([name, point]) => [normalize(name), { name, point }]));
    const savedPointKeys = new Set();
    for (const record of history) {
      const name = typeof record === 'string' ? record : record?.place;
      const key = typeof name === 'string' ? normalize(name) : '';
      if (!key) continue;
      const entry = names.get(key) || { name: name.trim() };
      names.set(key, entry);
      const point = parsePoint(record.latitude, record.longitude);
      if (point && !savedPointKeys.has(key)) {
        entry.point = point;
        savedPointKeys.add(key);
      }
    }

    const wrapper = document.createElement('div');
    wrapper.className = 'place-combobox';
    input.before(wrapper);
    wrapper.append(input);
    const list = document.createElement('div');
    list.id = 'place-suggestions';
    list.className = 'place-suggestions';
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', 'Подходящие места');
    wrapper.append(list);

    input.autocomplete = 'off';
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-controls', list.id);

    let matches = [];
    let highlighted = -1;
    let selecting = false;

    function highlight(index) {
      highlighted = index;
      Array.from(list.children).forEach((option, optionIndex) => {
        option.setAttribute('aria-selected', String(index === optionIndex));
      });
      const current = list.children[index];
      if (current) {
        input.setAttribute('aria-activedescendant', current.id);
        current.scrollIntoView({ block: 'nearest' });
      } else {
        input.removeAttribute('aria-activedescendant');
      }
    }

    function close() {
      highlight(-1);
      input.setAttribute('aria-expanded', 'false');
      list.hidden = true;
    }

    function choose(index) {
      const match = matches[index];
      if (!match) return;
      selecting = true;
      input.value = match.name;
      onChoose?.(match.point);
      input.focus();
      input.dispatchEvent(new Event('input', { bubbles: true }));
      close();
      selecting = false;
    }

    function show() {
      const query = normalize(input.value);
      if (!query || selecting || document.activeElement !== input) return close();
      const words = query.split(' ');
      matches = Array.from(names, ([key, entry]) => {
        const tokens = key.split(' ');
        const scores = words.map(word => (
          tokens.includes(word) ? 2 : Number(tokens.some(token => token.startsWith(word)))
        ));
        return { ...entry, rank: scores.every(Boolean) ? scores.reduce((sum, score) => sum + score, 0) : 0 };
      }).filter(item => item.rank > 0)
        .sort((first, second) => second.rank - first.rank)
        .slice(0, 6);

      if (!matches.length) return close();
      list.replaceChildren(...matches.map(({ name }, index) => {
        const option = document.createElement('div');
        option.id = `place-suggestion-${index}`;
        option.setAttribute('role', 'option');
        option.setAttribute('aria-selected', 'false');
        option.textContent = name;
        option.addEventListener('mousedown', event => event.preventDefault());
        option.addEventListener('click', () => choose(index));
        return option;
      }));
      highlight(-1);
      list.hidden = false;
      input.setAttribute('aria-expanded', 'true');
    }

    close();
    input.addEventListener('input', show);
    input.addEventListener('blur', close);
    input.addEventListener('keydown', event => {
      if (event.isComposing) return;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        if (list.hidden) show();
        if (list.hidden) return;
        event.preventDefault();
        const index = event.key === 'ArrowDown' ? highlighted + 1
          : highlighted < 0 ? matches.length - 1 : highlighted - 1;
        highlight((index + matches.length) % matches.length);
      } else if (event.key === 'Enter' && !list.hidden && highlighted >= 0) {
        event.preventDefault();
        choose(highlighted);
      } else if (event.key === 'Escape' && !list.hidden) {
        event.preventDefault();
        close();
      }
    });
  }

  function attachMap(container, {form, locateByDefault = false} = {}) {
    const latitude = form?.elements.latitude;
    const longitude = form?.elements.longitude;
    if (form && (!latitude || !longitude)) return;
    const coordinates = latitude?.closest('details');
    const unavailableNotice = form
      ? 'Карта недоступна. Введите название места или укажите координаты вручную.'
      : 'Карта недоступна.';

    container.innerHTML = `
      <div class="place-map-main">
        ${form ? '' : '<div class="offline-map-toolbar" data-map-toolbar></div>'}
        <div class="place-map-heading">
          ${form ? '<p class="place-map-hint">Нажмите на карту или перетащите метку, чтобы указать координаты.</p>' : ''}
          <button class="btn-link" type="button" data-map-position>Моё местоположение</button>
        </div>
        <div class="place-map-frame" hidden>
          <div class="place-map-surface" aria-label="${form
            ? 'Карта. Используйте стрелки для перемещения и Enter, чтобы выбрать центр карты.'
            : 'Карта скачанных участков. Используйте стрелки для перемещения.'}"></div>
          <div class="place-map-credit" hidden>© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a></div>
        </div>
        <p class="place-map-notice" role="status" hidden></p>
        <p class="place-map-status" role="status"></p>
      </div>
      ${form ? '' : '<div class="offline-map-controls" data-map-areas></div>'}
    `;
    const frame = container.querySelector('.place-map-frame');
    const surface = container.querySelector('.place-map-surface');
    const credit = container.querySelector('.place-map-credit');
    const hint = container.querySelector('.place-map-hint');
    const notice = container.querySelector('.place-map-notice');
    const status = container.querySelector('.place-map-status');
    const positionButton = container.querySelector('[data-map-position]');
    const removeButton = form?.querySelector('#remove-coordinates');
    const geoStatus = form?.querySelector('#geo-status');
    const listeners = new AbortController();
    const listenerOptions = { signal: listeners.signal };
    let coordinateRevision = 0;
    let locationRevision = 0;
    let automaticPoint = false;
    let writingPoint = false;
    let automaticAllowed = true;
    let automaticAttempted = false;
    let map;
    let mapAreas;
    let tiles;
    let marker;
    let overviewBounds;
    let overviewFailed = false;
    let detailLoading = false;
    let tileTimeout;

    positionButton.hidden = !navigator.geolocation;

    function canUseMap() {
      return !listeners.signal.aborted && container.isConnected && !form?.querySelector('button[type="submit"]:disabled');
    }

    function readPoint() {
      return parsePoint(latitude?.value, longitude?.value);
    }

    function updatePoint() {
      const point = readPoint();
      if (geoStatus) {
        geoStatus.textContent = point ? (automaticPoint ? 'Текущее местоположение' : 'Точка выбрана') : '';
      }
      if (removeButton) removeButton.hidden = !point;
      if (!map) return;
      if (marker && !point) {
        marker.remove();
        marker = null;
      } else if (marker) {
        marker.setLatLng(point);
      } else if (point) {
        marker = window.L.marker(point, {
          draggable: true,
          autoPan: true,
          title: 'Метка места рыбалки. Перетащите или переместите стрелками.',
          icon: window.L.divIcon({ className: 'place-map-marker', iconSize: [44, 44], iconAnchor: [22, 38] }),
        }).addTo(map);
        marker.on('dragend', () => moveMarker(marker.getLatLng()));
        const pin = marker.getElement();
        pin.setAttribute('aria-label', marker.options.title);
        pin.addEventListener('keydown', event => {
          const direction = {
            ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowUp: [0, -12], ArrowDown: [0, 12],
          }[event.key];
          if (!direction) return;
          event.preventDefault();
          event.stopPropagation();
          const next = map.project(marker.getLatLng()).add(direction);
          moveMarker(map.unproject(next));
          map.panInside(marker.getLatLng(), { padding: [25, 25] });
        });
      }
    }

    function writePoint(point, automatic = false) {
      latitude.value = point ? point[0].toFixed(7) : '';
      longitude.value = point ? point[1].toFixed(7) : '';
      if (point && !automatic && coordinates) coordinates.open = true;
      automaticPoint = automatic;
      writingPoint = true;
      // The parent form stores all fields together after an input event.
      latitude.dispatchEvent(new Event('input', { bubbles: true }));
      writingPoint = false;
    }

    function locate(automatic = false) {
      if (!canUseMap() || !navigator.geolocation) return;
      if (automatic && (!automaticAllowed || automaticAttempted || latitude.value.trim() || longitude.value.trim())) return;
      if (automatic) automaticAttempted = true;

      const request = ++locationRevision;
      const revision = coordinateRevision;
      const isCurrent = () => canUseMap() && request === locationRevision && revision === coordinateRevision
        && (!automatic || automaticAllowed);
      status.textContent = 'Определяем местоположение…';
      navigator.geolocation.getCurrentPosition(({ coords }) => {
        if (!isCurrent()) return;
        const point = [coords.latitude, coords.longitude];
        if (form) writePoint(point, automatic);
        zoomToPoint(point, 14);
        status.textContent = 'Местоположение найдено.';
      }, error => {
        if (!isCurrent()) return;
        const manual = form ? 'укажите место самостоятельно' : 'переместите карту вручную';
        status.textContent = error.code === 1
          ? `Разрешите геолокацию в браузере или ${manual}.`
          : `Не удалось определить местоположение. Пожалуйста, ${manual}.`;
      }, { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 });
    }

    function writeMapPoint(point) {
      const wrapped = point.wrap();
      writePoint([wrapped.lat, wrapped.lng]);
    }

    function choosePoint(point) {
      if (!canUseMap()) return;
      if (hasDetailedTiles() || mapAreas?.contains(point) || overviewBounds?.contains(point.wrap())) writeMapPoint(point);
    }

    function moveMarker(point) {
      if (!canUseMap()) {
        updatePoint();
        return;
      }
      writeMapPoint(point);
    }

    function showNotice(message) {
      if (notice.textContent !== message) notice.textContent = message;
      notice.hidden = !message;
    }

    function hasDetailedTiles() {
      return navigator.onLine && !mapAreas?.previewing() && !!surface.querySelector('.leaflet-tile-loaded');
    }

    function zoomToPoint(point, detailZoom = pointZoom) {
      const mapPoint = window.L?.latLng(point);
      const zoom = hasDetailedTiles() || (mapPoint && mapAreas?.contains(mapPoint)) ? detailZoom : overviewZoom;
      map?.setView(point, zoom, { animate: false });
    }

    function updateMapNotice() {
      if (listeners.signal.aborted) return;
      const detailed = hasDetailedTiles();
      const area = mapAreas?.displayed();
      mapAreas?.setVisible?.(!detailed);
      surface.classList.toggle('has-map-detail', detailed || !!area);
      credit.hidden = !detailed && !area;
      if (detailed) {
        showNotice('');
      } else if (area) {
        showNotice(`Скачанный участок «${area.label}». Дороги и водоёмы доступны без интернета.`);
      } else if (overviewBounds?.intersects(map.getBounds())) {
        showNotice(detailLoading
          ? 'Обзорная карта Магаданской области. Загружаем подробную карту…'
          : navigator.onLine
            ? 'Обзорная карта Магаданской области. Подробная карта пока недоступна.'
            : form
              ? 'Обзорная карта Магаданской области. Точку можно сохранить без интернета.'
              : 'Обзорная карта Магаданской области. Подробную карту можно открыть из списка скачанных участков.');
      } else if (overviewBounds) {
        showNotice(form
          ? 'Обзорная карта охватывает Магаданскую область. В этой местности можно указать координаты вручную.'
          : 'Обзорная карта охватывает Магаданскую область.');
      } else if (detailLoading || !overviewFailed) {
        showNotice(navigator.onLine ? 'Загружаем карту…' : 'Открываем обзорную карту…');
      } else {
        showNotice(unavailableNotice);
      }
    }

    function stopTileWait() {
      clearTimeout(tileTimeout);
      detailLoading = false;
      updateMapNotice();
    }

    function startTileWait() {
      clearTimeout(tileTimeout);
      detailLoading = true;
      tileTimeout = setTimeout(stopTileWait, 4000);
      updateMapNotice();
    }

    async function attachOverview() {
      try {
        const data = await loadOverview();
        if (listeners.signal.aborted) return;
        const [west, south, east, north] = data.bbox;
        window.L.geoJSON(data, {
          pane: 'overview', interactive: false,
          style: feature => overviewStyles[feature.properties.kind],
        }).addTo(map);
        window.L.tooltip({
          pane: 'overview', direction: 'top', permanent: true, className: 'place-map-local-label',
        }).setLatLng(magadan).setContent('Магадан').addTo(map);
        overviewBounds = window.L.latLngBounds([south, west], [north, east]);
      } catch {
        if (listeners.signal.aborted) return;
        overviewFailed = true;
      }
      updateMapNotice();
    }

    function createMap() {
      const point = readPoint();
      frame.hidden = false;
      map = window.L.map(surface, {
        maxZoom: 19, attributionControl: false, scrollWheelZoom: false,
      }).setView(point || magadan, point ? (navigator.onLine ? pointZoom : overviewZoom) : 9);
      const useSavedView = form && !point && !navigator.onLine;
      let viewMoved = false;
      if (useSavedView) map.once('movestart zoomstart', () => { viewMoved = true; });
      map.createPane('overview').style.zIndex = 190;
      tiles = window.L.tileLayer(tileUrl, {
        maxZoom: 19,
        referrerPolicy: 'strict-origin-when-cross-origin',
      });
      tiles.on('loading', startTileWait);
      tiles.on('load', stopTileWait);
      tiles.on('tileload tileunload', updateMapNotice);
      map.on('moveend resize', updateConnection);
      if (form) {
        map.on('click', event => choosePoint(event.latlng));
        surface.addEventListener('keydown', event => {
          if (event.key === 'Enter' && event.target === surface) {
            event.preventDefault();
            choosePoint(map.getCenter());
          }
        }, listenerOptions);
      }
      mapAreas = window.FishingOfflineMap?.mount({
        map, surface, host: container.querySelector('[data-map-areas]'),
        toolbar: container.querySelector('[data-map-toolbar]'),
        places: [{name: 'Магадан', latlng: magadan}],
        onChange: updateConnection,
        onSavedView: useSavedView ? area => {
          if (!canUseMap() || navigator.onLine || viewMoved || readPoint()) return;
          const [west, south, east, north] = area.bbox;
          map.fitBounds([[south, west], [north, east]], {padding: [12, 12], maxZoom: 17, animate: false});
        } : undefined,
        onSelectStart() { locationRevision++; },
      });
      updatePoint();
      void attachOverview();
    }

    function updateConnection() {
      if (!window.L) {
        if (hint) hint.hidden = true;
        showNotice(unavailableNotice);
        return;
      }
      if (!map) createMap();
      if (navigator.onLine && overviewFailed) {
        overviewFailed = false;
        void attachOverview();
      }
      const useSavedMap = mapAreas?.previewing() || (form && mapAreas?.coversView?.());
      const canLoadTiles = navigator.onLine && !useSavedMap;
      if (canLoadTiles && !map.hasLayer(tiles)) {
        startTileWait();
        tiles.addTo(map);
      } else if (!canLoadTiles) {
        if (map.hasLayer(tiles)) tiles.remove();
        stopTileWait();
      }
      updateMapNotice();
    }

    form?.addEventListener('input', event => {
      if (event.target === latitude || event.target === longitude) {
        coordinateRevision++;
        if (!writingPoint) {
          automaticAllowed = false;
          automaticPoint = false;
        }
        status.textContent = '';
        updatePoint();
      }
    }, listenerOptions);
    positionButton.addEventListener('click', () => locate(), listenerOptions);
    window.addEventListener('online', updateConnection, listenerOptions);
    window.addEventListener('offline', updateConnection, listenerOptions);
    updateConnection();
    updatePoint();

    if (form && locateByDefault && !latitude.value.trim() && !longitude.value.trim()) {
      const requestInitialPermission = () => {
        if (requestedInitialPermission || !canUseMap() || !automaticAllowed) return;
        requestedInitialPermission = true;
        locate(true);
      };
      if (navigator.permissions?.query) {
        navigator.permissions.query({ name: 'geolocation' }).then(({ state }) => {
          if (state === 'granted') locate(true);
          if (state === 'prompt') requestInitialPermission();
        }).catch(requestInitialPermission);
      } else {
        requestInitialPermission();
      }
    }

    return {
      startDownload() { mapAreas?.startSelection?.(); },
      onSuggestionChosen(point) {
        automaticAllowed = false;
        locationRevision++;
        if (point) {
          writePoint(point);
          zoomToPoint(point);
        } else {
          if (automaticPoint) writePoint(null);
          status.textContent = 'Для этого места нет сохранённой точки.';
        }
      },
      destroy() {
        listeners.abort();
        clearTimeout(tileTimeout);
        mapAreas?.destroy();
        map?.remove();
      },
    };
  }

  let mapAttachment;

  function detach() {
    mapAttachment?.destroy();
    mapAttachment = null;
  }

  function attach(form, { history = [], locateByDefault = false } = {}) {
    const place = form?.querySelector('#place');
    const field = place?.closest('.field');
    if (!field || field.querySelector('.place-combobox')) return;
    detach();
    const container = form.querySelector('[data-trip-map]');
    if (container) mapAttachment = attachMap(container, {form, locateByDefault});
    attachSuggestions(place, history, mapAttachment?.onSuggestionChosen);
  }

  function attachMapPage(container, {startDownload = false} = {}) {
    if (!container) return;
    detach();
    mapAttachment = attachMap(container);
    if (startDownload && navigator.onLine) mapAttachment.startDownload();
  }

  window.FishingPlaces = { attach, detach, attachMapPage };
})();
