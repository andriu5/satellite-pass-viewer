"""Prepara el visor offline de pasos de satélite: pasos 1 a 3 de la guía 3, automatizados.

Uso (con internet, antes de salir; el visor después funciona sin red):
    python tools/preparar_paso.py                      # Meteor M2-3, M2-4 e ISS desde las dunas de Concón
    python tools/preparar_paso.py 59051 --sitio sporting --horas 72
    python tools/preparar_paso.py 59051 57166 --pase 3 --ganancia 14.4

1. Descarga los TLE de CelesTrak (caché de 2 h en tools/tle/; sin red usa la caché y avisa
   qué tan viejo es el epoch).
2. Propaga cada satélite con SGP4 (Skyfield) y calcula az/el/distancia cada --paso segundos
   desde el sitio, y la lista de pasos sobre la máscara.
3. Para cada paso arma la checklist: hora de inicio y duración de la grabación, comando
   programar_paso.ps1, largo y orientación del dipolo, día o noche.

Escribe datos_paso.js (window.PASS_DATA = {...}); index.html lo carga con
<script src>, así que se abre con doble clic, sin servidor ni internet.
Los sitios están en tools/sitios.json: solo lugares públicos, nunca la casa.
"""
import argparse
import json
import math
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
from skyfield.api import EarthSatellite, load, wgs84

import registro

sys.stdout.reconfigure(encoding="utf-8")

RAIZ = Path(__file__).resolve().parent.parent
TLE_DIR = RAIZ / "tools" / "tle"
SITIOS = RAIZ / "tools" / "sitios.json"
SALIDA = RAIZ / "datos_paso.js"

C_M_S = 299_792_458.0
CACHE_HORAS = 2           # CelesTrak pide no descargar el mismo TLE más de una vez cada 2 h
MARGEN_ANTES_MIN = 2      # la grabación parte 2 min antes del AOS (guía 3, paso 3)
MARGEN_TOTAL_MIN = 3      # duración = (LOS - AOS) + 3 min
FACTOR_DIPOLO = 0.98      # brazo = 0.98 * lambda/4 (53.4 cm a 137.5 MHz, guía 3)

# NORAD -> nombre, frecuencia de bajada (MHz), centro de grabación (MHz), modo, color en el visor
SATELITES = {
    57166: ("METEOR-M2 3", 137.9, 137.5, "LRPT 72k", "#ff9f43"),
    59051: ("METEOR-M2 4", 137.9, 137.5, "LRPT 72k", "#feca57"),
    25544: ("ISS", 145.8, 145.8, "FM voz / SSTV", "#48dbfb"),
}
COLORES_EXTRA = ["#ff6b6b", "#1dd1a1", "#c8a2ff", "#54a0ff", "#ff9ff3"]
RUMBOS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
          "S", "SSO", "SO", "OSO", "O", "ONO", "NO", "NNO"]


def rumbo(az):
    """Azimut en grados -> punto cardinal (16 rumbos, O = oeste)."""
    return RUMBOS[int((az % 360) / 22.5 + 0.5) % 16]


def cargar_tle(norad, sin_red):
    """TLE de un satélite: de la caché si tiene menos de CACHE_HORAS; si no, de CelesTrak.
    Si la descarga falla y hay caché, la usa igual. Devuelve (EarthSatellite, nota)."""
    TLE_DIR.mkdir(exist_ok=True)
    archivo = TLE_DIR / f"{norad}.txt"
    edad_h = (time.time() - archivo.stat().st_mtime) / 3600 if archivo.is_file() else None
    recargar = not sin_red and (edad_h is None or edad_h > CACHE_HORAS)
    url = f"https://celestrak.org/NORAD/elements/gp.php?CATNR={norad}&FORMAT=tle"
    nota = "caché" if not recargar else "descargado"
    try:
        sats = load.tle_file(url, filename=str(archivo), reload=recargar)
    except Exception as err:  # sin red, CelesTrak caído, 403 por consultar demasiado...
        if not archivo.is_file():
            raise SystemExit(f"No pude descargar el TLE de {norad} y no hay caché: {err}")
        print(f"  Aviso: no pude descargar {norad} ({err}); uso la caché.")
        sats = load.tle_file(str(archivo))
        nota = "caché (falló la descarga)"
    if not sats:
        raise SystemExit(f"{archivo} no tiene un TLE válido para {norad}.")
    return sats[0], nota


def elevacion_sol(t_utc, lat_deg, lon_deg):
    """Elevación aproximada del Sol (fórmula del Astronomical Almanac, ~0.1°), para día/noche."""
    d = (t_utc - datetime(2000, 1, 1, 12, tzinfo=timezone.utc)).total_seconds() / 86400
    g = math.radians((357.529 + 0.98560028 * d) % 360)
    q = (280.459 + 0.98564736 * d) % 360
    lam = math.radians(q + 1.915 * math.sin(g) + 0.020 * math.sin(2 * g))
    eps = math.radians(23.439 - 0.00000036 * d)
    ra = math.atan2(math.cos(eps) * math.sin(lam), math.cos(lam))
    dec = math.asin(math.sin(eps) * math.sin(lam))
    gmst = math.radians((280.46061837 + 360.98564736629 * d) % 360)
    h = gmst + math.radians(lon_deg) - ra
    lat = math.radians(lat_deg)
    return math.degrees(math.asin(math.sin(lat) * math.sin(dec)
                                  + math.cos(lat) * math.cos(dec) * math.cos(h)))


def tapado(az, el, obstaculos):
    """True si (az, el) cae detrás de algún obstáculo del sitio."""
    for o in obstaculos:
        a0, a1 = o["az_desde"] % 360, o["az_hasta"] % 360
        dentro = a0 <= az <= a1 if a0 <= a1 else (az >= a0 or az <= a1)
        if dentro and el <= o["el_hasta"]:
            return True
    return False


def orientacion_dipolo(az_aos, az_los):
    """Rumbo de los brazos de un dipolo horizontal para un paso: perpendiculares a la cuerda
    entre los puntos de salida y puesta, así los tramos bajos (señal más débil) llegan de
    costado al dipolo. Devuelve el rumbo en 0-180°."""
    a, b = math.radians(az_aos), math.radians(az_los)
    cuerda = math.degrees(math.atan2(math.sin(b) - math.sin(a), math.cos(b) - math.cos(a)))
    return (cuerda + 90) % 180


def buscar_pasos(sat, obs, t0, t1, mascara):
    """Pasos sobre la máscara entre t0 y t1 (Skyfield find_events). Un paso ya empezado en t0
    o sin terminar en t1 se corta en el borde y queda marcado como parcial."""
    tiempos, eventos = sat.find_events(obs, t0, t1, altitude_degrees=mascara)
    pasos, actual = [], None
    for t, e in zip(tiempos, eventos):
        if e == 0:
            actual = {"aos": t, "parcial": False}
        elif actual is None:              # el paso ya estaba en curso al inicio de la ventana
            actual = {"aos": t0, "parcial": True}
        if e == 1:
            alt, _, _ = (sat - obs).at(t).altaz()
            if "tca" not in actual or alt.degrees > actual["el_max"]:
                actual.update(tca=t, el_max=alt.degrees)
        elif e == 2:
            actual["los"] = t
            pasos.append(actual)
            actual = None
    if actual is not None:                # sigue sobre la máscara al final de la ventana
        actual.update(los=t1, parcial=True)
        pasos.append(actual)
    for p in pasos:                       # un paso parcial puede no tener culminación dentro
        if "tca" not in p:
            alts = [(sat - obs).at(p[k]).altaz()[0].degrees for k in ("aos", "los")]
            k = "aos" if alts[0] >= alts[1] else "los"
            p.update(tca=p[k], el_max=max(alts))
    return pasos


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("norad", nargs="*", type=int, default=list(SATELITES),
                    help="números NORAD; el primero es el satélite de la checklist")
    ap.add_argument("--sitio", default="concon", help="clave en tools/sitios.json (solo sitios públicos)")
    ap.add_argument("--horas", type=float, default=48, help="ventana desde ahora (por defecto 48 h)")
    ap.add_argument("--mascara", type=float, default=10, help="elevación mínima de un paso (grados)")
    ap.add_argument("--paso", type=int, default=10, help="resolución de los datos del visor (s)")
    ap.add_argument("--pase", type=int, help="número del paso para la checklist (por defecto el mejor)")
    ap.add_argument("--ganancia", type=float, help="ganancia del dongle para el comando de grabación")
    ap.add_argument("--freq", type=float, help="frecuencia (MHz) del primer satélite, si no es conocido")
    ap.add_argument("--sin-red", action="store_true", help="no descargar: usar solo la caché de TLE")
    args = ap.parse_args()

    sitios = json.loads(SITIOS.read_text(encoding="utf-8"))
    if args.sitio not in sitios or args.sitio.startswith("_"):
        raise SystemExit(f"Sitio '{args.sitio}' no está en {SITIOS.name}: "
                         f"{', '.join(k for k in sitios if not k.startswith('_'))}")
    sitio = sitios[args.sitio]
    obs = wgs84.latlon(sitio["lat"], sitio["lon"], elevation_m=sitio["alt_m"])
    obstaculos = sitio.get("obstaculos", [])

    ts = load.timescale()
    inicio = datetime.now(timezone.utc).replace(second=0, microsecond=0)
    n = int(args.horas * 3600 // args.paso) + 1
    segundos = np.arange(n) * args.paso
    t = ts.utc(inicio.year, inicio.month, inicio.day, inicio.hour, inicio.minute, segundos)
    t0, t1 = t[0], t[-1]

    print(f"Sitio: {sitio['nombre']} ({sitio['lat']:.3f}, {sitio['lon']:.3f}), máscara {args.mascara:g}°")
    print(f"Ventana: {inicio.astimezone():%a %d-%m %H:%M} + {args.horas:g} h, cada {args.paso} s ({n} puntos)")

    satelites = []
    for k, norad in enumerate(dict.fromkeys(args.norad)):   # sin repetidos, en orden
        sat, nota = cargar_tle(norad, args.sin_red)
        nombre, f_mhz, centro, modo, color = SATELITES.get(
            norad, (sat.name.strip(), args.freq if k == 0 else None, args.freq if k == 0 else None,
                    "", COLORES_EXTRA[k % len(COLORES_EXTRA)]))
        epoch = sat.epoch.utc_datetime()
        edad_d = (inicio - epoch).total_seconds() / 86400
        print(f"  {nombre:<13} NORAD {norad:>6}  TLE {nota}, epoch {epoch:%d-%m %H:%M} UTC "
              f"(hace {edad_d:.1f} d){'  << viejo: el error crece' if edad_d > 3 else ''}")

        alt, az, dist = (sat - obs).at(t).altaz()
        el_deg, az_deg, rng_km = alt.degrees, az.degrees, dist.km

        pasos = []
        for p in buscar_pasos(sat, obs, t0, t1, args.mascara):
            aos, tca, los = (p[x].utc_datetime() for x in ("aos", "tca", "los"))
            i0 = max(0, int((aos - inicio).total_seconds() // args.paso))
            i1 = min(n - 1, int(math.ceil((los - inicio).total_seconds() / args.paso)))
            tramo = range(i0, i1 + 1)
            libres = sum(1 for i in tramo if el_deg[i] >= args.mascara
                         and not tapado(az_deg[i], el_deg[i], obstaculos))
            az_aos, az_los = (float((sat - obs).at(p[x]).altaz()[1].degrees) for x in ("aos", "los"))
            az_tca = float((sat - obs).at(p["tca"]).altaz()[1].degrees)
            sol = elevacion_sol(tca, sitio["lat"], sitio["lon"])
            inicio_grab = (aos - timedelta(minutes=MARGEN_ANTES_MIN)).astimezone()
            minutos = math.ceil((los - aos).total_seconds() / 60) + MARGEN_TOTAL_MIN
            slug = nombre.lower().replace(" ", "-")
            comando = (f".\\tools\\programar_paso.ps1 -Nombre {slug} -Inicio '{inicio_grab:%Y-%m-%d %H:%M}' "
                       f"-Minutos {minutos}")
            if centro:
                comando += f" -Frecuencia {centro:g}e6"
            if args.ganancia is not None:
                comando += f" -Ganancia {args.ganancia:g}"
            brazos = orientacion_dipolo(az_aos, az_los)
            pasos.append({
                "aos": f"{aos:%Y-%m-%dT%H:%M:%SZ}", "tca": f"{tca:%Y-%m-%dT%H:%M:%SZ}",
                "los": f"{los:%Y-%m-%dT%H:%M:%SZ}",
                "el_max": round(float(p["el_max"]), 1),
                "az_aos": round(az_aos, 1), "az_tca": round(az_tca, 1), "az_los": round(az_los, 1),
                "min_libres": round(libres * args.paso / 60, 1),
                "parcial": p["parcial"],
                "dia": sol > 0, "sol_el": round(sol, 1),
                "grabar": {"inicio": f"{inicio_grab:%Y-%m-%d %H:%M}", "minutos": minutos, "comando": comando},
                "dipolo": {"brazos_deg": round(brazos, 0),
                           "brazos": f"{rumbo(brazos)}–{rumbo(brazos + 180)}"},
            })

        satelites.append({
            "norad": norad, "nombre": nombre, "color": color, "modo": modo,
            "freq_mhz": f_mhz, "centro_mhz": centro,
            "dipolo_cm": round(FACTOR_DIPOLO * C_M_S / (4 * f_mhz * 1e6) * 100, 1) if f_mhz else None,
            "tle_epoch": f"{epoch:%Y-%m-%dT%H:%M:%SZ}", "tle": [sat.name, *map(str, _lineas_tle(norad))],
            # enteros para que el archivo pese poco: az y el en décimas de grado, distancia en décimas de km
            "az": np.round(az_deg * 10).astype(int).tolist(),
            "el": np.round(el_deg * 10).astype(int).tolist(),
            "rng": np.round(rng_km * 10).astype(int).tolist(),
            "pasos": pasos,
        })

    datos = {
        "generado": f"{datetime.now(timezone.utc):%Y-%m-%dT%H:%M:%SZ}",
        "inicio": f"{inicio:%Y-%m-%dT%H:%M:%SZ}", "paso_s": args.paso, "n": n,
        "mascara_deg": args.mascara,
        "sitio": {"clave": args.sitio, "nombre": sitio["nombre"], "lat": sitio["lat"], "lon": sitio["lon"],
                  "alt_m": sitio["alt_m"], "obstaculos": obstaculos},
        "modelo": "SGP4 (Skyfield) con TLE de CelesTrak; az/el topocéntricos sin refracción.",
        "satelites": satelites,
    }
    SALIDA.parent.mkdir(exist_ok=True)
    texto = json.dumps(datos, ensure_ascii=False, separators=(",", ":"))
    SALIDA.write_text(f"window.PASS_DATA = {texto};\n", encoding="utf-8")
    print(f"Escribí {SALIDA.relative_to(RAIZ)} ({SALIDA.stat().st_size / 1024:.0f} KB)")

    imprimir_resumen(satelites, args)


def _lineas_tle(norad):
    """Las dos líneas del TLE guardado en caché (para dejar constancia en el visor)."""
    lineas = [l.strip() for l in (TLE_DIR / f"{norad}.txt").read_text().splitlines() if l.strip()]
    return [l for l in lineas if l[:2] in ("1 ", "2 ")][:2]


def imprimir_resumen(satelites, args):
    """Paso 1 y 2: tabla de pasos. Paso 3: checklist del paso elegido del primer satélite."""
    print(f"\nPasos sobre {args.mascara:g}° (hora local; libres = minutos sin obstáculos):")
    print(f"  {'#':>2} {'Satélite':<13} {'Inicio':<15} {'Máx':>4} {'Fin':<5}  {'Rumbo':<9} {'Libres':>6}  Luz")
    for s in satelites:
        for i, p in enumerate(s["pasos"], 1):
            aos = datetime.fromisoformat(p["aos"].replace("Z", "+00:00")).astimezone()
            los = datetime.fromisoformat(p["los"].replace("Z", "+00:00")).astimezone()
            print(f"  {i:>2} {s['nombre']:<13} {aos:%a %d %H:%M:%S} {p['el_max']:>3.0f}° {los:%H:%M}  "
                  f"{rumbo(p['az_aos']):>3}→{rumbo(p['az_los']):<4} {p['min_libres']:>5.1f}m  "
                  f"{'día' if p['dia'] else 'noche'}{' (parcial)' if p['parcial'] else ''}")

    s = satelites[0]
    if not s["pasos"]:
        print(f"\n{s['nombre']}: sin pasos sobre {args.mascara:g}° en la ventana.")
        return
    if args.pase:
        if not 1 <= args.pase <= len(s["pasos"]):
            raise SystemExit(f"--pase debe estar entre 1 y {len(s['pasos'])}")
        i = args.pase - 1
    else:   # el de más minutos libres; a igualdad, el más alto
        i = max(range(len(s["pasos"])), key=lambda k: (s["pasos"][k]["min_libres"], s["pasos"][k]["el_max"]))
    p = s["pasos"][i]
    aos = datetime.fromisoformat(p["aos"].replace("Z", "+00:00")).astimezone()
    print(f"\nChecklist, {s['nombre']} paso {i + 1} ({aos:%a %d-%m %H:%M}, máx {p['el_max']:.0f}° "
          f"hacia el {rumbo(p['az_tca'])}):")
    print(f"  [ ] Sale por el {rumbo(p['az_aos'])} ({p['az_aos']:.0f}°) y se pone por el "
          f"{rumbo(p['az_los'])} ({p['az_los']:.0f}°); {p['min_libres']:.1f} min sin obstáculos.")
    if s["dipolo_cm"]:
        print(f"  [ ] Dipolo: brazos de {s['dipolo_cm']:.1f} cm (con los ~2 cm de la base), horizontal, "
              f"en V de 120°, brazos hacia {p['dipolo']['brazos']} ({p['dipolo']['brazos_deg']:.0f}°).")
    print(f"  [ ] {'De día: canales visibles' if p['dia'] else 'De noche: solo infrarrojo'} "
          f"(Sol a {p['sol_el']:+.0f}° en la culminación).")
    print("  [ ] Receptor: dongle y antena conectados; PC enchufado (en batería no despierta).")
    print(f"  [ ] Grabar desde {p['grabar']['inicio']} durante {p['grabar']['minutos']} min:")
    print(f"      {p['grabar']['comando']}")
    print("\nAbre index.html (doble clic): funciona sin internet.")


if __name__ == "__main__":
    registro.iniciar()
    main()
