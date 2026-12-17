const get = id => document.getElementById(id);
const boardText = get('board-text');
const stage = get('stage');
const stageText = get('stage-text');
const editor = get('editor');
const message = get('message');
const language = get('language');
const mic = get('mic');
const stageMic = get('stage-mic');
const stageStatus = get('stage-status');
const status = get('status');
const orient = get('orient');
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
document.fonts.ready.then(() => updateText(boardText.textContent));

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
  orient.title = '關閉自動翻轉';
  orient.setAttribute('aria-pressed', 'true');
  updateFlip();
}

get('present').onclick = async () => {
  stage.hidden = false;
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
    orient.title = '開啟自動翻轉';
    orient.setAttribute('aria-pressed', 'false');
    updateFlip();
    return;
  }
  try {
    const request = window.DeviceMotionEvent?.requestPermission;
    if (!window.DeviceMotionEvent || (request && await window.DeviceMotionEvent.requestPermission() !== 'granted')) {
      orient.title = '感測器不可用';
      stageStatus.textContent = orient.title;
      return;
    }
    enableFlip();
  } catch {
    orient.title = '感測器不可用';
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
}

function setSpeech(next, detail) {
  speechState = next;
  const label = {
    idle: '點一下開始說話', recording: '點一下停止', waiting: '處理中…',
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
    setSpeech('idle', '沒有辨識到文字，請再試一次。');
    return;
  }
  updateText(text.trim());
  const name = detected === 'zh'
    ? '台灣繁體中文'
    : detected && new Intl.DisplayNames(['zh-Hant-TW'], { type: 'language' }).of(detected);
  setSpeech('idle', name ? '已更新字報 · ' + name : '已更新字報');
}

function reportError(error, detail = '語音辨識未完成，請再試一次，或直接編輯文字。') {
  const denied = ['NotAllowedError', 'SecurityError', 'not-allowed', 'service-not-allowed'].includes(error);
  if (denied) detail = '麥克風權限未開啟。請在瀏覽器允許麥克風，或直接編輯文字。';
  if (['NotFoundError', 'audio-capture'].includes(error)) detail = '找不到麥克風，請確認裝置已連接。';
  if (error === 'language-not-supported') detail = '此瀏覽器不支援所選語言的語音辨識，可以直接編輯文字。';
  if (error === 'NotReadableError') detail = '無法讀取麥克風，請關閉其他錄音程式後重試。';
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
      ? '無法完成辨識。請重新錄一段短句，或直接編輯文字。'
      : '語音模型未能載入。請確認網路連線後重試。';
    reportError(undefined, detail);
  }
  worker.onerror = workerFailed;
  worker.onmessage = ({ data }) => {
    if (data.state === 'transcribing') {
      setSpeechStatus(data.language ? '正在轉成文字…' : '正在偵測語言並轉成文字…');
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
  setSpeech('waiting', '正在準備多語辨識。首次使用需下載模型，可能要等一會。');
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
    reportError(undefined, '語音辨識逾時。請確認連線後重試，或直接編輯文字。');
  }, 180000);
  worker.postMessage({ samples, language: selectedLanguage }, [samples.buffer]);
}

async function recordWithModel(selectedLanguage) {
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder || !window.AudioContext) {
    reportError(undefined, '這個瀏覽器無法錄音。請用 Safari 或 Chrome 開啟預覽，或直接編輯文字。');
    return;
  }
  setSpeech('waiting', '等待麥克風權限…');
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
        reportError(undefined, '無法讀取這段錄音。請重新錄製，或直接編輯文字。');
      });
    };
    stopSpeech = () => {
      if (recorder.state === 'recording') {
        setSpeech('waiting', '正在處理錄音…');
        recorder.stop();
      }
    };
    recorder.start();
    limit = setTimeout(stopSpeech, 12000);
    const started = performance.now();
    let lastSound;
    let audibleFrames = 0;
    setSpeech('recording', '正在聆聽，說完停一下就會自動辨識');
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
    reportError(undefined, '此瀏覽器未提供所選語言的語音辨識，可以直接編輯文字。');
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
    setSpeech('waiting', '正在轉成文字…');
    recognition.stop();
  };
  recognition.start();
  setSpeech('recording', '正在聆聽…');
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
  const name = language.selectedOptions[0].textContent;
  setSpeechStatus(name + '會在開始說話時使用瀏覽器的語音辨識。首次使用可能需要連線或等候，支援情況依裝置而定。');
  savePreference(noticeKey, 'shown');
}

const savedLanguage = readPreference(languagePreference);
if (Array.from(language.options).some(option => option.value === savedLanguage)) {
  language.value = savedLanguage;
}
language.addEventListener('change', () => {
  savePreference(languagePreference, language.value);
  setSpeechStatus('也可以直接編輯文字');
  prepareLanguage();
});
prepareLanguage();

get('info-button').onclick = () => get('info-dialog').showModal();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
