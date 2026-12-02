"""Registro de ejecuciones: guarda cada llamada a un script con sus argumentos y su salida.

Uso, al principio de cada script:
    import registro
    registro.iniciar()

Crea logs/AAAAMMDD_HHMMSS_<script>.log con el comando completo y todo lo que el script
imprime (stdout y stderr, incluidos los errores), y agrega una línea a logs/ejecuciones.tsv:
    inicio  fin  segundos  estado  script  argumentos  log
"""
import atexit
import os
import shlex
import sys
import time
from datetime import datetime
from pathlib import Path

LOGS = Path(__file__).resolve().parent.parent / "logs"
INDICE = LOGS / "ejecuciones.tsv"
CABECERA = "inicio\tfin\tsegundos\testado\tscript\targumentos\tlog\n"


class _Tee:
    """Escribe en la salida original y en el archivo de log a la vez."""

    def __init__(self, original, archivo):
        self.original, self.archivo = original, archivo

    def write(self, texto):
        self.original.write(texto)
        self.archivo.write(texto)
        return len(texto)

    def flush(self):
        self.original.flush()
        self.archivo.flush()

    def __getattr__(self, nombre):
        return getattr(self.original, nombre)


def agregar_indice(inicio, fin, segundos, estado, script, argumentos, log):
    """Agrega una línea al índice (también lo usan los scripts de PowerShell, con el mismo formato)."""
    LOGS.mkdir(exist_ok=True)
    nuevo = not INDICE.exists()
    with INDICE.open("a", encoding="utf-8") as fh:
        if nuevo:
            fh.write(CABECERA)
        fh.write(f"{inicio}\t{fin}\t{segundos}\t{estado}\t{script}\t{argumentos}\t{log}\n")


def iniciar():
    LOGS.mkdir(exist_ok=True)
    script = Path(sys.argv[0]).stem
    inicio = datetime.now()
    t0 = time.monotonic()
    log = LOGS / f"{inicio:%Y%m%d_%H%M%S}_{script}.log"
    archivo = log.open("w", encoding="utf-8")
    argumentos = " ".join(shlex.quote(a) for a in sys.argv[1:])
    archivo.write(f"# {inicio:%Y-%m-%d %H:%M:%S}  cwd={os.getcwd()}\n")
    archivo.write(f"# python {Path(sys.argv[0]).as_posix()} {argumentos}\n\n")
    archivo.flush()

    sys.stdout = _Tee(sys.stdout, archivo)
    sys.stderr = _Tee(sys.stderr, archivo)
    estado = {"valor": "OK"}

    gancho_original = sys.excepthook

    def gancho(tipo, valor, tb):
        estado["valor"] = f"ERROR {tipo.__name__}"
        gancho_original(tipo, valor, tb)

    sys.excepthook = gancho

    def al_salir():
        fin = datetime.now()
        segundos = time.monotonic() - t0
        # sys.exit(n) con n != 0 (por ejemplo, errores de argparse) también cuenta como error
        codigo = getattr(sys, "last_exit_code", None)
        if codigo not in (None, 0):
            estado["valor"] = f"ERROR exit {codigo}"
        sys.stdout.flush()
        archivo.write(f"\n# fin {fin:%Y-%m-%d %H:%M:%S}  ({segundos:.1f} s)  {estado['valor']}\n")
        archivo.close()
        sys.stdout = sys.stdout.original
        sys.stderr = sys.stderr.original
        agregar_indice(f"{inicio:%Y-%m-%d %H:%M:%S}", f"{fin:%Y-%m-%d %H:%M:%S}", f"{segundos:.1f}",
                       estado["valor"], script, argumentos, log.relative_to(LOGS.parent).as_posix())

    # Captura el código de sys.exit para registrarlo
    salida_original = sys.exit

    def salir(codigo=0):
        sys.last_exit_code = codigo if isinstance(codigo, int) else 1
        salida_original(codigo)

    sys.exit = salir
    atexit.register(al_salir)
    return log
