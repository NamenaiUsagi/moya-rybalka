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

  function mount(map, {geometryPane, places = []}) {
    const L = window.L;
    const pane = map.getPane(geometryPane);
    const labelPane = map.createPane('offline-map-labels');
    labelPane.style.zIndex = '460';
    labelPane.style.pointerEvents = 'none';
    labelPane.setAttribute('aria-hidden', 'true');
    const renderer = L.canvas({pane: geometryPane});
    const styles = new WeakMap();
    const geography = L.geoJSON(null, {
      pane: geometryPane, renderer, interactive: false,
      style: feature => styles.get(feature),
    }).addTo(map);
    const labels = L.layerGroup().addTo(map);
    const measure = document.createElement('canvas').getContext('2d');
    measure.font = '12px system-ui, sans-serif';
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
        const width = Math.min(Math.ceil(measure.measureText(name).width) + 10, 180, size.x - 16);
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

    function redraw() {
      frame = 0;
      if (!visible || !entries.length) return;
      const view = map.getBounds();
      const zoom = map.getZoom();
      if (drawnZoom !== zoom || !drawnView?.contains(view)) {
        drawnZoom = zoom;
        drawnView = view.pad(.35);
        const features = entries.filter(entry => entry.minZoom <= zoom && drawnView.intersects(entry.bounds))
          .map(({feature}) => feature);
        geography.clearLayers();
        geography.addData(features);
      }
      redrawLabels(view, zoom);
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

  window.FishingMapStyle = {mount};
})();

