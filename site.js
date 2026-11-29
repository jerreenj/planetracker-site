/*
 * Planetracker landing page.
 *
 * The background is the app's own globe engine (globe/globe.js). The page
 * scrolls; the camera follows: each section names a camera ("data-cam") and
 * the view is interpolated between them as you scroll, with a pull-back on
 * long jumps, so moving down the page is one continuous flight.
 *
 * Aircraft here are SIMULATED (great-circle flights between real airports),
 * so the page works anywhere without a backend; the footer says so.
 */
(function () {
  'use strict';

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

  function startGlobe() {
    if (!window.PlaneGlobe || !window.maplibregl) return;
    globe = window.PlaneGlobe.create(el, {
      spin: false,
      center: [heroBase, 18],
      onEvent: function (e) {
        if (e.t === 'ready') {
          readyAt = performance.now();
          el.classList.add('on');
          advance(performance.now());
          globe.send({ t: 'ac', full: true, list: tuples() });
          setInterval(function () {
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
  // Cameras
  // ---------------------------------------------------------------------

  function orbitZoom(diameter, lat) {
    return Math.log2((diameter * Math.PI * Math.cos((lat || 0) * D2R)) / 512);
  }

  function camera(name, w, h, now) {
    var mobile = w < 820;
    var spinLon = heroBase + (reduce ? 0 : ((now - t0) / 1000) * 2.4);
    var side = mobile
      ? { top: h * 0.26, bottom: h * 0.44, left: 0, right: 0 }
      : { top: 80, bottom: 60, left: Math.min(520, w * 0.44), right: 40 };
    switch (name) {
      case 'hero': {
        var pad = mobile ? { top: 40, bottom: h * 0.5, left: 0, right: 0 } : { top: 0, bottom: 0, left: Math.min(w * 0.48, 760), right: 0 };
        var d = mobile ? Math.min(w * 1.04, (h - pad.bottom) * 1.02) : Math.min((w - pad.left) * 0.86, h * 0.88);
        return { lon: spinLon, lat: 18, zoom: orbitZoom(d, 18), pitch: 0, bearing: 0, pad: pad, veil: 0 };
      }
      case 'route': {
        var mid = slerp(STAR.A, STAR.B, 0.52);
        var chord = Math.sin(angle(STAR.A, STAR.B) / 2);
        var room = Math.min(w - side.left - side.right, h - side.top - side.bottom) * (mobile ? 1.0 : 0.92);
        var z = Math.log2((room * Math.PI * Math.cos(mid[1] * D2R)) / (512 * chord));
        return { lon: mid[0], lat: mid[1], zoom: z, pitch: 24, bearing: -6, pad: side, veil: 0 };
      }
      case 'airport':
        return { lon: -73.83, lat: 40.6, zoom: mobile ? 8.3 : 8.9, pitch: 60, bearing: -26, pad: side, veil: 0 };
      case 'alerts': {
        var st = stateOf(CLIMB, ((now - simT) / 3600000) * stateOf(CLIMB).gs * 1.852);
        return { lon: st.lon, lat: st.lat, zoom: mobile ? 8.4 : 8.9, pitch: 62, bearing: st.trk - 34, pad: side, veil: 0 };
      }
      case 'sky':
        return { lon: 8, lat: 46, zoom: mobile ? 3.1 : 3.85, pitch: 42, bearing: -10, pad: side, veil: 0 };
      case 'demo':
      case 'plans': {
        var dd = mobile ? w * 1.15 : Math.min(w, h) * 0.95;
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
      default:
        return null;
    }
  }

  var scenes = [];
  function measure() {
    var vh = window.innerHeight;
    scenes = Array.prototype.map.call(document.querySelectorAll('[data-cam]'), function (s) {
      var r = s.getBoundingClientRect();
      var top = r.top + window.scrollY;
      var y = s.dataset.cam === 'hero' ? 0 : s.dataset.cam === 'demo' ? top + vh * 0.5 : top + r.height / 2 - vh / 2;
      return { name: s.dataset.cam, y: y };
    });
  }

  function blend(a, b, t) {
    var ang = angle([a.lon, a.lat], [b.lon, b.lat]) * R2D;
    var dip = clamp(ang / 55, 0, 1.5) * Math.sin(Math.PI * t);
    return {
      lon: lerpAngle(a.lon, b.lon, t),
      lat: lerp(a.lat, b.lat, t),
      zoom: Math.max(0.7, lerp(a.zoom, b.zoom, t) - dip),
      pitch: lerp(a.pitch, b.pitch, t) * (1 - Math.min(1, dip * 0.6)),
      bearing: lerpAngle(a.bearing, b.bearing, t),
      pad: {
        top: lerp(a.pad.top, b.pad.top, t),
        bottom: lerp(a.pad.bottom, b.pad.bottom, t),
        left: lerp(a.pad.left, b.pad.left, t),
        right: lerp(a.pad.right, b.pad.right, t),
      },
      veil: lerp(a.veil, b.veil, t),
    };
  }

  var cur = window.scrollY;
  var lastCam = null;

  function updateCamera(now, w, h) {
    if (!scenes.length) return;
    var y = cur;
    var i = 0;
    while (i < scenes.length - 1 && y >= scenes[i + 1].y) i++;
    var a = scenes[i];
    var b = scenes[Math.min(i + 1, scenes.length - 1)];
    var t = b === a ? 0 : clamp((y - a.y) / (b.y - a.y), 0, 1);
    // Rest on each scene while its text is in view; fly in between.
    var tt = smooth(clamp((t - 0.16) / 0.68, 0, 1));
    var cam = blend(camera(a.name, w, h, now), camera(b.name, w, h, now), tt);

    if (readyAt && !reduce) {
      var k = easeOut(clamp((now - readyAt) / 3200, 0, 1));
      cam.zoom -= (1 - k) * 1.4;
      cam.lon -= (1 - k) * 40;
    }
    veil.style.opacity = cam.veil.toFixed(3);
    choose(tt < 0.5 ? a.name : b.name);

    if (map) {
      var c = lastCam;
      if (
        !c ||
        Math.abs(c.lon - cam.lon) > 1e-4 ||
        Math.abs(c.lat - cam.lat) > 1e-4 ||
        Math.abs(c.zoom - cam.zoom) > 1e-4 ||
        Math.abs(c.pitch - cam.pitch) > 0.01 ||
        Math.abs(c.bearing - cam.bearing) > 0.01 ||
        Math.abs(c.pad.left - cam.pad.left) > 0.5 ||
        Math.abs(c.pad.bottom - cam.pad.bottom) > 0.5
      ) {
        try {
          map.jumpTo({ center: [wrap(cam.lon), clamp(cam.lat, -80, 80)], zoom: cam.zoom, pitch: cam.pitch, bearing: cam.bearing, padding: cam.pad });
        } catch (err) {
          /* the map may be mid-rebuild after a lost context */
        }
        lastCam = cam;
      }
    }
  }

  // ---------------------------------------------------------------------
  // Page effects: reveals, parallax, the 3D phone, tilt
  // ---------------------------------------------------------------------

  var io = new IntersectionObserver(
    function (entries) {
      entries.forEach(function (e) {
        if (e.isIntersecting) {
          e.target.classList.add('in');
          if (e.target.classList.contains('toast')) e.target.classList.add('ping');
        }
      });
    },
    { threshold: 0.2, rootMargin: '0px 0px -8% 0px' }
  );
  document.querySelectorAll('.reveal').forEach(function (n) { io.observe(n); });

  var hero = document.querySelector('[data-hero]');
  var cue = document.querySelector('.scroll-cue');
  var depthEls = Array.prototype.slice.call(document.querySelectorAll('[data-depth]'));
  var showcase = document.getElementById('app');
  var phone = document.querySelector('[data-phone]');
  var chips = Array.prototype.slice.call(document.querySelectorAll('[data-chip]'));
  var mx = 0;
  var my = 0;
  var smx = 0;
  var smy = 0;

  window.addEventListener(
    'pointermove',
    function (e) {
      mx = (e.clientX / window.innerWidth) * 2 - 1;
      my = (e.clientY / window.innerHeight) * 2 - 1;
    },
    { passive: true }
  );

  function effects(w, h) {
    var y = cur;
    // Hero drifts up and fades as the camera leaves.
    if (hero) {
      var k = clamp(y / (h * 0.7), 0, 1);
      hero.style.transform = 'translate3d(0,' + (-y * 0.28).toFixed(1) + 'px,0)';
      hero.style.opacity = (1 - k * 1.15).toFixed(3);
      if (cue) cue.classList.toggle('gone', y > 20);
    }
    if (reduce) return;
    // Cards float at their own depth.
    for (var i = 0; i < depthEls.length; i++) {
      var n = depthEls[i];
      var r = n.parentElement.getBoundingClientRect();
      var off = r.top + r.height / 2 - h / 2;
      if (r.bottom < -h || r.top > h * 2) continue;
      var d = parseFloat(n.dataset.depth);
      n.style.transform = 'translate3d(0,' + (off * d).toFixed(1) + 'px,0)';
    }
    // The phone turns to face you as you scroll through the showcase.
    if (showcase && phone) {
      var sr = showcase.getBoundingClientRect();
      if (sr.bottom > 0 && sr.top < h) {
        var p = clamp(-sr.top / Math.max(1, sr.height - h), 0, 1);
        var e = easeOut(clamp(p * 1.7, 0, 1));
        smx += (mx - smx) * 0.08;
        smy += (my - smy) * 0.08;
        var ry = lerp(-42, -10, e) + smx * 8 + p * 14;
        var rx = lerp(22, 4, e) - smy * 6;
        var tz = lerp(-320, 0, e);
        var ty = lerp(120, 0, e) - p * 40;
        phone.style.transform =
          'translate3d(0,' + ty.toFixed(1) + 'px,' + tz.toFixed(1) + 'px) rotateX(' + rx.toFixed(2) + 'deg) rotateY(' + ry.toFixed(2) + 'deg)';
        for (var c = 0; c < chips.length; c++) {
          var z = parseFloat(chips[c].dataset.chip);
          var ce = easeOut(clamp(p * 2.2 - c * 0.18, 0, 1));
          chips[c].style.opacity = ce.toFixed(3);
          chips[c].style.transform =
            'translate3d(-50%, calc(-50% + ' + ((1 - ce) * 60).toFixed(1) + 'px), ' + (z * ce).toFixed(1) + 'px)';
        }
      }
    }
  }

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
  // The cards: live readouts of the simulated flights
  // ---------------------------------------------------------------------

  function $(id) { return document.getElementById(id); }
  function eta(st) {
    var gs = Math.max(st.gs, 140);
    var m = Math.round((st.left / (gs * 1.852)) * 60);
    return m;
  }
  function etaText(m) { return m >= 60 ? Math.floor(m / 60) + ' h ' + (m % 60) + ' min' : m + ' min'; }

  var tab = 'arr';
  var PLANE_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 16v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5z"/></svg>';

  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  function renderCards() {
    var nowT = performance.now();
    var aheadKm = function (f) { return ((nowT - simT) / 3600000) * stateOf(f).gs * 1.852; };

    // Flight card
    var st = stateOf(STAR, aheadKm(STAR));
    var p = 1 - st.left / STAR.D;
    $('fc-fill').style.width = (p * 100).toFixed(2) + '%';
    $('fc-plane').style.left = (p * 100).toFixed(2) + '%';
    $('fc-left').textContent = fmt(st.left) + ' km to go · arrives in ≈ ' + etaText(eta(st));
    $('fc-alt').textContent = fmt(st.alt) + ' ft';
    $('fc-gs').textContent = Math.round(st.gs) + ' kt';
    $('fc-trk').textContent = Math.round(st.trk) + '°';

    // Airport board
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
    var rows = (tab === 'arr' ? arr : dep).slice(0, window.innerWidth < 820 ? 3 : 5).map(function (r) {
      var place = tab === 'arr' ? 'from ' + r.f.org.city : r.f.dst ? 'to ' + r.f.dst.city : 'departed';
      var right = tab === 'arr' ? (r.m <= 1 ? '<span class="eta now">Landing</span>' : '<span class="eta">' + etaText(r.m) + '</span>') : '<span class="eta">' + fmt(r.st.alt) + ' ft</span>';
      return '<li data-k="' + r.f.hex + '">' + PLANE_SVG + '<div><b>' + esc(r.f.cs) + '</b><small>' + esc(place) + ' · ' + r.f.type + '</small></div>' + right + '</li>';
    });
    var box = $('bd-rows');
    var keys = rows.join('');
    if (box.getAttribute('data-sig') !== tab + arr.length + dep.length + (rows[0] || '').slice(0, 30)) {
      box.innerHTML = keys;
      box.setAttribute('data-sig', tab + arr.length + dep.length + (rows[0] || '').slice(0, 30));
    } else {
      // Same rows: update the numbers in place without replaying the entrance.
      var lis = box.children;
      var src = document.createElement('ul');
      src.innerHTML = keys;
      for (var j = 0; j < lis.length && j < src.children.length; j++) {
        lis[j].lastElementChild.outerHTML = src.children[j].lastElementChild.outerHTML;
      }
    }

    // Alert
    var cs = stateOf(CLIMB, aheadKm(CLIMB));
    $('al-body').textContent =
      cs.alt < CLIMB.alt - 200
        ? 'Climbing through ' + fmt(cs.alt) + ' ft toward New York'
        : 'Cruising at ' + fmt(cs.alt) + ' ft toward New York';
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

  // ---------------------------------------------------------------------
  // Loop
  // ---------------------------------------------------------------------

  var W = window.innerWidth;
  var H = window.innerHeight;
  window.addEventListener('resize', function () {
    W = window.innerWidth;
    H = window.innerHeight;
    measure();
    lastCam = null;
  });
  window.addEventListener('load', measure);

  function frame(now) {
    var target = window.scrollY;
    cur = reduce ? target : cur + (target - cur) * 0.11;
    if (Math.abs(target - cur) < 0.3) cur = target;
    updateCamera(now, W, H);
    effects(W, H);
    requestAnimationFrame(frame);
  }

  measure();
  renderCards();
  setInterval(function () {
    if (!document.hidden) renderCards();
  }, 1000);

  // The globe comes in after first paint so the headline is never waiting.
  function boot() {
    startGlobe();
    requestAnimationFrame(frame);
  }
  if (document.readyState === 'complete') boot();
  else window.addEventListener('load', boot);
})();
