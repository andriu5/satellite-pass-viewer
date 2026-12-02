# Satellite Pass Viewer

A planetarium for planning satellite passes, online or offline: the sky seen from a ground station, with the satellites moving across it in real time, the Sun, the Moon and the planets, and a checklist to record each pass with an RTL-SDR.

Online, it downloads fresh orbital elements from CelesTrak and computes the next 72 hours of passes in the browser, so the live demo is always current. Offline, it opens with a double click and uses passes precomputed in Python. I use it in the field to receive Meteor weather satellites and the ISS from the Concón dunes, in Chile.

**Live demo:** https://andriu5.github.io/satellite-pass-viewer/

## What it shows

- **The sky dome** from the station: stars down to magnitude 5.5, constellation lines, the Sun, the Moon with its phase, and Venus, Mars, Jupiter and Saturn. The background darkens from day to night with the Sun's elevation.
- **The satellites in real time:** azimuth, elevation, range, and the Doppler shift on the downlink frequency, interpolated from SGP4 positions computed every 10 seconds.
- **The next passes** above a 10° mask, with start time, maximum elevation, direction and minutes free of obstacles.
- **A checklist for each pass:** where it rises and sets, dipole length and orientation, day or night (visible or infrared images for Meteor), and the recording command with its start time and duration.
- **Time control:** live, paused, or simulated at ×10 to ×300, with a time bar and a jump to the next pass.
- **Field options:** a red mode to keep night vision, and a mirrored "looking up" view with east on the left.

Keyboard: space pauses, `L` goes back to live, `N` jumps to the next pass, ←/→ moves ±1 minute.

## How it works

The viewer reads one data structure (`window.PASS_DATA`): azimuth, elevation and range every 10 s for 72 hours, plus the pass list and the checklist. It can come from two places:

- **Online, computed in the browser** (`en_vivo.js`): it downloads the TLEs from CelesTrak (kept for 2 hours in the browser, as CelesTrak asks), propagates them with SGP4 using [satellite.js](https://github.com/shashwatak/satellite-js), and builds the same structure the Python script does. If CelesTrak cannot be reached, it uses the last TLEs saved in the browser, or the ones bundled in `datos_paso.js`.
- **Offline, precomputed in Python** (`datos_paso.js`): if satellite.js cannot load, the page uses the bundled file as it is, so it still works from the file system with no internet.

Both paths agree: with the same TLEs and start time, the browser finds the same passes as Skyfield, with azimuth and elevation within 0.1° (the stored resolution), culmination within 8 s and the same checklist.

| File | Made by | Contents |
|---|---|---|
| `en_vivo.js` | by hand | Online mode: TLEs from CelesTrak and SGP4 in the browser, then loads `visor.js` |
| `datos_paso.js` | `tools/preparar_paso.py` | Site, satellites and their TLEs; offline data: az/el/range every 10 s for 72 h, the pass list and the checklist |
| `cielo.js` | `tools/preparar_cielo.py` | Stars and constellation lines from d3-celestial (Hipparcos) |
| `vendor/astronomy.browser.min.js` | `tools/preparar_cielo.py` | astronomy-engine, for the Sun, the Moon and the planets |
| `index.html`, `visor.js` | by hand | The page: sky drawing, interpolation, panels and controls |

`preparar_paso.py` downloads the TLEs from CelesTrak (cached for 2 hours, as CelesTrak asks), propagates each satellite with SGP4 using Skyfield, and computes topocentric azimuth and elevation from the station.

## Update the offline data

The live demo needs nothing. Regenerate `datos_paso.js` before a field trip without internet:

```bash
pip install -r requirements.txt
python tools/preparar_paso.py                     # Meteor M2-3, M2-4 and the ISS, next 48 h
python tools/preparar_paso.py 59051 --horas 72    # only Meteor M2-4, next 72 h
python tools/preparar_cielo.py                    # only needed once, or to change the star magnitude limit
```

Observation sites live in `tools/sitios.json`. It only holds public places (the Concón dunes, Maidenhead square FF47fb): never add your home coordinates to a public repository.

## Notes

- The interface and the scripts are in Spanish, the language I use at the station.
- The recording command in the checklist calls `programar_paso.ps1` from my RTL-SDR station tools, described in my [RTL-SDR guides](https://andriu5.github.io/aalvearcportfolio.github.io/radio/index.html).
- Positions come from SGP4 and TLEs, without atmospheric refraction: good to a fraction of a degree for planning a pass, not for precise pointing.

## Related

- [Satellite Orbit Explorer](https://github.com/andriu5/satellite-orbit-explorer): the orbital mechanics behind this, from GP elements to ground tracks, checked against SGP4.

## Credits and license

Code: MIT, see [LICENSE](LICENSE). Third-party data and libraries keep their own licenses, listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
