/* Conteúdo BOALI · Boali & co — Seta a Seta
 * Mapa da versão Android: MapLibre GL (código aberto) com os mapas do OpenFreeMap (dados do OpenStreetMap), sem chave e sem custo.
 * Oferece os mesmos métodos do plugin de mapa do iPhone (show, hide, layout, setPosition, setRadars, follow…),
 * para a página não precisar saber em que aparelho está. No Android a rota é do Google Maps/Waze, então
 * setRoute, setLimits e overview existem só para manter a mesma interface.
 * O mapa fica numa camada atrás da página, e os cartões flutuam por cima. */
(function () {
  'use strict';
  var STYLE = 'https://tiles.openfreemap.org/styles/liberty';
  var map = null, el = null, loading = null, styleOk = false, follow = true, pad = { top: 0, bottom: 0 };
  var puck = null, puckEl = null, radars = null, last = null, L = {};
  var KIND = ['#FF3B30', '#FF9500', '#AF52DE']; // radar fixo, de trecho, de semáforo (as mesmas cores da legenda)

  function emit(ev, d) { (L[ev] || []).forEach(function (f) { try { f(d); } catch (e) {} }); }
  function lib() {
    if (window.maplibregl) return Promise.resolve();
    if (loading) return loading;
    loading = new Promise(function (res, rej) {
      var c = document.createElement('link'); c.rel = 'stylesheet'; c.href = 'maplibre-gl.css'; document.head.appendChild(c);
      var s = document.createElement('script'); s.src = 'maplibre-gl.js'; s.onload = function () { res(); }; s.onerror = function () { loading = null; rej(new Error('mapa indisponível')); };
      document.head.appendChild(s);
    });
    return loading;
  }
  function padding() { return { top: pad.top, bottom: pad.bottom, left: 0, right: 0 }; }
  function region() {
    if (!map) return;
    var c = map.getCenter(), b = map.getBounds(), R = 6371000, r = Math.PI / 180;
    var dy = (b.getNorth() - c.lat) * r * R, dx = (b.getEast() - c.lng) * r * R * Math.cos(c.lat * r);
    emit('region', { lat: c.lat, lng: c.lng, radius: Math.max(Math.abs(dx), Math.abs(dy)) });
  }
  function drawRadars() {
    if (!map || !styleOk || !radars) return;
    var fc = { type: 'FeatureCollection', features: radars.map(function (r) {
      return { type: 'Feature', geometry: { type: 'Point', coordinates: [r.lng, r.lat] }, properties: { c: KIND[r.kind] || KIND[0], t: r.lim ? String(r.lim) : '!' } };
    }) };
    var src = map.getSource('radares');
    if (src) { src.setData(fc); return; }
    map.addSource('radares', { type: 'geojson', data: fc });
    map.addLayer({ id: 'radares-c', type: 'circle', source: 'radares', paint: { 'circle-radius': 13, 'circle-color': ['get', 'c'], 'circle-stroke-color': '#FFFFFF', 'circle-stroke-width': 2 } });
    map.addLayer({ id: 'radares-t', type: 'symbol', source: 'radares', layout: { 'text-field': ['get', 't'], 'text-size': 12, 'text-font': ['Noto Sans Bold'], 'text-allow-overlap': true, 'text-ignore-placement': true }, paint: { 'text-color': '#FFFFFF' } });
  }
  function make(center) {
    el = document.createElement('div'); el.id = 'amap';
    el.style.cssText = 'position:fixed;inset:0;z-index:-1;background:#1b1f25';
    document.body.insertBefore(el, document.body.firstChild);
    map = new maplibregl.Map({ container: el, style: STYLE, center: center || [-46.6559, -23.5614], zoom: 15.5, pitch: 40, attributionControl: false, dragRotate: false, pitchWithRotate: false });
    map.addControl(new maplibregl.AttributionControl({ compact: true }), 'top-right');
    map.touchZoomRotate.disableRotation();
    map.on('load', function () { styleOk = true; drawRadars(); });
    // a pessoa mexeu no mapa: avisa a página (ela para de seguir e conta o tempo para voltar)
    var user = function (e) { return e && e.originalEvent; };
    map.on('dragstart', function (e) { if (user(e)) { follow = false; emit('user', { phase: 'start' }); } });
    map.on('zoomstart', function (e) { if (user(e)) { follow = false; emit('user', { phase: 'start' }); } });
    map.on('moveend', function (e) { if (user(e)) { emit('user', { phase: 'end' }); region(); } });
    puckEl = document.createElement('div');
    puckEl.style.cssText = 'width:26px;height:26px';
    puckEl.innerHTML = '<svg viewBox="0 0 26 26" width="26" height="26"><circle cx="13" cy="13" r="11" fill="#0A84FF" stroke="#fff" stroke-width="3"/><path d="M13 5l5 11-5-3-5 3z" fill="#fff"/></svg>';
    puck = new maplibregl.Marker({ element: puckEl, rotationAlignment: 'map', pitchAlignment: 'map' });
  }
  function place(p, animate) {
    if (!map || !p) return;
    last = p;
    puckEl.style.opacity = p.puck === false ? '0' : '1';
    puck.setLngLat([p.lng, p.lat]).setRotation(p.heading || 0).addTo(map);
    if (!follow) return;
    var moving = (p.speed || 0) > 1.5, o = { center: [p.lng, p.lat], padding: padding() };
    if (moving) o.bearing = p.heading || 0; // rumo para cima enquanto anda
    if (animate) { o.duration = 950; o.easing = function (t) { return t; }; map.easeTo(o); } else map.jumpTo(o);
  }

  window.SetaMap = {
    show: function () {
      return lib().then(function () {
        if (!map) make(last ? [last.lng, last.lat] : null);
        el.style.display = '';
        setTimeout(function () { if (map) map.resize(); }, 50);
      });
    },
    hide: function () { if (el) el.style.display = 'none'; return Promise.resolve(); },
    layout: function (o) { pad = { top: (o && o.top) || 0, bottom: (o && o.bottom) || 0 }; return Promise.resolve(); },
    setPosition: function (p) { place(p, !!(last && map && map.loaded())); return Promise.resolve(); },
    setRadars: function (o) { radars = (o && o.radars) || []; drawRadars(); return Promise.resolve(); },
    follow: function () { follow = true; if (last) place(last, true); return Promise.resolve(); },
    setRoute: function () { return Promise.resolve(); },
    setLimits: function () { return Promise.resolve(); },
    overview: function () { return Promise.resolve(); },
    addListener: function (ev, fn) { (L[ev] = L[ev] || []).push(fn); return Promise.resolve({ remove: function () { L[ev] = (L[ev] || []).filter(function (x) { return x !== fn; }); } }); }
  };
})();
