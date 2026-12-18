const get = id => document.getElementById(id);
const boardText = get('board-text');
const stage = get('stage');
const stageText = get('stage-text');
const stageControls = get('stage-controls');
const stageControlToggle = get('stage-toggle-controls');
const editor = get('editor');
const message = get('message');
const language = get('language');
const mic = get('mic');
const stageMic = get('stage-mic');
const stageStatus = get('stage-status');
const status = get('status');
const orient = get('orient');
let uiLocale = 'zh-TW';
let hasBoardContent = false;
let speechState = 'idle';
let stopSpeech;
let worker;
let workerTimeout;
let autoFlip = false;
let manualFlip = false;
let gravityFlip = false;

function fit(text) {
  const space = text.parentElement;
  if (!space.clientHeight) return;
  let small = 1;
  let large = Math.floor(Math.min(space.clientWidth, space.clientHeight) * .95);
  const style = getComputedStyle(space);
  const height = space.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
  while (small < large) {
    const size = Math.ceil((small + large) / 2);
    text.style.fontSize = size + 'px';
    if (text.scrollHeight <= height) small = size;
    else large = size - 1;
  }
  text.style.fontSize = small + 'px';
}

function updateText(text) {
  hasBoardContent = true;
  showText(text);
}

function showText(text) {
  boardText.textContent = text;
  stageText.textContent = text;
  fit(boardText);
  if (!stage.hidden) fit(stageText);
}

const observer = new ResizeObserver(() => {
  fit(boardText);
  if (!stage.hidden) fit(stageText);
});
observer.observe(boardText.parentElement);
observer.observe(stageText.parentElement);
document.fonts.ready.then(() => showText(boardText.textContent));

get('edit').onclick = () => {
  message.value = boardText.textContent;
  editor.returnValue = '';
  editor.showModal();
};
editor.addEventListener('close', () => {
  if (editor.returnValue === 'save' && message.value.trim()) updateText(message.value.trim());
});

function updateFlip() {
  stage.classList.toggle('flipped', manualFlip !== (autoFlip && gravityFlip));
}

window.addEventListener('devicemotion', event => {
  if (!autoFlip || stage.hidden) return;
  const gravity = event.accelerationIncludingGravity;
  if (gravity?.x == null || gravity?.y == null) return;
  const angle = (screen.orientation?.angle ?? window.orientation ?? 0) * Math.PI / 180;
  const up = gravity.y * Math.cos(angle) - gravity.x * Math.sin(angle);
  if (Math.abs(up) < 4) return;
  gravityFlip = up < 0;
  updateFlip();
});

function enableFlip() {
  autoFlip = true;
  gravityFlip = false;
  orient.title = t('flipOff');
  orient.setAttribute('aria-pressed', 'true');
  updateFlip();
}

function showStageControls(show) {
  stageControls.hidden = !show;
  stage.classList.toggle('controls-hidden', !show);
  stageControlToggle.setAttribute('aria-expanded', String(show));
  fit(stageText);
}

stageControlToggle.onclick = () => showStageControls(stageControls.hidden);

get('present').onclick = async () => {
  stage.hidden = false;
  showStageControls(true);
  if (stageStatus.textContent === t('editHint')) stageStatus.textContent = '';
  stageText.textContent = boardText.textContent;
  manualFlip = false;
  gravityFlip = false;
  updateFlip();
  requestAnimationFrame(() => fit(stageText));
  get('close').focus();
  if (typeof window.DeviceMotionEvent?.requestPermission !== 'function' && window.DeviceMotionEvent && orient.getAttribute('aria-pressed') === null) {
    enableFlip();
  }
  try { await stage.requestFullscreen?.(); } catch { /* The fixed display still works. */ }
};
orient.onclick = async () => {
  if (autoFlip) {
    autoFlip = false;
    orient.title = t('flipOn');
    orient.setAttribute('aria-pressed', 'false');
    updateFlip();
    return;
  }
  try {
    const request = window.DeviceMotionEvent?.requestPermission;
    if (!window.DeviceMotionEvent || (request && await window.DeviceMotionEvent.requestPermission() !== 'granted')) {
      orient.title = t('sensor');
      stageStatus.textContent = orient.title;
      return;
    }
    enableFlip();
  } catch {
    orient.title = t('sensor');
    stageStatus.textContent = orient.title;
  }
};
get('flip').onclick = () => {
  manualFlip = !manualFlip;
  updateFlip();
};
function closeStage() {
  stage.hidden = true;
  if (document.fullscreenElement === stage) document.exitFullscreen().catch(() => {});
  get('present').focus();
}
get('close').onclick = closeStage;
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !stage.hidden) closeStage();
});
document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement && !stage.hidden) closeStage();
});

function setSpeechStatus(detail) {
  status.textContent = detail;
  stageStatus.textContent = detail;
  if (!stage.hidden && stageControls.hidden) showStageControls(true);
}

function setSpeech(next, detail) {
  speechState = next;
  const label = {
    idle: t('start'), recording: t('stop'), waiting: t('busy'),
  }[next];
  for (const button of [mic, stageMic]) {
    button.disabled = next === 'waiting';
    button.setAttribute('aria-pressed', String(next === 'recording'));
  }
  language.disabled = next !== 'idle';
  mic.querySelector('span').textContent = label;
  stageMic.setAttribute('aria-label', label);
  stageMic.title = label;
  setSpeechStatus(detail);
  if (next === 'idle') stopSpeech = undefined;
}

function reportResult(text, detected) {
  if (!text.trim()) {
    setSpeech('idle', t('empty'));
    return;
  }
  updateText(text.trim());
  const locale = { zh: 'zh-TW', en: 'en-US' }[detected];
  const name = Array.from(language.options).find(option => option.value === locale)?.textContent;
  setSpeech('idle', name ? t('updated') + ' · ' + name : t('updated'));
}

function reportError(error, detail = t('failed')) {
  const denied = ['NotAllowedError', 'SecurityError', 'not-allowed', 'service-not-allowed'].includes(error);
  if (denied) detail = t('denied');
  if (['NotFoundError', 'audio-capture'].includes(error)) detail = t('noMic');
  if (error === 'language-not-supported') detail = t('unsupported');
  if (error === 'NotReadableError') detail = t('unreadable');
  setSpeech('idle', detail);
}

function ensureSpeechWorker() {
  if (worker) return;
  worker = new Worker('./speech-worker.js', { type: 'module' });
  function workerFailed(error) {
    console.warn('Speech recognition failed', error?.message);
    worker.terminate();
    worker = undefined;
    if (workerTimeout === undefined) return;
    clearTimeout(workerTimeout);
    workerTimeout = undefined;
    const detail = error.phase === 'transcribing'
      ? t('failed')
      : t('modelError');
    reportError(undefined, detail);
  }
  worker.onerror = workerFailed;
  worker.onmessage = ({ data }) => {
    if (data.state === 'transcribing') {
      setSpeechStatus(data.language ? t('transcribing') : t('detecting'));
    }
    if (data.state === 'error') workerFailed(data);
    if (data.state === 'complete') {
      clearTimeout(workerTimeout);
      workerTimeout = undefined;
      reportResult(data.text, data.language);
    }
  };
}

async function transcribe(blob, selectedLanguage) {
  setSpeech('waiting', t('loading'));
  const audio = new AudioContext();
  let samples;
  try {
    const decoded = await audio.decodeAudioData(await blob.arrayBuffer());
    const resample = new OfflineAudioContext(1, Math.ceil(decoded.duration * 16000), 16000);
    const source = resample.createBufferSource();
    source.buffer = decoded;
    source.connect(resample.destination);
    source.start();
    samples = (await resample.startRendering()).getChannelData(0);
  } finally {
    await audio.close();
  }
  ensureSpeechWorker();
  workerTimeout = setTimeout(() => {
    worker.terminate();
    worker = undefined;
    workerTimeout = undefined;
    reportError(undefined, t('timeout'));
  }, 180000);
  worker.postMessage({ samples, language: selectedLanguage }, [samples.buffer]);
}

async function recordWithModel(selectedLanguage) {
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder || !window.AudioContext) {
    reportError(undefined, t('noRecording'));
    return;
  }
  setSpeech('waiting', t('permission'));
  const meter = new AudioContext();
  meter.resume().catch(() => {});
  let stream;
  let limit;
  let meterTimer;
  const release = () => {
    clearInterval(meterTimer);
    clearTimeout(limit);
    stream?.getTracks().forEach(track => track.stop());
    if (meter.state !== 'closed') meter.close().catch(() => {});
  };
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const recorder = new MediaRecorder(stream);
    const analyser = meter.createAnalyser();
    const input = meter.createMediaStreamSource(stream);
    input.connect(analyser);
    const levels = new Float32Array(analyser.fftSize);
    const chunks = [];
    let failed = false;
    let discardSilence = false;
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    recorder.onerror = () => {
      failed = true;
      release();
      reportError();
    };
    recorder.onstop = () => {
      release();
      if (failed) return;
      if (discardSilence || !chunks.length) {
        reportResult('');
        return;
      }
      transcribe(new Blob(chunks, { type: recorder.mimeType }), selectedLanguage).catch(error => {
        console.warn('Could not decode recording', error.message);
        reportError(undefined, t('badAudio'));
      });
    };
    stopSpeech = () => {
      if (recorder.state === 'recording') {
        setSpeech('waiting', t('processing'));
        recorder.stop();
      }
    };
    recorder.start();
    limit = setTimeout(stopSpeech, 12000);
    const started = performance.now();
    let lastSound;
    let audibleFrames = 0;
    setSpeech('recording', t('listeningAuto'));
    meterTimer = setInterval(() => {
      if (recorder.state !== 'recording' || meter.state !== 'running') return;
      analyser.getFloatTimeDomainData(levels);
      let energy = 0;
      for (const level of levels) energy += level * level;
      const audible = Math.sqrt(energy / levels.length) >= 0.012;
      audibleFrames = audible ? audibleFrames + 1 : 0;
      const now = performance.now();
      if (audibleFrames >= 2) lastSound = now;
      if (lastSound === undefined && now - started >= 5000) {
        discardSilence = true;
        stopSpeech();
      } else if (lastSound !== undefined && now - lastSound >= 1300) {
        stopSpeech();
      }
    }, 50);
  } catch (error) {
    release();
    throw error;
  }
}

function recordSelected() {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) {
    reportError(undefined, t('unsupported'));
    return;
  }
  const recognition = new Recognition();
  recognition.lang = language.value;
  let completed = false;
  recognition.onresult = event => {
    completed = true;
    reportResult(event.results[event.resultIndex][0].transcript);
  };
  recognition.onerror = event => {
    completed = true;
    reportError(event.error);
  };
  recognition.onend = () => { if (!completed) reportResult(''); };
  recognition.onspeechend = () => {
    if (!completed && speechState === 'recording') stopSpeech();
  };
  stopSpeech = () => {
    setSpeech('waiting', t('transcribing'));
    recognition.stop();
  };
  recognition.start();
  setSpeech('recording', t('listening'));
}

stageMic.onclick = mic.onclick = () => {
  if (speechState === 'recording') {
    stopSpeech?.();
    return;
  }
  if (speechState !== 'idle') return;
  if (!usesBuiltInModel()) {
    try { recordSelected(); } catch (error) { reportError(error.name); }
  } else {
    const selectedLanguage = language.value === 'auto' ? undefined : language.value.split('-')[0];
    recordWithModel(selectedLanguage).catch(error => reportError(error.name));
  }
};

const languagePreference = 'voice-board.language';

function usesBuiltInModel() {
  return ['auto', 'zh-TW', 'en-US'].includes(language.value);
}

function readPreference(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}

function savePreference(key, value) {
  try { localStorage.setItem(key, value); } catch { /* Storage can be blocked. */ }
}

function prepareLanguage() {
  if (usesBuiltInModel()) {
    if (!worker && typeof Worker === 'function') {
      try {
        ensureSpeechWorker();
        worker.postMessage({ preload: true });
      } catch (error) {
        console.warn('Could not preload speech model', error.message);
      }
    }
    return;
  }

  const noticeKey = 'voice-board.language-notice.' + language.value;
  if (readPreference(noticeKey)) return;
  setSpeechStatus(t('notice'));
  savePreference(noticeKey, 'shown');
}

function t(key) {
  return voiceTranslations[uiLocale][key];
}

function applyLanguage() {
  // Auto-detect chooses the spoken language, so the interface uses its default locale.
  uiLocale = Object.hasOwn(voiceTranslations, language.value) ? language.value : 'zh-TW';
  document.documentElement.lang = uiLocale === 'zh-TW' ? 'zh-Hant-TW' : uiLocale;
  document.title = t('brand');
  for (const element of document.querySelectorAll('[data-i18n]')) {
    element.textContent = t(element.dataset.i18n);
  }
  for (const element of document.querySelectorAll('[data-i18n-label]')) {
    element.setAttribute('aria-label', t(element.dataset.i18nLabel));
  }
  for (const element of document.querySelectorAll('[data-i18n-title]')) {
    element.title = t(element.dataset.i18nTitle);
  }
  orient.title = t(autoFlip ? 'flipOff' : 'flipOn');
  setSpeech('idle', t('editHint'));
  if (!hasBoardContent) showText(t('example'));
}

const savedLanguage = readPreference(languagePreference);
if (Array.from(language.options).some(option => option.value === savedLanguage)) {
  language.value = savedLanguage;
}
language.addEventListener('change', () => {
  savePreference(languagePreference, language.value);
  applyLanguage();
  prepareLanguage();
});
applyLanguage();
prepareLanguage();

get('info-button').onclick = () => get('info-dialog').showModal();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
