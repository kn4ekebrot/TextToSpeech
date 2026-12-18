/* Text-zu-Sprache Worker: Phonemisierung (espeak-ng/piper), Sprachsynthese
 * (Piper-VITS-Modell via onnxruntime-web) und MP3-Kodierung (lamejs).
 * Läuft komplett im Browser – der Text verlässt das Gerät nicht. */

importScripts('vendor/ort.wasm.min.js', 'vendor/piper_phonemize.js', 'vendor/lamejs.js');

const VOICE_BASE = 'https://huggingface.co/rhasspy/piper-voices/resolve/main/';
const VOICE_CACHE = 'tts-voices-v1';

ort.env.wasm.wasmPaths = new URL('vendor/', self.location.href).href;
ort.env.wasm.numThreads = 1; // GitHub Pages ist nicht cross-origin-isolated

let phonemizeAssets = null; // { wasm, data }
let loaded = { voice: null, session: null, config: null };

function post(type, payload = {}) {
  self.postMessage({ type, ...payload });
}

async function fetchWithProgress(url, onProgress) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download fehlgeschlagen (${res.status}): ${url}`);
  const total = +(res.headers.get('Content-Length') || 0);
  if (!res.body || !onProgress) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader();
  const parts = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    received += value.length;
    onProgress(received, total);
  }
  const out = new Uint8Array(received);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}

/** Holt eine Datei aus dem Cache oder lädt sie herunter und legt sie dort ab. */
async function cachedFetch(url, onProgress) {
  let cache = null;
  try { cache = await caches.open(VOICE_CACHE); } catch { /* z.B. privater Modus */ }
  if (cache) {
    const hit = await cache.match(url);
    if (hit) return new Uint8Array(await hit.arrayBuffer());
  }
  const bytes = await fetchWithProgress(url, onProgress);
  if (cache) {
    try { await cache.put(url, new Response(bytes)); } catch { /* Speicher voll – egal */ }
  }
  return bytes;
}

async function loadPhonemizeAssets() {
  if (phonemizeAssets) return phonemizeAssets;
  post('status', { text: 'Lade Sprachregeln …' });
  const [wasm, data] = await Promise.all([
    fetch('vendor/piper_phonemize.wasm').then(r => r.arrayBuffer()),
    fetch('vendor/piper_phonemize.data').then(r => r.arrayBuffer()),
  ]);
  phonemizeAssets = { wasm, data };
  return phonemizeAssets;
}

/** Wandelt Text in Phonem-IDs um (eine frische Emscripten-Instanz pro Aufruf). */
async function phonemize(text, espeakVoice) {
  const { wasm, data } = await loadPhonemizeAssets();
  const lines = [];
  const errors = [];
  const mod = await createPiperPhonemize({
    print: (l) => lines.push(l),
    printErr: (l) => errors.push(l),
    wasmBinary: wasm,
    getPreloadedPackage: () => data,
    locateFile: (f) => 'vendor/' + f,
  });
  mod.callMain(['-l', espeakVoice, '--input', JSON.stringify([{ text }]), '--espeak_data', '/espeak-ng-data']);
  const ids = [];
  for (const l of lines) {
    try {
      const parsed = JSON.parse(l);
      if (Array.isArray(parsed.phoneme_ids)) ids.push(...parsed.phoneme_ids);
    } catch { /* keine JSON-Zeile */ }
  }
  if (!ids.length && errors.length) throw new Error(errors.join('\n'));
  return ids;
}

async function loadVoice(voice) {
  if (loaded.voice === voice.id) return loaded;
  loaded = { voice: null, session: null, config: null };
  const configBytes = await cachedFetch(VOICE_BASE + voice.path + '.json');
  const config = JSON.parse(new TextDecoder().decode(configBytes));
  const model = await cachedFetch(VOICE_BASE + voice.path, (got, total) => {
    post('download', { got, total: total || voice.bytes || 0 });
  });
  post('status', { text: 'Starte Stimme …' });
  const session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'] });
  loaded = { voice: voice.id, session, config };
  return loaded;
}

/** Zerlegt langen Text in Abschnitte, die einzeln synthetisiert werden. */
function splitText(text, maxLen = 400) {
  const clean = text.replace(/\r/g, '').replace(/[ \t]+/g, ' ').trim();
  const sentences = clean
    .split(/(?<=[.!?…;:])\s+|\n+/)
    .map(s => s.trim())
    .filter(Boolean);
  const pieces = [];
  for (const s of sentences) {
    if (s.length <= maxLen) { pieces.push(s); continue; }
    // Überlange Sätze an Kommas bzw. Leerzeichen teilen
    let rest = s;
    while (rest.length > maxLen) {
      let cut = rest.lastIndexOf(', ', maxLen);
      if (cut < maxLen / 3) cut = rest.lastIndexOf(' ', maxLen);
      if (cut < maxLen / 3) cut = maxLen;
      pieces.push(rest.slice(0, cut + 1).trim());
      rest = rest.slice(cut + 1).trim();
    }
    if (rest) pieces.push(rest);
  }
  // Kurze Sätze zu größeren Abschnitten zusammenfassen
  const chunks = [];
  for (const p of pieces) {
    const last = chunks[chunks.length - 1];
    if (last && last.length + p.length + 1 <= maxLen) chunks[chunks.length - 1] = last + ' ' + p;
    else chunks.push(p);
  }
  return chunks;
}

async function synthesize(chunk, { session, config }, speed) {
  const ids = await phonemize(chunk, config.espeak.voice);
  if (!ids.length) return new Float32Array(0);
  const inf = config.inference || {};
  const noiseScale = inf.noise_scale ?? 0.667;
  const lengthScale = (inf.length_scale ?? 1) / speed;
  const noiseW = inf.noise_w ?? 0.8;
  const feeds = {
    input: new ort.Tensor('int64', BigInt64Array.from(ids, BigInt), [1, ids.length]),
    input_lengths: new ort.Tensor('int64', BigInt64Array.from([BigInt(ids.length)]), [1]),
    scales: new ort.Tensor('float32', Float32Array.from([noiseScale, lengthScale, noiseW]), [3]),
  };
  if (config.num_speakers > 1) feeds.sid = new ort.Tensor('int64', BigInt64Array.from([0n]), [1]);
  const result = await session.run(feeds);
  return result.output.data;
}

function encodeMp3(samples, sampleRate, kbps) {
  const encoder = new lamejs.Mp3Encoder(1, sampleRate, kbps);
  const block = 1152 * 20;
  const pcm = new Int16Array(block);
  const out = [];
  for (let i = 0; i < samples.length; i += block) {
    const n = Math.min(block, samples.length - i);
    for (let j = 0; j < n; j++) {
      const s = Math.max(-1, Math.min(1, samples[i + j]));
      pcm[j] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    const buf = encoder.encodeBuffer(n === block ? pcm : pcm.subarray(0, n));
    if (buf.length) out.push(new Uint8Array(buf));
  }
  const end = encoder.flush();
  if (end.length) out.push(new Uint8Array(end));
  return new Blob(out, { type: 'audio/mpeg' });
}

/**
 * Zeitstreckung per WSOLA: macht die Sprache um `factor` schneller, ohne die
 * Tonhöhe zu verändern (wie die Geschwindigkeitsfunktion von Podcast-Apps).
 */
function timeStretch(input, factor, rate) {
  if (factor === 1 || input.length === 0) return input;
  const N = 2 * Math.round(rate * 0.015);           // Fensterlänge ~30 ms (gerade)
  const Hs = N / 2;                                  // Synthese-Schrittweite (50 % Überlappung)
  const Ha = Hs * factor;                            // Analyse-Schrittweite
  const delta = Math.round(rate * 0.006);            // Suchbereich ±6 ms
  const outLen = Math.floor(input.length / factor);
  const out = new Float32Array(outLen + N);
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
  const at = (i) => (i >= 0 && i < input.length ? input[i] : 0);

  let prev = 0;
  for (let k = 0; k * Hs < outLen; k++) {
    const ideal = Math.round(k * Ha);
    let best = ideal;
    if (k > 0) {
      // Position suchen, die am besten an die natürliche Fortsetzung des letzten Fensters passt
      const target = prev + Hs;
      let bestScore = -Infinity;
      for (let d = -delta; d <= delta; d += 2) {
        const cand = ideal + d;
        let score = 0;
        for (let j = 0; j < N; j += 4) score += at(cand + j) * at(target + j);
        if (score > bestScore) { bestScore = score; best = cand; }
      }
    }
    const o = k * Hs;
    for (let j = 0; j < N; j++) out[o + j] += win[j] * at(best + j);
    prev = best;
  }
  return out.subarray(0, outLen);
}

/** Normalisiert die Lautstärke, damit leise Stimmen nicht untergehen. */
function normalize(samples) {
  let peak = 0;
  for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
  if (peak < 1e-4) return samples;
  const gain = Math.min(0.95 / peak, 4);
  for (let i = 0; i < samples.length; i++) samples[i] *= gain;
  return samples;
}

let cancelled = false;

self.onmessage = async (e) => {
  const msg = e.data;
  if (msg.type === 'cancel') { cancelled = true; return; }
  if (msg.type === 'preload') {
    try {
      await loadVoice(msg.voice);
      await loadPhonemizeAssets();
      post('ready');
    } catch (err) {
      post('error', { message: String(err && err.message || err) });
    }
    return;
  }
  if (msg.type !== 'synthesize') return;
  cancelled = false;
  try {
    const { text, voice, speed, kbps } = msg;
    const chunks = splitText(text);
    if (!chunks.length) throw new Error('Kein Text eingegeben.');
    const v = await loadVoice(voice);
    const rate = v.config.audio.sample_rate;
    // Langsamer: direkt über das Stimmmodell. Schneller: natürlich sprechen
    // lassen und danach exakt auf das gewünschte Tempo strecken.
    const modelSpeed = Math.min(speed, 1);
    const stretch = Math.max(speed, 1);
    const pause = new Float32Array(Math.round(rate * 0.3 / modelSpeed));
    const parts = [];
    let total = 0;
    for (let i = 0; i < chunks.length; i++) {
      if (cancelled) { post('cancelled'); return; }
      post('progress', { done: i, total: chunks.length });
      const audio = await synthesize(chunks[i], v, modelSpeed);
      parts.push(audio, pause);
      total += audio.length + pause.length;
    }
    let all = new Float32Array(total);
    let off = 0;
    for (const p of parts) { all.set(p, off); off += p.length; }
    if (stretch !== 1) {
      post('status', { text: 'Passe Geschwindigkeit an …' });
      all = timeStretch(all, stretch, rate);
    }
    post('status', { text: 'Erzeuge MP3 …' });
    normalize(all);
    const mp3 = encodeMp3(all, rate, kbps || 64);
    post('done', { mp3, seconds: all.length / rate });
  } catch (err) {
    console.error(err);
    post('error', { message: String(err && err.message || err) });
  }
};
