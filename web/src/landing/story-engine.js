/*
 * Planetracker landing page.
 *
 * The background is the app's own globe engine (globe/globe.js). The story
 * is one pinned stage: the scroll position (smoothed) drives the camera and
 * every panel from one timeline (HOLDS), so scrolling down is one continuous,
 * reversible flight: each scene holds while you read, then the camera flies
 * to the next while the panels hand over.
 *
 * Aircraft here are SIMULATED (great-circle flights between real airports),
 * so the page works anywhere without a backend; the footer says so.
 */
export function startStory(hooks) {
  'use strict';

  // Everything the story starts is tracked so destroy() can undo it.
  var offs = [];
  var timers = [];
  var stopped = false;
  var rafId = 0;
  function listen(target, type, fn, opts) {
    target.addEventListener(type, fn, opts);
    offs.push(function () { target.removeEventListener(type, fn, opts); });
  }
  function every(fn, ms) {
    var id = setInterval(fn, ms);
    timers.push(id);
    return id;
  }

  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var D2R = Math.PI / 180;
  var R2D = 180 / Math.PI;

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function smooth(t) { return t * t * (3 - 2 * t); }
  function easeOut(t) { return 1 - Math.pow(1 - t, 3); }
  function wrap(lon) { return ((((lon + 180) % 360) + 360) % 360) - 180; }
  function lerpAngle(a, b, t) { return a + wrap(b - a) * t; }
  function fmt(n) { return Math.round(n).toLocaleString('en-US'); }

  // ---------------------------------------------------------------------
  // Geometry on the sphere
  // ---------------------------------------------------------------------

  function vec(p) {
    var la = p[1] * D2R;
    var lo = p[0] * D2R;
    return [Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la)];
  }
  function unvec(v) { return [Math.atan2(v[1], v[0]) * R2D, Math.asin(clamp(v[2], -1, 1)) * R2D]; }
  function angle(A, B) {
    var a = vec(A);
    var b = vec(B);
    return Math.acos(clamp(a[0] * b[0] + a[1] * b[1] + a[2] * b[2], -1, 1));
  }
  function km(A, B) { return angle(A, B) * 6371; }
  function slerp(A, B, f) {
    var a = vec(A);
    var b = vec(B);
    var w = Math.acos(clamp(a[0] * b[0] + a[1] * b[1] + a[2] * b[2], -1, 1));
    if (w < 1e-7) return [A[0], A[1]];
    var s = Math.sin(w);
    var x = Math.sin((1 - f) * w) / s;
    var y = Math.sin(f * w) / s;
    return unvec([a[0] * x + b[0] * y, a[1] * x + b[1] * y, a[2] * x + b[2] * y]);
  }
  function bearing(A, B) {
    var p1 = A[1] * D2R;
    var p2 = B[1] * D2R;
    var dl = (B[0] - A[0]) * D2R;
    var y = Math.sin(dl) * Math.cos(p2);
    var x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
    return (Math.atan2(y, x) * R2D + 360) % 360;
  }
  function project(A, brg, dist) {
    var d = dist / 6371;
    var t = brg * D2R;
    var p1 = A[1] * D2R;
    var l1 = A[0] * D2R;
    var p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(t));
    var l2 = l1 + Math.atan2(Math.sin(t) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
    return [wrap(l2 * R2D), p2 * R2D];
  }

  // ---------------------------------------------------------------------
  // Airports (code|icao|city|name|lat|lon|region|weight)
  // ---------------------------------------------------------------------

  var AIRPORT_DATA = [
    'JFK|KJFK|New York|John F. Kennedy|40.6413|-73.7781|US|10', 'EWR|KEWR|Newark|Newark Liberty|40.6895|-74.1745|US|7',
    'LGA|KLGA|New York|LaGuardia|40.7769|-73.874|US|6', 'BOS|KBOS|Boston|Logan|42.3656|-71.0096|US|7',
    'PHL|KPHL|Philadelphia|Philadelphia|39.8744|-75.2424|US|5', 'IAD|KIAD|Washington|Dulles|38.9531|-77.4565|US|6',
    'ATL|KATL|Atlanta|Hartsfield-Jackson|33.6407|-84.4277|US|12', 'CLT|KCLT|Charlotte|Charlotte Douglas|35.2144|-80.9473|US|7',
    'MIA|KMIA|Miami|Miami|25.7959|-80.287|US|7', 'MCO|KMCO|Orlando|Orlando|28.4312|-81.3081|US|7',
    'ORD|KORD|Chicago|O’Hare|41.9742|-87.9073|US|12', 'DTW|KDTW|Detroit|Metro Wayne County|42.2162|-83.3554|US|5',
    'MSP|KMSP|Minneapolis|Minneapolis–St Paul|44.8848|-93.2223|US|5', 'DFW|KDFW|Dallas|Dallas/Fort Worth|32.8998|-97.0403|US|11',
    'IAH|KIAH|Houston|George Bush|29.9902|-95.3368|US|7', 'DEN|KDEN|Denver|Denver|39.8561|-104.6737|US|10',
    'PHX|KPHX|Phoenix|Sky Harbor|33.4352|-112.0101|US|6', 'LAS|KLAS|Las Vegas|Harry Reid|36.084|-115.1537|US|7',
    'LAX|KLAX|Los Angeles|Los Angeles|33.9416|-118.4085|US|11', 'SFO|KSFO|San Francisco|San Francisco|37.6213|-122.379|US|8',
    'SEA|KSEA|Seattle|Seattle–Tacoma|47.4502|-122.3088|US|7', 'SLC|KSLC|Salt Lake City|Salt Lake City|40.7899|-111.9791|US|5',
    'HNL|PHNL|Honolulu|Daniel K. Inouye|21.3245|-157.9251|US|3', 'ANC|PANC|Anchorage|Ted Stevens|61.1743|-149.9962|US|2',
    'YYZ|CYYZ|Toronto|Pearson|43.6777|-79.6248|CA|6', 'YVR|CYVR|Vancouver|Vancouver|49.1967|-123.1815|CA|4',
    'YUL|CYUL|Montréal|Trudeau|45.4706|-73.7408|CA|3', 'MEX|MMMX|Mexico City|Benito Juárez|19.4361|-99.0719|LA|5',
    'CUN|MMUN|Cancún|Cancún|21.0365|-86.8771|LA|3', 'BOG|SKBO|Bogotá|El Dorado|4.7016|-74.1469|LA|3',
    'LIM|SPJC|Lima|Jorge Chávez|-12.0219|-77.1143|LA|2', 'GRU|SBGR|São Paulo|Guarulhos|-23.4356|-46.4731|LA|4',
    'GIG|SBGL|Rio de Janeiro|Galeão|-22.81|-43.2506|LA|2', 'EZE|SAEZ|Buenos Aires|Ezeiza|-34.8222|-58.5358|LA|2',
    'SCL|SCEL|Santiago|Arturo Merino Benítez|-33.393|-70.7858|LA|2', 'PTY|MPTO|Panama City|Tocumen|9.0714|-79.3835|LA|2',
    'LHR|EGLL|London|Heathrow|51.47|-0.4543|EU|12', 'LGW|EGKK|London|Gatwick|51.1537|-0.1821|EU|6',
    'MAN|EGCC|Manchester|Manchester|53.3537|-2.275|EU|4', 'DUB|EIDW|Dublin|Dublin|53.4264|-6.2499|EU|5',
    'CDG|LFPG|Paris|Charles de Gaulle|49.0097|2.5479|EU|10', 'ORY|LFPO|Paris|Orly|48.7262|2.3652|EU|4',
    'AMS|EHAM|Amsterdam|Schiphol|52.3105|4.7683|EU|9', 'FRA|EDDF|Frankfurt|Frankfurt|50.0379|8.5622|EU|9',
    'MUC|EDDM|Munich|Munich|48.3538|11.7861|EU|7', 'BER|EDDB|Berlin|Brandenburg|52.3667|13.5033|EU|4',
    'ZRH|LSZH|Zürich|Zürich|47.4582|8.5555|EU|5', 'GVA|LSGG|Geneva|Geneva|46.2381|6.109|EU|3',
    'VIE|LOWW|Vienna|Vienna|48.1103|16.5697|EU|4', 'CPH|EKCH|Copenhagen|Kastrup|55.618|12.6508|EU|4',
    'ARN|ESSA|Stockholm|Arlanda|59.6519|17.9186|EU|3', 'OSL|ENGM|Oslo|Gardermoen|60.1976|11.1004|EU|3',
    'HEL|EFHK|Helsinki|Helsinki-Vantaa|60.3172|24.9633|EU|3', 'WAW|EPWA|Warsaw|Chopin|52.1657|20.9671|EU|3',
    'MAD|LEMD|Madrid|Barajas|40.4983|-3.5676|EU|7', 'BCN|LEBL|Barcelona|El Prat|41.2974|2.0833|EU|6',
    'PMI|LEPA|Palma|Palma de Mallorca|39.5517|2.7388|EU|3', 'LIS|LPPT|Lisbon|Humberto Delgado|38.7742|-9.1342|EU|4',
    'FCO|LIRF|Rome|Fiumicino|41.8003|12.2389|EU|6', 'MXP|LIMC|Milan|Malpensa|45.6306|8.7281|EU|4',
    'ATH|LGAV|Athens|Athens|37.9364|23.9445|EU|3', 'IST|LTFM|Istanbul|Istanbul|41.2753|28.7519|EU|9',
    'DXB|OMDB|Dubai|Dubai|25.2532|55.3657|ME|10', 'DOH|OTHH|Doha|Hamad|25.2731|51.6081|ME|7',
    'AUH|OMAA|Abu Dhabi|Zayed|24.433|54.6511|ME|5', 'RUH|OERK|Riyadh|King Khalid|24.9578|46.6989|ME|4',
    'JED|OEJN|Jeddah|King Abdulaziz|21.6796|39.1565|ME|4', 'TLV|LLBG|Tel Aviv|Ben Gurion|32.0055|34.8854|ME|3',
    'CAI|HECA|Cairo|Cairo|30.1219|31.4056|AF|3', 'CMN|GMMN|Casablanca|Mohammed V|33.3675|-7.5898|AF|2',
    'ADD|HAAB|Addis Ababa|Bole|8.9779|38.7993|AF|3', 'NBO|HKJK|Nairobi|Jomo Kenyatta|-1.3192|36.9278|AF|2',
    'JNB|FAOR|Johannesburg|O. R. Tambo|-26.1392|28.246|AF|3', 'CPT|FACT|Cape Town|Cape Town|-33.9715|18.6021|AF|2',
    'LOS|DNMM|Lagos|Murtala Muhammed|6.5774|3.3212|AF|2', 'DEL|VIDP|Delhi|Indira Gandhi|28.5562|77.1|IN|8',
    'BOM|VABB|Mumbai|Chhatrapati Shivaji|19.0896|72.8656|IN|7', 'BLR|VOBL|Bengaluru|Kempegowda|13.1986|77.7066|IN|5',
    'MAA|VOMM|Chennai|Chennai|12.9941|80.1709|IN|3', 'HYD|VOHS|Hyderabad|Rajiv Gandhi|17.2403|78.4294|IN|3',
    'CCU|VECC|Kolkata|Netaji Subhas Chandra Bose|22.6547|88.4467|IN|3', 'CMB|VCBI|Colombo|Bandaranaike|7.1808|79.8841|IN|2',
    'SIN|WSSS|Singapore|Changi|1.3644|103.9915|AS|10', 'KUL|WMKK|Kuala Lumpur|Kuala Lumpur|2.7456|101.7072|AS|5',
    'BKK|VTBS|Bangkok|Suvarnabhumi|13.69|100.7501|AS|7', 'CGK|WIII|Jakarta|Soekarno–Hatta|-6.1256|106.6559|AS|6',
    'MNL|RPLL|Manila|Ninoy Aquino|14.5086|121.0198|AS|5', 'SGN|VVTS|Ho Chi Minh City|Tan Son Nhat|10.8188|106.6519|AS|5',
    'HAN|VVNB|Hanoi|Noi Bai|21.2212|105.8072|AS|4', 'HKG|VHHH|Hong Kong|Hong Kong|22.308|113.9185|AS|8',
    'TPE|RCTP|Taipei|Taoyuan|25.0797|121.2342|AS|5', 'PVG|ZSPD|Shanghai|Pudong|31.1443|121.8083|AS|9',
    'PEK|ZBAA|Beijing|Capital|40.0799|116.6031|AS|9', 'CAN|ZGGG|Guangzhou|Baiyun|23.3924|113.2988|AS|8',
    'SZX|ZGSZ|Shenzhen|Bao’an|22.6393|113.8107|AS|6', 'CTU|ZUTF|Chengdu|Tianfu|30.3197|104.4447|AS|6',
    'ICN|RKSI|Seoul|Incheon|37.4602|126.4407|AS|8', 'HND|RJTT|Tokyo|Haneda|35.5494|139.7798|AS|10',
    'NRT|RJAA|Tokyo|Narita|35.772|140.3929|AS|5', 'KIX|RJBB|Osaka|Kansai|34.432|135.2304|AS|5',
    'CTS|RJCC|Sapporo|New Chitose|42.7752|141.6923|AS|4', 'SYD|YSSY|Sydney|Kingsford Smith|-33.9399|151.1753|OC|6',
    'MEL|YMML|Melbourne|Tullamarine|-37.669|144.841|OC|5', 'BNE|YBBN|Brisbane|Brisbane|-27.3942|153.1218|OC|4',
    'PER|YPPH|Perth|Perth|-31.9385|115.9672|OC|2', 'AKL|NZAA|Auckland|Auckland|-37.0082|174.785|OC|3',
  ];

  var AIRPORTS = AIRPORT_DATA.map(function (s) {
    var f = s.split('|');
    return { code: f[0], icao: f[1], city: f[2], name: f[3], lat: +f[4], lon: +f[5], region: f[6], w: +f[7] };
  });
  var AP = {};
  AIRPORTS.forEach(function (a) { AP[a.code] = a; });

  var AIRLINES = {
    US: ['DAL', 'UAL', 'AAL', 'SWA', 'JBU', 'ASA', 'SKW', 'NKS'],
    CA: ['ACA', 'WJA'],
    LA: ['LAN', 'AVA', 'AMX', 'GLO', 'AZU', 'CMP'],
    EU: ['BAW', 'DLH', 'AFR', 'KLM', 'RYR', 'EZY', 'IBE', 'SAS', 'SWR', 'AUA', 'TAP', 'VLG', 'WZZ', 'THY'],
    ME: ['UAE', 'QTR', 'ETD', 'SVA'],
    AF: ['ETH', 'SAA', 'KQA', 'MSR', 'RAM'],
    IN: ['AIC', 'IGO', 'AKJ'],
    AS: ['SIA', 'CPA', 'JAL', 'ANA', 'KAL', 'CES', 'CCA', 'CSN', 'THA', 'MAS', 'EVA', 'VJC', 'PAL', 'GIA'],
    OC: ['QFA', 'ANZ', 'VOZ', 'JST'],
  };

  // Carriers that fly long-haul (the rest above also fly short-haul).
  var MAINLINE = {
    US: ['DAL', 'UAL', 'AAL'],
    CA: ['ACA'],
    LA: ['LAN', 'AVA', 'AMX', 'AZU'],
    EU: ['BAW', 'DLH', 'AFR', 'KLM', 'IBE', 'SWR', 'TAP', 'THY', 'AUA', 'SAS', 'VIR'],
    ME: ['UAE', 'QTR', 'ETD', 'SVA'],
    AF: ['ETH', 'SAA', 'KQA', 'MSR', 'RAM'],
    IN: ['AIC'],
    AS: ['SIA', 'CPA', 'JAL', 'ANA', 'KAL', 'CES', 'CCA', 'CSN', 'THA', 'MAS', 'EVA', 'PAL', 'GIA'],
    OC: ['QFA', 'ANZ'],
  };

  var TYPES = {
    short: [['A320', 'A3'], ['A20N', 'A3'], ['B738', 'A3'], ['B38M', 'A3'], ['A321', 'A3'], ['A21N', 'A3'], ['E190', 'A3'], ['A319', 'A3']],
    medium: [['B752', 'A4'], ['A321', 'A3'], ['B739', 'A3'], ['A21N', 'A3'], ['B788', 'A5'], ['A332', 'A5']],
    long: [['B77W', 'A5'], ['A359', 'A5'], ['B789', 'A5'], ['A388', 'A5'], ['A35K', 'A5'], ['B78X', 'A5']],
    priv: [['GLF6', 'A2'], ['GLEX', 'A2'], ['CL35', 'A2'], ['C68A', 'A2'], ['E55P', 'A2'], ['F900', 'A2']],
    mil: [['C17', 'A5'], ['K35R', 'A5'], ['A400', 'A5'], ['C130', 'A4'], ['P8', 'A3']],
    ga: [['C172', 'A1'], ['PA28', 'A1'], ['SR22', 'A1'], ['PC12', 'A1'], ['B350', 'A1'], ['C208', 'A1']],
  };

  // ---------------------------------------------------------------------
  // Simulated traffic
  // ---------------------------------------------------------------------

  function mulberry(seed) {
    return function () {
      seed |= 0;
      seed = (seed + 0x6d2b79f5) | 0;
      var t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  var rng = mulberry(20261129);
  function rnd(a, b) { return a + (b - a) * rng(); }
  function pick(list) { return list[Math.floor(rng() * list.length)]; }
  function hex() {
    var s = '';
    for (var i = 0; i < 6; i++) s += '0123456789abcdef'[Math.floor(rng() * 16)];
    return s;
  }
  function squawk() {
    var s;
    do {
      s = '';
      for (var i = 0; i < 4; i++) s += Math.floor(rng() * 8);
    } while (s === '7500' || s === '7600' || s === '7700');
    return s;
  }

  var totalW = 0;
  AIRPORTS.forEach(function (a) { totalW += a.w; });
  function weightedAirport(filter) {
    for (var tries = 0; tries < 60; tries++) {
      var r = rng() * totalW;
      for (var i = 0; i < AIRPORTS.length; i++) {
        r -= AIRPORTS[i].w;
        if (r <= 0) break;
      }
      var a = AIRPORTS[Math.min(i, AIRPORTS.length - 1)];
      if (!filter || filter(a)) return a;
    }
    return null;
  }

  var flights = [];
  var byHex = {};

  function makeFlight(o) {
    var A = [o.org.lon, o.org.lat];
    var B = o.dst ? [o.dst.lon, o.dst.lat] : o.to;
    var D = Math.max(20, km(A, B));
    var f = {
      hex: o.hex || hex(),
      cs: o.cs,
      type: o.type[0],
      cat: o.type[1],
      cls: o.cls,
      A: A,
      B: B,
      D: D,
      s: o.s != null ? o.s : rnd(0.02, 0.98) * D,
      gs: o.gs,
      alt: o.alt,
      org: o.org,
      dst: o.dst || null,
      reg: o.reg || null,
      sq: o.sq || squawk(),
      keep: !!o.keep,
      spawn: o.spawn || null,
    };
    flights.push(f);
    byHex[f.hex] = f;
    return f;
  }

  function airlineFor(a) { return pick(AIRLINES[a.region] || AIRLINES.US); }
  function airlineCs(a) { return airlineFor(a) + Math.floor(rnd(1, 2999)); }
  function nNumber() {
    return 'N' + Math.floor(rnd(100, 999)) + 'ABCDEFGHJKLMNPRSTUVWXYZ'[Math.floor(rng() * 23)] + 'ABCDEFGHJKLMNPRSTUVWXYZ'[Math.floor(rng() * 23)];
  }

  function airliner(org, dst, s) {
    var D = km([org.lon, org.lat], [dst.lon, dst.lat]);
    var kind = D > 7000 ? 'long' : D > 2600 ? 'medium' : 'short';
    var home = rng() < 0.7 ? org : dst;
    var carriers = kind === 'short' ? AIRLINES[home.region] : MAINLINE[home.region];
    return makeFlight({
      org: org,
      dst: dst,
      cls: 0,
      cs: pick(carriers || AIRLINES.US) + Math.floor(rnd(1, 2999)),
      type: pick(TYPES[kind]),
      gs: kind === 'short' ? rnd(410, 455) : rnd(465, 505),
      alt: Math.round(kind === 'short' ? rnd(31, 38) : rnd(35, 41)) * 1000,
      s: s,
    });
  }

  function spawnOne(kind) {
    var org;
    var to;
    if (kind === 'air') {
      org = weightedAirport();
      var r = rng();
      var dst = null;
      if (r < 0.3) {
        dst = weightedAirport(function (a) {
          var d = km([org.lon, org.lat], [a.lon, a.lat]);
          return d > 2600 && d < 14800;
        });
      } else if (r < 0.7) {
        dst = weightedAirport(function (a) {
          var d = km([org.lon, org.lat], [a.lon, a.lat]);
          return a !== org && d > 280 && d < 2600;
        });
      }
      if (dst) return airliner(org, dst);
      // Regional hop to somewhere unnamed: spreads traffic off the trunk routes.
      to = project([org.lon, org.lat], rnd(0, 360), rnd(250, 1300));
      return makeFlight({
        org: org,
        to: to,
        cls: 0,
        cs: airlineCs(org),
        type: pick(TYPES.short),
        gs: rnd(400, 450),
        alt: Math.round(rnd(28, 37)) * 1000,
      });
    }
    if (kind === 'priv') {
      org = weightedAirport(function (a) { return a.region === 'US' || a.region === 'EU' || a.region === 'ME' || rng() < 0.2; });
      to = project([org.lon, org.lat], rnd(0, 360), rnd(500, 3600));
      return makeFlight({ org: org, to: to, cls: 1, cs: nNumber(), type: pick(TYPES.priv), gs: rnd(440, 480), alt: Math.round(rnd(41, 45)) * 1000 });
    }
    if (kind === 'mil') {
      org = weightedAirport(function (a) { return a.region === 'US' || a.region === 'EU' || a.region === 'ME'; });
      to = project([org.lon, org.lat], rnd(0, 360), rnd(700, 4200));
      var p = pick(['RCH', 'RCH', 'CNV', 'ASCOT', 'GAF', 'IAM', 'NATO', 'FORTE', 'HOMER', 'DUKE']);
      return makeFlight({ org: org, to: to, cls: 2, cs: p + Math.floor(rnd(10, 899)), type: pick(TYPES.mil), gs: rnd(370, 440), alt: Math.round(rnd(22, 33)) * 1000 });
    }
    org = weightedAirport(function (a) { return a.region === 'US' || a.region === 'EU' || a.region === 'CA' || a.region === 'OC'; });
    to = project([org.lon, org.lat], rnd(0, 360), rnd(40, 300));
    return makeFlight({ org: org, to: to, cls: 3, cs: nNumber(), type: pick(TYPES.ga), gs: rnd(100, 175), alt: Math.round(rnd(25, 95)) * 100 });
  }

  var mobileCount = window.innerWidth < 820;
  var counts = mobileCount ? { air: 1500, priv: 110, mil: 40, ga: 100 } : { air: 2300, priv: 170, mil: 60, ga: 150 };
  Object.keys(counts).forEach(function (k) {
    for (var i = 0; i < counts[k]; i++) spawnOne(k);
  });

  // Busy airports for the close-ups.
  function rushHour(code, arrivals, departures) {
    var ap = AP[code];
    var from = AIRPORTS.filter(function (a) { return a !== ap && km([a.lon, a.lat], [ap.lon, ap.lat]) > 400; });
    for (var i = 0; i < arrivals; i++) {
      var o = pick(from);
      var D = km([o.lon, o.lat], [ap.lon, ap.lat]);
      airliner(o, ap, D - rnd(12, 380));
    }
    for (var j = 0; j < departures; j++) airliner(ap, pick(from), rnd(6, 320));
  }
  rushHour('JFK', 18, 12);
  rushHour('LHR', 16, 12);

  // The flights the story is about.
  var STAR = makeFlight({
    hex: '40a512', org: AP.SIN, dst: AP.LHR, cls: 0, cs: 'BAW12', type: ['A388', 'A5'],
    reg: 'G-XLED', sq: '2643', gs: 490, alt: 38000, keep: true,
  });
  STAR.s = STAR.D * 0.56;
  var CLIMB = makeFlight({
    hex: '40b117', org: AP.LHR, dst: AP.JFK, cls: 0, cs: 'BAW117', type: ['B77W', 'A5'],
    reg: 'G-STBH', sq: '4512', gs: 485, alt: 37000, s: 14, keep: true,
  });

  var simT = performance.now();

  function stateOf(f, ahead) {
    var s = Math.min(f.D - 0.5, f.s + (ahead || 0));
    var climbKm = f.cls === 3 ? 25 : 170;
    var descKm = f.cls === 3 ? 30 : 230;
    var k = clamp(Math.min(s / climbKm, (f.D - s) / descKm), 0, 1);
    var p = slerp(f.A, f.B, s / f.D);
    var alt = Math.max(f.cls === 3 ? 1200 : 1500, Math.round((f.alt * Math.pow(k, 0.8)) / 25) * 25);
    var gs = f.gs * (0.5 + 0.5 * Math.sqrt(k));
    return { lon: p[0], lat: p[1], alt: alt, gs: gs, trk: bearing(p, f.B), left: f.D - s };
  }

  function advance(now) {
    var dt = (now - simT) / 1000;
    simT = now;
    for (var i = 0; i < flights.length; i++) {
      var f = flights[i];
      f.s += (stateOf(f).gs * 1.852 * dt) / 3600;
      if (f.s >= f.D - 1) {
        if (f.keep) {
          f.s = f.D - 1;
        } else {
          // Landed: the next departure from the same field, under a new
          // identity (so the globe does not draw a streak back to the start).
          delete byHex[f.hex];
          f.hex = hex();
          byHex[f.hex] = f;
          f.s = rnd(2, 8);
        }
      }
    }
  }

  function tuples() {
    var out = new Array(flights.length);
    for (var i = 0; i < flights.length; i++) {
      var f = flights[i];
      var st = stateOf(f);
      out[i] = [f.hex, st.lat, st.lon, st.trk, Math.round(st.gs), st.alt, 0, f.cls, f.cs, f.type, f.cat, 0, 0, f.sq];
    }
    return out;
  }

  function ref(a) { return { code: a.code, city: a.city, name: a.name, lat: a.lat, lon: a.lon }; }
  function flownTrack(f) {
    var pts = [];
    var n = 32;
    for (var i = 0; i <= n; i++) {
      var p = slerp(f.A, f.B, (f.s / f.D) * (i / n));
      pts.push([p[0], p[1]]);
    }
    return pts;
  }

  // ---------------------------------------------------------------------
  // The globe
  // ---------------------------------------------------------------------

  var el = document.getElementById('globe');
  var veil = document.getElementById('veil');
  var globe = null;
  var map = null;
  var readyAt = 0;
  var selected = null;

  function subsolarLon() {
    var d = new Date();
    var h = d.getUTCHours() + d.getUTCMinutes() / 60;
    return wrap((12 - h) * 15);
  }
  var heroBase = wrap(subsolarLon() + 34);
  var t0 = performance.now();

  // Warm the browser cache with each scene's imagery while the reader is
  // still on the hero, so camera flights land on sharp tiles instead of
  // fetching and uploading them mid-flight.
  function prefetchScenes() {
    if (!map || stopped) return;
    var sources;
    try {
      sources = map.getStyle().sources;
    } catch (err) {
      return;
    }
    var temps = [];
    Object.keys(sources).forEach(function (k) {
      var src = sources[k];
      if (src.type === 'raster' && src.tiles && /^https:/.test(src.tiles[0])) temps.push({ url: src.tiles[0], max: src.maxzoom || 19 });
    });
    var urls = [];
    var seen = {};
    function tile(t, z, x, y) {
      var n = Math.pow(2, z);
      if (y < 0 || y >= n) return;
      x = ((x % n) + n) % n;
      var u = t.url.replace('{z}', z).replace('{x}', x).replace('{y}', y);
      if (!seen[u]) {
        seen[u] = 1;
        urls.push(u);
      }
    }
    var now = performance.now();
    ['route', 'airport', 'alerts', 'sky'].forEach(function (name) {
      var c = camera(name, W, H, now);
      temps.forEach(function (t) {
        for (var dz = 0; dz <= 2; dz++) {
          var z = Math.min(t.max, Math.max(0, Math.round(c.zoom) - dz));
          var n = Math.pow(2, z);
          var cx = ((c.lon + 180) / 360) * n;
          var lr = (clamp(c.lat, -85, 85) * Math.PI) / 180;
          var cy = ((1 - Math.log(Math.tan(lr) + 1 / Math.cos(lr)) / Math.PI) / 2) * n;
          var scale = Math.pow(2, z - c.zoom);
          var hx = Math.ceil(((W / 256) * scale) / 2) + 1;
          var hy = Math.ceil(((H / 256) * scale) / 2) + 1 + (c.pitch > 30 ? 2 : 0);
          for (var x = Math.floor(cx) - hx; x <= Math.floor(cx) + hx; x++) {
            for (var y = Math.floor(cy) - hy - (c.pitch > 30 ? 2 : 0); y <= Math.floor(cy) + hy; y++) tile(t, z, x, y);
          }
        }
      });
    });
    var i = 0;
    function next() {
      if (stopped || i >= urls.length) return;
      var u = urls[i++];
      fetch(u, { mode: 'cors', credentials: 'same-origin', priority: 'low' })
        .then(function (r) { return r.blob(); })
        .catch(function () {})
        .then(next);
    }
    for (var k = 0; k < 4; k++) next();
  }

  function startGlobe() {
    if (globe || !window.PlaneGlobe || !window.maplibregl) return;
    globe = window.PlaneGlobe.create(el, {
      spin: false,
      // Full native resolution on every screen (3x phones included).
      maxPixelRatio: Math.max(1, window.devicePixelRatio || 1),
      maxCanvasSize: [16384, 16384],
      // Keep every scene's tiles in memory so scrolling back never refetches.
      maxTileCacheZoomLevels: 6,
      center: [heroBase, 18],
      onEvent: function (e) {
        if (e.t === 'ready') {
          readyAt = performance.now();
          setTimeout(prefetchScenes, 1500);
          el.classList.add('on');
          advance(performance.now());
          globe.send({ t: 'ac', full: true, list: tuples() });
          every(function () {
            if (document.hidden) return;
            advance(performance.now());
            globe.send({ t: 'ac', full: true, list: tuples() });
          }, 5000);
        } else if (e.t === 'log' && window.console) {
          console.debug('[globe]', e.msg);
        }
      },
    });
    map = globe.map;
  }

  function choose(name) {
    var want = name === 'route' ? STAR : name === 'alerts' ? CLIMB : null;
    if (!globe || !readyAt || want === selected) return;
    selected = want;
    if (!want) {
      globe.send({ t: 'select', hex: null });
      return;
    }
    globe.send({ t: 'select', hex: want.hex, fly: false });
    globe.send({ t: 'route', hex: want.hex, origin: ref(want.org), dest: ref(want.dst), track: flownTrack(want), fit: false });
  }

  // ---------------------------------------------------------------------
  // The timeline, in viewport heights of scroll. Each scene holds still
  // between a and b; between scenes the camera flies and the panels hand
  // over (the old one leaves before the new one arrives).
  // ---------------------------------------------------------------------

  var HOLDS = [
    { name: 'hero', a: 0, b: 0.22 },
    { name: 'route', a: 1.05, b: 1.85 },
    { name: 'airport', a: 2.55, b: 3.35 },
    { name: 'alerts', a: 4.05, b: 4.85 },
    { name: 'sky', a: 5.55, b: 6.35 },
    { name: 'demo', a: 7.05, b: 8.55 },
  ];
  var STORY_END = 9.0; // the stage unpins here and the plans scroll in
  var ENTER = 0.4;
  var EXIT = 0.3;
  var HOLD = {};
  HOLDS.forEach(function (h) { HOLD[h.name] = h; });
  var CAMS = HOLDS.concat([{ name: 'plans', a: STORY_END + 0.9, b: 1e9 }]);

  function modeOf(w, h) { return h <= 540 && w > h ? 'land' : w < 821 ? 'mobile' : 'desk'; }

  // ---------------------------------------------------------------------
  // Cameras
  // ---------------------------------------------------------------------

  function orbitZoom(diameter, lat) {
    return Math.log2((diameter * Math.PI * Math.cos((lat || 0) * D2R)) / 512);
  }

  // North stays (nearly) up in every scene, so the flights between them
  // never spin the world around.
  function camera(name, w, h, now) {
    var mode = modeOf(w, h);
    var spinLon = heroBase + (reduce ? 0 : ((now - t0) / 1000) * 2.4);
    var side =
      mode === 'mobile'
        ? { top: h * 0.27, bottom: h * 0.44, left: 0, right: 0 }
        : mode === 'land'
          ? { top: 48, bottom: 8, left: 292, right: 332 }
          : { top: 88, bottom: 40, left: w > 1100 ? 500 : 440, right: w >= 1024 ? 200 : 40 };
    switch (name) {
      case 'hero': {
        var pad;
        var d;
        if (mode === 'mobile') {
          pad = { top: 40, bottom: h * 0.5, left: 0, right: 0 };
          d = Math.min(w * 1.04, (h - pad.bottom) * 1.02);
        } else if (mode === 'land') {
          pad = { top: 0, bottom: 0, left: w * 0.5, right: 0 };
          d = Math.min(w * 0.5, h) * 0.92;
        } else {
          pad = { top: 0, bottom: 0, left: Math.min(w * 0.48, 760), right: 0 };
          d = Math.min((w - pad.left) * 0.86, h * 0.88);
        }
        return { lon: spinLon, lat: 18, zoom: orbitZoom(d, 18), pitch: 0, bearing: 0, pad: pad, veil: 0 };
      }
      case 'route': {
        var mid = slerp(STAR.A, STAR.B, 0.52);
        var chord = Math.sin(angle(STAR.A, STAR.B) / 2);
        var room = Math.min(w - side.left - side.right, h - side.top - side.bottom) * (mode === 'desk' ? 0.92 : 1);
        var z = Math.log2((room * Math.PI * Math.cos(mid[1] * D2R)) / (512 * chord));
        return { lon: mid[0], lat: mid[1], zoom: z, pitch: 24, bearing: -4, pad: side, veil: 0 };
      }
      case 'airport':
        return { lon: -73.82, lat: 40.6, zoom: mode === 'desk' ? 8.9 : 8.2, pitch: 58, bearing: -16, pad: side, veil: 0 };
      case 'alerts': {
        var st = stateOf(CLIMB, ((now - simT) / 3600000) * stateOf(CLIMB).gs * 1.852);
        return { lon: st.lon, lat: st.lat, zoom: mode === 'desk' ? 8.9 : 8.3, pitch: 60, bearing: -12, pad: side, veil: 0 };
      }
      case 'sky':
        return { lon: 8, lat: 46, zoom: mode === 'desk' ? 3.85 : 3.1, pitch: 42, bearing: -8, pad: side, veil: 0 };
      default: {
        // 'demo' and 'plans': back out to orbit, dimmed behind the content.
        var dd = mode === 'mobile' ? w * 1.15 : Math.min(w, h) * 0.95;
        return {
          lon: spinLon - 24,
          lat: 12,
          zoom: orbitZoom(dd, 12),
          pitch: 0,
          bearing: 0,
          pad: { top: 0, bottom: 0, left: 0, right: 0 },
          veil: name === 'demo' ? 0.42 : 0.62,
        };
      }
    }
  }

  // The zoom at which an arc of `ang` radians fits comfortably on screen.
  function fitZoom(ang, lat, w, h) {
    var c = Math.max(1e-3, Math.sin(ang / 2));
    return Math.log2((0.6 * Math.min(w, h) * Math.PI * Math.cos(lat * D2R)) / (512 * c));
  }
  function sstep5(t) { return t * t * t * (t * (t * 6 - 15) + 10); }

  // A flight between two cameras: on long jumps, pull back until both ends
  // fit, travel along the great circle while high, then descend. Short hops
  // just glide.
  function blend(A, B, t, w, h) {
    var ang = angle([A.lon, A.lat], [B.lon, B.lat]);
    var mid = fitZoom(ang, (A.lat + B.lat) / 2, w, h);
    var dz = Math.max(0, lerp(A.zoom, B.zoom, 0.5) - mid);
    var k = clamp(dz / 2.5, 0, 1);
    var bump = Math.pow(Math.sin(Math.PI * t), 0.8);
    var tp = lerp(t, smooth(clamp((t - 0.2) / 0.6, 0, 1)), k);
    var p = slerp([A.lon, A.lat], [B.lon, B.lat], tp);
    return {
      lon: p[0],
      lat: p[1],
      zoom: Math.max(0.6, lerp(A.zoom, B.zoom, t) - dz * bump),
      pitch: lerp(A.pitch, B.pitch, t) * (1 - 0.9 * k * bump),
      bearing: lerpAngle(A.bearing, B.bearing, t),
      pad: {
        top: lerp(A.pad.top, B.pad.top, t),
        bottom: lerp(A.pad.bottom, B.pad.bottom, t),
        left: lerp(A.pad.left, B.pad.left, t),
        right: lerp(A.pad.right, B.pad.right, t),
      },
      veil: lerp(A.veil, B.veil, t),
    };
  }

  function camAt(pos, w, h, now) {
    for (var i = 0; i < CAMS.length; i++) {
      var c = CAMS[i];
      if (pos > c.b && i < CAMS.length - 1) continue;
      if (pos >= c.a || i === 0) return { cam: camera(c.name, w, h, now), name: c.name };
      var p = CAMS[i - 1];
      var f = clamp((pos - p.b) / (c.a - p.b), 0, 1);
      var tt = reduce ? (f < 0.5 ? 0 : 1) : sstep5(f);
      return { cam: blend(camera(p.name, w, h, now), camera(c.name, w, h, now), tt, w, h), name: tt < 0.5 ? p.name : c.name };
    }
    return null;
  }

  var lastCam = null;
  function updateCamera(now, pos) {
    var r = camAt(pos, W, H, now);
    if (!r) return;
    var cam = r.cam;
    if (readyAt && !reduce) {
      var k = easeOut(clamp((now - readyAt) / 3200, 0, 1));
      cam.zoom -= (1 - k) * 1.4;
      cam.lon -= (1 - k) * 40;
    }
    veil.style.opacity = cam.veil.toFixed(3);
    choose(r.name);
    if (!map) return;
    var c = lastCam;
    if (
      c &&
      Math.abs(c.lon - cam.lon) < 1e-5 &&
      Math.abs(c.lat - cam.lat) < 1e-5 &&
      Math.abs(c.zoom - cam.zoom) < 1e-4 &&
      Math.abs(c.pitch - cam.pitch) < 0.01 &&
      Math.abs(c.bearing - cam.bearing) < 0.01 &&
      Math.abs(c.pad.left - cam.pad.left) < 0.5 &&
      Math.abs(c.pad.bottom - cam.pad.bottom) < 0.5
    ) {
      return;
    }
    try {
      map.jumpTo({ center: [wrap(cam.lon), clamp(cam.lat, -80, 80)], zoom: cam.zoom, pitch: cam.pitch, bearing: cam.bearing, padding: cam.pad });
    } catch (err) {
      /* the map may be mid-rebuild after a lost context */
    }
    lastCam = cam;
  }

  // ---------------------------------------------------------------------
  // Panels
  // ---------------------------------------------------------------------

  var MOVE = reduce ? 0 : 1; // reduced motion: fades only

  function easeIn(t) { return t * t * t; }
  function r1(v) { return Math.round(v * 10) / 10; }

  function words(node) {
    if (!node) return [];
    var list = node.textContent.trim().split(/\s+/);
    node.textContent = '';
    return list.map(function (t, i) {
      var s = document.createElement('span');
      s.className = 'wd';
      s.textContent = t;
      node.appendChild(s);
      if (i < list.length - 1) node.appendChild(document.createTextNode(' '));
      return s;
    });
  }

  // Writes only what changed.
  function put(node, tf, op, blur) {
    if (tf !== null && node._tf !== tf) {
      node.style.transform = tf;
      node._tf = tf;
    }
    var o = op.toFixed(3);
    if (node._op !== o) {
      node.style.opacity = o;
      node._op = o;
    }
    // Blur is drawn only on plain text (the hero). On glass panels a filter
    // switches off their backdrop frost mid-transition and re-renders the
    // globe behind them every frame, so they fade and move instead. The blur
    // is snapped to 0.5 px steps so it re-rasterises a few times per
    // transition, not on every frame.
    if (blur !== undefined && node._blur) {
      var bv = Math.round(blur * MOVE * 2) / 2;
      var b = bv >= 0.5 ? 'blur(' + bv + 'px)' : 'none';
      if (node._bl !== b) {
        node.style.filter = b;
        node._bl = b;
      }
    }
  }
  function flag(P, cls, on) {
    if (P[cls] === on) return;
    P[cls] = on;
    P.el.classList.toggle(cls, on);
  }

  var panels = {};
  Array.prototype.forEach.call(document.querySelectorAll('[data-panel]'), function (node) {
    var demo = node.querySelector('.ch-demo');
    panels[node.dataset.panel] = {
      el: node,
      copy: node.querySelector('.ch-copy, .app-copy'),
      demo: demo,
      glass: demo ? Array.prototype.slice.call(demo.querySelectorAll('.glass, .emergency')) : [],
      rise: words(node.querySelector('[data-rise]')),
      lit: words(node.querySelector('[data-lit]')),
      show: node.classList.contains('show'),
      live: node.classList.contains('live'),
    };
  });

  function litWords(list, lp) {
    var n = list.length;
    for (var j = 0; j < n; j++) {
      var a = MOVE ? clamp((lp * (n + 4) - j) / 4, 0, 1) : 1;
      put(list[j], null, 0.18 + 0.82 * a);
    }
  }

  // A chapter: copy rises in, its heading word by word, the body lights up
  // as it lands; the demo follows on a 3D tilt. On the way out the copy
  // leaves faster than the demo (parallax), and both soften.
  function chapterFx(P, Hd, pos) {
    var en = clamp((pos - (Hd.a - ENTER)) / ENTER, 0, 1);
    var ex = clamp((pos - Hd.b) / EXIT, 0, 1);
    var on = en > 0 && ex < 1;
    flag(P, 'show', on);
    if (!on) return;
    flag(P, 'live', en > 0.75 && ex < 0.35);

    var ce = easeOut(en);
    var cx = easeIn(ex);
    put(P.copy, 'translate3d(0,' + r1(((1 - ce) * 64 - cx * 120) * MOVE) + 'px,0)', ce * (1 - cx), (1 - ce) * 10 + cx * 8);

    for (var i = 0; i < P.rise.length; i++) {
      var k = easeOut(clamp(en * 1.6 - i * 0.12, 0, 1));
      put(P.rise[i], 'translate3d(0,' + r1((1 - k) * 0.6 * MOVE * 100) / 100 + 'em,0)', MOVE ? k : 1);
    }
    litWords(P.lit, clamp((pos - (Hd.a - ENTER * 0.8)) / (ENTER * 0.85), 0, 1));

    if (!P.demo) return;
    var de = easeOut(clamp((en - 0.22) / 0.78, 0, 1));
    var dx = easeIn(clamp((ex - 0.08) / 0.92, 0, 1));
    var tf =
      'translate3d(0,' + r1(((1 - de) * 160 - dx * 70) * MOVE) + 'px,0) rotateX(' + r1(((1 - de) * 28 - dx * 12) * MOVE) +
      'deg) scale(' + (1 - ((1 - de) * 0.06 + dx * 0.03) * MOVE).toFixed(4) + ')';
    if (P.demo._tf !== tf) {
      P.demo.style.transform = tf;
      P.demo._tf = tf;
    }
    // Opacity goes on each glass piece, never on a wrapper: a translucent
    // ancestor would stop the frosted backdrop from rendering.
    for (var g = 0; g < P.glass.length; g++) {
      var gi = easeOut(clamp((en - 0.22 - g * 0.07) / 0.65, 0, 1));
      put(P.glass[g], 'translate3d(0,' + r1((1 - gi) * 24 * MOVE) + 'px,0)', gi * (1 - dx), (1 - gi) * 8 + dx * 6);
    }
  }

  // Hero: the headline breaks apart upward, each word at its own speed,
  // while the camera leaves.
  var heroCopy = document.querySelector('.hero-copy');
  if (heroCopy) heroCopy._blur = true;
  var heroWords = Array.prototype.slice.call(document.querySelectorAll('.p-hero .w'));
  var heroSub = document.querySelector('.hero-sub');
  var cue = document.querySelector('.scroll-cue');
  function heroFx(pos) {
    var P = panels.hero;
    var x = clamp((pos - HOLD.hero.b) / 0.38, 0, 1);
    flag(P, 'show', x < 1);
    flag(P, 'live', x < 0.3);
    if (cue && cue._gone !== pos > 0.02) {
      cue._gone = pos > 0.02;
      cue.classList.toggle('gone', cue._gone);
    }
    if (x >= 1) return;
    var e = easeIn(x);
    put(heroCopy, 'translate3d(0,' + r1(-x * 40 * MOVE) + 'px,0) scale(' + (1 + x * 0.04 * MOVE).toFixed(4) + ')', 1 - e, x * 12);
    for (var i = 0; i < heroWords.length; i++) {
      var tf = 'translate3d(0,' + r1(-x * (16 + i * 22) * MOVE) + 'px,0)';
      if (heroWords[i]._tf !== tf) {
        heroWords[i].style.transform = tf;
        heroWords[i]._tf = tf;
      }
    }
    put(heroSub, 'translate3d(0,' + r1(-x * 90 * MOVE) + 'px,0)', 1 - clamp(x * 1.6, 0, 1));
  }

  // The app: the phone stands up out of the globe and turns as you scroll;
  // halfway through, its screen changes from the live sky to a tapped flight.
  var phone = document.querySelector('[data-phone]');
  var scr1 = document.querySelector('.screen .s1');
  var scr2 = document.querySelector('.screen .s2');
  var chipsA = Array.prototype.slice.call(document.querySelectorAll('.chip[data-set="a"]'));
  var chipsB = Array.prototype.slice.call(document.querySelectorAll('.chip[data-set="b"]'));
  var steps = Array.prototype.slice.call(document.querySelectorAll('.steps li'));
  var mx = 0;
  var my = 0;
  var smx = 0;
  var smy = 0;
  listen(window, 
    'pointermove',
    function (e) {
      mx = (e.clientX / window.innerWidth) * 2 - 1;
      my = (e.clientY / window.innerHeight) * 2 - 1;
    },
    { passive: true }
  );

  function chip(node, k) {
    var z = parseFloat(node.dataset.z) * k * MOVE;
    put(node, 'translate3d(-50%,calc(-50% + ' + r1((1 - k) * 40 * MOVE) + 'px),' + r1(z) + 'px)', k);
  }

  function demoFx(pos) {
    var P = panels.demo;
    var Hd = HOLD.demo;
    chapterFx(P, Hd, pos);
    if (!P.show) return;
    var en = clamp((pos - (Hd.a - ENTER)) / ENTER, 0, 1);
    var q = clamp((pos - Hd.a) / (Hd.b - Hd.a), 0, 1);
    var pe = easeOut(clamp((en - 0.1) / 0.9, 0, 1));
    var px = easeIn(clamp((pos - Hd.b) / EXIT, 0, 1)); // leaving: it lifts away before the plans arrive
    smx += (mx - smx) * 0.08;
    smy += (my - smy) * 0.08;
    var ty = ((1 - pe) * VH * 0.6 - px * VH * 0.22) * MOVE;
    var rx = ((1 - pe) * 50 + 6 - q * 4 - smy * 4 - px * 18) * MOVE;
    var ry = (lerp(-24, 16, smooth(q)) + smx * 6) * MOVE;
    var s = 1 - (1 - pe) * 0.14 * MOVE;
    put(
      phone,
      'translate3d(0,' + r1(ty) + 'px,0) rotateX(' + r1(rx) + 'deg) rotateY(' + r1(ry) + 'deg) scale(' + s.toFixed(4) + ')',
      (MOVE ? clamp(pe * 1.4, 0, 1) : en) * (1 - px)
    );
    var sw = smooth(clamp((q - 0.42) / 0.16, 0, 1));
    put(scr1, 'scale(' + (1 + 0.06 * sw * MOVE).toFixed(4) + ')', 1);
    put(scr2, 'scale(' + (1.06 - 0.06 * sw * MOVE).toFixed(4) + ')', sw);
    var outA = 1 - smooth(clamp((q - 0.3) / 0.12, 0, 1));
    for (var a = 0; a < chipsA.length; a++) chip(chipsA[a], easeOut(clamp(pe * 1.6 - 0.5 - a * 0.25, 0, 1)) * outA);
    for (var b = 0; b < chipsB.length; b++) chip(chipsB[b], easeOut(clamp((q - 0.56) / 0.12 - b * 0.4, 0, 1)) * (1 - clamp(px * 1.6, 0, 1)));
    var second = q >= 0.5;
    if (steps.length && steps[1]._on !== second) {
      steps[1]._on = second;
      steps[0].classList.toggle('on', !second);
      steps[1].classList.toggle('on', second);
    }
  }

  // Plans rise into place as they scroll up, on a slight tilt.
  var plansSec = document.getElementById('plans');
  var plansHead = plansSec.querySelector('.plans-head');
  var plansLit = words(plansHead.querySelector('[data-lit]'));
  var planWraps = Array.prototype.slice.call(document.querySelectorAll('.plan-wrap'));
  var planCards = planWraps.map(function (w) { return w.querySelector('.plan'); });
  var foot = document.querySelector('.foot');
  var M = { plans: 0, head: 0, cards: [], foot: 0, max: 1 };

  function plansFx(y) {
    if (y + VH < M.head - 40) return;
    litWords(plansLit, clamp((y + VH - M.head) / (VH * 0.5), 0, 1));
    for (var i = 0; i < planWraps.length; i++) {
      var p = clamp((y + VH - M.cards[i]) / (VH * 0.55) - i * 0.08, 0, 1);
      var e = easeOut(p);
      var tf = 'translate3d(0,' + r1((1 - e) * 90 * MOVE) + 'px,0) rotateX(' + r1((1 - e) * 16 * MOVE) + 'deg)';
      if (planWraps[i]._tf !== tf) {
        planWraps[i].style.transform = tf;
        planWraps[i]._tf = tf;
      }
      put(planCards[i], null, e, (1 - e) * 6);
    }
  }

  // Where you are, reported to the page (the top bar's ask pill and the dock).
  var navVisible = null;
  var navName = null;
  function navFx(pos, y) {
    var vis = pos > 0.55 && y + VH * 0.85 < M.foot;
    var name = 'hero';
    if (y >= M.plans - VH * 0.4) name = 'plans';
    else for (var i = 1; i < HOLDS.length; i++) if (pos >= HOLDS[i].a - ENTER * 0.5) name = HOLDS[i].name;
    if (vis !== navVisible || name !== navName) {
      navVisible = vis;
      navName = name;
      if (hooks && hooks.onNav) hooks.onNav({ scene: name, visible: vis });
    }
  }

  // ---------------------------------------------------------------------
  // Scrolling: native and free (no auto-snap), lightly smoothed for the
  // visuals; nav links glide to their scene.
  // ---------------------------------------------------------------------

  var story = document.getElementById('story');
  var anchors = Array.prototype.slice.call(document.querySelectorAll('.anchor'));
  var W = window.innerWidth;
  var H = window.innerHeight;
  var VH = H; // the timeline's unit; ignores the phone address bar coming and going
  var VW = W;

  function absTop(node) {
    var t = 0;
    while (node) {
      t += node.offsetTop;
      node = node.offsetParent;
    }
    return t;
  }

  function targetFor(name) {
    if (name === 'plans') return M.plans;
    var Hd = HOLD[name];
    if (!Hd || name === 'hero') return 0;
    return (Hd.a + (name === 'demo' ? 0.1 : 0.25)) * VH;
  }

  function layout() {
    story.style.height = Math.round((STORY_END + 1) * VH) + 'px';
    M.plans = absTop(plansSec);
    M.head = absTop(plansHead);
    M.cards = planWraps.map(absTop);
    M.foot = absTop(foot);
    M.max = Math.max(1, document.documentElement.scrollHeight - H);
    anchors.forEach(function (a) { a.style.top = Math.round(targetFor(a.dataset.at)) + 'px'; });
  }

  var tween = null;
  function easeInOut(t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
  function goTo(y) {
    y = clamp(y, 0, M.max);
    if (reduce) {
      window.scrollTo(0, y);
      return;
    }
    var d = Math.abs(y - window.scrollY) / VH;
    tween = { from: window.scrollY, to: y, t0: performance.now(), dur: clamp(520 + d * 260, 600, 2600) };
  }

  function idTarget(id) {
    if (id === 'top' || id === '') return 0;
    if (id === 'plans') return M.plans;
    var an = document.getElementById(id);
    if (an && an.classList.contains('anchor')) return targetFor(an.dataset.at);
    return null;
  }

  listen(document, 'click', function (e) {
    var a = e.target.closest ? e.target.closest('a[href^="#"]') : null;
    if (!a) return;
    var id = a.getAttribute('href').slice(1);
    var y = idTarget(id);
    if (y === null) return;
    e.preventDefault();
    goTo(y);
    if (history.replaceState) history.replaceState(null, '', id === 'top' ? location.pathname : '#' + id);
  });

  var lastY = window.scrollY;
  var dir = 1;
  var lastScrollAt = 0;
  var held = false;
  listen(window, 
    'scroll',
    function () {
      var y = window.scrollY;
      if (y !== lastY) dir = y > lastY ? 1 : -1;
      lastY = y;
      lastScrollAt = performance.now();
    },
    { passive: true }
  );
  function interrupt() { tween = null; }

  // Momentum for mouse wheels. A wheel moves the page in ~100 px notches, so
  // every scene was jerked forward a notch at a time. Notches now feed a
  // target the page glides to (the way trackpads already feel). Trackpads,
  // touch, keys and the scrollbar stay fully native.
  var wheelTo = null; // where the glide is heading
  var wheelAt = 0; // where it is now (float, so it never stalls on rounding)
  var wheelSet = -1; // the last position we scrolled to
  var padUntil = 0; // a trackpad was seen recently: leave it native
  listen(
    window,
    'wheel',
    function (e) {
      if (reduce || e.ctrlKey || e.defaultPrevented || !e.deltaY) return;
      var now = performance.now();
      var pad = e.deltaMode === 0 && (Math.abs(e.deltaY) < 40 || e.deltaX !== 0 || e.deltaY % 1 !== 0);
      if (pad) padUntil = now + 600;
      if (pad || now < padUntil) {
        wheelTo = null;
        return;
      }
      e.preventDefault();
      tween = null;
      var d = e.deltaY * (e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? VH : 1);
      if (wheelTo === null) {
        wheelAt = window.scrollY;
        wheelTo = wheelAt;
      }
      wheelTo = clamp(wheelTo + d, 0, M.max);
    },
    { passive: false }
  );
  ['touchstart', 'mousedown', 'keydown'].forEach(function (ev) {
    listen(window, ev, function () { wheelTo = null; }, { passive: true });
  });

  function glide(dt) {
    if (wheelTo === null) return;
    // Someone else moved the page (scrollbar, find-in-page): let them.
    if (wheelSet >= 0 && Math.abs(window.scrollY - wheelSet) > 2) {
      wheelTo = null;
      return;
    }
    wheelAt += (wheelTo - wheelAt) * (1 - Math.exp((-dt / 1000) * 10));
    if (Math.abs(wheelTo - wheelAt) < 0.3) wheelAt = wheelTo;
    window.scrollTo(0, wheelAt);
    wheelSet = window.scrollY;
    if (wheelAt === wheelTo) wheelTo = null;
  }
  ['wheel', 'keydown'].forEach(function (ev) { listen(window, ev, interrupt, { passive: true }); });
  ['touchstart', 'mousedown'].forEach(function (ev) {
    listen(window, ev, function () { tween = null; held = true; }, { passive: true });
  });
  ['touchend', 'touchcancel', 'mouseup'].forEach(function (ev) {
    listen(window, ev, function () { held = false; lastScrollAt = performance.now(); }, { passive: true });
  });

  listen(window, 'resize', function () {
    W = window.innerWidth;
    H = window.innerHeight;
    lastCam = null;
    if (W === VW && Math.abs(H - VH) < 150) {
      M.max = Math.max(1, document.documentElement.scrollHeight - H);
      return;
    }
    // A real resize or a rotation: keep the reader in the same scene.
    var pos = window.scrollY / VH;
    VW = W;
    VH = H;
    layout();
    if (pos < STORY_END) {
      window.scrollTo(0, pos * VH);
      cur = pos * VH;
    }
  });

  // ---------------------------------------------------------------------
  // The cards: live readouts of the simulated flights
  // ---------------------------------------------------------------------

  function $(id) { return document.getElementById(id); }
  function eta(st) {
    var gs = Math.max(st.gs, 140);
    return Math.round((st.left / (gs * 1.852)) * 60);
  }
  function etaText(m) { return m >= 60 ? Math.floor(m / 60) + ' h ' + (m % 60) + ' min' : m + ' min'; }

  var tab = 'arr';
  var PLANE_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 16v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5z"/></svg>';

  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  function boardRows() {
    var mode = modeOf(W, H);
    return mode === 'land' ? 2 : mode === 'desk' && H > 820 ? 5 : 3;
  }

  function renderCards() {
    var nowT = performance.now();
    var aheadKm = function (f) { return ((nowT - simT) / 3600000) * stateOf(f).gs * 1.852; };

    var st = stateOf(STAR, aheadKm(STAR));
    var p = 1 - st.left / STAR.D;
    $('fc-fill').style.width = (p * 100).toFixed(2) + '%';
    $('fc-plane').style.left = (p * 100).toFixed(2) + '%';
    $('fc-left').textContent = fmt(st.left) + ' km to go · arrives in ≈ ' + etaText(eta(st));
    $('fc-alt').textContent = fmt(st.alt) + ' ft';
    $('fc-gs').textContent = Math.round(st.gs) + ' kt';
    $('fc-trk').textContent = Math.round(st.trk) + '°';

    var arr = [];
    var dep = [];
    for (var i = 0; i < flights.length; i++) {
      var f = flights[i];
      if (f.dst === AP.JFK) {
        var s1 = stateOf(f, aheadKm(f));
        if (s1.left < 900) arr.push({ f: f, st: s1, m: eta(s1) });
      } else if (f.org === AP.JFK && f.s < 420) {
        dep.push({ f: f, st: stateOf(f, aheadKm(f)) });
      }
    }
    arr.sort(function (a, b) { return a.st.left - b.st.left; });
    dep.sort(function (a, b) { return a.f.s - b.f.s; });
    $('bd-arr-n').textContent = arr.length;
    $('bd-dep-n').textContent = dep.length;
    var rows = (tab === 'arr' ? arr : dep).slice(0, boardRows()).map(function (r) {
      var place = tab === 'arr' ? 'from ' + r.f.org.city : r.f.dst ? 'to ' + r.f.dst.city : 'departed';
      var right = tab === 'arr' ? (r.m <= 1 ? '<span class="eta now">Landing</span>' : '<span class="eta">' + etaText(r.m) + '</span>') : '<span class="eta">' + fmt(r.st.alt) + ' ft</span>';
      return '<li data-k="' + r.f.hex + '">' + PLANE_SVG + '<div><b>' + esc(r.f.cs) + '</b><small>' + esc(place) + ' · ' + r.f.type + '</small></div>' + right + '</li>';
    });
    var box = $('bd-rows');
    var keys = rows.join('');
    var sig = tab + arr.length + dep.length + rows.length + (rows[0] || '').slice(0, 30);
    if (box.getAttribute('data-sig') !== sig) {
      box.innerHTML = keys;
      box.setAttribute('data-sig', sig);
    } else {
      // Same rows: update the numbers in place without replaying the entrance.
      var lis = box.children;
      var src = document.createElement('ul');
      src.innerHTML = keys;
      for (var j = 0; j < lis.length && j < src.children.length; j++) {
        lis[j].lastElementChild.outerHTML = src.children[j].lastElementChild.outerHTML;
      }
    }

    var cs = stateOf(CLIMB, aheadKm(CLIMB));
    $('al-body').textContent =
      cs.alt < CLIMB.alt - 200 ? 'Climbing through ' + fmt(cs.alt) + ' ft toward New York' : 'Cruising at ' + fmt(cs.alt) + ' ft toward New York';
  }

  document.querySelectorAll('.tabs button').forEach(function (b) {
    b.addEventListener('click', function () {
      tab = b.dataset.tab;
      document.querySelectorAll('.tabs button').forEach(function (x) { x.setAttribute('aria-selected', String(x === b)); });
      $('bd-rows').removeAttribute('data-sig');
      renderCards();
    });
  });

  // The demo buttons respond, like the app's.
  var follow = document.querySelector('[data-follow]');
  if (follow) {
    follow.addEventListener('click', function () {
      var on = follow.classList.toggle('btn-quiet');
      follow.classList.toggle('btn-primary', !on);
      follow.classList.toggle('on', on);
      follow.querySelector('span').textContent = on ? 'Following' : 'Follow';
    });
  }
  document.querySelectorAll('[data-toggle]').forEach(function (b) {
    var labels = b.dataset.toggle.split('|');
    b.addEventListener('click', function () {
      var on = b.classList.toggle('on');
      b.querySelector('span').textContent = on ? labels[0] : labels[1];
    });
  });

  // Plans tilt toward the pointer.
  document.querySelectorAll('[data-tilt]').forEach(function (card) {
    if (reduce) return;
    card.addEventListener('pointermove', function (e) {
      var r = card.getBoundingClientRect();
      var x = (e.clientX - r.left) / r.width - 0.5;
      var yy = (e.clientY - r.top) / r.height - 0.5;
      card.style.transform = 'rotateX(' + (-yy * 7).toFixed(2) + 'deg) rotateY(' + (x * 9).toFixed(2) + 'deg) translateZ(8px)';
    });
    card.addEventListener('pointerleave', function () { card.style.transform = ''; });
  });

  // ---------------------------------------------------------------------
  // Loop
  // ---------------------------------------------------------------------

  var cur = window.scrollY;
  var lastT = performance.now();

  function frame(now) {
    var dt = Math.min(64, now - lastT);
    lastT = now;
    if (tween) {
      var k = clamp((now - tween.t0) / tween.dur, 0, 1);
      window.scrollTo(0, tween.from + (tween.to - tween.from) * easeInOut(k));
      if (k >= 1) tween = null;
    }
    glide(dt);
    // The scene follows the scroll exactly: wheel input is already eased by
    // glide(), and trackpads and touch bring their own momentum, so a second
    // smoothing layer would only add lag.
    cur = wheelTo !== null ? wheelAt : window.scrollY;
    var pos = cur / VH;
    updateCamera(now, pos);
    heroFx(pos);
    chapterFx(panels.route, HOLD.route, pos);
    chapterFx(panels.airport, HOLD.airport, pos);
    chapterFx(panels.alerts, HOLD.alerts, pos);
    chapterFx(panels.sky, HOLD.sky, pos);
    demoFx(pos);
    plansFx(cur);
    navFx(pos, cur);
    if (!stopped) rafId = requestAnimationFrame(frame);
  }

  layout();
  renderCards();
  every(function () {
    if (!document.hidden) renderCards();
  }, 1000);
  rafId = requestAnimationFrame(frame);

  function boot() {
    layout();
    var y = idTarget(location.hash.slice(1));
    if (location.hash && y !== null) {
      window.scrollTo(0, y);
      cur = y;
    }
    loadGlobe();
  }

  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = reject;
      document.head.appendChild(s);
    });
  }
  function loadCss(href) {
    if (document.querySelector('link[href="' + href + '"]')) return;
    var l = document.createElement('link');
    l.rel = 'stylesheet';
    l.href = href;
    document.head.appendChild(l);
  }
  function loadGlobe() {
    var base = (hooks && hooks.globeBase) || 'globe/';
    loadCss(base + 'vendor/maplibre-gl.css');
    loadCss(base + 'globe.css');
    (window.maplibregl ? Promise.resolve() : loadScript(base + 'vendor/maplibre-gl.js'))
      .then(function () { return window.PlaneGlobeEarth ? null : loadScript(base + 'earth.js'); })
      .then(function () { return window.PlaneGlobe ? null : loadScript(base + 'globe.js'); })
      .then(function () { if (!stopped) startGlobe(); })
      .catch(function (err) { if (window.console) console.warn('[globe] failed to load', err); });
  }
  // The globe comes in after first paint so the headline is never waiting.
  if (document.readyState === 'complete') boot();
  else listen(window, 'load', boot);

  return function destroy() {
    stopped = true;
    cancelAnimationFrame(rafId);
    offs.forEach(function (off) { off(); });
    timers.forEach(function (id) { clearInterval(id); });
    if (globe && globe.destroy) {
      try { globe.destroy(); } catch (err) { /* already gone */ }
    }
  };
}
