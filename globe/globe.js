/*
 * Planetracker globe engine
 * =========================
 * The live 3D globe, as one self-contained renderer on MapLibre GL JS
 * (globe projection). It is plain web tech on purpose: the SAME file draws
 * the globe in the browser build and inside the iOS app's web view, because
 * the native iOS map SDK has no globe projection.
 *
 * What it draws
 *   - Satellite Earth: NASA Blue Marble from orbit, cross-fading into Esri
 *     World Imagery as you descend.
 *   - Real day & night computed from the sun's position: a soft terminator
 *     with a warm sunset rim, and city lights on the night side.
 *   - Atmosphere glow lit from the sun's side, over a star field.
 *   - Hybrid labels: borders, oceans, countries, cities, airports.
 *   - Every aircraft: glowing points from orbit, heading-rotated silhouettes
 *     (by airframe type) closer in, moving smoothly between data updates.
 *   - The selected flight: flown path, great-circle route ahead, and the
 *     origin and destination airports.
 *
 * Talking to a host
 *   var globe = PlaneGlobe.create(element, { onEvent: fn });
 *   globe.send(jsonStringOrObject);        // host → globe
 *   onEvent({ t: ... })                    // globe → host
 * Message shapes are documented at `handle()` near the bottom.
 */
(function () {
  'use strict';

  var ML = window.maplibregl;
  var D2R = Math.PI / 180;
  var R2D = 180 / Math.PI;
  var EARTH_R = 6371008.8;
  var KT_TO_MS = 0.514444;
  var EMPTY = { type: 'FeatureCollection', features: [] };

  /** Below this zoom every aircraft is drawn from one world-wide source;
   *  above it only the aircraft in view are drawn, at animation frame rate. */
  var NEAR_Z = 5.5;
  /** Stop projecting an aircraft forward once its last fix is this old. */
  var MAX_EXTRAPOLATE_S = 150;
  /** Ease a correction in over this long instead of snapping. */
  var BLEND_MS = 1400;

  // commercial, private jet, military, general aviation
  var CLASS_COLOR = ['#3FE0FF', '#FFC857', '#FF6B6B', '#EEF3FB'];
  var SHAPES = ['jet', 'heavy', 'bizjet', 'prop', 'heli', 'fighter', 'ground'];
  var SHAPE_SCALE = { jet: 1, heavy: 1.2, bizjet: 0.84, prop: 0.8, heli: 0.84, fighter: 0.8, ground: 0.5 };

  var BLUE_MARBLE =
    'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_ShadedRelief_Bathymetry/default/GoogleMapsCompatible_Level8/{z}/{y}/{x}.jpeg';
  var CITY_LIGHTS =
    'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_CityLights_2012/default/GoogleMapsCompatible_Level8/{z}/{y}/{x}.jpg';
  var ESRI_IMAGERY =
    'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
  var LABEL_TILES = 'https://tiles.openfreemap.org/planet';

  /** Where this script was loaded from — bundled assets sit beside it. */
  var HERE = ((document.currentScript && document.currentScript.src) || '').replace(/[^/]*$/, '');
  /**
   * A small Earth that ships with the app (Blue Marble, zoom 0–2), so the
   * planet is there the instant the globe opens instead of a blank sphere
   * while the network warms up. Sharper tiles then load over it.
   * (Web views opened from file:// cannot fetch local files, so there the
   * globe simply waits for the network tiles.)
   */
  // earth.js (loaded before this file) holds the tiles as base64, so they
  // load from file:// inside the iOS web view too, where fetch() of local
  // files is not allowed.
  var HOME_TILES = window.PlaneGlobeEarth ? 'pghome://{z}-{y}-{x}' : null;
  var GLYPHS = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';

  // ------------------------------------------------------------------
  // Small maths
  // ------------------------------------------------------------------

  function clamp01(v) {
    return v < 0 ? 0 : v > 1 ? 1 : v;
  }

  function smooth(v) {
    v = clamp01(v);
    return v * v * (3 - 2 * v);
  }

  function wrapLon(lon) {
    return ((((lon + 180) % 360) + 360) % 360) - 180;
  }

  /** Point reached from (lat, lon) after `distM` metres on bearing `brgDeg`. */
  function destPoint(lat, lon, brgDeg, distM) {
    var d = distM / EARTH_R;
    var b = brgDeg * D2R;
    var p1 = lat * D2R;
    var sinP1 = Math.sin(p1);
    var cosP1 = Math.cos(p1);
    var sinD = Math.sin(d);
    var cosD = Math.cos(d);
    var sinP2 = sinP1 * cosD + cosP1 * sinD * Math.cos(b);
    var p2 = Math.asin(sinP2 > 1 ? 1 : sinP2 < -1 ? -1 : sinP2);
    var l2 = lon * D2R + Math.atan2(Math.sin(b) * sinD * cosP1, cosD - sinP1 * sinP2);
    return [wrapLon(l2 * R2D), p2 * R2D];
  }

  /** Angular distance between two [lon, lat] points, in radians. */
  function angle(a, b) {
    var p1 = a[1] * D2R;
    var p2 = b[1] * D2R;
    var dp = p2 - p1;
    var dl = (b[0] - a[0]) * D2R;
    var s = Math.sin(dp / 2) * Math.sin(dp / 2) + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) * Math.sin(dl / 2);
    return 2 * Math.asin(Math.min(1, Math.sqrt(s)));
  }

  /** Great-circle path a → b as n+1 [lon, lat] points. */
  function gcArc(a, b, n) {
    var d = angle(a, b);
    if (d < 1e-7) return [a.slice(), b.slice()];
    var p1 = a[1] * D2R;
    var l1 = a[0] * D2R;
    var p2 = b[1] * D2R;
    var l2 = b[0] * D2R;
    var sinD = Math.sin(d);
    var out = [];
    for (var i = 0; i <= n; i++) {
      var f = i / n;
      var A = Math.sin((1 - f) * d) / sinD;
      var B = Math.sin(f * d) / sinD;
      var x = A * Math.cos(p1) * Math.cos(l1) + B * Math.cos(p2) * Math.cos(l2);
      var y = A * Math.cos(p1) * Math.sin(l1) + B * Math.cos(p2) * Math.sin(l2);
      var z = A * Math.sin(p1) + B * Math.sin(p2);
      out.push([Math.atan2(y, x) * R2D, Math.atan2(z, Math.sqrt(x * x + y * y)) * R2D]);
    }
    return out;
  }

  /** Make longitudes continuous so a line never jumps across ±180°. */
  function unwrap(coords) {
    for (var i = 1; i < coords.length; i++) {
      var prev = coords[i - 1][0];
      var lon = coords[i][0];
      while (lon - prev > 180) lon -= 360;
      while (lon - prev < -180) lon += 360;
      coords[i][0] = lon;
    }
    return coords;
  }

  // ------------------------------------------------------------------
  // The sun
  // ------------------------------------------------------------------

  /** Sub-solar point + declination for a date (low-precision almanac). */
  function computeSun(date) {
    var d = (date.getTime() - Date.UTC(2000, 0, 1, 12)) / 86400000;
    var g = (357.529 + 0.98560028 * d) * D2R;
    var q = 280.459 + 0.98564736 * d;
    var L = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * D2R;
    var e = (23.439 - 0.00000036 * d) * D2R;
    var ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L));
    var dec = Math.asin(Math.sin(e) * Math.sin(L));
    var gmst = (((18.697374558 + 24.06570982441908 * d) % 24) + 24) % 24;
    return { dec: dec, lat: dec * R2D, lon: wrapLon(ra * R2D - gmst * 15) };
  }

  /** MapLibre light position ([radius, azimuth, polar]) that puts the
   *  atmosphere's lit side where the sun really is. */
  function lightFor(sun) {
    var lat = sun.lat * D2R;
    var lon = sun.lon * D2R;
    var x = -Math.sin(lon) * Math.cos(lat);
    var y = -Math.sin(lat);
    var z = -Math.cos(lon) * Math.cos(lat);
    var polar = Math.acos(z > 1 ? 1 : z < -1 ? -1 : z) * R2D;
    var az = Math.atan2(y, x) * R2D - 90;
    return [1.5, ((az % 360) + 360) % 360, polar];
  }

  var sun = computeSun(new Date());

  // ------------------------------------------------------------------
  // Night shade + city lights, generated per tile from the sun's position
  // ------------------------------------------------------------------

  function tileOf(url) {
    var m = /(\d+)\/(\d+)\/(\d+)/.exec(url.split('://')[1] || '');
    return m ? { z: +m[1], x: +m[2], y: +m[3] } : null;
  }

  function toPng(canvas) {
    return new Promise(function (resolve, reject) {
      canvas.toBlob(function (blob) {
        if (!blob) {
          reject(new Error('tile encode failed'));
          return;
        }
        blob.arrayBuffer().then(resolve, reject);
      }, 'image/png');
    });
  }

  /** Fills cosH[i] (per column) and returns per-row [sin·sinDec, cos·cosDec]. */
  function sunGrid(z, x, y, size) {
    var n = Math.pow(2, z);
    var cosH = new Float32Array(size);
    var rowA = new Float32Array(size);
    var rowB = new Float32Array(size);
    var sinDec = Math.sin(sun.dec);
    var cosDec = Math.cos(sun.dec);
    for (var i = 0; i < size; i++) {
      var lon = ((x + (i + 0.5) / size) / n) * 360 - 180;
      cosH[i] = Math.cos((lon - sun.lon) * D2R);
      var my = (y + (i + 0.5) / size) / n;
      var lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * my)));
      rowA[i] = Math.sin(lat) * sinDec;
      rowB[i] = Math.cos(lat) * cosDec;
    }
    return { cosH: cosH, rowA: rowA, rowB: rowB };
  }

  /** Night veil: transparent by day, deep navy by night, warm at the rim. */
  function drawNightTile(z, x, y) {
    var size = 128;
    var canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    var ctx = canvas.getContext('2d');
    var img = ctx.createImageData(size, size);
    var d = img.data;
    var g = sunGrid(z, x, y, size);
    var p = 0;
    for (var j = 0; j < size; j++) {
      for (var i = 0; i < size; i++) {
        var s = g.rowA[j] + g.rowB[j] * g.cosH[i]; // sin(sun altitude)
        var a = smooth((0.08 - s) / 0.3) * 0.74;
        var rim = 1 - Math.abs(s + 0.01) / 0.07;
        rim = rim > 0 ? rim * rim * 0.12 : 0;
        var r = 4;
        var gg = 9;
        var b = 24;
        if (rim > 0) {
          var ra = rim * (1 - a);
          var outA = a + ra;
          r = (r * a + 255 * ra) / outA;
          gg = (gg * a + 146 * ra) / outA;
          b = (b * a + 72 * ra) / outA;
          a = outA;
        }
        d[p++] = r;
        d[p++] = gg;
        d[p++] = b;
        d[p++] = a * 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    return canvas;
  }

  var lumaCache = new Map();

  /** Brightness of NASA's night-lights tile, as one byte per pixel. */
  function loadLights(z, x, y) {
    var key = z + '/' + x + '/' + y;
    var hit = lumaCache.get(key);
    if (hit) return hit;
    var job = new Promise(function (resolve, reject) {
      var img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = function () {
        try {
          var c = document.createElement('canvas');
          c.width = c.height = 256;
          var ctx = c.getContext('2d', { willReadFrequently: true });
          ctx.drawImage(img, 0, 0, 256, 256);
          var src = ctx.getImageData(0, 0, 256, 256).data;
          var luma = new Uint8Array(256 * 256);
          for (var i = 0, q = 0; i < luma.length; i++, q += 4) {
            // Lights are warm (red/green high); the dark-blue land wash is not.
            luma[i] = Math.max(0, (src[q] + src[q + 1]) / 2 - src[q + 2] * 0.35);
          }
          resolve(luma);
        } catch (err) {
          reject(err);
        }
      };
      img.onerror = function () {
        lumaCache.delete(key);
        reject(new Error('lights tile unavailable'));
      };
      img.src = CITY_LIGHTS.replace('{z}', z).replace('{y}', y).replace('{x}', x);
    });
    lumaCache.set(key, job);
    if (lumaCache.size > 320) lumaCache.delete(lumaCache.keys().next().value);
    return job;
  }

  /** City lights, visible only where it is actually night right now. */
  function drawLightsTile(z, x, y, luma) {
    var size = 256;
    var canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    var ctx = canvas.getContext('2d');
    var img = ctx.createImageData(size, size);
    var d = img.data;
    var g = sunGrid(z, x, y, size);
    var p = 0;
    var q = 0;
    for (var j = 0; j < size; j++) {
      for (var i = 0; i < size; i++, q++) {
        var v = luma[q];
        if (v < 32) {
          p += 4;
          continue;
        }
        var s = g.rowA[j] + g.rowB[j] * g.cosH[i];
        var night = smooth((-0.015 - s) / 0.15);
        if (night <= 0) {
          p += 4;
          continue;
        }
        var k = smooth((v - 32) / 175);
        d[p++] = 255;
        d[p++] = 188 + 52 * k;
        d[p++] = 104 + 96 * k;
        d[p++] = k * 0.94 * night * 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    return canvas;
  }

  var protocolsReady = false;
  function registerProtocols() {
    if (protocolsReady) return;
    protocolsReady = true;
    ML.addProtocol('pghome', function (params) {
      var key = params.url.replace('pghome://', '');
      var b64 = window.PlaneGlobeEarth && window.PlaneGlobeEarth[key];
      if (!b64) return Promise.reject(new Error('no bundled tile ' + key));
      var bin = atob(b64);
      var bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return Promise.resolve({ data: bytes.buffer });
    });
    ML.addProtocol('pgnight', function (params) {
      var t = tileOf(params.url);
      if (!t) return Promise.reject(new Error('bad tile'));
      return toPng(drawNightTile(t.z, t.x, t.y)).then(function (buf) {
        return { data: buf };
      });
    });
    ML.addProtocol('pglights', function (params) {
      var t = tileOf(params.url);
      if (!t) return Promise.reject(new Error('bad tile'));
      return loadLights(t.z, t.x, t.y)
        .then(function (luma) {
          return toPng(drawLightsTile(t.z, t.x, t.y, luma));
        })
        .then(function (buf) {
          return { data: buf };
        });
    });
  }

  // ------------------------------------------------------------------
  // Stars
  // ------------------------------------------------------------------

  function makeStars(root) {
    var space = document.createElement('div');
    space.className = 'pg-space';
    root.appendChild(space);

    var el = document.createElement('div');
    el.className = 'pg-stars';
    root.appendChild(el);

    var size = 720;
    var c = document.createElement('canvas');
    c.width = c.height = size;
    var ctx = c.getContext('2d');
    var seed = 20261128;
    var rnd = function () {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (var i = 0; i < 620; i++) {
      var x = rnd() * size;
      var y = rnd() * size;
      var m = rnd();
      var r = m > 0.988 ? 1.35 : m > 0.92 ? 0.95 : 0.55;
      var a = 0.22 + rnd() * 0.6;
      var tint = rnd();
      var rgb = tint > 0.87 ? '255,218,178' : tint < 0.22 ? '176,208,255' : '255,255,255';
      if (m > 0.988) {
        var halo = ctx.createRadialGradient(x, y, 0, x, y, 5);
        halo.addColorStop(0, 'rgba(' + rgb + ',0.32)');
        halo.addColorStop(1, 'rgba(' + rgb + ',0)');
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(x, y, 5, 0, 6.2832);
        ctx.fill();
      }
      ctx.fillStyle = 'rgba(' + rgb + ',' + a.toFixed(2) + ')';
      ctx.beginPath();
      ctx.arc(x, y, r, 0, 6.2832);
      ctx.fill();
    }
    el.style.backgroundImage = 'url(' + c.toDataURL('image/png') + ')';
    el.style.backgroundSize = size / 2 + 'px ' + size / 2 + 'px';
    return el;
  }

  // ------------------------------------------------------------------
  // Aircraft artwork (drawn once on a canvas, nose up, 64-unit design box)
  // ------------------------------------------------------------------

  function poly(pts, mirrored) {
    var p = new Path2D();
    for (var i = 0; i < pts.length; i++) {
      var x = mirrored ? 64 - pts[i][0] : pts[i][0];
      if (i === 0) p.moveTo(x, pts[i][1]);
      else p.lineTo(x, pts[i][1]);
    }
    p.closePath();
    return p;
  }

  function pod(x, y, w, h, mirrored) {
    var p = new Path2D();
    var r = w / 2;
    if (mirrored) x = 64 - x - w;
    p.moveTo(x + r, y);
    p.arc(x + r, y + r, r, -Math.PI / 2, 0);
    p.lineTo(x + w, y + h - r);
    p.arc(x + r, y + h - r, r, 0, Math.PI);
    p.lineTo(x, y + r);
    p.arc(x + r, y + r, r, Math.PI, Math.PI * 1.5);
    p.closePath();
    return p;
  }

  function cigar(half, nose, tail, shoulder) {
    var p = new Path2D();
    p.moveTo(32, nose);
    p.bezierCurveTo(32 + half * 0.7, nose + 2.4, 32 + half, nose + shoulder * 0.55, 32 + half, nose + shoulder);
    p.lineTo(32 + half, tail - 13);
    p.bezierCurveTo(32 + half, tail - 6, 32 + half * 0.4, tail - 2.2, 32, tail);
    p.bezierCurveTo(32 - half * 0.4, tail - 2.2, 32 - half, tail - 6, 32 - half, tail - 13);
    p.lineTo(32 - half, nose + shoulder);
    p.bezierCurveTo(32 - half, nose + shoulder * 0.55, 32 - half * 0.7, nose + 2.4, 32, nose);
    p.closePath();
    return p;
  }

  function both(list, pts) {
    list.push(poly(pts, false), poly(pts, true));
  }

  /** The solid parts of each silhouette. */
  function shapeParts(kind) {
    var parts = [];
    if (kind === 'jet') {
      both(parts, [[34.6, 23.5], [58.8, 38.6], [58.8, 42.6], [34.6, 35.6]]);
      both(parts, [[34, 49.6], [44.6, 57], [44.6, 59.8], [34, 56]]);
      parts.push(pod(41.6, 24.2, 4.4, 9.2, false), pod(41.6, 24.2, 4.4, 9.2, true));
      parts.push(cigar(3.5, 2.5, 61, 12));
    } else if (kind === 'heavy') {
      both(parts, [[35.6, 21.5], [61.6, 39.8], [61.6, 44.4], [35.6, 35.8]]);
      both(parts, [[35, 49.8], [47.2, 58], [47.2, 61], [35, 56.6]]);
      parts.push(pod(40.6, 21.8, 4.4, 9.4, false), pod(40.6, 21.8, 4.4, 9.4, true));
      parts.push(pod(49.4, 28, 4.2, 9, false), pod(49.4, 28, 4.2, 9, true));
      parts.push(cigar(4.4, 1.5, 62.5, 13));
    } else if (kind === 'bizjet') {
      both(parts, [[34, 28.5], [54.4, 41.4], [54.4, 44.8], [34, 38.4]]);
      both(parts, [[33, 52.4], [43, 58.2], [43, 60.8], [33, 57.6]]);
      parts.push(pod(35.2, 41, 3.8, 9, false), pod(35.2, 41, 3.8, 9, true));
      parts.push(cigar(2.9, 4, 60.5, 12));
    } else if (kind === 'prop') {
      both(parts, [[34.4, 21.6], [59.4, 23.6], [59.4, 28.4], [34.4, 30.8]]);
      both(parts, [[33.4, 50.6], [42.6, 52.4], [42.6, 56], [33.4, 56.4]]);
      parts.push(poly([[26.4, 6.4], [37.6, 6.4], [37.6, 8], [26.4, 8]], false));
      parts.push(cigar(3.2, 6.5, 59.5, 9));
    } else if (kind === 'heli') {
      var body = new Path2D();
      body.ellipse(32, 27, 6.2, 10.5, 0, 0, Math.PI * 2);
      parts.push(body);
      parts.push(poly([[30.9, 35], [33.1, 35], [32.7, 56], [31.3, 56]], false));
      parts.push(poly([[26.6, 53.6], [37.4, 53.6], [37.4, 56], [26.6, 56]], false));
    } else if (kind === 'fighter') {
      parts.push(
        poly(
          [
            [32, 2.5], [34.4, 13], [36.2, 26], [53.4, 43.4], [53.4, 47.6], [37.8, 45.4],
            [36.8, 52], [43.6, 57.2], [43.6, 60.4], [32, 58.2], [20.4, 60.4], [20.4, 57.2],
            [27.2, 52], [26.2, 45.4], [10.6, 47.6], [10.6, 43.4], [27.8, 26], [29.6, 13],
          ],
          false
        )
      );
    } else {
      var sq = new Path2D();
      sq.arc(32, 32, 9, 0, Math.PI * 2);
      parts.push(sq);
    }
    return parts;
  }

  var ICON_PX = 152; // 64 design units ×2, plus room for glow
  var ICON_PAD = 12;

  function iconContext() {
    var c = document.createElement('canvas');
    c.width = c.height = ICON_PX;
    var ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.translate(ICON_PAD, ICON_PAD);
    ctx.scale(2, 2);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    return ctx;
  }

  function finish(ctx) {
    return ctx.getImageData(0, 0, ICON_PX, ICON_PX);
  }

  function drawRotor(ctx, color) {
    ctx.save();
    ctx.strokeStyle = 'rgba(3,10,24,0.55)';
    ctx.lineWidth = 3.6;
    ctx.beginPath();
    ctx.arc(32, 27, 21, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.6;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(32, 27, 21, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 0.9;
    ctx.lineWidth = 1.7;
    ctx.beginPath();
    ctx.moveTo(17.2, 12.2);
    ctx.lineTo(46.8, 41.8);
    ctx.moveTo(46.8, 12.2);
    ctx.lineTo(17.2, 41.8);
    ctx.stroke();
    ctx.restore();
  }

  /** A coloured aircraft: soft drop shadow, dark keyline, lit body. */
  function aircraftIcon(kind, color, selected) {
    var ctx = iconContext();
    var parts = shapeParts(kind);
    var i;

    if (selected) {
      ctx.save();
      ctx.shadowColor = color;
      ctx.shadowBlur = 20;
      ctx.fillStyle = color;
      for (i = 0; i < parts.length; i++) ctx.fill(parts[i]);
      for (i = 0; i < parts.length; i++) ctx.fill(parts[i]);
      ctx.restore();
    }

    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.6)';
    ctx.shadowBlur = 7;
    ctx.shadowOffsetY = 2.5;
    ctx.strokeStyle = 'rgba(3,10,24,0.96)';
    ctx.lineWidth = selected ? 3.4 : 3;
    for (i = 0; i < parts.length; i++) ctx.stroke(parts[i]);
    ctx.restore();

    if (kind === 'heli') drawRotor(ctx, selected ? '#FFFFFF' : color);

    var grad = ctx.createLinearGradient(8, 0, 56, 0);
    if (selected) {
      grad.addColorStop(0, color);
      grad.addColorStop(0.5, '#FFFFFF');
      grad.addColorStop(1, color);
    } else {
      grad.addColorStop(0, color);
      grad.addColorStop(0.5, 'rgba(255,255,255,0.0)');
      grad.addColorStop(1, color);
      ctx.fillStyle = color;
      for (i = 0; i < parts.length; i++) ctx.fill(parts[i]);
      grad = ctx.createLinearGradient(22, 0, 42, 0);
      grad.addColorStop(0, 'rgba(255,255,255,0)');
      grad.addColorStop(0.5, 'rgba(255,255,255,0.55)');
      grad.addColorStop(1, 'rgba(255,255,255,0)');
    }
    ctx.fillStyle = grad;
    for (i = 0; i < parts.length; i++) ctx.fill(parts[i]);
    return finish(ctx);
  }

  /** The blurred ground shadow an airborne aircraft casts. */
  function shadowIcon(kind) {
    var ctx = iconContext();
    var parts = shapeParts(kind);
    ctx.shadowColor = 'rgba(0,0,0,0.5)';
    ctx.shadowBlur = 9;
    ctx.shadowOffsetX = 4000;
    ctx.translate(-2000, 0); // paint off-canvas; only the blurred shadow lands
    ctx.fillStyle = '#000';
    for (var i = 0; i < parts.length; i++) ctx.fill(parts[i]);
    return finish(ctx);
  }

  function cityDot() {
    var c = document.createElement('canvas');
    c.width = c.height = 20;
    var ctx = c.getContext('2d');
    ctx.beginPath();
    ctx.arc(10, 10, 5.4, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(4,10,24,0.85)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(10, 10, 3.2, 0, Math.PI * 2);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    return ctx.getImageData(0, 0, 20, 20);
  }

  function airportDot() {
    var c = document.createElement('canvas');
    c.width = c.height = 36;
    var ctx = c.getContext('2d');
    ctx.beginPath();
    ctx.arc(18, 18, 13, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(6,14,30,0.86)';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(255,255,255,0.75)';
    ctx.stroke();
    ctx.translate(18, 18);
    ctx.scale(0.3, 0.3);
    ctx.translate(-32, -32);
    ctx.fillStyle = '#FFFFFF';
    var parts = shapeParts('jet');
    for (var i = 0; i < parts.length; i++) ctx.fill(parts[i]);
    return ctx.getImageData(0, 0, 36, 36);
  }

  /** Stretchable dark-glass capsule that sits behind important labels. */
  function pillImage() {
    var w = 44;
    var h = 32;
    var c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    var ctx = c.getContext('2d');
    var r = 14;
    ctx.beginPath();
    ctx.moveTo(r + 1, 1);
    ctx.lineTo(w - r - 1, 1);
    ctx.arc(w - r - 1, r + 1, r, -Math.PI / 2, 0);
    ctx.lineTo(w - 1, h - r - 1);
    ctx.arc(w - r - 1, h - r - 1, r, 0, Math.PI / 2);
    ctx.lineTo(r + 1, h - 1);
    ctx.arc(r + 1, h - r - 1, r, Math.PI / 2, Math.PI);
    ctx.lineTo(1, r + 1);
    ctx.arc(r + 1, r + 1, r, Math.PI, Math.PI * 1.5);
    ctx.closePath();
    ctx.fillStyle = 'rgba(6,13,28,0.84)';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.stroke();
    return {
      image: ctx.getImageData(0, 0, w, h),
      options: { pixelRatio: 2, stretchX: [[16, 28]], stretchY: [[15, 17]], content: [12, 6, 32, 26] },
    };
  }

  /** Animated selection ring (MapLibre re-renders it every frame). */
  function pulseImage(map) {
    var size = 220;
    var canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    var ctx = canvas.getContext('2d', { willReadFrequently: true });
    return {
      width: size,
      height: size,
      data: new Uint8Array(size * size * 4),
      render: function () {
        // 30 fps is plenty for a slow pulse and halves the GPU work while
        // a flight is selected (the map would otherwise redraw every frame).
        var nowMs = performance.now();
        if (nowMs - (this.last || 0) < 32) {
          if (!this.pending) {
            this.pending = true;
            var self = this;
            setTimeout(function () {
              self.pending = false;
              map.triggerRepaint();
            }, 32);
          }
          return false;
        }
        this.last = nowMs;
        var t = (nowMs % 2000) / 2000;
        var mid = size / 2;
        ctx.clearRect(0, 0, size, size);
        for (var k = 0; k < 2; k++) {
          var f = (t + k * 0.5) % 1;
          ctx.beginPath();
          ctx.arc(mid, mid, 40 + 64 * f, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(122,238,255,' + (0.62 * (1 - f) * (1 - f)).toFixed(3) + ')';
          ctx.lineWidth = 3.2;
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.arc(mid, mid, 42, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(255,255,255,0.85)';
        ctx.lineWidth = 2.6;
        ctx.stroke();
        this.data = ctx.getImageData(0, 0, size, size).data;
        return true;
      },
    };
  }

  // ------------------------------------------------------------------
  // Which silhouette is this aircraft?
  // ------------------------------------------------------------------

  var HELI = /^(H\d\d|EC\d\d|EC\d\d\d|AS\d\d|AS\d\d\d|A1\d\d|B0\d|B4\d\d|B21\d|R22|R44|R66|S\d\d|MI\d+|UH\d+|CH\d+|AH\d+|NH90|EH10|AW\d\d\d|LYNX|PUMA|G2CA|H500|MD\d\d)$/;
  var FIGHTER = /^(F1[4568]|F22|F35|F18[HS]?|A10|EUFI|TOR|RFAL|MIR2|M2K[CDN]?|SU\d\d|MG\d\d|JAS39|GRIP|HAWK|T38|F5|AJET|L39|B1|B2|TEX2|PC21|PC9|T6)$/;
  var HEAVY = /^(B74\w|B77\w|B78\w|A33\w|A34\w|A35\w|A38\w|B76\w|MD11|DC10|IL96|IL76|A124|A225|C17|C5M?|K35\w|KC10|E3\w+|E6|B52|A400|C130|C30J|IL62|B703|A30\w|A310)$/;
  var BIZ = /^(GLF\w|GL\dT|GLEX|G\d\d\d|CL\d\d|C5\d\w|C6\d\w|C7\d\w|C25\w|C68A|LJ\d\d|FA\dX|FA\d\d|F2TH|F900|E5\dP|E35L|E75L|H25\w|HA4T|PC24|PRM1|SF50|GALX|ASTR|BE40|EA50|HDJT)$/;
  var PROP = /^(C1\d\d|C2\d\d|C3\d\d|C4\d\d|P28\w|PA\d\d|SR2\d|DA\d\d|BE\d\w|B350|PC12|PC6T|TBM\d|M20\w|AT[47]\w|DH8\w|DHC\d|SF34|E120|JS\d\d|SW\d|L410|AN\d+|C208|PA\d\dT|P46T|TB\d\d|RV\d+|DR40|ULAC|GLID|C295|CN35|P3|P8|E2|C2)$/;

  function pickShape(a) {
    var cat = a.cat || '';
    var type = (a.type || '').toUpperCase();
    if (cat === 'C1' || cat === 'C2' || cat === 'C3') return 'ground';
    if (cat === 'A7' || HELI.test(type)) return 'heli';
    if (FIGHTER.test(type) || cat === 'A6') return a.cls === 2 || FIGHTER.test(type) ? 'fighter' : 'bizjet';
    if (cat === 'A5' || HEAVY.test(type)) return 'heavy';
    if (BIZ.test(type) || a.cls === 1) return 'bizjet';
    if (PROP.test(type) || cat === 'A1' || cat === 'B1' || cat === 'B4') return 'prop';
    return 'jet';
  }

  // ------------------------------------------------------------------
  // Decluttering
  // ------------------------------------------------------------------

  /** Stable 0..1 number from a string (same aircraft → same value). */
  function hash01(str) {
    var h = 2166136261;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return ((h >>> 0) % 100000) / 100000;
  }

  /**
   * Over busy airspace there are more aircraft than pixels. Split the view
   * into cells about cellPx wide and let ONE aircraft per cell be drawn at
   * full size (a.v = 1); the rest stay small, so density still shows without
   * the map turning into a white carpet. The choice is stable (rarer
   * classes first, then a fixed per-aircraft order) and the grid only
   * changes every half zoom level, so icons do not flicker as things move.
   */
  function promote(list, positions, zoom, cellPx) {
    var zq = Math.round(zoom * 2) / 2;
    var cell = (cellPx * 360) / (512 * Math.pow(2, zq));
    var best = new Map();
    for (var i = 0; i < list.length; i++) {
      var a = list[i];
      a.v = 0;
      if (a.og) continue;
      var p = positions[i];
      var lat = p[1] > 84 ? 84 : p[1] < -84 ? -84 : p[1];
      var my = Math.log(Math.tan(Math.PI / 4 + (lat * D2R) / 2)) * R2D;
      var key = Math.floor(p[0] / cell) + ':' + Math.floor(my / cell);
      var cur = best.get(key);
      if (!cur || a.pri < cur.pri) best.set(key, a);
    }
    best.forEach(function (a) {
      a.v = 1;
    });
  }

  // ------------------------------------------------------------------
  // Map style
  // ------------------------------------------------------------------

  var NAME = ['coalesce', ['get', 'name_en'], ['get', 'name:en'], ['get', 'name:latin'], ['get', 'name']];
  /** The label tiles class oceans as "sea"; tell them apart by name. */
  var IS_OCEAN = ['in', 'Ocean', ['to-string', NAME]];
  var HALO = 'rgba(3,9,22,0.82)';

  function baseStyle() {
    return {
      version: 8,
      projection: { type: 'globe' },
      glyphs: GLYPHS,
      light: { anchor: 'map', position: lightFor(sun) },
      sky: {
        'sky-color': '#0a1c40',
        'horizon-color': '#6f9fe0',
        'fog-color': '#0a1730',
        'sky-horizon-blend': 0.75,
        'horizon-fog-blend': 0.6,
        'fog-ground-blend': 0.45,
        'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 4, 1, 6.5, 0.45, 8.5, 0],
      },
      sources: Object.assign(
        HOME_TILES ? { home: { type: 'raster', tiles: [HOME_TILES], tileSize: 256, maxzoom: 2 } } : {},
        {
        orbit: {
          type: 'raster',
          tiles: [BLUE_MARBLE],
          tileSize: 256,
          maxzoom: 8,
          attribution: 'NASA Blue Marble &amp; Black Marble (GIBS)',
        },
        imagery: {
          type: 'raster',
          tiles: [ESRI_IMAGERY],
          tileSize: 256,
          maxzoom: 19,
          attribution: 'Imagery © Esri, Maxar, Earthstar Geographics',
        },
        night: { type: 'raster', tiles: ['pgnight://{z}/{x}/{y}?v=0'], tileSize: 256, maxzoom: 3 },
        lights: { type: 'raster', tiles: ['pglights://{z}/{x}/{y}?v=0'], tileSize: 256, maxzoom: 6 },
        places: {
          type: 'vector',
          url: LABEL_TILES,
          attribution:
            '<a href="https://openfreemap.org">OpenFreeMap</a> © <a href="https://www.openmaptiles.org/">OpenMapTiles</a> © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
        },
        }
      ),
      layers: [
        { id: 'deep', type: 'background', paint: { 'background-color': '#04122b' } },
      ].concat(
        HOME_TILES
          ? [
              {
                id: 'home',
                type: 'raster',
                source: 'home',
                maxzoom: 6,
                paint: {
                  'raster-saturation': 0.18,
                  'raster-contrast': 0.1,
                  'raster-fade-duration': 0,
                  'raster-resampling': 'linear',
                },
              },
            ]
          : [],
        [
        {
          id: 'orbit',
          type: 'raster',
          source: 'orbit',
          maxzoom: 7.2,
          paint: {
            'raster-saturation': 0.18,
            'raster-contrast': 0.1,
            'raster-fade-duration': 250,
          },
        },
        {
          id: 'imagery',
          type: 'raster',
          source: 'imagery',
          minzoom: 4.4,
          paint: {
            'raster-opacity': ['interpolate', ['linear'], ['zoom'], 4.4, 0, 6, 1],
            'raster-saturation': 0.12,
            'raster-contrast': 0.06,
            'raster-fade-duration': 250,
          },
        },
        {
          id: 'night',
          type: 'raster',
          source: 'night',
          paint: { 'raster-fade-duration': 0, 'raster-resampling': 'linear' },
        },
        {
          id: 'lights',
          type: 'raster',
          source: 'lights',
          maxzoom: 9.5,
          paint: {
            'raster-opacity': ['interpolate', ['linear'], ['zoom'], 0, 1, 7, 1, 9.5, 0],
            'raster-fade-duration': 300,
            'raster-resampling': 'linear',
          },
        },

        // ---- borders ----
        {
          id: 'border-country',
          type: 'line',
          source: 'places',
          'source-layer': 'boundary',
          filter: ['all', ['==', ['get', 'admin_level'], 2], ['!=', ['get', 'maritime'], 1]],
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint: {
            'line-color': '#FFFFFF',
            'line-opacity': ['interpolate', ['linear'], ['zoom'], 0.6, 0.22, 3, 0.42, 8, 0.6],
            'line-width': ['interpolate', ['linear'], ['zoom'], 1, 0.5, 5, 1, 10, 1.8],
          },
        },
        {
          id: 'border-state',
          type: 'line',
          source: 'places',
          'source-layer': 'boundary',
          minzoom: 3.6,
          filter: ['all', ['==', ['get', 'admin_level'], 4], ['!=', ['get', 'maritime'], 1]],
          paint: {
            'line-color': '#FFFFFF',
            'line-opacity': ['interpolate', ['linear'], ['zoom'], 3.6, 0, 5, 0.26],
            'line-width': 0.7,
            'line-dasharray': [3, 2.6],
          },
        },

        // ---- labels ----
        {
          id: 'label-sea',
          type: 'symbol',
          source: 'places',
          'source-layer': 'water_name',
          minzoom: 3.4,
          filter: ['!', IS_OCEAN],
          layout: {
            'text-field': NAME,
            'text-font': ['Noto Sans Italic'],
            'text-size': ['interpolate', ['linear'], ['zoom'], 3.4, 10.5, 8, 14],
            'text-letter-spacing': 0.16,
            'text-max-width': 6,
            'text-line-height': 1.3,
            'text-padding': 8,
            'text-pitch-alignment': 'map',
          },
          paint: {
            'text-color': 'rgba(176,214,255,0.7)',
            'text-halo-color': 'rgba(2,12,34,0.5)',
            'text-halo-width': 1,
          },
        },
        {
          id: 'label-ocean',
          type: 'symbol',
          source: 'places',
          'source-layer': 'water_name',
          maxzoom: 7,
          filter: IS_OCEAN,
          layout: {
            'text-field': NAME,
            'text-font': ['Noto Sans Italic'],
            'text-size': ['interpolate', ['linear'], ['zoom'], 1, 12.5, 5, 19],
            'text-letter-spacing': 0.3,
            'text-max-width': 5,
            'text-line-height': 1.35,
            'text-padding': 12,
            'text-pitch-alignment': 'map',
          },
          paint: {
            'text-color': 'rgba(186,220,255,0.72)',
            'text-halo-color': 'rgba(2,12,34,0.45)',
            'text-halo-width': 1,
          },
        },
        {
          id: 'label-state',
          type: 'symbol',
          source: 'places',
          'source-layer': 'place',
          minzoom: 4.2,
          maxzoom: 8,
          filter: ['in', ['get', 'class'], ['literal', ['state', 'province']]],
          layout: {
            'text-field': NAME,
            'text-font': ['Noto Sans Regular'],
            'text-size': ['interpolate', ['linear'], ['zoom'], 4.2, 9.5, 7, 12.5],
            'text-transform': 'uppercase',
            'text-letter-spacing': 0.16,
            'text-max-width': 7,
            'text-padding': 6,
            'text-pitch-alignment': 'map',
          },
          paint: {
            'text-color': 'rgba(232,240,252,0.66)',
            'text-halo-color': 'rgba(3,9,22,0.7)',
            'text-halo-width': 1.1,
          },
        },
        {
          id: 'label-town',
          type: 'symbol',
          source: 'places',
          'source-layer': 'place',
          minzoom: 8.2,
          filter: ['in', ['get', 'class'], ['literal', ['town', 'village', 'suburb']]],
          layout: {
            'text-field': NAME,
            'text-font': ['Noto Sans Regular'],
            'text-size': ['interpolate', ['linear'], ['zoom'], 8.2, 10.5, 13, 13.5],
            'text-max-width': 8,
            'symbol-sort-key': ['coalesce', ['get', 'rank'], 20],
          },
          paint: {
            'text-color': 'rgba(240,245,255,0.88)',
            'text-halo-color': HALO,
            'text-halo-width': 1.25,
          },
        },
        {
          id: 'label-airport',
          type: 'symbol',
          source: 'places',
          'source-layer': 'aerodrome_label',
          minzoom: 6.2,
          filter: [
            'all',
            ['has', 'iata'],
            ['any', ['==', ['get', 'class'], 'international'], ['>=', ['zoom'], 8.5]],
          ],
          layout: {
            'icon-image': 'pg-airport',
            'icon-size': ['interpolate', ['linear'], ['zoom'], 6.2, 0.62, 10, 0.9],
            'icon-allow-overlap': false,
            'text-field': [
              'step', ['zoom'],
              ['format', ['get', 'iata'], {}],
              10.5,
              ['format', ['get', 'iata'], {}, '\n', {}, NAME, { 'font-scale': 0.78 }],
            ],
            'text-font': ['Noto Sans Bold'],
            'text-size': 11,
            'text-letter-spacing': 0.08,
            'text-anchor': 'top',
            'text-offset': [0, 0.85],
            'text-max-width': 9,
            'text-optional': true,
          },
          paint: {
            'text-color': '#BFEFFF',
            'text-halo-color': HALO,
            'text-halo-width': 1.3,
          },
        },
        {
          id: 'label-city',
          type: 'symbol',
          source: 'places',
          'source-layer': 'place',
          minzoom: 3,
          filter: [
            'all',
            ['==', ['get', 'class'], 'city'],
            [
              '<=',
              ['coalesce', ['get', 'rank'], 12],
              ['step', ['zoom'], 2, 4, 3, 5, 5, 6, 7, 7, 30],
            ],
          ],
          layout: {
            'icon-image': 'pg-city',
            'icon-size': ['interpolate', ['linear'], ['zoom'], 3, 0.62, 8, 0.9],
            'text-field': NAME,
            'text-font': ['Noto Sans Bold'],
            'text-size': [
              'interpolate', ['linear'], ['zoom'],
              3, 10.5,
              6, ['step', ['coalesce', ['get', 'rank'], 12], 14, 4, 12.5, 7, 11.5],
              11, ['step', ['coalesce', ['get', 'rank'], 12], 19, 4, 17, 7, 15],
            ],
            'text-variable-anchor': ['left', 'right', 'top', 'bottom'],
            'text-radial-offset': 0.55,
            'text-justify': 'auto',
            'text-max-width': 8,
            'symbol-sort-key': ['coalesce', ['get', 'rank'], 12],
          },
          paint: {
            'text-color': '#FFFFFF',
            'text-halo-color': HALO,
            'text-halo-width': 1.4,
            'text-halo-blur': 0.4,
          },
        },
        {
          id: 'label-country',
          type: 'symbol',
          source: 'places',
          'source-layer': 'place',
          maxzoom: 8.6,
          filter: [
            'all',
            ['==', ['get', 'class'], 'country'],
            ['<=', ['coalesce', ['get', 'rank'], 6], ['step', ['zoom'], 1, 2.5, 2, 3.4, 3, 4.2, 6]],
          ],
          layout: {
            'text-field': NAME,
            'text-font': ['Noto Sans Bold'],
            'text-size': [
              'interpolate', ['linear'], ['zoom'],
              1, 10.5,
              3, ['step', ['coalesce', ['get', 'rank'], 6], 14.5, 2, 12.5, 3, 11.5],
              6, ['step', ['coalesce', ['get', 'rank'], 6], 22, 2, 19, 3, 16],
            ],
            'text-transform': 'uppercase',
            'text-letter-spacing': 0.2,
            'text-max-width': 7,
            'text-line-height': 1.25,
            'text-padding': ['interpolate', ['linear'], ['zoom'], 1, 11, 4, 5],
            'text-pitch-alignment': 'map',
            'symbol-sort-key': ['coalesce', ['get', 'rank'], 6],
          },
          paint: {
            'text-color': 'rgba(255,255,255,0.96)',
            'text-halo-color': 'rgba(3,9,22,0.78)',
            'text-halo-width': 1.5,
            'text-halo-blur': 0.5,
          },
        },
        ]
      ),
    };
  }

  // ------------------------------------------------------------------
  // The globe
  // ------------------------------------------------------------------

  function create(container, options) {
    options = options || {};
    var sink =
      options.onEvent ||
      function () {
        /* no host */
      };
    var emit = options.json
      ? function (e) {
          sink(JSON.stringify(e));
        }
      : sink;

    registerProtocols();
    container.classList.add('pg-root');
    var starsEl = makeStars(container);
    var space = container.querySelector('.pg-space');
    var mapEl = document.createElement('div');
    mapEl.className = 'pg-map';
    container.appendChild(mapEl);

    // Open on the sunlit side with dusk in view: the planet at its best.
    var startCenter = options.center || [wrapLon(sun.lon + 42), 22];

    /** Zoom at which the whole planet sits comfortably in the viewport. */
    function orbitZoom(lat) {
      var w = container.clientWidth || window.innerWidth || 390;
      var h = container.clientHeight || window.innerHeight || 780;
      var diameter = Math.min(w * 0.95, h * 0.86);
      return Math.log2((diameter * Math.PI * Math.cos((lat || 0) * D2R)) / 512);
    }

    var map = new ML.Map({
      container: mapEl,
      style: baseStyle(),
      center: startCenter,
      zoom: orbitZoom(startCenter[1]),
      minZoom: 0.6,
      maxZoom: 16.5,
      maxPitch: 72,
      attributionControl: false,
      dragRotate: true,
      touchPitch: true,
      fadeDuration: 0,
      canvasContextAttributes: { antialias: true },
      // A 3x iPhone screen at full resolution is ~2.25x the pixels of 2x for
      // little visible gain, and the web view has a hard, unpublished memory
      // ceiling. Cap the drawing buffer at 2x.
      pixelRatio: Math.min(window.devicePixelRatio || 1, options.maxPixelRatio || 2),
      // Hosts with room to spare (the website) can raise this; MapLibre
      // still clamps it to what the GPU's drawing buffer allows.
      maxCanvasSize: options.maxCanvasSize || [4096, 4096],
      // Keep cached tiles for 3 zoom levels instead of 5.
      maxTileCacheZoomLevels: options.maxTileCacheZoomLevels || 3,
    });
    map.addControl(new ML.AttributionControl({ compact: true }), 'bottom-left');
    // Credits stay one tap away (the ⓘ button) instead of lying across the UI.
    var collapseCredits = function () {
      var el = mapEl.querySelector('.maplibregl-ctrl-attrib');
      if (!el) return;
      el.removeAttribute('open');
      el.classList.remove('maplibregl-compact-show');
    };
    map.once('load', collapseCredits);
    map.once('idle', collapseCredits);
    map.touchZoomRotate.enableRotation();

    // Tell the host about map trouble (failed tiles, lost context…), capped
    // so one bad tile server cannot flood the log.
    var errorsReported = 0;
    var lostTimer = 0;
    map.on('webglcontextlost', function () {
      emit({ t: 'log', msg: 'webgl context lost' });
      clearTimeout(lostTimer);
      lostTimer = setTimeout(function () {
        emit({ t: 'log', msg: 'webgl context not restored — restarting the globe' });
        if (options.onFatal) options.onFatal('webgl context lost');
      }, 4000);
    });
    map.on('webglcontextrestored', function () {
      clearTimeout(lostTimer);
      emit({ t: 'log', msg: 'webgl context restored' });
    });

    map.on('error', function (e) {
      if (errorsReported >= 12) return;
      errorsReported++;
      var err = e && e.error;
      emit({ t: 'log', msg: 'map error: ' + ((err && (err.message || err.status)) || 'unknown') });
    });

    // ---- state ----
    var planes = new Map();
    var ready = false;
    var destroyed = false;
    var raf = 0;

    var selectedHex = null;
    var routeInfo = null; // { hex, origin, dest, track }
    var following = false;
    var gesture = false;
    // Screen space the app covers while a flight is selected (its card),
    // so the aircraft and its route are centred in what is still visible.
    var NO_PAD = { top: 0, bottom: 0, left: 0, right: 0 };
    var selPad = { top: 0, bottom: 0, left: 0, right: 0 };
    function pad() {
      return selectedHex ? selPad : NO_PAD;
    }

    var spin = options.spin !== false;
    var SPIN_FOR_MS = 120000;
    var spinUntil = performance.now() + SPIN_FOR_MS;
    var lastTouch = 0;
    var lastFrame = 0;

    var farDirty = true;
    var lastFar = 0;
    var nearShown = false;
    var lastNear = 0;
    var lastSel = 0;
    var candidates = [];
    var candDirty = true;
    var lastCand = 0;
    var lastView = 0;
    var tileVersion = 0;
    var lastSun = Date.now();
    // Main-thread cost of the last update of each kind, in ms (see stats()).
    var cost = { far: 0, near: 0, selected: 0 };

    // Pro traffic filter: aircraft classes to leave off the map.
    var hiddenCls = {};
    function shown(a) {
      if (a.hex === selectedHex) return true;
      // Airport service vehicles (ADS-B categories C1–C3) are not aircraft:
      // they crowd airports and steal taps, so they stay off the map.
      if (a.shape === 'ground') return false;
      return !hiddenCls[a.cls];
    }

    // Aircraft squawking 7500/7600/7700, drawn with a red halo at every zoom.
    var emergencies = new Set();
    var lastEm = 0;
    var emShown = false;
    function pushEmergencies(now) {
      lastEm = now;
      var feats = [];
      emergencies.forEach(function (hex) {
        var a = planes.get(hex);
        if (!a || !shown(a)) return;
        feats.push({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: posAt(a, now) },
          properties: { x: a.hex, sq: 'SQK ' + (a.sq || '') },
        });
      });
      if (feats.length || emShown) {
        setData('em', { type: 'FeatureCollection', features: feats });
        emShown = feats.length > 0;
      }
    }

    function setData(id, data) {
      var src = map.getSource(id);
      if (src) src.setData(data);
    }

    // ---- positions ----

    function reckon(a, now) {
      var dt = (now - a.t) / 1000;
      if (a.og || !(a.gs > 40) || a.trk === null || dt <= 0) return [a.lon, a.lat];
      if (dt > MAX_EXTRAPOLATE_S) dt = MAX_EXTRAPOLATE_S;
      return destPoint(a.lat, a.lon, a.trk, a.gs * KT_TO_MS * dt);
    }

    /** Where to draw the aircraft right now (dead-reckoned + eased). */
    function posAt(a, now) {
      var p = reckon(a, now);
      if (a.et) {
        var k = 1 - (now - a.et) / BLEND_MS;
        if (k > 0) {
          k = k * k * (3 - 2 * k);
          p[0] += a.ex * k;
          p[1] += a.ey * k;
        } else {
          a.et = 0;
        }
      }
      return p;
    }

    function ingest(msg) {
      var now = performance.now();
      var list = msg.list || [];
      var seen = msg.full ? new Set() : null;
      for (var i = 0; i < list.length; i++) {
        var r = list[i];
        var hex = r[0];
        if (seen) seen.add(hex);
        var a = planes.get(hex);
        var t = now - (r[11] || 0);
        var old = a ? posAt(a, now) : null;
        if (!a) {
          a = { hex: hex, ex: 0, ey: 0, et: 0 };
          planes.set(hex, a);
        } else if (t < a.t - 500) {
          continue; // an older fix than the one we already have
        }
        a.lat = r[1];
        a.lon = r[2];
        a.trk = typeof r[3] === 'number' ? r[3] : null;
        a.gs = r[4] || 0;
        a.alt = typeof r[5] === 'number' ? r[5] : null;
        a.og = !!r[6];
        a.cls = r[7] | 0;
        a.cs = r[8] || null;
        a.type = r[9] || null;
        a.cat = r[10] || null;
        a.t = t;
        a.shape = pickShape(a);
        a.img = 'pg-' + a.shape + '-' + a.cls;
        a.k = SHAPE_SCALE[a.shape];
        a.em = r[12] ? 1 : 0;
        a.sq = r[13] || null;
        if (a.em) emergencies.add(hex);
        else emergencies.delete(hex);
        // military, then private, then commercial, then general
        a.pri = (a.cls === 2 ? 0 : a.cls === 1 ? 1 : a.cls === 0 ? 2 : 3) + hash01(hex);
        if (old) {
          var fresh = reckon(a, now);
          var ex = wrapLon(old[0] - fresh[0]);
          var ey = old[1] - fresh[1];
          if (Math.abs(ex) < 0.3 && Math.abs(ey) < 0.3) {
            a.ex = ex;
            a.ey = ey;
            a.et = now;
          } else {
            a.et = 0;
          }
        }
      }
      if (seen) {
        planes.forEach(function (_, hex) {
          if (!seen.has(hex)) {
            planes.delete(hex);
            emergencies.delete(hex);
          }
        });
      }
      var gone = msg.removed || [];
      for (var j = 0; j < gone.length; j++) {
        planes.delete(gone[j]);
        emergencies.delete(gone[j]);
      }
      farDirty = true;
      candDirty = true;
    }

    // ---- drawing ----

    function pushFar(now) {
      var t0 = performance.now();
      lastFar = now;
      farDirty = false;
      var list = [];
      var pos = [];
      planes.forEach(function (a) {
        if (!shown(a)) return;
        list.push(a);
        pos.push(posAt(a, now));
      });
      var zoom = map.getZoom();
      if (zoom >= 3.1) promote(list, pos, zoom, 30);
      var feats = new Array(list.length);
      for (var i = 0; i < list.length; i++) {
        var a = list[i];
        feats[i] = {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: pos[i] },
          properties: {
            x: a.hex,
            h: a.trk || 0,
            c: a.cls,
            i: a.img,
            k: a.k,
            g: a.og ? 1 : 0,
            v: a.v ? 1 : 0,
            m: 1,
          },
        };
      }
      setData('ac', { type: 'FeatureCollection', features: feats });
      cost.far = performance.now() - t0;
    }

    function refreshCandidates(now) {
      lastCand = now;
      candDirty = false;
      var b = map.getBounds();
      var west = b.getWest();
      var east = b.getEast();
      var south = b.getSouth();
      var north = b.getNorth();
      var padX = (east - west) * 0.22;
      var padY = (north - south) * 0.22;
      west -= padX;
      east += padX;
      south -= padY;
      north += padY;
      var span = east - west;
      var out = [];
      planes.forEach(function (a) {
        if (a.lat < south || a.lat > north || !shown(a)) return;
        if (span < 360) {
          var rel = (((a.lon - west) % 360) + 360) % 360;
          if (rel > span) return;
        }
        out.push(a);
      });
      candidates = out;
    }

    function pushNear(now, zoom) {
      var t0 = performance.now();
      lastNear = now;
      nearShown = true;
      var bearing = map.getBearing();
      var scale = Math.pow(2, zoom);
      var lift = 0.35 + 0.65 * clamp01((zoom - NEAR_Z) / 4);
      var feats = [];
      var tails = [];
      var live = [];
      var spots = [];
      var i;
      for (i = 0; i < candidates.length; i++) {
        if (!planes.has(candidates[i].hex)) continue;
        live.push(candidates[i]);
        spots.push(posAt(candidates[i], now));
      }
      // Below this zoom, one full-size aircraft per screen cell.
      var thin = zoom < 7.6;
      if (thin) promote(live, spots, zoom, 34);
      for (i = 0; i < live.length; i++) {
        var a = live[i];
        var p = spots[i];
        var big = !thin || a.v === 1 || a.og;
        var mpp = (78271.517 * Math.cos(p[1] * D2R)) / scale;
        var airborne = big && !a.og && a.gs > 60;
        if (airborne && a.alt !== null && a.alt > 1200) {
          var px = (2.5 + 9 * clamp01(a.alt / 41000)) * lift;
          feats.push({
            type: 'Feature',
            geometry: { type: 'Point', coordinates: destPoint(p[1], p[0], 140 + bearing, px * mpp) },
            properties: { q: 's', h: a.trk || 0, i: 'pg-sh-' + a.shape, k: a.k, m: 1 },
          });
        }
        if (airborne && a.trk !== null && a.shape !== 'heli') {
          var len = (30 + 34 * clamp01(a.gs / 520)) * mpp;
          tails.push({
            type: 'Feature',
            geometry: {
              type: 'LineString',
              coordinates: unwrap([destPoint(p[1], p[0], a.trk + 180, len), [p[0], p[1]]]),
            },
            properties: {},
          });
        }
        var sub = '';
        if (a.og) sub = 'on ground';
        else if (a.alt !== null) sub = (a.alt >= 18000 ? 'FL' + Math.round(a.alt / 100) : Math.round(a.alt / 100) * 100 + ' ft') + (a.gs ? '  ' + Math.round(a.gs) + ' kt' : '');
        feats.push({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: p },
          properties: {
            q: 'a',
            g: a.og ? 1 : 0,
            x: a.hex,
            h: a.trk || 0,
            i: a.img,
            k: a.k,
            cs: a.cs || (a.type ? a.type : a.hex.toUpperCase()),
            sub: sub,
            sel: a.hex === selectedHex ? 1 : 0,
            v: big ? 1 : 0,
            m: big ? 1 : 0.5,
          },
        });
      }
      setData('acn', { type: 'FeatureCollection', features: feats });
      setData('tails', { type: 'FeatureCollection', features: tails });
      cost.near = performance.now() - t0;
    }

    function line(coords, kind) {
      return { type: 'Feature', geometry: { type: 'LineString', coordinates: coords }, properties: { q: kind } };
    }

    function drawRoute(p) {
      var feats = [];
      var o = routeInfo.origin;
      var d = routeInfo.dest;
      var track = routeInfo.track || [];
      var flown = [];
      if (o) {
        var first = track.length ? track[0] : p;
        if (angle([o.lon, o.lat], first) > 0.0008) flown = gcArc([o.lon, o.lat], first, 48);
        else flown = [[o.lon, o.lat]];
      }
      for (var i = 0; i < track.length; i++) flown.push([track[i][0], track[i][1]]);
      flown.push([p[0], p[1]]);
      if (flown.length >= 2) feats.push(line(unwrap(flown), 'flown'));
      if (d) {
        var ahead = gcArc([p[0], p[1]], [d.lon, d.lat], 64);
        if (flown.length) ahead[0][0] = flown[flown.length - 1][0];
        feats.push(line(unwrap(ahead), 'ahead'));
      }
      setData('route', { type: 'FeatureCollection', features: feats });
    }

    function pushSelected(now) {
      var t0 = performance.now();
      lastSel = now;
      var a = planes.get(selectedHex);
      if (!a) {
        setData('sel', EMPTY);
        return;
      }
      var p = posAt(a, now);
      setData('sel', {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            geometry: { type: 'Point', coordinates: p },
            properties: {
              x: a.hex,
              h: a.trk || 0,
              i: a.img + '-s',
              k: a.k,
              cs: a.cs || (a.type ? a.type : a.hex.toUpperCase()),
            },
          },
        ],
      });
      if (routeInfo && routeInfo.hex === selectedHex) drawRoute(p);
      // (Not while a camera move is easing: a jump would cancel it.)
      if (following && !gesture && !map.isEasing()) map.jumpTo({ center: p });
      cost.selected = performance.now() - t0;
    }

    function drawEndpoints() {
      var feats = [];
      var add = function (ap, role) {
        if (!ap) return;
        feats.push({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [ap.lon, ap.lat] },
          properties: { role: role, code: ap.code || '', city: ap.city || ap.name || '' },
        });
      };
      if (routeInfo) {
        add(routeInfo.origin, 'from');
        add(routeInfo.dest, 'to');
      }
      setData('ends', { type: 'FeatureCollection', features: feats });
    }

    // ---- selection + camera ----

    function clearRoute() {
      routeInfo = null;
      setData('route', EMPTY);
      setData('ends', EMPTY);
    }

    function select(hex, opts) {
      opts = opts || {};
      if (hex === selectedHex && hex !== null) return;
      selectedHex = hex || null;
      following = false;
      clearRoute();
      candDirty = true;
      if (!selectedHex) {
        setData('sel', EMPTY);
        map.easeTo({ padding: NO_PAD, duration: 450 });
        return;
      }
      spin = false;
      var now = performance.now();
      pushSelected(now);
      var a = planes.get(selectedHex);
      if (a && opts.fly !== false) {
        map.easeTo({
          center: posAt(a, now),
          zoom: Math.max(map.getZoom(), 4.6),
          padding: pad(),
          duration: 900,
          essential: true,
        });
      }
    }

    function fitRoute() {
      var a = planes.get(selectedHex);
      if (!a) return;
      var now = performance.now();
      var p = posAt(a, now);
      var pts = [p];
      if (routeInfo) {
        if (routeInfo.origin) pts.push([routeInfo.origin.lon, routeInfo.origin.lat]);
        if (routeInfo.dest) pts.push([routeInfo.dest.lon, routeInfo.dest.lat]);
        var tr = routeInfo.track || [];
        if (tr.length) pts.push([tr[0][0], tr[0][1]]);
      }
      var pd = pad();
      if (pts.length < 2) {
        map.easeTo({ center: p, zoom: Math.max(map.getZoom(), 6.2), padding: pd, duration: 900 });
        return;
      }
      // The two points furthest apart define what has to fit.
      var best = 0;
      var A = pts[0];
      var B = pts[1];
      for (var i = 0; i < pts.length; i++) {
        for (var j = i + 1; j < pts.length; j++) {
          var d = angle(pts[i], pts[j]);
          if (d > best) {
            best = d;
            A = pts[i];
            B = pts[j];
          }
        }
      }
      var mid = gcArc(A, B, 2)[1];
      var w = (container.clientWidth || 390) - pd.left - pd.right;
      var h = (container.clientHeight || 780) - pd.top - pd.bottom;
      var room = Math.max(160, Math.min(w, h)) * 0.74;
      var chord = Math.max(0.02, Math.sin(Math.min(best, Math.PI * 0.96) / 2));
      var zoom = Math.log2((room * Math.PI * Math.cos(mid[1] * D2R)) / (512 * chord));
      zoom = Math.max(orbitZoom(mid[1]) - 0.25, Math.min(7.6, zoom));
      following = false;
      map.easeTo({ center: mid, zoom: zoom, bearing: 0, pitch: 0, padding: pd, duration: 1300, essential: true });
    }

    function setRoute(msg) {
      if (!selectedHex || msg.hex !== selectedHex) return;
      routeInfo = {
        hex: msg.hex,
        origin: msg.origin || null,
        dest: msg.dest || null,
        track: msg.track || [],
      };
      drawEndpoints();
      pushSelected(performance.now());
      if (msg.fit && (routeInfo.origin || routeInfo.dest)) fitRoute();
    }

    // ---- frame loop ----

    function frame() {
      if (destroyed) return;
      raf = requestAnimationFrame(frame);
      if (!ready) return;
      var now = performance.now();
      var dt = lastFrame ? Math.min(100, now - lastFrame) : 16;
      lastFrame = now;
      var zoom = map.getZoom();

      // Slow orbit while nobody is touching the planet.
      if (spin && now < spinUntil && !gesture && !selectedHex && zoom < 3.4 && now - lastTouch > 1200 && !map.isEasing()) {
        var c = map.getCenter();
        map.jumpTo({ center: [c.lng - dt * 0.0011, c.lat] });
      }

      if (zoom < NEAR_Z + 0.25) {
        var every = zoom < 3 ? 2400 : 1100;
        if ((farDirty && now - lastFar > 350) || now - lastFar > every) pushFar(now);
      }

      if (zoom >= NEAR_Z - 0.05) {
        if (candDirty || now - lastCand > 450) refreshCandidates(now);
        var step = candidates.length <= 260 ? 33 : candidates.length <= 700 ? 66 : 125;
        if (now - lastNear >= step) pushNear(now, zoom);
      } else if (nearShown) {
        nearShown = false;
        setData('acn', EMPTY);
        setData('tails', EMPTY);
      }

      if (selectedHex) {
        var sEvery = zoom < 4 ? 500 : zoom < NEAR_Z ? 120 : 33;
        if (now - lastSel >= sEvery) pushSelected(now);
      }

      if ((emergencies.size || emShown) && now - lastEm > 250) pushEmergencies(now);

      // Keep the sun honest: move the terminator and the lit atmosphere.
      if (Date.now() - lastSun > 180000) {
        lastSun = Date.now();
        sun = computeSun(new Date());
        tileVersion++;
        map.setLight({ anchor: 'map', position: lightFor(sun) });
        map.getSource('night').setTiles(['pgnight://{z}/{x}/{y}?v=' + tileVersion]);
        if (tileVersion % 3 === 0) map.getSource('lights').setTiles(['pglights://{z}/{x}/{y}?v=' + tileVersion]);
      }
    }

    // ---- dynamic layers (need the generated artwork) ----

    function install() {
      var c;
      var s;
      for (s = 0; s < SHAPES.length; s++) {
        for (c = 0; c < CLASS_COLOR.length; c++) {
          map.addImage('pg-' + SHAPES[s] + '-' + c, aircraftIcon(SHAPES[s], CLASS_COLOR[c], false), { pixelRatio: 2 });
          map.addImage('pg-' + SHAPES[s] + '-' + c + '-s', aircraftIcon(SHAPES[s], CLASS_COLOR[c], true), { pixelRatio: 2 });
        }
        map.addImage('pg-sh-' + SHAPES[s], shadowIcon(SHAPES[s]), { pixelRatio: 2 });
      }
      map.addImage('pg-city', cityDot(), { pixelRatio: 2 });
      map.addImage('pg-airport', airportDot(), { pixelRatio: 2 });
      var pill = pillImage();
      map.addImage('pg-pill', pill.image, pill.options);
      map.addImage('pg-pulse', pulseImage(map), { pixelRatio: 2 });

      map.addSource('ac', { type: 'geojson', data: EMPTY });
      map.addSource('acn', { type: 'geojson', data: EMPTY });
      map.addSource('tails', { type: 'geojson', data: EMPTY, lineMetrics: true });
      map.addSource('em', { type: 'geojson', data: EMPTY });
      map.addSource('route', { type: 'geojson', data: EMPTY, lineMetrics: true });
      map.addSource('ends', { type: 'geojson', data: EMPTY });
      map.addSource('sel', { type: 'geojson', data: EMPTY });

      var AIRBORNE = ['==', ['get', 'g'], 0];
      var SHOW_PARKED = ['any', ['==', ['get', 'g'], 0], ['>=', ['zoom'], 8.6]];
      var byClass = ['match', ['get', 'c'], 0, CLASS_COLOR[0], 1, CLASS_COLOR[1], 2, CLASS_COLOR[2], CLASS_COLOR[3]];
      var size = function (m) {
        return [
          'interpolate', ['linear'], ['zoom'],
          3.2, ['*', 0.22 * m, ['get', 'k'], ['get', 'm']],
          5.5, ['*', 0.34 * m, ['get', 'k'], ['get', 'm']],
          8, ['*', 0.47 * m, ['get', 'k'], ['get', 'm']],
          11, ['*', 0.62 * m, ['get', 'k'], ['get', 'm']],
          14, ['*', 0.8 * m, ['get', 'k'], ['get', 'm']],
        ];
      };

      // ---- the selected flight's path (under the aircraft) ----
      map.addLayer({
        id: 'route-ahead',
        type: 'line',
        source: 'route',
        filter: ['==', ['get', 'q'], 'ahead'],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#FFFFFF',
          'line-opacity': 0.78,
          'line-width': ['interpolate', ['linear'], ['zoom'], 1, 1.7, 8, 2.4],
          'line-dasharray': [1.6, 2.2],
        },
      });
      map.addLayer({
        id: 'route-flown-glow',
        type: 'line',
        source: 'route',
        filter: ['==', ['get', 'q'], 'flown'],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#3FE0FF',
          'line-opacity': 0.32,
          'line-width': ['interpolate', ['linear'], ['zoom'], 1, 6, 8, 11],
          'line-blur': 6,
        },
      });
      map.addLayer({
        id: 'route-flown',
        type: 'line',
        source: 'route',
        filter: ['==', ['get', 'q'], 'flown'],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-width': ['interpolate', ['linear'], ['zoom'], 1, 2, 8, 3.2],
          'line-gradient': [
            'interpolate', ['linear'], ['line-progress'],
            0, 'rgba(63,224,255,0.35)',
            0.6, 'rgba(110,236,255,0.9)',
            1, '#F2FDFF',
          ],
        },
      });

      // ---- everything in the sky, from orbit ----
      map.addLayer({
        id: 'ac-glow',
        type: 'circle',
        source: 'ac',
        maxzoom: 4.8,
        filter: AIRBORNE,
        paint: {
          'circle-color': byClass,
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 0.6, 2.2, 2.5, 3.4, 4.8, 6],
          'circle-blur': 1,
          'circle-opacity': ['interpolate', ['linear'], ['zoom'], 0.6, 0.16, 3.4, 0.2, 4.6, 0],
          'circle-pitch-alignment': 'map',
        },
      });
      map.addLayer({
        id: 'ac-dot',
        type: 'circle',
        source: 'ac',
        maxzoom: NEAR_Z,
        filter: AIRBORNE,
        paint: {
          'circle-color': byClass,
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 0.6, 0.8, 2.5, 1.25, 4, 1.9, 5.5, 2.3],
          'circle-opacity': 0.9,
          'circle-stroke-color': 'rgba(2,8,20,0.6)',
          'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 0.6, 0, 2.5, 0.4, 4, 0.7],
          'circle-pitch-alignment': 'map',
        },
      });
      map.addLayer({
        id: 'ac-far',
        type: 'symbol',
        source: 'ac',
        minzoom: 3.2,
        maxzoom: NEAR_Z,
        filter: ['all', AIRBORNE, ['==', ['get', 'v'], 1]],
        layout: {
          'icon-image': ['get', 'i'],
          'icon-rotate': ['get', 'h'],
          'icon-size': size(1),
          'icon-rotation-alignment': 'map',
          'icon-pitch-alignment': 'map',
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
        paint: { 'icon-opacity': ['interpolate', ['linear'], ['zoom'], 3.2, 0, 3.8, 1] },
      });

      // ---- aircraft in view, close up ----
      // ---- emergencies: red halo + squawk label, every zoom ----
      map.addLayer({
        id: 'em-halo',
        type: 'circle',
        source: 'em',
        paint: {
          'circle-color': '#FF4D5E',
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 1, 9, 6, 16, 11, 26],
          'circle-opacity': 0.22,
          'circle-blur': 0.5,
          'circle-stroke-color': '#FF6B6B',
          'circle-stroke-width': 1.6,
          'circle-stroke-opacity': 0.9,
          'circle-pitch-alignment': 'map',
        },
      });
      map.addLayer({
        id: 'em-label',
        type: 'symbol',
        source: 'em',
        minzoom: 2.5,
        layout: {
          'text-field': ['get', 'sq'],
          'text-font': ['Noto Sans Bold'],
          'text-size': 10.5,
          'text-letter-spacing': 0.06,
          'text-anchor': 'top',
          'text-offset': [0, 1.6],
          'text-allow-overlap': true,
        },
        paint: {
          'text-color': '#FFB3B8',
          'text-halo-color': 'rgba(40,4,8,0.9)',
          'text-halo-width': 1.3,
        },
      });

      map.addLayer({
        id: 'tails',
        type: 'line',
        source: 'tails',
        minzoom: NEAR_Z,
        layout: { 'line-cap': 'round' },
        paint: {
          'line-width': ['interpolate', ['linear'], ['zoom'], 5.5, 1.2, 10, 2.4],
          'line-blur': 0.6,
          'line-gradient': [
            'interpolate', ['linear'], ['line-progress'],
            0, 'rgba(255,255,255,0)',
            1, 'rgba(255,255,255,0.72)',
          ],
        },
      });
      map.addLayer({
        id: 'acn-shadow',
        type: 'symbol',
        source: 'acn',
        minzoom: NEAR_Z,
        filter: ['==', ['get', 'q'], 's'],
        layout: {
          'icon-image': ['get', 'i'],
          'icon-rotate': ['get', 'h'],
          'icon-size': size(1),
          'icon-rotation-alignment': 'map',
          'icon-pitch-alignment': 'map',
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
        paint: { 'icon-opacity': 0.75 },
      });
      map.addLayer({
        id: 'acn-icon',
        type: 'symbol',
        source: 'acn',
        minzoom: NEAR_Z,
        filter: ['all', ['==', ['get', 'q'], 'a'], ['==', ['get', 'sel'], 0], SHOW_PARKED],
        layout: {
          'symbol-sort-key': ['get', 'v'],
          'icon-image': ['get', 'i'],
          'icon-rotate': ['get', 'h'],
          'icon-size': size(1),
          'icon-rotation-alignment': 'map',
          'icon-pitch-alignment': 'map',
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
      });
      map.addLayer({
        id: 'acn-label',
        type: 'symbol',
        source: 'acn',
        minzoom: 6.6,
        filter: ['all', ['==', ['get', 'q'], 'a'], ['==', ['get', 'sel'], 0], ['==', ['get', 'v'], 1], AIRBORNE],
        layout: {
          'text-field': [
            'step', ['zoom'],
            ['format', ['get', 'cs'], {}],
            9,
            ['format', ['get', 'cs'], {}, '\n', {}, ['get', 'sub'], { 'font-scale': 0.82, 'text-color': 'rgba(214,228,248,0.85)' }],
          ],
          'text-font': ['Noto Sans Bold'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 6.6, 10, 11, 12],
          'text-letter-spacing': 0.04,
          'text-anchor': 'top',
          'text-offset': ['interpolate', ['linear'], ['zoom'], 6.6, ['literal', [0, 1.2]], 11, ['literal', [0, 1.7]]],
          'text-line-height': 1.2,
          'text-padding': 3,
        },
        paint: {
          'text-color': '#FFFFFF',
          'text-halo-color': 'rgba(3,9,22,0.88)',
          'text-halo-width': 1.4,
        },
      });

      // ---- where the selected flight came from and is going ----
      map.addLayer({
        id: 'ends-ring',
        type: 'circle',
        source: 'ends',
        paint: {
          'circle-radius': 6.5,
          'circle-color': ['match', ['get', 'role'], 'to', '#FFFFFF', '#0B1730'],
          'circle-stroke-color': ['match', ['get', 'role'], 'to', '#3FE0FF', '#FFFFFF'],
          'circle-stroke-width': 2.4,
        },
      });
      map.addLayer({
        id: 'ends-label',
        type: 'symbol',
        source: 'ends',
        layout: {
          'icon-image': 'pg-pill',
          'icon-text-fit': 'both',
          'icon-text-fit-padding': [5, 10, 5, 10],
          'icon-allow-overlap': true,
          'text-allow-overlap': true,
          'text-field': [
            'format',
            ['get', 'code'], { 'font-scale': 1.1 },
            '\n', {},
            ['get', 'city'], { 'font-scale': 0.74, 'text-color': 'rgba(214,228,248,0.86)' },
          ],
          'text-font': ['Noto Sans Bold'],
          'text-size': 13,
          'text-letter-spacing': 0.06,
          'text-line-height': 1.15,
          'text-max-width': 10,
          'text-anchor': 'top',
          'text-offset': [0, 1.15],
        },
        paint: { 'text-color': '#FFFFFF' },
      });

      // ---- the selected aircraft ----
      map.addLayer({
        id: 'sel-pulse',
        type: 'symbol',
        source: 'sel',
        layout: {
          'icon-image': 'pg-pulse',
          'icon-size': ['interpolate', ['linear'], ['zoom'], 1, 0.34, 5.5, 0.52, 11, 0.8],
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
          'icon-pitch-alignment': 'map',
        },
      });
      map.addLayer({
        id: 'sel-icon',
        type: 'symbol',
        source: 'sel',
        layout: {
          'icon-image': ['get', 'i'],
          'icon-rotate': ['get', 'h'],
          'icon-size': [
            'interpolate', ['linear'], ['zoom'],
            1, ['*', 0.34, ['get', 'k']],
            5.5, ['*', 0.44, ['get', 'k']],
            8, ['*', 0.58, ['get', 'k']],
            11, ['*', 0.74, ['get', 'k']],
            14, ['*', 0.92, ['get', 'k']],
          ],
          'icon-rotation-alignment': 'map',
          'icon-pitch-alignment': 'map',
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
      });
      map.addLayer({
        id: 'sel-label',
        type: 'symbol',
        source: 'sel',
        layout: {
          'icon-image': 'pg-pill',
          'icon-text-fit': 'both',
          'icon-text-fit-padding': [4, 10, 4, 10],
          'icon-allow-overlap': true,
          'text-allow-overlap': true,
          'text-field': ['get', 'cs'],
          'text-font': ['Noto Sans Bold'],
          'text-size': 12.5,
          'text-letter-spacing': 0.06,
          'text-anchor': 'bottom',
          'text-offset': ['interpolate', ['linear'], ['zoom'], 1, ['literal', [0, -1.6]], 11, ['literal', [0, -2.5]]],
        },
        paint: { 'text-color': '#FFFFFF' },
      });
    }

    // ---- input ----

    var HIT = ['sel-icon', 'em-halo', 'acn-icon', 'ac-far', 'ac-dot'];

    function hit(point, radius) {
      var layers = HIT.filter(function (id) {
        return !!map.getLayer(id);
      });
      var feats = map.queryRenderedFeatures(
        [
          [point.x - radius, point.y - radius],
          [point.x + radius, point.y + radius],
        ],
        { layers: layers }
      );
      var best = null;
      var bestD = Infinity;
      for (var i = 0; i < feats.length; i++) {
        var f = feats[i];
        if (!f.properties || !f.properties.x) continue;
        var q = map.project(f.geometry.coordinates);
        var d = (q.x - point.x) * (q.x - point.x) + (q.y - point.y) * (q.y - point.y);
        if (d < bestD) {
          bestD = d;
          best = f.properties.x;
        }
      }
      return best;
    }

    map.on('click', function (e) {
      if (!ready) return;
      // A tap right on an airport's label opens the airport — parked
      // aircraft crowd big airports and would otherwise always win. An
      // aircraft in the air directly under the finger still takes the tap.
      var exact = airportAt(e.point, 4);
      if (exact) {
        var under = hit(e.point, 6);
        var plane = under && planes.get(under);
        if (!plane || plane.og) {
          emit(exact);
          return;
        }
      }
      var hex = hit(e.point, 18);
      if (hex) {
        select(hex);
        emit({ t: 'tap', hex: hex });
      } else {
        var ap = airportAt(e.point, 16);
        if (ap) emit(ap);
        else emit({ t: 'tapEmpty' });
      }
    });

    /** An airport label under the finger, as an event for the host. */
    function airportAt(point, radius) {
      if (!map.getLayer('label-airport')) return null;
      var feats = map.queryRenderedFeatures(
        [
          [point.x - radius, point.y - radius],
          [point.x + radius, point.y + radius],
        ],
        { layers: ['label-airport'] }
      );
      for (var i = 0; i < feats.length; i++) {
        var p = feats[i].properties || {};
        var c = feats[i].geometry && feats[i].geometry.coordinates;
        if (!c || (!p.icao && !p.iata)) continue;
        return {
          t: 'airport',
          icao: p.icao || null,
          iata: p.iata || null,
          name: p['name:en'] || p.name_en || p.name || null,
          lat: c[1],
          lon: c[0],
        };
      }
      return null;
    }

    var hoverAt = 0;
    map.on('mousemove', function (e) {
      var now = performance.now();
      if (!ready || now - hoverAt < 70) return;
      hoverAt = now;
      map.getCanvas().style.cursor = hit(e.point, 10) ? 'pointer' : '';
    });

    var touched = function () {
      lastTouch = performance.now();
      spin = false;
    };
    var canvasEl = map.getCanvasContainer();
    ['mousedown', 'touchstart', 'wheel'].forEach(function (name) {
      canvasEl.addEventListener(name, touched, { passive: true });
    });
    map.on('dragstart', function () {
      gesture = true;
      if (following) {
        following = false;
        emit({ t: 'follow', on: false });
      }
    });
    map.on('dragend', function () {
      gesture = false;
    });
    map.on('moveend', function () {
      candDirty = true;
    });
    map.on('move', function () {
      var c = map.getCenter();
      starsEl.style.backgroundPosition = (-c.lng * 2.2).toFixed(1) + 'px ' + (c.lat * 2.2).toFixed(1) + 'px';
      var now = performance.now();
      if (now - lastView > 90) {
        lastView = now;
        var vc = map.getCenter();
        emit({ t: 'view', lat: vc.lat, lon: vc.lng, zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch() });
      }
    });

    // As soon as the style is in (not when every tile has arrived), so
    // aircraft show up over the bundled Earth without waiting on imagery.
    var start = function () {
      if (ready || destroyed) return;
      install();
      ready = true;
      farDirty = true;
      emit({ t: 'ready' });
    };
    map.once('style.load', start);
    map.once('load', start);
    raf = requestAnimationFrame(frame);

    // ---- host messages ----
    //
    //  { t:'ac', full, list:[[hex,lat,lon,track,gs,altFt,onGround,class,
    //                        callsign,type,category,ageMs,emergency,squawk], …],
    //    removed:[hex] }
    //      class: 0 commercial · 1 private jet · 2 military · 3 general
    //      ageMs: how old the position already was when you sent it
    //  { t:'select', hex | null, fly? }
    //  { t:'route', hex, origin, dest, track:[[lon,lat],…], fit? }
    //      origin/dest: { code, city, name, lat, lon } or null
    //  { t:'fitRoute' } · { t:'follow', on } · { t:'fly', lat, lon, zoom? }
    //  { t:'zoom', by } · { t:'north' } · { t:'home' }
    //  { t:'filter', hide:[class,…] }         (Pro traffic filter; [] = show all)
    //  { t:'pad', top, bottom, left, right }   (space the app covers while a flight is selected)
    //  { t:'input', on }                       (ignore touches while covered)
    //  { t:'camera', lat, lon, zoom?, bearing?, pitch? }  (restore after a rebuild)
    //
    //  Events out: ready · tap{hex} · tapEmpty · follow{on} · view{lat,lon,zoom,bearing,pitch}
    //              · log{msg} (problems worth a line in the host's log)
    //              · airport{icao,iata,name,lat,lon} (an airport label was tapped)

    function handle(msg) {
      if (typeof msg === 'string') msg = JSON.parse(msg);
      if (!msg) return;
      switch (msg.t) {
        case 'ac':
          ingest(msg);
          break;
        case 'select':
          select(msg.hex || null, { fly: msg.fly });
          break;
        case 'route':
          setRoute(msg);
          break;
        case 'filter':
          hiddenCls = {};
          (msg.hide || []).forEach(function (c) {
            hiddenCls[c] = true;
          });
          farDirty = true;
          candDirty = true;
          lastEm = 0;
          break;
        case 'fitRoute':
          fitRoute();
          break;
        case 'follow':
          following = !!msg.on && !!selectedHex;
          if (following) {
            var a = planes.get(selectedHex);
            if (a) {
              map.easeTo({
                center: posAt(a, performance.now()),
                zoom: Math.max(map.getZoom(), 7.4),
                padding: pad(),
                duration: 1100,
                essential: true,
              });
            }
          }
          break;
        case 'fly':
          spin = false;
          map.flyTo({
            center: [msg.lon, msg.lat],
            zoom: typeof msg.zoom === 'number' ? msg.zoom : Math.max(map.getZoom(), 6),
            duration: 1800,
            essential: true,
          });
          break;
        case 'zoom':
          spin = false;
          map.easeTo({ zoom: map.getZoom() + (msg.by || 0), duration: 320 });
          break;
        case 'north':
          map.easeTo({ bearing: 0, pitch: 0, duration: 500 });
          break;
        case 'camera':
          // Put the camera back exactly (after the globe was rebuilt).
          spin = false;
          map.jumpTo({
            center: [msg.lon, msg.lat],
            zoom: typeof msg.zoom === 'number' ? msg.zoom : map.getZoom(),
            bearing: typeof msg.bearing === 'number' ? msg.bearing : 0,
            pitch: typeof msg.pitch === 'number' ? msg.pitch : 0,
          });
          break;
        case 'home':
          following = false;
          var c = map.getCenter();
          map.easeTo({ center: [c.lng, 20], zoom: orbitZoom(20), bearing: 0, pitch: 0, duration: 1400 });
          spin = true;
          spinUntil = performance.now() + SPIN_FOR_MS;
          lastTouch = 0;
          break;
        case 'input':
          mapEl.style.pointerEvents = msg.on === false ? 'none' : '';
          break;
        case 'pad':
          selPad = { top: msg.top || 0, bottom: msg.bottom || 0, left: msg.left || 0, right: msg.right || 0 };
          if (selectedHex && !map.isEasing()) map.easeTo({ padding: selPad, duration: 300 });
          break;
        default:
          break;
      }
    }

    var api = {
      send: handle,
      map: map,
      /** Aircraft currently known to the globe (for hosts without their own store). */
      get: function (hex) {
        return planes.get(hex) || null;
      },
      /** Numbers for tuning: how much is drawn and what each update costs. */
      stats: function () {
        return {
          aircraft: planes.size,
          inView: candidates.length,
          zoom: +map.getZoom().toFixed(2),
          farMs: +cost.far.toFixed(2),
          nearMs: +cost.near.toFixed(2),
          selectedMs: +cost.selected.toFixed(2),
        };
      },
      destroy: function () {
        destroyed = true;
        cancelAnimationFrame(raf);
        clearTimeout(lostTimer);
        try {
          map.remove();
        } catch (err) {
          // a lost context can make remove() throw; the elements go anyway
        }
        [space, starsEl, mapEl].forEach(function (el) {
          if (el && el.parentNode === container) container.removeChild(el);
        });
      },
    };
    // Handy in the browser console while developing: PlaneGlobe.last.map …
    window.PlaneGlobe.last = api;
    return api;
  }

  /**
   * Like create(), but safe to call before the element is in the page or has
   * a size (Flutter hands the element over before laying it out). Messages
   * sent in the meantime are queued and replayed.
   */
  function mount(container, options) {
    var globe = null;
    var queue = [];
    var dead = false;
    var observer = null;
    var timer = 0;

    var restarts = 0;
    var opts = Object.assign({}, options, {
      onFatal: function () {
        if (dead || restarts >= 3) return; // give up rather than loop
        restarts++;
        setTimeout(function () {
          if (dead) return;
          if (globe) globe.destroy();
          globe = null;
          start();
        }, 300);
      },
    });

    function start() {
      if (globe || dead) return;
      if (!container.isConnected || container.clientWidth < 2 || container.clientHeight < 2) return;
      if (observer) observer.disconnect();
      clearInterval(timer);
      globe = create(container, opts);
      for (var i = 0; i < queue.length; i++) globe.send(queue[i]);
      queue = [];
    }

    if (window.ResizeObserver) {
      observer = new ResizeObserver(start);
      observer.observe(container);
    }
    timer = setInterval(start, 80);
    start();

    return {
      send: function (msg) {
        if (globe) globe.send(msg);
        else if (queue.length < 200) queue.push(msg);
      },
      destroy: function () {
        dead = true;
        if (observer) observer.disconnect();
        clearInterval(timer);
        if (globe) globe.destroy();
      },
    };
  }

  window.PlaneGlobe = { create: create, mount: mount };
})();
