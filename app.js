'use strict';

// Piper-Stimmen (https://huggingface.co/rhasspy/piper-voices). bytes = ungefähre Modellgröße.
const VOICES = [
  { id: 'de_DE-thorsten-medium', label: 'Deutsch – Thorsten (männlich)', path: 'de/de_DE/thorsten/medium/de_DE-thorsten-medium.onnx', bytes: 63e6 },
  { id: 'de_DE-thorsten-high', label: 'Deutsch – Thorsten, beste Qualität (männlich, langsamer)', path: 'de/de_DE/thorsten/high/de_DE-thorsten-high.onnx', bytes: 114e6 },
  { id: 'de_DE-kerstin-low', label: 'Deutsch – Kerstin (weiblich)', path: 'de/de_DE/kerstin/low/de_DE-kerstin-low.onnx', bytes: 63e6 },
  { id: 'de_DE-ramona-low', label: 'Deutsch – Ramona (weiblich)', path: 'de/de_DE/ramona/low/de_DE-ramona-low.onnx', bytes: 63e6 },
  { id: 'de_DE-eva_k-x_low', label: 'Deutsch – Eva (weiblich, kleiner Download)', path: 'de/de_DE/eva_k/x_low/de_DE-eva_k-x_low.onnx', bytes: 21e6 },
  { id: 'en_US-lessac-medium', label: 'Englisch – Lessac (weiblich)', path: 'en/en_US/lessac/medium/en_US-lessac-medium.onnx', bytes: 63e6 },
  { id: 'en_US-ryan-medium', label: 'Englisch – Ryan (männlich)', path: 'en/en_US/ryan/medium/en_US-ryan-medium.onnx', bytes: 63e6 },
  { id: 'en_GB-alba-medium', label: 'Englisch (UK) – Alba (weiblich)', path: 'en/en_GB/alba/medium/en_GB-alba-medium.onnx', bytes: 63e6 },
];

const $ = (id) => document.getElementById(id);
const els = {
  text: $('text'), count: $('count'), paste: $('paste'), file: $('file'), clear: $('clear'),
  voice: $('voice'), voiceHint: $('voiceHint'), speed: $('speed'), speedOut: $('speedOut'), chips: $('chips'),
  go: $('go'), progressCard: $('progressCard'), status: $('status'), bar: $('bar'), cancel: $('cancel'),
  result: $('result'), player: $('player'), download: $('download'), share: $('share'), duration: $('duration'),
  error: $('error'),
};

const store = {
  get(k, d) { try { const v = localStorage.getItem('tts.' + k); return v === null ? d : v; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('tts.' + k, v); } catch { /* egal */ } },
};

const fmtSpeed = (s) => s.toLocaleString('de-DE', { minimumFractionDigits: s % 1 ? 1 : 1, maximumFractionDigits: 2 }) + '×';
const fmtMB = (b) => Math.round(b / 1e6) + ' MB';
function fmtTime(sec) {
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, s = sec % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0');
}

// ---------- Einstellungen ----------
for (const v of VOICES) {
  const o = document.createElement('option');
  o.value = v.id; o.textContent = v.label;
  els.voice.append(o);
}
els.voice.value = store.get('voice', VOICES[0].id);
if (!els.voice.value) els.voice.value = VOICES[0].id;
els.text.value = store.get('text', '');
setSpeed(parseFloat(store.get('speed', '1')) || 1);
updateCount();
updateVoiceHint();

function currentVoice() { return VOICES.find(v => v.id === els.voice.value) || VOICES[0]; }

function setSpeed(s) {
  s = Math.min(3, Math.max(0.5, s));
  els.speed.value = s;
  els.speedOut.textContent = fmtSpeed(+els.speed.value);
  for (const b of els.chips.querySelectorAll('button')) {
    b.classList.toggle('active', Math.abs(+b.dataset.speed - s) < 0.001);
  }
  store.set('speed', String(s));
}

function updateCount() {
  const n = els.text.value.trim().length;
  els.count.textContent = n.toLocaleString('de-DE') + ' Zeichen' + (n ? ` · ca. ${fmtTime(n / 15)} Min. bei 1×` : '');
}

async function updateVoiceHint() {
  const v = currentVoice();
  let cached = false;
  try {
    const c = await caches.open('tts-voices-v1');
    cached = !!(await c.match('https://huggingface.co/rhasspy/piper-voices/resolve/main/' + v.path));
  } catch { /* egal */ }
  els.voiceHint.textContent = cached ? 'Stimme ist gespeichert und offline verfügbar.' : `Wird beim ersten Mal geladen (ca. ${fmtMB(v.bytes)}).`;
}

els.speed.addEventListener('input', () => setSpeed(+els.speed.value));
els.chips.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setSpeed(+b.dataset.speed); });
els.voice.addEventListener('change', () => { store.set('voice', els.voice.value); updateVoiceHint(); });
let saveTimer;
els.text.addEventListener('input', () => {
  updateCount();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => store.set('text', els.text.value), 400);
});
els.clear.addEventListener('click', () => { els.text.value = ''; store.set('text', ''); updateCount(); els.text.focus(); });
els.paste.addEventListener('click', async () => {
  try {
    const t = await navigator.clipboard.readText();
    if (t) { els.text.value = t; els.text.dispatchEvent(new Event('input')); }
  } catch {
    showError('Einfügen nicht erlaubt – bitte lange ins Textfeld tippen und „Einfügen“ wählen.');
  }
});
els.file.addEventListener('change', async () => {
  const f = els.file.files[0];
  if (!f) return;
  els.text.value = await f.text();
  els.text.dispatchEvent(new Event('input'));
  els.file.value = '';
});

// ---------- Erzeugen ----------
let worker = null;
let busy = false;
let lastUrl = null;
let lastBlob = null;
let lastName = 'text.mp3';

function getWorker() {
  if (!worker) {
    worker = new Worker('tts-worker.js');
    worker.onmessage = onWorkerMessage;
    worker.onerror = (e) => { finish(); showError('Fehler: ' + (e.message || 'unbekannt')); worker = null; };
  }
  return worker;
}

function showError(msg) { els.error.textContent = msg; els.error.hidden = !msg; }

function setBusy(on) {
  busy = on;
  els.go.disabled = on;
  els.go.textContent = on ? 'Wird erstellt …' : 'MP3 erstellen';
  els.progressCard.hidden = !on;
}

function finish() { setBusy(false); releaseWakeLock(); }

function fileNameFor(text, speed) {
  const words = text.trim().replace(/[^\p{L}\p{N}\s-]/gu, '').split(/\s+/).slice(0, 5).join('_') || 'text';
  return `${words.slice(0, 40)}${speed !== 1 ? '_' + String(speed).replace('.', ',') + 'x' : ''}.mp3`;
}

els.go.addEventListener('click', () => {
  if (busy) return;
  const text = els.text.value.trim();
  if (!text) { showError('Bitte zuerst einen Text eingeben.'); els.text.focus(); return; }
  showError('');
  els.result.hidden = true;
  setBusy(true);
  els.status.textContent = 'Starte …';
  els.bar.removeAttribute('value');
  requestWakeLock();
  const speed = +els.speed.value;
  lastName = fileNameFor(text, speed);
  getWorker().postMessage({ type: 'synthesize', text, voice: currentVoice(), speed, kbps: 64 });
});

els.cancel.addEventListener('click', () => {
  if (worker) worker.postMessage({ type: 'cancel' });
  els.status.textContent = 'Breche ab …';
});

function onWorkerMessage(e) {
  const m = e.data;
  switch (m.type) {
    case 'status':
      els.status.textContent = m.text;
      els.bar.removeAttribute('value');
      break;
    case 'download':
      els.status.textContent = `Lade Stimme: ${fmtMB(m.got)}${m.total ? ' von ' + fmtMB(m.total) : ''}`;
      if (m.total) els.bar.value = Math.min(1, m.got / m.total);
      break;
    case 'progress':
      els.status.textContent = `Spreche Abschnitt ${m.done + 1} von ${m.total} …`;
      els.bar.value = m.done / m.total;
      break;
    case 'done':
      finish();
      showResult(m.mp3, m.seconds);
      updateVoiceHint();
      break;
    case 'cancelled':
      finish();
      break;
    case 'error':
      finish();
      showError('Fehler: ' + m.message);
      break;
  }
}

function showResult(blob, seconds) {
  if (lastUrl) URL.revokeObjectURL(lastUrl);
  lastBlob = blob;
  lastUrl = URL.createObjectURL(blob);
  els.player.src = lastUrl;
  els.download.href = lastUrl;
  els.download.download = lastName;
  els.duration.textContent = `· ${fmtTime(seconds)} Min. · ${(blob.size / 1e6).toLocaleString('de-DE', { maximumFractionDigits: 1 })} MB`;
  const file = new File([blob], lastName, { type: 'audio/mpeg' });
  els.share.hidden = !(navigator.canShare && navigator.canShare({ files: [file] }));
  els.result.hidden = false;
  els.result.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

els.share.addEventListener('click', async () => {
  if (!lastBlob) return;
  try {
    await navigator.share({ files: [new File([lastBlob], lastName, { type: 'audio/mpeg' })], title: lastName });
  } catch (err) {
    if (err && err.name !== 'AbortError') showError('Teilen fehlgeschlagen: ' + err.message);
  }
});

// Bildschirm wach halten, damit das Handy beim Erzeugen nicht einschläft
let wakeLock = null;
async function requestWakeLock() {
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { wakeLock = null; }
}
function releaseWakeLock() { try { wakeLock?.release(); } catch { /* egal */ } wakeLock = null; }

// Offline-Fähigkeit
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
