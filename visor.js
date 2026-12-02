// Visor offline de pasos de satélite. Datos: datos_paso.js (tools/preparar_paso.py),
// cielo.js y vendor/astronomy.browser.min.js (tools/preparar_cielo.py). Sin red.
'use strict';
(function () {
  const D = window.PASS_DATA;
  const SKY = window.SKY_DATA || null;
  const AE = window.Astronomy || null;
  const $ = (id) => document.getElementById(id);
  const aviso = (txt) => { $('aviso').innerHTML = txt; $('aviso').hidden = !txt; };

  if (!D) {
    aviso('Falta <b>datos_paso.js</b>. Córrelo con internet antes de salir:<br>' +
          '<code>python tools/preparar_paso.py</code>');
    return;
  }

  const RAD = Math.PI / 180;
  const C_KM_S = 299792.458;
  const T0 = Date.parse(D.inicio);
  const STEP = D.paso_s;
  const N = D.n;
  const T1 = T0 + (N - 1) * STEP * 1000;
  const SITE = D.sitio;
  const RUMBOS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE',
                  'S', 'SSO', 'SO', 'OSO', 'O', 'ONO', 'NO', 'NNO'];
  const rumbo = (az) => RUMBOS[Math.floor(((az % 360) + 360) % 360 / 22.5 + 0.5) % 16];

  const sats = D.satelites.map((s) => ({
    ...s,
    pasos: s.pasos.map((p) => ({ ...p, aosT: Date.parse(p.aos), tcaT: Date.parse(p.tca), losT: Date.parse(p.los) })),
  }));

  const st = {
    t: Date.now(), vivo: true, pausa: false, vel: 60, sel: 0,
    espejo: false, arrastrando: false,
  };

  // ---------- satélites: interpolación de los datos cada STEP s ----------
  function satEn(s, t) {
    const x = (t - T0) / 1000 / STEP;
    if (x < 0 || x > N - 1) return null;
    const i = Math.min(Math.floor(x), N - 2);
    const f = x - i;
    const a0 = s.az[i] / 10;
    const da = ((s.az[i + 1] / 10 - a0 + 540) % 360) - 180;   // cruzar 0°/360° sin saltar
    const az = (a0 + da * f + 360) % 360;
    const el = (s.el[i] + (s.el[i + 1] - s.el[i]) * f) / 10;
    const rng = (s.rng[i] + (s.rng[i + 1] - s.rng[i]) * f) / 10;
    const rr = velRadial(s, i) * (1 - f) + velRadial(s, i + 1) * f;  // km/s, + = se aleja
    return { az, el, rng, rr };
  }

  function velRadial(s, k) {          // diferencia centrada de la distancia
    const a = Math.max(k - 1, 0), b = Math.min(k + 1, N - 1);
    return (s.rng[b] - s.rng[a]) / 10 / ((b - a) * STEP);
  }

  function pasoActualOProximo(s, t) {
    return s.pasos.find((p) => p.losT >= t) || null;
  }

  function tapado(az, el) {
    for (const o of SITE.obstaculos || []) {
      const a0 = ((o.az_desde % 360) + 360) % 360, a1 = ((o.az_hasta % 360) + 360) % 360;
      const dentro = a0 <= a1 ? az >= a0 && az <= a1 : az >= a0 || az <= a1;
      if (dentro && el <= o.el_hasta) return true;
    }
    return false;
  }

  // ---------- astronomía: estrellas con tiempo sidéreo; Sol, Luna y planetas con astronomy-engine ----------
  const LAT = SITE.lat * RAD;
  function tsl(t) {                    // tiempo sidéreo local en grados (GMST IAU-1982 + longitud)
    const d = (t - Date.UTC(2000, 0, 1, 12)) / 86400000;
    return (280.46061837 + 360.98564736629 * d + SITE.lon) % 360;
  }
  function horizontal(raDeg, decDeg, lst) {
    const h = (lst - raDeg) * RAD, dec = decDeg * RAD;
    const sinEl = Math.sin(LAT) * Math.sin(dec) + Math.cos(LAT) * Math.cos(dec) * Math.cos(h);
    const el = Math.asin(sinEl) / RAD;
    const az = Math.atan2(-Math.sin(h) * Math.cos(dec),
                          Math.cos(LAT) * Math.sin(dec) - Math.sin(LAT) * Math.cos(dec) * Math.cos(h)) / RAD;
    return [(az + 360) % 360, el];
  }
  function solAprox(t) {               // misma fórmula que preparar_paso.py (si falta astronomy-engine)
    const d = (t - Date.UTC(2000, 0, 1, 12)) / 86400000;
    const g = (357.529 + 0.98560028 * d) * RAD;
    const lam = (280.459 + 0.98564736 * d + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * RAD;
    const eps = (23.439 - 0.00000036 * d) * RAD;
    const ra = Math.atan2(Math.cos(eps) * Math.sin(lam), Math.cos(lam)) / RAD;
    const dec = Math.asin(Math.sin(eps) * Math.sin(lam)) / RAD;
    return horizontal(ra, dec, tsl(t));
  }

  const obsAE = AE ? new AE.Observer(SITE.lat, SITE.lon, SITE.alt_m) : null;
  const CUERPOS = [['Sun', 'Sol', '#ffd34d', 7], ['Moon', 'Luna', '#e8e8e8', 6], ['Venus', 'Venus', '#fff3c4', 3.2],
                   ['Mars', 'Marte', '#ff8a65', 2.8], ['Jupiter', 'Júpiter', '#ffe0a3', 3.2], ['Saturn', 'Saturno', '#f5c26b', 2.8]];
  let cacheCielo = { t: NaN }, cacheCuerpos = { t: NaN, lista: [], sol: 0, luna: null };

  function cielo(t) {
    if (!SKY || Math.abs(t - cacheCielo.t) < 10000) return cacheCielo;
    const lst = tsl(t);
    cacheCielo = {
      t,
      stars: SKY.stars.map(([ra, dec, mag]) => [...horizontal(ra, dec, lst), mag]),
      lines: SKY.lines.map((l) => l.map(([ra, dec]) => horizontal(ra, dec, lst))),
      labels: SKY.labels.map(([ra, dec, n]) => [...horizontal(ra, dec, lst), n]),
      names: SKY.names.map(([ra, dec, n]) => [...horizontal(ra, dec, lst), n]),
    };
    return cacheCielo;
  }

  function cuerpos(t) {
    if (Math.abs(t - cacheCuerpos.t) < 30000) return cacheCuerpos;
    const lista = [];
    let sol = solAprox(t)[1], luna = null;
    if (AE) {
      const fecha = new Date(t);
      for (const [cuerpo, nombre, color, r] of CUERPOS) {
        const eq = AE.Equator(cuerpo, fecha, obsAE, true, true);
        const h = AE.Horizon(fecha, obsAE, eq.ra, eq.dec, 'normal');
        lista.push({ nombre, color, r, az: h.azimuth, el: h.altitude });
        if (cuerpo === 'Sun') sol = h.altitude;
      }
      luna = AE.Illumination('Moon', fecha).phase_fraction;
    }
    cacheCuerpos = { t, lista, sol, luna };
    return cacheCuerpos;
  }

  // ---------- dibujo ----------
  const lienzo = $('lienzo');
  const ctx = lienzo.getContext('2d');
  let W = 600, cx = 300, cy = 300, R = 260;

  function medir() {
    const caja = $('cielo');
    const lado = Math.max(280, Math.min(caja.clientWidth, window.innerWidth > 900 ? window.innerHeight - 24 : caja.clientWidth));
    const dpr = window.devicePixelRatio || 1;
    W = lado;
    lienzo.style.width = lienzo.style.height = lado + 'px';
    lienzo.width = lienzo.height = Math.round(lado * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    cx = cy = lado / 2;
    R = lado / 2 - 30;
  }

  function proy(az, el) {
    const rho = R * (90 - el) / 90, a = az * RAD, m = st.espejo ? -1 : 1;
    return [cx + m * rho * Math.sin(a), cy - rho * Math.cos(a)];
  }

  function mezcla(c1, c2, f) {
    const a = c1.match(/\w\w/g).map((h) => parseInt(h, 16));
    const b = c2.match(/\w\w/g).map((h) => parseInt(h, 16));
    return '#' + a.map((v, i) => Math.round(v + (b[i] - v) * f).toString(16).padStart(2, '0')).join('');
  }

  function dibujar() {
    const t = st.t;
    const cu = cuerpos(t);
    const dia = Math.min(1, Math.max(0, (cu.sol + 12) / 14));     // 0 noche cerrada, 1 de día
    ctx.clearRect(0, 0, W, W);

    // fondo del cielo
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, R);
    g.addColorStop(0, mezcla('#03060f', '#2d5f9e', dia));
    g.addColorStop(1, mezcla('#0f1f5c', '#6f9fd6', dia));
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, 2 * Math.PI); ctx.fillStyle = g; ctx.fill();

    // obstáculos del sitio
    ctx.fillStyle = 'rgba(70, 40, 30, 0.4)';
    for (const o of SITE.obstaculos || []) {
      const ancho = ((o.az_hasta - o.az_desde) % 360 + 360) % 360;
      ctx.beginPath();
      for (let k = 0; k <= ancho; k += 2) ctx.lineTo(...proy(o.az_desde + k, 0));
      for (let k = ancho; k >= 0; k -= 2) ctx.lineTo(...proy(o.az_desde + k, o.el_hasta));
      ctx.closePath(); ctx.fill();
    }

    // estrellas y constelaciones
    const sky = cielo(t);
    if (SKY && dia < 0.95) {
      ctx.globalAlpha = 1 - dia;
      ctx.strokeStyle = 'rgba(120, 150, 220, 0.35)'; ctx.lineWidth = 0.8;
      for (const l of sky.lines) {
        for (let k = 1; k < l.length; k++) {
          if (l[k - 1][1] > 0 && l[k][1] > 0) {
            ctx.beginPath(); ctx.moveTo(...proy(...l[k - 1])); ctx.lineTo(...proy(...l[k])); ctx.stroke();
          }
        }
      }
      ctx.fillStyle = '#ffffff';
      for (const [az, el, mag] of sky.stars) {
        if (el <= 0) continue;
        const [x, y] = proy(az, el);
        ctx.beginPath(); ctx.arc(x, y, Math.max(0.5, 3.4 - 0.55 * mag), 0, 2 * Math.PI); ctx.fill();
      }
      ctx.font = '11px system-ui, sans-serif'; ctx.fillStyle = 'rgba(200, 210, 235, 0.75)';
      for (const [az, el, n] of sky.labels) if (el > 3) { const [x, y] = proy(az, el); ctx.fillText(n, x + 5, y - 4); }
      ctx.font = 'italic 11px system-ui, sans-serif'; ctx.fillStyle = 'rgba(130, 160, 230, 0.6)';
      for (const [az, el, n] of sky.names) if (el > 5) { const [x, y] = proy(az, el); ctx.fillText(n, x, y); }
      ctx.globalAlpha = 1;
    }

    // Sol, Luna y planetas
    ctx.font = '12px system-ui, sans-serif';
    for (const b of cu.lista) {
      if (b.el <= 0) continue;
      const [x, y] = proy(b.az, b.el);
      ctx.beginPath(); ctx.arc(x, y, b.r, 0, 2 * Math.PI); ctx.fillStyle = b.color; ctx.fill();
      const txt = b.nombre === 'Luna' && cu.luna != null ? `Luna ${Math.round(cu.luna * 100)}%` : b.nombre;
      ctx.fillStyle = b.color; ctx.fillText(txt, x + b.r + 3, y + 4);
    }

    // retícula: horizonte, 30° y 60°, azimuts
    ctx.strokeStyle = 'rgba(180, 200, 255, 0.22)'; ctx.lineWidth = 1;
    for (const el of [30, 60]) { ctx.beginPath(); ctx.arc(cx, cy, R * (90 - el) / 90, 0, 2 * Math.PI); ctx.stroke(); }
    ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.arc(cx, cy, R * (90 - D.mascara_deg) / 90, 0, 2 * Math.PI); ctx.stroke();
    ctx.setLineDash([]);
    for (let az = 0; az < 360; az += 30) { ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(...proy(az, 0)); ctx.stroke(); }
    ctx.strokeStyle = 'rgba(180, 200, 255, 0.6)'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, 2 * Math.PI); ctx.stroke();
    ctx.fillStyle = '#9fb0d6'; ctx.font = '11px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (let az = 0; az < 360; az += 10) {
      const [x0, y0] = proy(az, 0), m = st.espejo ? -1 : 1;
      const ux = m * Math.sin(az * RAD), uy = -Math.cos(az * RAD);
      ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x0 + ux * (az % 30 ? 4 : 8), y0 + uy * (az % 30 ? 4 : 8)); ctx.stroke();
      if (az % 90 === 0) {
        ctx.font = '600 16px system-ui, sans-serif'; ctx.fillStyle = '#e6ebf5';
        ctx.fillText({ 0: 'N', 90: 'E', 180: 'S', 270: 'O' }[az], x0 + ux * 19, y0 + uy * 19);
        ctx.font = '11px system-ui, sans-serif'; ctx.fillStyle = '#9fb0d6';
      } else if (az % 30 === 0) {
        ctx.fillText(az + '°', x0 + ux * 18, y0 + uy * 18);
      }
    }
    ctx.textAlign = 'start'; ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = 'rgba(180, 200, 255, 0.5)';
    ctx.fillText('60°', ...proy(180, 61)); ctx.fillText('30°', ...proy(180, 31));

    // traza del paso del satélite elegido
    const s = sats[st.sel];
    const p = pasoActualOProximo(s, t);
    if (p) dibujarPaso(s, p, t);

    // todos los satélites sobre el horizonte
    for (const [k, o] of sats.entries()) {
      const e = satEn(o, t);
      if (!e || e.el <= 0) continue;
      const [x, y] = proy(e.az, e.el);
      const e2 = satEn(o, t + 30000);
      if (e2 && e2.el > 0) {               // hacia dónde va (30 s)
        const [x2, y2] = proy(e2.az, e2.el);
        ctx.strokeStyle = o.color; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + (x2 - x) * 2, y + (y2 - y) * 2); ctx.stroke();
      }
      const elegido = k === st.sel;
      if (elegido) { ctx.beginPath(); ctx.arc(x, y, 13, 0, 2 * Math.PI); ctx.strokeStyle = o.color; ctx.lineWidth = 2; ctx.stroke(); }
      ctx.beginPath(); ctx.arc(x, y, elegido ? 6 : 4.5, 0, 2 * Math.PI);
      ctx.fillStyle = tapado(e.az, e.el) ? '#777' : o.color; ctx.fill();
      ctx.font = (elegido ? '600 ' : '') + '12px system-ui, sans-serif'; ctx.fillStyle = o.color;
      ctx.fillText(o.nombre, x + 10, y - 8);
    }
  }

  function dibujarPaso(s, p, t) {
    const pts = [];
    for (let tt = p.aosT; tt <= p.losT; tt += STEP * 1000) pts.push([tt, satEn(s, tt)]);
    pts.push([p.losT, satEn(s, p.losT)]);
    ctx.lineWidth = 3; ctx.lineCap = 'round';
    for (let k = 1; k < pts.length; k++) {
      const [ta, a] = pts[k - 1], [, b] = pts[k];
      if (!a || !b) continue;
      const pasado = ta < t;
      ctx.strokeStyle = tapado(b.az, b.el) ? 'rgba(150,150,150,0.7)' : s.color;
      ctx.globalAlpha = pasado ? 0.35 : 1;
      ctx.beginPath(); ctx.moveTo(...proy(a.az, Math.max(a.el, 0))); ctx.lineTo(...proy(b.az, Math.max(b.el, 0))); ctx.stroke();
    }
    ctx.globalAlpha = 1; ctx.lineCap = 'butt';
    const marca = (tt, txt, lleno) => {
      const e = satEn(s, tt); if (!e) return;
      const [x, y] = proy(e.az, Math.max(e.el, 0));
      ctx.beginPath(); ctx.arc(x, y, 5, 0, 2 * Math.PI);
      ctx.fillStyle = lleno ? s.color : '#0b1020'; ctx.fill(); ctx.strokeStyle = s.color; ctx.lineWidth = 2; ctx.stroke();
      ctx.font = '600 12px system-ui, sans-serif'; ctx.fillStyle = '#fff';
      ctx.fillText(txt, x + 8, y + 14);
    };
    marca(p.aosT, 'sale ' + hhmm(p.aosT), false);
    marca(p.tcaT, `${Math.round(p.el_max)}° ` + hhmm(p.tcaT), true);
    marca(p.losT, 'se pone ' + hhmm(p.losT), false);
  }

  // ---------- panel ----------
  const hhmm = (t) => new Date(t).toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit', hour12: false });
  const hhmmss = (t) => new Date(t).toLocaleTimeString('es-CL', { hour12: false });
  const fecha = (t) => new Date(t).toLocaleDateString('es-CL', { weekday: 'short', day: '2-digit', month: '2-digit' });
  function cuenta(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
    return (h ? h + ' h ' : '') + String(m).padStart(h ? 2 : 1, '0') + ':' + String(x).padStart(2, '0');
  }
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  function panel() {
    const t = st.t;
    $('hora').textContent = hhmmss(t);
    $('utc').textContent = `${fecha(t)} · ${new Date(t).toISOString().slice(11, 19)} UTC · ${SITE.nombre}`;
    const modo = $('modo');
    modo.textContent = st.vivo ? 'EN VIVO' : st.pausa ? 'PAUSA' : `SIMULACIÓN ×${st.vel}`;
    modo.className = 'modo ' + (st.vivo ? 'vivo' : 'sim');
    if (!st.arrastrando) $('barra').value = Math.round(1000 * (t - T0) / (T1 - T0));

    const ahora = Date.now();
    const edadTle = Math.max(...sats.map((s) => (ahora - Date.parse(s.tle_epoch)) / 86400000));
    if (ahora > T1) aviso(`Los datos terminaron el ${fecha(T1)} ${hhmm(T1)}. Con internet, vuelve a correr <code>python tools/preparar_paso.py</code>.`);
    else if (edadTle > 3) aviso(`El TLE tiene ${edadTle.toFixed(1)} días: las horas pueden correrse. Actualízalo con internet.`);
    else aviso('');

    const s = sats[st.sel];
    const e = satEn(s, t);
    const p = pasoActualOProximo(s, t);
    let estado = 'Sin pasos en la ventana de datos';
    if (p && t >= p.aosT) estado = `En el cielo · se pone en ${cuenta(p.losT - t)}`;
    else if (p) estado = `Sale en ${cuenta(p.aosT - t)} por el ${rumbo(p.az_aos)}`;
    $('estado').textContent = estado;
    $('estado').style.color = p && t >= p.aosT ? 'var(--ok)' : 'var(--text)';

    const filas = [];
    if (e) {
      const nota = e.el <= 0 ? ' · bajo el horizonte' : tapado(e.az, e.el) ? ' · tapado' : '';
      filas.push(['Apuntar', `az ${e.az.toFixed(0)}° (${rumbo(e.az)}) · el ${e.el.toFixed(0)}°${nota}`]);
      filas.push(['Distancia', `${e.rng.toFixed(0)} km · ${e.rr > 0 ? 'se aleja' : 'se acerca'} ${Math.abs(e.rr).toFixed(2)} km/s`]);
      if (s.freq_mhz) {
        const dop = -s.freq_mhz * 1e6 * e.rr / C_KM_S;
        filas.push(['Doppler', `${dop >= 0 ? '+' : ''}${(dop / 1000).toFixed(2)} kHz en ${s.freq_mhz} MHz`]);
      }
    }
    if (p) {
      filas.push(['Paso', `${fecha(p.aosT)} ${hhmm(p.aosT)}–${hhmm(p.losT)} · máx ${Math.round(p.el_max)}° al ${rumbo(p.az_tca)}`]);
      filas.push(['Recorrido', `${rumbo(p.az_aos)} (${Math.round(p.az_aos)}°) → ${rumbo(p.az_los)} (${Math.round(p.az_los)}°)`]);
      filas.push(['Libres', `${p.min_libres} min sin obstáculos · ${p.dia ? 'de día' : 'de noche'}`]);
    }
    filas.push(['Modo', `${s.modo || '—'}${s.freq_mhz ? ' · ' + s.freq_mhz + ' MHz' : ''}`]);
    $('datos').innerHTML = filas.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('');

    checklist(s, p);
    tablaPasos(t);
  }

  let checkClave = '';
  function checklist(s, p) {
    const clave = p ? s.norad + p.aos : '';
    if (clave === checkClave) return;      // no rehacer: así no se pierden las casillas marcadas
    checkClave = clave;
    if (!p) { $('check').innerHTML = '<li class="muted">Sin paso próximo.</li>'; return; }
    $('t-check').textContent = `Checklist · ${s.nombre} ${fecha(p.aosT)} ${hhmm(p.aosT)}`;
    const items = [
      `Sale por el <b>${rumbo(p.az_aos)}</b> (${Math.round(p.az_aos)}°), culmina a <b>${Math.round(p.el_max)}°</b> al ${rumbo(p.az_tca)}, se pone por el <b>${rumbo(p.az_los)}</b> (${Math.round(p.az_los)}°).`,
    ];
    if (s.dipolo_cm) items.push(`Dipolo: brazos de <b>${s.dipolo_cm} cm</b>, horizontal, en V de 120°, brazos hacia <b>${p.dipolo.brazos}</b> (${p.dipolo.brazos_deg}°).`);
    items.push(p.dia ? 'De día: canales visibles.' : 'De noche: solo infrarrojo.');
    items.push('Dongle y antena conectados; PC enchufado (en batería no despierta para la tarea).');
    items.push(`Grabar desde <b>${esc(p.grabar.inicio.slice(11))}</b> durante <b>${p.grabar.minutos} min</b>:` +
               `<code class="cmd" id="cmd">${esc(p.grabar.comando)}</code><button id="b-copiar" style="margin-top:4px">Copiar comando</button>`);
    $('check').innerHTML = items.map((h, i) => `<li><input type="checkbox" id="ck${i}"><label for="ck${i}">${h}</label></li>`).join('');
    $('b-copiar').onclick = () => {
      const txt = p.grabar.comando;
      (navigator.clipboard ? navigator.clipboard.writeText(txt) : Promise.reject())
        .then(() => { $('b-copiar').textContent = 'Copiado'; })
        .catch(() => { const r = document.createRange(); r.selectNodeContents($('cmd')); getSelection().removeAllRanges(); getSelection().addRange(r); });
    };
  }

  let tablaClave = '';
  function tablaPasos(t) {
    const lista = [];
    sats.forEach((s, k) => s.pasos.forEach((p) => { if (p.losT >= t) lista.push([k, s, p]); }));
    lista.sort((a, b) => a[2].aosT - b[2].aosT);
    const top = lista.slice(0, 12);
    const clave = top.map(([k, , p]) => k + p.aos + (p.aosT <= t)).join('|') + st.sel;
    if (clave === tablaClave) return;
    tablaClave = clave;
    $('pasos').innerHTML = top.map(([k, s, p]) =>
      `<tr data-k="${k}" data-t="${p.aosT}" class="${p.aosT <= t ? 'ahora' : ''}">` +
      `<td><span class="punto" style="background:${s.color}"></span>${esc(s.nombre)}</td>` +
      `<td>${fecha(p.aosT).slice(0, 3)} ${hhmm(p.aosT)}</td><td>${Math.round(p.el_max)}°</td>` +
      `<td>${rumbo(p.az_aos)}→${rumbo(p.az_los)}</td><td>${p.min_libres}m</td></tr>`).join('') ||
      '<tr><td colspan="5" class="muted">Sin pasos en la ventana</td></tr>';
  }

  // ---------- controles ----------
  function simularDesde(t) { st.vivo = false; st.t = Math.min(Math.max(t, T0), T1); botones(); }
  function botones() {
    $('b-vivo').classList.toggle('activo', st.vivo);
    $('b-pausa').classList.toggle('activo', !st.vivo && st.pausa);
  }
  function irProximo() {
    const p = pasoActualOProximo(sats[st.sel], st.vivo ? Date.now() : st.t + 60000);
    if (p) { st.pausa = false; simularDesde(p.aosT - 120000); }
  }

  sats.forEach((s, k) => {
    const o = document.createElement('option');
    o.value = k; o.textContent = `${s.nombre} (NORAD ${s.norad})`;
    $('sat').appendChild(o);
  });
  $('sat').onchange = (ev) => { st.sel = +ev.target.value; };
  $('b-vivo').onclick = () => { st.vivo = true; st.pausa = false; botones(); };
  $('b-pausa').onclick = () => { if (st.vivo) simularDesde(st.t); st.pausa = !st.pausa; botones(); };
  $('vel').onchange = (ev) => { st.vel = +ev.target.value; if (st.vivo) { st.pausa = false; simularDesde(st.t); } };
  $('b-prox').onclick = irProximo;
  $('barra').oninput = (ev) => { st.arrastrando = true; simularDesde(T0 + (T1 - T0) * ev.target.value / 1000); };
  $('barra').onchange = () => { st.arrastrando = false; };
  $('c-cielo').onchange = (ev) => { st.espejo = ev.target.checked; };
  $('c-rojo').onchange = (ev) => document.body.classList.toggle('rojo', ev.target.checked);
  $('pasos').onclick = (ev) => {
    const tr = ev.target.closest('tr[data-k]'); if (!tr) return;
    st.sel = +tr.dataset.k; $('sat').value = st.sel; st.pausa = false;
    simularDesde(+tr.dataset.t - 120000);
  };
  lienzo.onclick = (ev) => {             // clic cerca de un satélite: elegirlo
    const r = lienzo.getBoundingClientRect(), mx = ev.clientX - r.left, my = ev.clientY - r.top;
    let mejor = -1, dmin = 22;
    sats.forEach((s, k) => {
      const e = satEn(s, st.t); if (!e || e.el <= 0) return;
      const [x, y] = proy(e.az, e.el), d = Math.hypot(x - mx, y - my);
      if (d < dmin) { dmin = d; mejor = k; }
    });
    if (mejor >= 0) { st.sel = mejor; $('sat').value = mejor; }
  };
  document.addEventListener('keydown', (ev) => {
    if (ev.target.tagName === 'SELECT' || ev.target.tagName === 'INPUT' && ev.target.type !== 'checkbox') return;
    if (ev.key === ' ') { ev.preventDefault(); $('b-pausa').click(); }
    else if (ev.key === 'l' || ev.key === 'L') $('b-vivo').click();
    else if (ev.key === 'n' || ev.key === 'N') irProximo();
    else if (ev.key === 'ArrowRight') simularDesde(st.t + 60000);
    else if (ev.key === 'ArrowLeft') simularDesde(st.t - 60000);
  });
  window.addEventListener('resize', medir);

  $('pie').textContent = `Datos: ${D.modelo} Generados ${new Date(D.generado).toLocaleString('es-CL')}; ` +
    `cubren hasta ${fecha(T1)} ${hhmm(T1)}. ` + (SKY ? `Cielo: ${SKY.fuente}. ` : 'Sin cielo.js: corre tools/preparar_cielo.py. ') +
    (AE ? 'Sol, Luna y planetas: astronomy-engine.' : '') + ' Teclas: espacio pausa, L en vivo, N próximo paso, ←/→ ±1 min.';

  // ---------- bucle ----------
  let antes = performance.now(), ultimoPanel = 0;
  function cuadro(ahora) {
    const dt = ahora - antes; antes = ahora;
    if (st.vivo) st.t = Date.now();
    else if (!st.pausa) {
      st.t += dt * st.vel;
      if (st.t >= T1) { st.t = T1; st.pausa = true; botones(); }
    }
    dibujar();
    if (ahora - ultimoPanel > 250) { panel(); ultimoPanel = ahora; }
    requestAnimationFrame(cuadro);
  }
  medir();
  if (Date.now() < T0 || Date.now() > T1) simularDesde(T0);
  requestAnimationFrame(cuadro);
})();
