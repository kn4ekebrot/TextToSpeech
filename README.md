# Text zu MP3

Web-App fürs Handy: Text eingeben, Stimme und Geschwindigkeit (0,5× bis 3×) wählen, MP3 herunterladen oder teilen.

- **Kostenlos, ohne Konto und ohne API-Key.** Die Sprachsynthese läuft komplett im Browser auf dem Gerät ([Piper](https://github.com/rhasspy/piper)-Stimmen über onnxruntime-web). Der Text verlässt das Handy nicht.
- Die gewählte Stimme wird beim ersten Mal einmalig von Hugging Face geladen (ca. 20 bis 110 MB) und dann gespeichert. Danach geht es auch offline.
- Schneller als 1×: Der Text wird natürlich gesprochen und dann per Zeitstreckung (WSOLA) exakt beschleunigt, ohne Mickymaus-Effekt, so wie bei Podcast-Apps.
- Lässt sich über „Zum Startbildschirm hinzufügen“ wie eine App installieren (PWA).

## Online stellen (GitHub Pages)

1. Repository auf **public** stellen (GitHub Pages für private Repos braucht GitHub Pro).
2. *Settings → Pages → Build and deployment*: Source „Deploy from a branch“, Branch wählen (z. B. `main`), Ordner `/ (root)`, speichern.
3. Nach ca. 1 Minute läuft die App unter `https://<benutzername>.github.io/TextToSpeech/`. Den Link aufs Handy schicken, fertig.

## Lokal testen

```sh
python3 -m http.server 8000
# dann http://localhost:8000 öffnen
```

## Aufbau

- `index.html`, `style.css`, `app.js`: Oberfläche
- `tts-worker.js`: Phonemisierung, Synthese, Zeitstreckung und MP3-Kodierung (Web Worker)
- `sw.js`, `manifest.webmanifest`: Offline-Unterstützung / App-Installation
- `vendor/`: [onnxruntime-web](https://github.com/microsoft/onnxruntime) 1.18 (MIT), [piper-wasm](https://www.npmjs.com/package/@diffusionstudio/piper-wasm) / espeak-ng (GPL-3.0), [lamejs](https://github.com/zhuker/lamejs) (LGPL-3.0)
