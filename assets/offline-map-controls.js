(() => {
  'use strict';

  const roadStyles = {
    motorway: [5, '#d78f6c', 2.4],
    trunk: [5, '#d49b71', 2.3],
    primary: [7, '#daa879', 2.1],
    secondary: [10, '#d5b287', 1.7],
    tertiary: [11, '#c5ad94', 1.4],
    unclassified: [13, '#bbb0a3', 1.1],
    residential: [13, '#bbb0a3', 1.1],
    living_street: [14, '#bbb0a3', 1],
    pedestrian: [15, '#b9aea2', 1],
    service: [15, '#b9aea2', 0.9],
    track: [15, '#b4a894', 0.9, '4 3'],
    path: [16, '#b4a894', 0.8, '3 3'],
    footway: [16, '#b4a894', 0.8, '3 3'],
    cycleway: [16, '#b4a894', 0.8, '3 3'],
    steps: [17, '#b4a894', 0.8, '2 3'],
  };

  function linesOf({type, coordinates}) {
    switch (type) {
      case 'LineString': return [coordinates];
      case 'Polygon':
      case 'MultiLineString': return coordinates;
      case 'MultiPolygon': return coordinates.flat();
      default: return [];
    }
  }

  function boundsOf(lines) {
    let west = Infinity;
    let south = Infinity;
    let east = -Infinity;
    let north = -Infinity;
    for (const line of lines) {
      for (const [longitude, latitude] of line) {
        west = Math.min(west, longitude);
        south = Math.min(south, latitude);
        east = Math.max(east, longitude);
        north = Math.max(north, latitude);
      }
    }
    return Number.isFinite(west) ? window.L.latLngBounds([south, west], [north, east]) : null;
  }

  function spanOf(bounds) {
    const latitude = (bounds.getSouth() + bounds.getNorth()) / 2;
    const width = (bounds.getEast() - bounds.getWest()) * Math.cos(latitude * Math.PI / 180);
    return Math.max(width, bounds.getNorth() - bounds.getSouth());
  }

  function lakePaint(span) {
    const minZoom = span >= .3 ? 5 : span >= .09 ? 8 : span >= .025 ? 10 : span >= .006 ? 12 : 14;
    return {
      minZoom, labelZoom: Math.max(8, minZoom), labelPriority: 1, order: 0,
      paint: {stroke: false, fillColor: '#aad3df', fillOpacity: 0.95},
    };
  }

  function riverPaint(subtype, span) {
    if (subtype === 'coastline') {
      return {
        minZoom: 5, labelZoom: 12, labelPriority: 3, order: 1,
        paint: {color: '#8bb6ce', weight: 1},
      };
    }
    if (subtype === 'river' || subtype === 'canal') {
      const minZoom = subtype === 'canal' ? 11 : span >= .18 ? 7 : span >= .04 ? 9 : 11;
      return {
        minZoom, labelZoom: Math.max(9, minZoom), labelPriority: 2, order: 1,
        paint: {color: '#77afd0', weight: 1.35},
      };
    }
    return {
      minZoom: subtype === 'stream' ? 13 : 15, labelZoom: 15, labelPriority: 4, order: 1,
      paint: {color: '#8ebcda', weight: .9},
    };
  }

  function roadPaint(subtype) {
    const isLink = subtype.endsWith('_link');
    const base = isLink ? subtype.slice(0, -5) : subtype;
    const [zoom, color, weight, dashArray] = roadStyles[base] || roadStyles.service;
    const minZoom = isLink ? Math.max(12, zoom) : zoom;
    return {
      minZoom, labelZoom: isLink ? Infinity : Math.max(12, minZoom + 1),
      labelPriority: minZoom <= 11 ? 3 : 5, order: 24 - minZoom,
      paint: {color, weight, dashArray},
    };
  }

  function prepare(features) {
    const entries = [];
    for (const feature of features) {
      const {geometry, properties} = feature;
      if (!geometry || !properties) continue;
      const lines = linesOf(geometry);
      const bounds = boundsOf(lines);
      if (!bounds) continue;
      const span = spanOf(bounds);
      const {kind, name, subtype = ''} = properties;
      const style = kind === 'lake' ? lakePaint(span)
        : kind === 'river' ? riverPaint(subtype, span) : roadPaint(subtype);
      entries.push({
        ...style, feature, bounds, lines: name && kind !== 'lake' ? lines : null,
        span, name, kind: kind === 'road' ? 'road' : 'water',
      });
    }
    return entries.sort((a, b) => a.order - b.order);
  }

  function intersects(first, second, padding = 0) {
    return first.left <= second.right + padding && first.right + padding >= second.left
      && first.top <= second.bottom + padding && first.bottom + padding >= second.top;
  }

  function visibleAnchor(entry, view, map, center) {
    const mean = entry.bounds.getCenter();
    if (!entry.lines) return view.contains(mean) ? map.latLngToContainerPoint(mean) : null;

    let nearest = null;
    let bestDistance = Infinity;
    for (const line of entry.lines) {
      for (const [longitude, latitude] of line) {
        if (longitude < view.getWest() || longitude > view.getEast()
          || latitude < view.getSouth() || latitude > view.getNorth()) continue;
        const point = map.latLngToContainerPoint([latitude, longitude]);
        const distance = point.distanceTo(center);
        if (distance < bestDistance) {
          bestDistance = distance;
          nearest = point;
        }
      }
    }
    return nearest;
  }

  function makeLabelMeasure() {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const context = canvas.getContext('2d');
      if (context) context.font = '12px system-ui, sans-serif';
      return context;
    } catch {
      return null;
    }
  }

  function mountMapStyle(map, {geometryPane, places = [], onError}) {
    const L = window.L;
    const pane = map.getPane(geometryPane);
    const labelPane = map.createPane('offline-map-labels');
    labelPane.style.zIndex = '460';
    labelPane.style.pointerEvents = 'none';
    labelPane.setAttribute('aria-hidden', 'true');
    const measure = makeLabelMeasure();
    let usingCanvas = Boolean(measure);
    let renderer = (usingCanvas ? L.canvas : L.svg)({pane: geometryPane});
    const styles = new WeakMap();
    const createGeography = () => L.geoJSON(null, {
      pane: geometryPane, renderer, interactive: false,
      style: feature => styles.get(feature),
    }).addTo(map);
    let geography = createGeography();
    const labels = L.layerGroup().addTo(map);
    const container = map.getContainer();
    const height = 17;
    const markerLayers = new Set();

    let entries = [];
    let areaBounds;
    let drawnView;
    let drawnZoom;
    let visible = true;
    let frame = 0;

    function obstacles() {
      const mapBounds = container.getBoundingClientRect();
      return [...container.querySelectorAll('.place-map-marker, .leaflet-control-zoom')].map(element => {
        const rect = element.getBoundingClientRect();
        return {
          left: rect.left - mapBounds.left, top: rect.top - mapBounds.top,
          right: rect.right - mapBounds.left, bottom: rect.bottom - mapBounds.top,
        };
      });
    }

    function redrawLabels(view, zoom) {
      labels.clearLayers();
      const size = map.getSize();
      const center = size.divideBy(2);
      const candidates = entries.filter(entry => entry.name && entry.labelZoom <= zoom && view.intersects(entry.bounds))
        .map(entry => ({
          ...entry, point: visibleAnchor(entry, view, map, center),
        })).filter(entry => entry.point);
      for (const place of places) {
        if (areaBounds?.contains(place.latlng) && view.contains(place.latlng)) {
          candidates.push({name: place.name, kind: 'place', labelPriority: 0, span: 0, point: map.latLngToContainerPoint(place.latlng)});
        }
      }
      candidates.sort((a, b) => a.labelPriority - b.labelPriority || b.span - a.span
        || a.point.distanceTo(center) - b.point.distanceTo(center));

      const blocked = obstacles();
      const names = new Set();
      for (const {kind, name, point} of candidates) {
        if (names.has(name)) continue;
        const textWidth = measure ? measure.measureText(name).width : [...name].length * 7;
        const width = Math.min(Math.ceil(textWidth) + 10, 180, size.x - 16);
        // A city label can move beside a pin; water and road names stay on their feature.
        const offsets = kind === 'place' ? [0, 22, -24, 37, -54] : [0];
        const positions = offsets.map(offset => ({
          left: point.x - width / 2, right: point.x + width / 2,
          top: point.y + offset - height / 2, bottom: point.y + offset + height / 2,
        }));
        const box = positions.find(position => position.left >= 6 && position.right <= size.x - 6
          && position.top >= 6 && position.bottom <= size.y - 6
          && !blocked.some(other => intersects(position, other, 5)));
        if (!box) continue;

        const text = document.createElement('span');
        text.textContent = name;
        const anchor = [(box.left + box.right) / 2, (box.top + box.bottom) / 2];
        L.marker(map.containerPointToLatLng(anchor), {
          pane: 'offline-map-labels', keyboard: false, interactive: false,
          icon: L.divIcon({
            className: 'offline-map-label offline-map-label--' + kind,
            html: text, iconSize: [width, height], iconAnchor: [width / 2, height / 2],
          }),
        }).addTo(labels);
        blocked.push(box);
        names.add(name);
      }
    }

    function drawGeography(features) {
      if (!map.hasLayer(renderer)) {
        try {
          renderer.addTo(map);
        } catch (error) {
          if (!usingCanvas) throw error;
          // The label probe can succeed even when a full-sized drawing surface is refused.
          usingCanvas = false;
          geography.remove();
          try { renderer.remove(); } catch {}
          renderer = L.svg({pane: geometryPane});
          geography = createGeography();
          renderer.addTo(map);
        }
      }
      geography.clearLayers();
      geography.addData(features);
    }

    function redraw() {
      frame = 0;
      if (!visible || !entries.length) return;
      const view = map.getBounds();
      const zoom = map.getZoom();
      try {
        if (drawnZoom !== zoom || !drawnView?.contains(view)) {
          drawnZoom = zoom;
          drawnView = view.pad(.35);
          const features = entries.filter(entry => entry.minZoom <= zoom && drawnView.intersects(entry.bounds))
            .map(({feature}) => feature);
          drawGeography(features);
        }
      } catch {
        try { clear(); } catch {}
        onError?.();
        return;
      }
      try { redrawLabels(view, zoom); }
      catch { labels.clearLayers(); }
    }

    function refresh() {
      if (!frame && visible) frame = requestAnimationFrame(redraw);
    }

    function trackPin({type, layer}) {
      if (!(layer instanceof L.Marker) || layer.options.icon?.options.className !== 'place-map-marker') return;
      if (type === 'layerremove') {
        markerLayers.delete(layer);
        layer.off('move', refresh);
      } else {
        markerLayers.add(layer);
        layer.on('move', refresh);
      }
      refresh();
    }

    function clear() {
      entries = [];
      areaBounds = undefined;
      drawnView = undefined;
      geography.clearLayers();
      labels.clearLayers();
    }

    map.on('moveend zoomend resize', refresh);
    map.on('layeradd layerremove', trackPin);
    map.eachLayer(layer => trackPin({type: 'layeradd', layer}));

    return {
      show(data) {
        clear();
        entries = prepare(data.features);
        for (const entry of entries) styles.set(entry.feature, entry.paint);
        const [west, south, east, north] = data.bbox;
        areaBounds = L.latLngBounds([south, west], [north, east]);
        refresh();
      },
      clear,
      setVisible(value) {
        if (value === visible) return;
        visible = value;
        pane.style.display = visible ? '' : 'none';
        labelPane.style.display = visible ? '' : 'none';
        if (visible) refresh();
      },
      destroy() {
        cancelAnimationFrame(frame);
        map.off('moveend zoomend resize', refresh);
        map.off('layeradd layerremove', trackPin);
        markerLayers.forEach(layer => layer.off('move', refresh));
        geography.remove();
        labels.remove();
        renderer.remove();
      },
    };
  }

  const endpoint = '/api/places/offline-area/coverage';
  const numeric = new Intl.NumberFormat('ru-RU', {maximumFractionDigits: 1});
  const escape = text => String(text ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
  const sizeText = bytes => bytes < 1024 * 1024
    ? numeric.format(bytes / 1024) + ' КБ'
    : numeric.format(bytes / (1024 * 1024)) + ' МБ';
  const within = ([west, south, east, north], point) =>
    point.lat >= south && point.lat <= north && point.lng >= west && point.lng <= east;
  const areaSize = ([west, south, east, north]) => (east - west) * (north - south);
  const rectangleBounds = ([west, south, east, north]) => [[south, west], [north, east]];

  function attachLayers(map, places, onChange, onError) {
    const areas = window.FishingOfflineAreas;
    let files = [];
    let previewId;
    let displayed;
    let outline;
    let reading = false;
    let destroyed = false;

    const geometryPane = 'offline-detail';
    map.createPane(geometryPane).style.zIndex = 195;
    const vectors = mountMapStyle(map, {
      geometryPane, places,
      onError() {
        outline?.remove();
        displayed = null;
        onChange();
        onError?.();
      },
    });
    const intersectsView = file => map.getBounds().intersects(window.L.latLngBounds(rectangleBounds(file.bbox)));
    const sameVersion = (first, second) => first?.id === second?.id && first?.createdAt === second?.createdAt;

    function visibleFile() {
      const center = map.getCenter().wrap();
      return previewId ? files.find(file => file.id === previewId)
        : files.find(file => within(file.bbox, center))
          || files.find(file => file.id === displayed?.id && intersectsView(file))
          || files.find(intersectsView);
    }

    async function showAvailable() {
      if (destroyed) return;
      const match = visibleFile();
      if (!match) {
        if (displayed) {
          vectors.clear();
          outline?.remove();
          displayed = null;
          onChange();
        }
        return;
      }
      // A geometry package may hold the whole region. Fit/resize events share one pending read.
      if (reading || sameVersion(displayed, match)) return;
      reading = true;
      const stillVisible = () => !destroyed && sameVersion(match, visibleFile());
      try {
        // Leave the form, navigation and overview a frame to appear before preparing detailed layers.
        await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
        if (!stillVisible()) return;
        const record = await areas.get(match.id);
        if (!stillVisible()) return;
        if (!record) throw new Error('Saved map area is missing');
        vectors.show(record.data);
        outline?.remove();
        outline = window.L.rectangle(rectangleBounds(match.bbox), {
          pane: geometryPane, interactive: false, fill: false,
          color: '#546e66', weight: 1, opacity: .55, dashArray: '4 5',
        }).addTo(map);
        displayed = match;
        onChange();
      } catch {
        if (stillVisible()) onError?.();
      } finally {
        reading = false;
        if (!destroyed && !stillVisible()) void showAvailable();
      }
    }

    map.on('moveend resize', showAvailable);
    return {
      replaceFiles(records) {
        if (destroyed) return;
        files = [...records].sort((a, b) => areaSize(a.bbox) - areaSize(b.bbox));
        void showAvailable();
      },
      preview(id) {
        previewId = id;
        void showAvailable();
        onChange();
      },
      selecting: () => false,
      previewing: () => !!previewId,
      displayed: () => displayed && intersectsView(displayed) ? displayed : null,
      contains: point => !!displayed && within(displayed.bbox, point.wrap()),
      coversView() {
        const bounds = map.getBounds();
        return !!displayed && within(displayed.bbox, bounds.getSouthWest()) && within(displayed.bbox, bounds.getNorthEast());
      },
      setVisible(visible) {
        vectors.setVisible(visible);
      },
      destroy() {
        destroyed = true;
        map.off('moveend resize', showAvailable);
        vectors.destroy();
        outline?.remove();
      },
    };
  }

  function manage({map, surface, host, toolbar, places, onChange, onSelectStart}) {
    const areas = window.FishingOfflineAreas;
    const listeners = new AbortController();
    const options = {signal: listeners.signal};
    const frame = document.createElement('div');
    frame.className = 'offline-area-frame';
    frame.hidden = true;
    frame.setAttribute('aria-hidden', 'true');
    surface.append(frame);
    toolbar.innerHTML = `
      <div class="offline-area-actions">
        <button type="button" class="btn-primary" data-area-action="select" aria-controls="offline-area-selection" aria-expanded="false" aria-describedby="offline-map-download-hint">Скачать карту</button>
        <button type="button" class="btn-link" data-area-action="regular" hidden>К обычной карте</button>
      </div>
      <p class="place-map-hint" id="offline-map-download-hint"></p>`;
    host.innerHTML = `
      <div id="offline-area-selection" class="offline-area-selection" hidden>
        <p class="offline-area-selection-size" data-area-size></p>
        <p>На скачанной карте доступны дороги, реки и озёра выбранного района.</p>
        <button type="button" class="btn-link" data-area-action="whole-map" disabled>Выбрать всю карту</button>
        <label for="offline-area-name">Название участка</label>
        <input id="offline-area-name" type="text" maxlength="72" placeholder="Например, река Ола">
        <div class="offline-area-actions">
          <button type="button" class="btn-primary" data-area-action="save">Скачать</button>
          <button type="button" class="btn-secondary" data-area-action="cancel">Отмена</button>
        </div>
        <a class="offline-area-source" href="/api/places/offline-area/source" download>Исходная база карты (ODbL)</a>
      </div>
      <p class="offline-area-status" data-area-status role="status"></p>
      <details class="offline-area-list" open>
        <summary>Скачанные участки <span data-area-count></span></summary>
        <p data-area-empty>Скачанные участки появятся здесь.</p>
        <ul data-area-items></ul>
      </details>`;
    const selectButton = toolbar.querySelector('[data-area-action="select"]');
    const regularButton = toolbar.querySelector('[data-area-action="regular"]');
    const downloadHint = toolbar.querySelector('#offline-map-download-hint');
    const wholeMapButton = host.querySelector('[data-area-action="whole-map"]');
    const saveButton = host.querySelector('[data-area-action="save"]');
    const selection = host.querySelector('#offline-area-selection');
    const field = host.querySelector('#offline-area-name');
    const selectionSize = host.querySelector('[data-area-size]');
    const status = host.querySelector('[data-area-status]');
    const summary = host.querySelector('summary');
    let files = [];
    let coverage;
    let wholeMap = false;
    let picking = false;
    let download;
    let previewId;
    let choiceRevision = 0;
    const layers = attachLayers(map, places, onChange, () => report('Не удалось открыть скачанный участок.', true));

    function report(message = '', error = false) {
      if (listeners.signal.aborted) return;
      status.textContent = message;
      status.classList.toggle('offline-area-error', error);
    }

    function selectedBounds() {
      if (wholeMap) return coverage.bbox;
      const view = surface.getBoundingClientRect();
      const box = frame.getBoundingClientRect();
      if (!box.width || !box.height) return null;
      const northwest = map.containerPointToLatLng([box.left - view.left, box.top - view.top]);
      const southeast = map.containerPointToLatLng([box.right - view.left, box.bottom - view.top]);
      return [northwest.lng, southeast.lat, southeast.lng, northwest.lat].map(value => Number(value.toFixed(6)));
    }

    function selectionError(bbox) {
      if (!navigator.onLine) return 'Для скачивания нужен интернет.';
      if (!coverage) return 'Проверяем доступность карты…';
      if (!bbox) return 'Дождитесь появления рамки на карте.';
      const [west, south, east, north] = bbox;
      if (!within(coverage.bbox, {lat: south, lng: west}) || !within(coverage.bbox, {lat: north, lng: east})) {
        return 'Передвиньте рамку в границы карты Магаданской области.';
      }
      return '';
    }

    function updateSelection() {
      if (!picking) return;
      const bbox = selectedBounds();
      const issue = selectionError(bbox);
      let dimensions = '';
      if (bbox) {
        const [west, south, east, north] = bbox;
        const middle = (south + north) / 2;
        const width = map.distance([middle, west], [middle, east]) / 1000;
        const height = map.distance([south, west], [north, west]) / 1000;
        dimensions = numeric.format(width) + ' × ' + numeric.format(height) + ' км';
      }
      selectionSize.textContent = [dimensions, issue].filter(Boolean).join(' · ');
      wholeMapButton.disabled = !coverage || !navigator.onLine || !!download;
      saveButton.disabled = !!issue || !!download;
      saveButton.textContent = download ? 'Скачиваем…' : 'Скачать';
    }

    function updateDownloadAvailability() {
      selectButton.disabled = !navigator.onLine;
      downloadHint.textContent = !navigator.onLine
        ? 'Для скачивания карты подключитесь к интернету.'
        : picking
          ? (wholeMap ? 'Выбрана вся доступная карта Магаданской области.'
            : 'Передвиньте или приблизьте карту, чтобы нужное место оказалось в рамке.')
          : 'Скачайте нужный район заранее, чтобы карта открывалась без интернета.';
      updateSelection();
    }

    function toggleSelection(open) {
      picking = open;
      selection.hidden = !open;
      selectButton.setAttribute('aria-expanded', String(open));
      if (!open) field.value = '';
      selectWholeMap(false);
    }

    function selectWholeMap(selected) {
      wholeMap = selected;
      frame.hidden = !picking || wholeMap;
      wholeMapButton.textContent = wholeMap ? 'Вернуться к выбору участка' : 'Выбрать всю карту';
      if (wholeMap) map.fitBounds(rectangleBounds(coverage.bbox), {padding: [12, 12], animate: false});
      updateDownloadAvailability();
    }

    function startSelection() {
      if (!navigator.onLine) {
        report('Подключитесь к интернету, чтобы скачать участок.', true);
        return;
      }
      if (picking) return;
      choiceRevision++;
      onSelectStart?.();
      normalMap();
      report();
      toggleSelection(true);
      if (coverage) return;
      void window.FishingSync.api(endpoint).then(data => {
        if (listeners.signal.aborted) return;
        coverage = data;
        updateSelection();
      }).catch(error => {
        if (!picking || listeners.signal.aborted) return;
        toggleSelection(false);
        report(error.status ? error.message : 'Не удалось проверить доступность карты. Попробуйте ещё раз.', true);
      });
    }

    function updateFiles() {
      const items = host.querySelector('[data-area-items]');
      host.querySelector('[data-area-count]').textContent = files.length ? String(files.length) : '';
      host.querySelector('[data-area-empty]').hidden = !!files.length;
      items.innerHTML = files.map(file => `
        <li>
          <div><strong>${escape(file.label)}</strong><small>${sizeText(file.sizeBytes)}</small>
            <span class="offline-area-current" data-area-current hidden>Открыт</span></div>
          <div class="offline-area-actions">
            <button type="button" class="btn-link" data-area-action="open" data-area-id="${escape(file.id)}"
              aria-label="Открыть участок ${escape(file.label)}">Открыть</button>
            <button type="button" class="btn-link" data-area-action="remove" data-area-id="${escape(file.id)}"
              aria-label="Удалить участок ${escape(file.label)}">Удалить</button>
          </div>
        </li>`).join('');
      markSelection();
      layers.replaceFiles(files);
    }

    function markSelection() {
      for (const button of host.querySelectorAll('[data-area-action="open"]')) {
        const open = button.dataset.areaId === previewId;
        if (open) button.setAttribute('aria-current', 'true');
        else button.removeAttribute('aria-current');
        button.closest('li').querySelector('[data-area-current]').hidden = !open;
      }
    }

    async function refreshFiles() {
      try {
        const records = await areas.list();
        if (listeners.signal.aborted) return;
        files = records;
        updateFiles();
      } catch {
        report('Не удалось открыть список скачанных участков.', true);
      }
    }

    function openFile(file, {focus = true, remember = true} = {}) {
      toggleSelection(false);
      previewId = file.id;
      regularButton.hidden = false;
      markSelection();
      layers.preview(file.id);
      map.fitBounds(rectangleBounds(file.bbox), {padding: [12, 12], maxZoom: 17, animate: false});
      if (remember) {
        choiceRevision++;
        void areas.rememberOpened(file.id).catch(() => {});
      }
      if (focus) surface.focus({preventScroll: true});
    }

    function normalMap() {
      if (!previewId) return;
      previewId = undefined;
      regularButton.hidden = true;
      markSelection();
      layers.preview();
    }

    async function saveArea() {
      const bbox = selectedBounds();
      if (download || selectionError(bbox)) return;
      const center = map.getCenter().wrap();
      const defaultLabel = wholeMap ? 'Магаданская область' : `Участок ${center.lat.toFixed(3)}°, ${center.lng.toFixed(3)}°`;
      const label = field.value.trim() || defaultLabel;
      const task = new AbortController();
      const choiceAtDownload = choiceRevision;
      download = task;
      report();
      updateSelection();
      try {
        const file = await areas.save({bbox, label}, {signal: task.signal});
        if (listeners.signal.aborted || task.signal.aborted) return;
        files = [file, ...files.filter(item => item.id !== file.id)];
        updateFiles();
        if (choiceRevision === choiceAtDownload) openFile(file);
        summary.parentElement.open = true;
        report('Участок сохранён на этом устройстве.');
      } catch (error) {
        if (error.name !== 'AbortError') report(error.message, true);
      } finally {
        if (download === task) download = null;
        updateSelection();
      }
    }

    async function removeFile(file) {
      if (!window.confirm(`Удалить скачанный участок «${file.label}» с этого устройства?`)) return;
      try {
        await areas.remove(file.id);
        if (listeners.signal.aborted) return;
        const wasOpen = previewId === file.id;
        if (wasOpen) normalMap();
        const choiceAtRemoval = choiceRevision;
        await refreshFiles();
        if (wasOpen && !listeners.signal.aborted && choiceRevision === choiceAtRemoval && !picking) {
          if (files.length) openFile(files[0], {focus: false});
          else void areas.rememberOpened(null).catch(() => {});
        }
        report('Участок удалён.');
        summary.focus({preventScroll: true});
      } catch (error) {
        report(error.message, true);
      }
    }

    selectButton.addEventListener('click', startSelection, options);
    regularButton.addEventListener('click', () => {
      choiceRevision++;
      normalMap();
      selectButton.focus({preventScroll: true});
    }, options);
    host.addEventListener('click', event => {
      const button = event.target.closest('button[data-area-action]');
      if (!button) return;
      const {areaAction, areaId} = button.dataset;
      if (areaAction === 'whole-map') selectWholeMap(!wholeMap);
      if (areaAction === 'save') void saveArea();
      if (areaAction === 'cancel') {
        download?.abort();
        toggleSelection(false);
        selectButton.focus({preventScroll: true});
      }
      if (areaId) {
        const file = files.find(item => item.id === areaId);
        if (!file) return;
        if (areaAction === 'open') openFile(file);
        if (areaAction === 'remove') void removeFile(file);
      }
    }, options);
    field.addEventListener('input', event => event.stopPropagation(), options);
    field.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        void saveArea();
      }
    }, options);
    window.addEventListener('online', updateDownloadAvailability, options);
    window.addEventListener('offline', updateDownloadAvailability, options);
    map.on('moveend resize', updateSelection);
    updateDownloadAvailability();
    void Promise.all([refreshFiles(), areas.lastOpened().catch(() => null)]).then(([, last]) => {
      if (listeners.signal.aborted || choiceRevision) return;
      const file = files.find(item => item.id === last) || files[0];
      if (file) openFile(file, {focus: false, remember: false});
    });

    return {
      ...layers,
      startSelection,
      selecting: () => picking,
      destroy() {
        listeners.abort();
        download?.abort();
        map.off('moveend resize', updateSelection);
        layers.destroy();
      },
    };
  }

  function mount(options) {
    if (options.host) return manage(options);
    const layers = attachLayers(options.map, options.places, options.onChange, options.onError);
    const areas = window.FishingOfflineAreas;
    void areas.list().then(async files => {
      layers.replaceFiles(files);
      if (!options.onSavedView || !files.length) return;
      const last = await areas.lastOpened().catch(() => null);
      options.onSavedView(files.find(file => file.id === last) || files[0]);
    }).catch(() => {});
    return layers;
  }

  window.FishingOfflineMap = {mount};
})();
