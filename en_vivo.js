// Cálculo en el navegador: rehace window.PASS_DATA desde ahora con TLE frescos de CelesTrak y
// SGP4 (satellite.js), con la misma lógica que tools/preparar_paso.py, y después carga visor.js.
// Así la demo publicada no vence. Orden de las fuentes de TLE:
//   1. CelesTrak (guardado 2 h en el navegador, como pide CelesTrak),
//   2. el último TLE guardado en el navegador, aunque sea viejo,
//   3. el TLE incluido en datos_paso.js.
// Si satellite.js no carga (sin internet en terreno), el visor usa datos_paso.js tal cual.
'use strict';
(function () {
  const BASE = window.PASS_DATA;
  const SAT = window.satellite;
  const HORAS = 72;
  const PASO_S = 10;
  const CACHE_MS = 2 * 3600 * 1000;
  const MARGEN_ANTES_MIN = 2;
  const MARGEN_TOTAL_MIN = 3;
  const RAD = Math.PI / 180;
  const RUMBOS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE',
                  'S', 'SSO', 'SO', 'OSO', 'O', 'ONO', 'NO', 'NNO'];
  const rumbo = (az) => RUMBOS[Math.floor(((az % 360) + 360) % 360 / 22.5 + 0.5) % 16];
  const $ = (id) => document.getElementById(id);

  function cargarVisor() {
    const s = document.createElement('script');
    s.src = 'visor.js';
    document.body.appendChild(s);
  }

  if (!BASE || !SAT) {            // sin datos base o sin satellite.js: modo offline de siempre
    cargarVisor();
    return;
  }

  const aviso = $('aviso');
  aviso.textContent = 'Descargando TLE de CelesTrak y calculando los pasos…';
  aviso.hidden = false;

  // ---------- TLE ----------
  function leerCache(norad) {
    try { return JSON.parse(localStorage.getItem(`tle:${norad}`)); } catch (e) { return null; }
  }

  function guardarCache(norad, lineas) {
    try { localStorage.setItem(`tle:${norad}`, JSON.stringify({ t: Date.now(), lineas })); } catch (e) { /* sin almacenamiento */ }
  }

  async function descargar(norad) {
    const ctl = new AbortController();
    const reloj = setTimeout(() => ctl.abort(), 8000);
    try {
      const r = await fetch(`https://celestrak.org/NORAD/elements/gp.php?CATNR=${norad}&FORMAT=tle`, { signal: ctl.signal });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const lineas = (await r.text()).split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean);
      const l1 = lineas.find((l) => l.startsWith('1 '));
      const l2 = lineas.find((l) => l.startsWith('2 '));
      if (!l1 || !l2) throw new Error('respuesta sin TLE');
      return [lineas[0].startsWith('1 ') ? String(norad) : lineas[0].trim(), l1, l2];
    } finally {
      clearTimeout(reloj);
    }
  }

  async function obtenerTle(s) {
    const cache = leerCache(s.norad);
    if (cache && Date.now() - cache.t < CACHE_MS) return { lineas: cache.lineas, fuente: 'CelesTrak (guardado en el navegador)' };
    try {
      const lineas = await descargar(s.norad);
      guardarCache(s.norad, lineas);
      return { lineas, fuente: 'CelesTrak' };
    } catch (err) {
      if (cache) return { lineas: cache.lineas, fuente: 'TLE guardado en el navegador (falló la descarga)' };
      return { lineas: s.tle, fuente: 'TLE incluido en datos_paso.js (falló la descarga)' };
    }
  }

  // ---------- astronomía (igual que preparar_paso.py) ----------
  function elevacionSol(t, latDeg, lonDeg) {
    const d = (t - Date.UTC(2000, 0, 1, 12)) / 86400000;
    const g = ((357.529 + 0.98560028 * d) % 360) * RAD;
    const q = (280.459 + 0.98564736 * d) % 360;
    const lam = (q + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * RAD;
    const eps = (23.439 - 0.00000036 * d) * RAD;
    const ra = Math.atan2(Math.cos(eps) * Math.sin(lam), Math.cos(lam));
    const dec = Math.asin(Math.sin(eps) * Math.sin(lam));
    const gmst = ((280.46061837 + 360.98564736629 * d) % 360) * RAD;
    const h = gmst + lonDeg * RAD - ra;
    const lat = latDeg * RAD;
    return Math.asin(Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(h)) / RAD;
  }

  function tapado(az, el, obstaculos) {
    return obstaculos.some((o) => {
      const a0 = ((o.az_desde % 360) + 360) % 360;
      const a1 = ((o.az_hasta % 360) + 360) % 360;
      const dentro = a0 <= a1 ? az >= a0 && az <= a1 : az >= a0 || az <= a1;
      return dentro && el <= o.el_hasta;
    });
  }

  function orientacionDipolo(azAos, azLos) {
    const a = azAos * RAD, b = azLos * RAD;
    const cuerda = Math.atan2(Math.sin(b) - Math.sin(a), Math.cos(b) - Math.cos(a)) / RAD;
    return (((cuerda + 90) % 180) + 180) % 180;
  }

  // ---------- SGP4 ----------
  function mirar(satrec, obs, t) {
    const pv = SAT.propagate(satrec, new Date(t));
    if (!pv || !pv.position) return null;
    const ecf = SAT.eciToEcf(pv.position, SAT.gstime(new Date(t)));
    const la = SAT.ecfToLookAngles(obs, ecf);
    return { az: ((la.azimuth / RAD) % 360 + 360) % 360, el: la.elevation / RAD, rng: la.rangeSat };
  }

  function epochTle(satrec) {
    const anio = satrec.epochyr < 57 ? 2000 + satrec.epochyr : 1900 + satrec.epochyr;
    return Date.UTC(anio, 0, 1) + (satrec.epochdays - 1) * 86400000;
  }

  const iso = (t) => new Date(Math.round(t / 1000) * 1000).toISOString().replace('.000Z', 'Z');
  const dos = (x) => String(x).padStart(2, '0');
  const local = (t) => {
    const d = new Date(t);
    return `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())} ${dos(d.getHours())}:${dos(d.getMinutes())}`;
  };

  // Cruce de la máscara entre dos muestras, por interpolación lineal de la elevación.
  const cruce = (t0, e0, e1, mascara) => t0 + PASO_S * 1000 * (mascara - e0) / (e1 - e0);

  // Culminación: búsqueda de sección áurea alrededor de la muestra más alta (±1 muestra).
  function culminacion(satrec, obs, tc) {
    let a = tc - PASO_S * 1000, b = tc + PASO_S * 1000;
    const k = (Math.sqrt(5) - 1) / 2;
    for (let it = 0; it < 30; it++) {
      const c = b - k * (b - a), d = a + k * (b - a);
      if ((mirar(satrec, obs, c)?.el ?? -99) > (mirar(satrec, obs, d)?.el ?? -99)) b = d; else a = c;
    }
    const t = (a + b) / 2;
    return { t, el: mirar(satrec, obs, t).el };
  }

  function calcular(base, tles, inicio) {
    const sitio = base.sitio;
    const obs = { latitude: sitio.lat * RAD, longitude: sitio.lon * RAD, height: (sitio.alt_m || 0) / 1000 };
    const obstaculos = sitio.obstaculos || [];
    const mascara = base.mascara_deg;
    const n = Math.floor(HORAS * 3600 / PASO_S) + 1;
    const tFin = inicio + (n - 1) * PASO_S * 1000;

    const satelites = base.satelites.map((meta) => {
      const tle = tles[meta.norad];
      const satrec = SAT.twoline2satrec(tle.lineas[1], tle.lineas[2]);
      const az = new Array(n), el = new Array(n), rng = new Array(n);
      for (let i = 0; i < n; i++) {
        const m = mirar(satrec, obs, inicio + i * PASO_S * 1000) || { az: 0, el: -90, rng: 0 };
        az[i] = Math.round(m.az * 10); el[i] = Math.round(m.el * 10); rng[i] = Math.round(m.rng * 10);
      }

      // pasos sobre la máscara (un paso cortado por el borde de la ventana queda como parcial)
      const crudos = [];
      let actual = null;
      for (let i = 0; i < n; i++) {
        const arriba = el[i] / 10 >= mascara;
        const t = inicio + i * PASO_S * 1000;
        if (arriba && !actual) {
          actual = i === 0 ? { aos: t, parcial: true, i0: 0 }
                           : { aos: cruce(t - PASO_S * 1000, el[i - 1] / 10, el[i] / 10, mascara), parcial: false, i0: i };
        }
        if (arriba && (actual.imax === undefined || el[i] > el[actual.imax])) actual.imax = i;
        if (!arriba && actual) {
          actual.los = cruce(t - PASO_S * 1000, el[i - 1] / 10, el[i] / 10, mascara);
          actual.i1 = i;
          crudos.push(actual);
          actual = null;
        }
      }
      if (actual) { actual.los = tFin; actual.i1 = n - 1; actual.parcial = true; crudos.push(actual); }

      const pasos = crudos.map((p) => {
        const tmax = inicio + p.imax * PASO_S * 1000;
        const enBorde = p.imax === 0 || p.imax === n - 1;
        const cul = enBorde ? { t: tmax, el: el[p.imax] / 10 } : culminacion(satrec, obs, tmax);
        let libres = 0;
        for (let i = p.i0; i <= Math.min(p.i1, n - 1); i++) {
          if (el[i] / 10 >= mascara && !tapado(az[i] / 10, el[i] / 10, obstaculos)) libres++;
        }
        const azAos = mirar(satrec, obs, p.aos).az;
        const azTca = mirar(satrec, obs, cul.t).az;
        const azLos = mirar(satrec, obs, p.los).az;
        const sol = elevacionSol(cul.t, sitio.lat, sitio.lon);
        const inicioGrab = p.aos - MARGEN_ANTES_MIN * 60000;
        const minutos = Math.ceil((p.los - p.aos) / 60000) + MARGEN_TOTAL_MIN;
        const slug = meta.nombre.toLowerCase().replace(/ /g, '-');
        let comando = `.\\tools\\programar_paso.ps1 -Nombre ${slug} -Inicio '${local(inicioGrab)}' -Minutos ${minutos}`;
        if (meta.centro_mhz) comando += ` -Frecuencia ${+meta.centro_mhz}e6`;
        const brazos = orientacionDipolo(azAos, azLos);
        return {
          aos: iso(p.aos), tca: iso(cul.t), los: iso(p.los),
          el_max: Math.round(cul.el * 10) / 10,
          az_aos: Math.round(azAos * 10) / 10, az_tca: Math.round(azTca * 10) / 10, az_los: Math.round(azLos * 10) / 10,
          min_libres: Math.round(libres * PASO_S / 60 * 10) / 10,
          parcial: p.parcial,
          dia: sol > 0, sol_el: Math.round(sol * 10) / 10,
          grabar: { inicio: local(inicioGrab), minutos, comando },
          dipolo: { brazos_deg: Math.round(brazos), brazos: `${rumbo(brazos)}–${rumbo(brazos + 180)}` },
        };
      });

      return { ...meta, tle_epoch: iso(epochTle(satrec)), tle: tle.lineas, fuente_tle: tle.fuente, az, el, rng, pasos };
    });

    const fuentes = [...new Set(satelites.map((s) => s.fuente_tle))].join('; ');
    return {
      ...base,
      generado: iso(Date.now()),
      inicio: iso(inicio),
      paso_s: PASO_S,
      n,
      modelo: `SGP4 (satellite.js) calculado en el navegador desde ahora; TLE: ${fuentes}. az/el topocéntricos sin refracción.`,
      satelites,
    };
  }

  window.calcularPasos = calcular;   // para pruebas desde la consola

  (async () => {
    try {
      const lista = await Promise.all(BASE.satelites.map(obtenerTle));
      const tles = Object.fromEntries(BASE.satelites.map((s, k) => [s.norad, lista[k]]));
      const ahora = new Date();
      ahora.setUTCSeconds(0, 0);
      window.PASS_DATA = calcular(BASE, tles, ahora.getTime());
    } catch (err) {
      console.warn('Cálculo en el navegador falló; uso datos_paso.js', err);
    }
    aviso.hidden = true;
    aviso.textContent = '';
    cargarVisor();
  })();
})();
