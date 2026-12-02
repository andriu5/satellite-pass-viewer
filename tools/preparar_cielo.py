"""Descarga una sola vez los datos del cielo para el visor offline.

Uso:  python tools/preparar_cielo.py [--mag 5.5]

- Estrellas, nombres y líneas de constelaciones de d3-celestial (BSD-3, versión fija en
  jsDelivr) -> cielo.js (window.SKY_DATA), solo hasta la magnitud --mag.
- astronomy-engine (MIT, versión fija) -> vendor/astronomy.browser.min.js, que el visor
  usa para el Sol, la Luna y los planetas en cualquier fecha, sin red.

Los originales quedan en downloads/cielo/. Volver a correrlo solo hace falta para cambiar --mag.
"""
import argparse
import json
import sys
import urllib.request
from pathlib import Path

import registro

sys.stdout.reconfigure(encoding="utf-8")

RAIZ = Path(__file__).resolve().parent.parent
CRUDOS = RAIZ / "downloads" / "cielo"
VISOR = RAIZ
D3 = "https://cdn.jsdelivr.net/npm/d3-celestial@0.7.35/data/"
ASTRONOMY = "https://cdn.jsdelivr.net/npm/astronomy-engine@2.1.19/astronomy.browser.min.js"
ARCHIVOS = {
    "stars.6.json": D3 + "stars.6.json",
    "starnames.json": D3 + "starnames.json",
    "constellations.lines.json": D3 + "constellations.lines.json",
    "constellations.json": D3 + "constellations.json",
    "astronomy.browser.min.js": ASTRONOMY,
}


def descargar(nombre, url):
    destino = CRUDOS / nombre
    if destino.is_file() and destino.stat().st_size > 0:
        print(f"  {nombre}: ya estaba ({destino.stat().st_size / 1024:.0f} KB)")
        return destino
    print(f"  {nombre}: descargando {url}")
    with urllib.request.urlopen(url, timeout=60) as r:
        datos = r.read()
    destino.write_bytes(datos)
    print(f"    {len(datos) / 1024:.0f} KB")
    return destino


def ra_dec(lon_lat):
    """d3-celestial guarda RA como longitud en -180..180 grados; la paso a 0..360."""
    lon, lat = lon_lat
    return [round(lon % 360, 3), round(lat, 3)]


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--mag", type=float, default=5.5, help="magnitud límite de las estrellas")
    args = ap.parse_args()

    CRUDOS.mkdir(parents=True, exist_ok=True)
    (VISOR / "vendor").mkdir(parents=True, exist_ok=True)
    rutas = {n: descargar(n, u) for n, u in ARCHIVOS.items()}

    estrellas = json.loads(rutas["stars.6.json"].read_text(encoding="utf-8"))["features"]
    nombres = json.loads(rutas["starnames.json"].read_text(encoding="utf-8"))
    lineas = json.loads(rutas["constellations.lines.json"].read_text(encoding="utf-8"))["features"]
    constel = json.loads(rutas["constellations.json"].read_text(encoding="utf-8"))["features"]

    stars, labels = [], []
    for f in estrellas:
        mag = f["properties"]["mag"]
        if mag > args.mag:
            continue
        ra, dec = ra_dec(f["geometry"]["coordinates"])
        stars.append([ra, dec, round(mag, 2)])
        info = nombres.get(str(f["id"]), {})
        nombre = info.get("es") or info.get("name")
        cerca = any(abs(ra - l[0]) < 0.5 and abs(dec - l[1]) < 0.5 for l in labels)  # α Cen A/B
        if nombre and mag <= 1.6 and not cerca:  # solo las más brillantes, para no llenar el cielo
            labels.append([ra, dec, nombre])
    stars.sort(key=lambda s: s[2])

    lines = []
    for f in lineas:
        for tramo in f["geometry"]["coordinates"]:
            lines.append([ra_dec(p) for p in tramo])

    names = []
    for f in constel:
        p = f["properties"]
        if p.get("rank") in ("1", 1):         # solo las constelaciones grandes y conocidas
            names.append([*ra_dec(f["geometry"]["coordinates"]), p.get("es") or p.get("name")])

    sky = {"fuente": "d3-celestial 0.7.35 (BSD-3), Hipparcos", "mag_limite": args.mag,
           "stars": stars, "labels": labels, "lines": lines, "names": names}
    salida = VISOR / "cielo.js"
    salida.write_text("window.SKY_DATA = " + json.dumps(sky, ensure_ascii=False, separators=(",", ":"))
                      + ";\n", encoding="utf-8")
    vendor = VISOR / "vendor" / "astronomy.browser.min.js"
    vendor.write_bytes(rutas["astronomy.browser.min.js"].read_bytes())
    print(f"Escribí {salida.relative_to(RAIZ)}: {len(stars)} estrellas (mag <= {args.mag:g}), "
          f"{len(labels)} nombres, {len(lines)} líneas, {len(names)} constelaciones "
          f"({salida.stat().st_size / 1024:.0f} KB)")
    print(f"Copié {vendor.relative_to(RAIZ)} ({vendor.stat().st_size / 1024:.0f} KB)")


if __name__ == "__main__":
    registro.iniciar()
    main()
