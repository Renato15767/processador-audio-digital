"use strict";

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

// [ARQ-03] Estado da interface: as duas abas compartilham o áudio original e mantêm seus resultados.
// Buffers e pilhas de edição ficam na memória; o SQLite define a biblioteca persistente.
const state = {
  sessionId: localStorage.getItem("signal-forge-session") || crypto.randomUUID(),
  file: null,
  uploadFile: null,
  originalBuffer: null,
  processedBuffer: null,
  spectrum: null,
  filterType: "lowpass",
  currentJob: null,
  activeAudio: null,
  timer: null,
  zoom: 1,
  cursorTime: 0,
  selectionStart: 0, //
  selectionEnd: 0, //
  guitarCursorTime: 0,
  guitarSelectionStart: 0,
  guitarSelectionEnd: 0,
  guitarActiveAudio: null,
  guitarTimer: null,
  guitarMuteOriginal: false,
  guitarMuteProcessed: false,
  guitarSoloOriginal: false,
  guitarSoloProcessed: false,
  undoStack: [],
  redoStack: [],
  editing: false,
  recorder: null,
  recordStream: null,
  audioContext: null,
  audioGraphs: new Map(),
  muteOriginal: false,
  muteProcessed: false,
  soloOriginal: false,
  soloProcessed: false,
  guitarJob: null,
  guitarProcessedBuffer: null,
  guitarSpectrum: null,
};
localStorage.setItem("signal-forge-session", state.sessionId);

const fileInput = $("#fileInput");
const dropZone = $("#dropZone");
const dropOverlay = $("#dropOverlay");
const originalAudio = $("#originalAudio");
const processedAudio = $("#processedAudio");
const originalCanvas = $("#originalWaveform");
const processedCanvas = $("#processedWaveform");
const originalPlayhead = $("#originalPlayhead");
const processedPlayhead = $("#processedPlayhead");
const guitarOriginalAudio = $("#guitarOriginalAudio");
const guitarOriginalPlayhead = $("#guitarOriginalPlayhead");
const guitarProcessedPlayhead = $("#guitarProcessedPlayhead");
const spectrumCanvas = $("#spectrumCanvas");
const guitarOriginalCanvas = $("#guitarOriginalWaveform");
const guitarProcessedCanvas = $("#guitarProcessedWaveform");
const guitarSpectrumCanvas = $("#guitarSpectrumCanvas");
const filterForm = $("#filterForm");
const loadingLayer = $("#loadingLayer");
const toast = $("#toast");
const guitarAudio = $("#guitarAudio");
// Um player separado reproduz o histórico sem substituir as faixas abertas no editor.
const experimentAudio = new Audio();
experimentAudio.preload = "metadata";

const DEFAULT_PRESETS = {
  "voz-clara": { name: "Voz clara", filter_type: "highpass", implementation: "IIR", cutoff_low: 100, cutoff_high: null, filter_order: 4 },
  "reduzir-chiado": { name: "Reduzir chiado", filter_type: "lowpass", implementation: "IIR", cutoff_low: 8000, cutoff_high: null, filter_order: 4 },
  "som-abafado": { name: "Som abafado", filter_type: "lowpass", implementation: "IIR", cutoff_low: 4000, cutoff_high: null, filter_order: 4 },
  "efeito-telefone": { name: "Efeito telefone", filter_type: "bandpass", implementation: "IIR", cutoff_low: 300, cutoff_high: 3400, filter_order: 4 },
};

function apiHeaders(json = false) {
  // Envia a sessão nos pedidos HTTP. O identificador organiza os dados, sem implementar login.
  const headers = { "X-Session-ID": state.sessionId };
  if (json) headers["Content-Type"] = "application/json";
  return headers;
}

async function api(path, options = {}) {
  // Centraliza o fetch e transforma respostas HTTP de erro em mensagens para a interface.
  const response = await fetch(path, options);
  if (!response.ok) {
    let message = `Erro ${response.status}`;
    try { message = (await response.json()).detail || message; } catch (_) {}
    throw new Error(message);
  }
  return response.status === 204 ? null : response.json();
}

// [ARQ-03-BIBLIOTECA] O servidor define o identificador; localStorage guarda uma cópia local.
async function initializeLibrarySession() {
  // Recupera a mesma biblioteca mesmo após limpar o navegador ou mudar localhost/127.0.0.1.
  const library = await api("/api/library/session", { method: "POST" });
  state.sessionId = library.session_id;
  localStorage.setItem("signal-forge-session", state.sessionId);
}

function notify(message, type = "success") {
  toast.textContent = message;
  toast.className = `toast show ${type === "error" ? "error" : ""}`;
  clearTimeout(toast._timeout);
  toast._timeout = setTimeout(() => toast.classList.remove("show"), 3600);
}

function formatFrequency(value) {
  return `${Math.round(Number(value)).toLocaleString("pt-BR")} Hz`;
}

function formatDuration(seconds) {
  if (!Number.isFinite(seconds)) return "00:00.000";
  const minutes = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  const millis = Math.floor((seconds % 1) * 1000);
  return `${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(millis).padStart(3, "0")}`;
}

function appendSession(url, download = false) {
  const params = new URLSearchParams({ session_id: state.sessionId });
  if (download) params.set("download", "true");
  return `${url}?${params}`;
}

async function decodeBlob(blob) {
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  const context = new AudioContextClass();
  try {
    return await context.decodeAudioData(await blob.arrayBuffer());
  } finally {
    await context.close();
  }
}

function prepareCanvas(canvas) {
  const ratio = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  const width = Math.max(1, Math.floor(rect.width * ratio));
  const height = Math.max(1, Math.floor(rect.height * ratio));
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const context = canvas.getContext("2d");
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  return { context, width: rect.width, height: rect.height };
}

// O canvas resume as amostras por coluna de pixels para desenhar a forma de onda.
function drawWaveform(canvas, audioBuffer, color) {
  const { context, width, height } = prepareCanvas(canvas);
  context.clearRect(0, 0, width, height);
  if (!audioBuffer) return;
  const rulerHeight = 20;
  const waveformHeight = height - rulerHeight;
  const duration = audioBuffer.duration;
  const rawTick = duration / Math.max(1, width / 82);
  const power = 10 ** Math.floor(Math.log10(Math.max(rawTick, 0.001)));
  const tickStep = [1, 2, 5, 10].map((value) => value * power).find((value) => value >= rawTick) || 10 * power;
  context.font = "9px Consolas, monospace";
  context.fillStyle = "#7b7469";
  context.strokeStyle = "rgba(40,119,122,.13)";
  context.lineWidth = 1;
  for (let time = 0; time <= duration + tickStep * .25; time += tickStep) {
    const x = (time / duration) * width;
    context.beginPath(); context.moveTo(x + .5, 0); context.lineTo(x + .5, waveformHeight); context.stroke();
    const label = time >= 60
      ? `${Math.floor(time / 60)}:${String(Math.floor(time % 60)).padStart(2, "0")}`
      : `${tickStep < 1 ? time.toFixed(1) : Math.round(time)}s`;
    context.fillText(label, Math.min(width - 28, x + 3), height - 5);
  }
  const channels = Array.from({ length: audioBuffer.numberOfChannels }, (_, i) => audioBuffer.getChannelData(i));
  const step = Math.max(1, Math.floor(audioBuffer.length / width));
  const amplitude = waveformHeight * 0.43;
  const center = waveformHeight / 2;
  context.beginPath();
  context.strokeStyle = color;
  context.lineWidth = 1;
  context.shadowColor = color;
  context.shadowBlur = 3;
  for (let x = 0; x < width; x += 1) {
    let min = 1;
    let max = -1;
    const start = Math.floor(x * step);
    const end = Math.min(audioBuffer.length, start + step);
    for (let i = start; i < end; i += 1) {
      let sample = 0;
      for (const channel of channels) sample += channel[i] / channels.length;
      if (sample < min) min = sample;
      if (sample > max) max = sample;
    }
    context.moveTo(x + .5, center + min * amplitude);
    context.lineTo(x + .5, center + max * amplitude);
  }
  context.stroke();
  context.shadowBlur = 0;
}

// Desenha as curvas calculadas a partir dos mesmos buffers usados na reprodução e edição.
function drawSpectrum(canvas = spectrumCanvas, spectrum = state.spectrum) {
  const { context, width, height } = prepareCanvas(canvas);
  context.clearRect(0, 0, width, height);
  context.fillStyle = "#0d131c";
  context.fillRect(0, 0, width, height);
  if (!spectrum?.frequencies?.length) {
    syncSpectrumEmptyState();
    return;
  }

  const padding = { left: 45, right: 16, top: 14, bottom: 28 };
  const chartW = width - padding.left - padding.right;
  const chartH = height - padding.top - padding.bottom;
  context.font = "9px Consolas, monospace";
  context.fillStyle = "#66758a";
  context.strokeStyle = "#273344";
  context.lineWidth = 1;
  for (let db = -120; db <= 0; db += 20) {
    const y = padding.top + ((0 - db) / 120) * chartH;
    context.beginPath(); context.moveTo(padding.left, y); context.lineTo(width - padding.right, y); context.stroke();
    context.fillText(`${db} dB`, 5, y + 3);
  }

  const maxFrequency = spectrum.frequencies.at(-1) || 22050;
  const ticks = [100, 500, 1000, 5000, 10000, 20000].filter((f) => f <= maxFrequency);
  const xFor = (frequency) => padding.left + (Math.log10(frequency + 1) / Math.log10(maxFrequency + 1)) * chartW;
  for (const frequency of ticks) {
    const x = xFor(frequency);
    context.beginPath(); context.moveTo(x, padding.top); context.lineTo(x, padding.top + chartH); context.stroke();
    context.fillText(frequency >= 1000 ? `${frequency / 1000}k` : String(frequency), x - 7, height - 9);
  }

  function line(values, color) {
    context.beginPath();
    context.strokeStyle = color;
    context.lineWidth = 1.5;
    values.forEach((value, index) => {
      const x = xFor(spectrum.frequencies[index]);
      const y = padding.top + ((0 - Math.max(-120, Math.min(0, value))) / 120) * chartH;
      if (index === 0) context.moveTo(x, y); else context.lineTo(x, y);
    });
    context.stroke();
  }
  line(spectrum.original_db, "#28777a");
  line(spectrum.processed_db, "#ffb54a");
  syncSpectrumEmptyState();
}

function syncSpectrumEmptyState() {
  const mainVisible = Boolean(state.spectrum?.frequencies?.length);
  const guitarVisible = Boolean(state.guitarSpectrum?.frequencies?.length);
  const mainEmpty = $("#spectrumEmpty");
  const guitarEmpty = $("#guitarSpectrumEmpty");
  mainEmpty.hidden = mainVisible;
  guitarEmpty.hidden = guitarVisible;
  mainEmpty.classList.toggle("hidden", mainVisible);
  guitarEmpty.classList.toggle("hidden", guitarVisible);
}

// [ARQ-08-FFT] A visualização combina até 32 janelas Hann de 1024 amostras com FFT radix-2.
// O mesmo cálculo atende ao primeiro resultado, aos cortes e à restauração do histórico.
// Esta estimativa usa normalização própria; não equivale à FFT integral retornada pela API.
function spectrumSeries(buffer, fftSize = 1024) {
  if (!buffer?.length || !buffer?.sampleRate) return { frequencies: [], db: [] };
  const windowLength = Math.min(fftSize, buffer.length);
  const real = new Float64Array(fftSize);
  const imag = new Float64Array(fftSize);
  const power = new Float64Array(fftSize / 2);
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, index) => buffer.getChannelData(index));
  const windowCount = Math.min(32, Math.max(1, Math.ceil(buffer.length / fftSize)));
  for (let windowIndex = 0; windowIndex < windowCount; windowIndex += 1) {
    const start = windowCount === 1 ? 0 : Math.round((buffer.length - windowLength) * windowIndex / (windowCount - 1));
    real.fill(0);
    imag.fill(0);
    for (let index = 0; index < windowLength; index += 1) {
      let sample = 0;
      const sourceIndex = start + index;
      for (const channel of channels) sample += channel[sourceIndex] / channels.length;
      real[index] = sample * (0.5 - 0.5 * Math.cos((2 * Math.PI * index) / Math.max(1, windowLength - 1)));
    }
    for (let index = 1, j = 0; index < fftSize; index += 1) {
      let bit = fftSize >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (index < j) {
        const realValue = real[index];
        real[index] = real[j];
        real[j] = realValue;
        const imagValue = imag[index];
        imag[index] = imag[j];
        imag[j] = imagValue;
      }
    }
    for (let size = 2; size <= fftSize; size <<= 1) {
      const angle = (-2 * Math.PI) / size;
      const stepReal = Math.cos(angle);
      const stepImag = Math.sin(angle);
      for (let offset = 0; offset < fftSize; offset += size) {
        let factorReal = 1;
        let factorImag = 0;
        const half = size >> 1;
        for (let index = 0; index < half; index += 1) {
          const even = offset + index;
          const odd = even + half;
          const oddReal = real[odd] * factorReal - imag[odd] * factorImag;
          const oddImag = real[odd] * factorImag + imag[odd] * factorReal;
          real[odd] = real[even] - oddReal;
          imag[odd] = imag[even] - oddImag;
          real[even] += oddReal;
          imag[even] += oddImag;
          const nextFactorReal = factorReal * stepReal - factorImag * stepImag;
          factorImag = factorReal * stepImag + factorImag * stepReal;
          factorReal = nextFactorReal;
        }
      }
    }
    for (let index = 0; index < power.length; index += 1) {
      power[index] += real[index] ** 2 + imag[index] ** 2;
    }
  }
  const count = fftSize / 2;
  const frequencies = [];
  const db = [];
  for (let index = 0; index < count; index += 1) {
    frequencies.push((index * buffer.sampleRate) / fftSize);
    const magnitude = Math.sqrt(power[index] / windowCount) / fftSize;
    db.push(20 * Math.log10(Math.max(magnitude, 1e-8)));
  }
  return { frequencies, db };
}

// Monta as curvas atualizadas; na guitarra, o original também aparece antes de aplicar efeitos.
function buildSpectrum(originalBuffer, processedBuffer) {
  if (!originalBuffer) return null;
  const original = spectrumSeries(originalBuffer);
  const processed = processedBuffer ? spectrumSeries(processedBuffer, original.frequencies.length * 2) : null;
  const count = processed ? Math.min(original.frequencies.length, processed.db.length) : original.frequencies.length;
  return {
    frequencies: original.frequencies.slice(0, count),
    original_db: original.db.slice(0, count),
    processed_db: processed ? processed.db.slice(0, count) : [],
  };
}

// [ARQ-08-SINCRONIA] Recalcula e redesenha as duas abas usando somente as faixas presentes.
function refreshSpectra() {
  // As curvas sempre derivam dos buffers atuais, inclusive quando só existe o original.
  state.spectrum = buildSpectrum(state.originalBuffer, state.processedBuffer);
  state.guitarSpectrum = buildSpectrum(state.originalBuffer, state.guitarProcessedBuffer);
  drawSpectrum();
  drawSpectrum(guitarSpectrumCanvas, state.guitarSpectrum);
  syncSpectrumEmptyState();
}

function updateTransportButtons() {
  $("#playOriginal").disabled = !originalAudio.src;
  $("#playProcessed").disabled = !processedAudio.src;
  $("#stopAudio").disabled = !originalAudio.src && !processedAudio.src;
}

function updateMainPlayButton() {
  const playing = Boolean(state.activeAudio && !state.activeAudio.paused && !state.activeAudio.ended);
  const button = $("#playMain");
  button.textContent = playing ? "Ⅱ" : "▶";
  button.title = playing ? "Pausar" : "Reproduzir";
  button.setAttribute("aria-label", button.title);
  button.classList.toggle("active", playing);
  const originalPlaying = state.activeAudio === originalAudio && playing;
  const processedPlaying = state.activeAudio === processedAudio && playing;
  $("#playOriginal").innerHTML = `<span aria-hidden="true">${originalPlaying ? "Ⅱ" : "▶"}</span> ${originalPlaying ? "Pausar original" : "Ouvir original"}`;
  $("#playProcessed").innerHTML = `<span aria-hidden="true">${processedPlaying ? "Ⅱ" : "▶"}</span> ${processedPlaying ? "Pausar filtrado" : "Ouvir filtrado"}`;
}

function updatePlaybackCursor(time = state.cursorTime, duration = state.activeAudio?.duration || state.originalBuffer?.duration || 0, follow = false) {
  state.cursorTime = Math.max(0, Number(time) || 0);
  const tracks = [
    { wrap: $("#originalWaveWrap"), canvas: originalCanvas, cursor: originalPlayhead, ready: Boolean(state.originalBuffer), duration: originalAudio.duration || state.originalBuffer?.duration || duration },
    { wrap: $("#processedWaveWrap"), canvas: processedCanvas, cursor: processedPlayhead, ready: Boolean(state.processedBuffer), duration: processedAudio.duration || state.processedBuffer?.duration || duration },
  ];
  tracks.forEach(({ wrap, canvas, cursor, ready, duration: trackDuration }) => {
    cursor.hidden = !ready || !trackDuration;
    if (!ready || !trackDuration) return;
    const canvasWidth = canvas.getBoundingClientRect().width;
    const clampedTime = Math.max(0, Math.min(trackDuration, state.cursorTime));
    const x = Math.max(0, Math.min(canvasWidth, (clampedTime / trackDuration) * canvasWidth));
    cursor.style.left = `${x}px`;
    cursor.setAttribute("aria-valuemax", String(trackDuration));
    cursor.setAttribute("aria-valuenow", String(clampedTime));
    if (follow && (x < wrap.scrollLeft + 16 || x > wrap.scrollLeft + wrap.clientWidth - 24)) {
      wrap.scrollLeft = Math.max(0, x - wrap.clientWidth * .25);
    }
  });
}

function updatePlaybackPosition(follow = false) {
  const audio = state.activeAudio;
  const time = audio ? audio.currentTime : state.cursorTime;
  $("#transportTime").textContent = formatDuration(time);
  updatePlaybackCursor(time, audio?.duration || state.originalBuffer?.duration || 0, follow);
  updateMainPlayButton();
}

function stopPlayback() {
  stopExperimentPlayback();
  [originalAudio, processedAudio].forEach((audio) => { audio.pause(); audio.currentTime = 0; });
  state.activeAudio = null;
  state.cursorTime = 0;
  clearInterval(state.timer);
  $("#transportTime").textContent = "00:00.000";
  updatePlaybackCursor(0, state.originalBuffer?.duration || 0);
  updateMainPlayButton();
}

function playAudio(audio, label) {
  if (!audio?.src) return;
  if (state.activeAudio === audio && !audio.paused && !audio.ended) {
    audio.pause();
    updateMainPlayButton();
    return;
  }
  experimentAudio.pause();
  [originalAudio, processedAudio].filter((item) => item !== audio).forEach((item) => item.pause());
  state.activeAudio = audio;
  $("#transportLabel").textContent = label;
  const hasSelection = state.selectionEnd > state.selectionStart;
  if (audio.ended || (hasSelection && audio.currentTime >= state.selectionEnd - 0.001) || (!hasSelection && audio.currentTime <= 0.001)) audio.currentTime = hasSelection ? state.selectionStart : 0;
  const original = audio === originalAudio;
  const graph = getAudioGraph(audio, original ? "#originalGain" : "#processedGain", original ? "#originalPan" : "#processedPan");
  graph.gain.gain.value = Number($(original ? "#originalGain" : "#processedGain").value);
  graph.pan.pan.value = Number($(original ? "#originalPan" : "#processedPan").value);
  state.audioContext.resume();
  audio.play().catch(() => notify("O navegador bloqueou a reprodução automática.", "error"));
  clearInterval(state.timer);
  state.timer = setInterval(() => {
    updatePlaybackPosition(true);
    const activeSelection = state.selectionEnd > state.selectionStart;
    if (activeSelection && audio.currentTime >= state.selectionEnd) {
      audio.pause();
      audio.currentTime = state.selectionEnd;
      updatePlaybackPosition(true);
      clearInterval(state.timer);
    } else if (audio.ended) {
      clearInterval(state.timer);
    }
    updateMainPlayButton();
  }, 45);
  updateMainPlayButton();
}

// [ARQ-03-ENTRADA] Valida a entrada, decodifica com Web Audio e prepara a interface.
async function loadFile(file, allowEditedOversize = false, decodedBuffer = null) {
  if (!file) return;
  if (!/\.(wav|mp3|m4a|mp4)$/i.test(file.name)) { // verificação dos arquivos
    notify("Selecione um arquivo WAV PCM, MP3, M4A ou MP4 de áudio.", "error");
    return;
  }
  if (!allowEditedOversize && file.size > 30 * 1024 * 1024) { // verifica o limite
    notify("O arquivo excede o limite de 30 MB.", "error");
    return;
  }
  try {
    stopPlayback();
    stopGuitarPlayback();
    state.file = file;
    state.originalBuffer = decodedBuffer || await decodeBlob(file); // Decodificacao do som
    const header = new Uint8Array(await file.slice(0, 12).arrayBuffer()); //
    // A compatibilidade M4A/MP4 depende da decodificação do navegador; a API recebe o WAV convertido.
    const isMp4Container = String.fromCharCode(...header.slice(4, 8)) === "ftyp" || /\.(m4a|mp4)$/i.test(file.name); // identifica M4A/MP4
    state.uploadFile = isMp4Container ? fileFromBuffer(state.originalBuffer, file.name, true) : file; // prepara o WAV. Para os demais formatos, o arquivo é mantido.
    if (!allowEditedOversize && state.uploadFile.size > 30 * 1024 * 1024) {
      throw new Error("O áudio convertido excede o limite de 30 MB.");
    }
    state.processedBuffer = null;
    state.spectrum = buildSpectrum(state.originalBuffer, null);
    state.currentJob = null;
    state.guitarJob = null;
    state.guitarProcessedBuffer = null;
    state.guitarSpectrum = buildSpectrum(state.originalBuffer, null);
    state.cursorTime = 0;
    state.guitarCursorTime = 0;
    state.selectionStart = 0;
    state.selectionEnd = 0;
    state.guitarSelectionStart = 0;
    state.guitarSelectionEnd = 0;
    originalAudio.src = URL.createObjectURL(file);
    guitarOriginalAudio.src = originalAudio.src;
    guitarOriginalAudio.load();
    processedAudio.removeAttribute("src");
    processedAudio.load();
    dropOverlay.classList.add("hidden");
    $("#applyFilter").disabled = false;
    $("#applyGuitar").disabled = false;
    $("#guitarHint").textContent = "Áudio pronto para receber os efeitos.";
    $("#guitarResult").hidden = true;
    guitarAudio.removeAttribute("src");
    guitarAudio.load();
    $("#downloadProcessed").classList.add("disabled");
    $("#spectrumEmpty").classList.remove("hidden");
    const format = isMp4Container ? "M4A" : file.name.toLowerCase().endsWith(".mp3") ? "MP3" : "WAV";
    const compatibilityNote = isMp4Container ? ` · convertido para WAV ${state.uploadFile.size < 30 * 1024 * 1024 ? "compatível" : ""}` : "";
    $("#fileReadout").innerHTML = `<span class="file-icon" aria-hidden="true">${format}</span><div><strong>${escapeHtml(file.name)}</strong><small>${(file.size / 1024 / 1024).toFixed(2)} MB${compatibilityNote} · pronto para processar</small></div>`;
    $("#originalTrackLabel").textContent = file.name;
    $("#processedTrackLabel").textContent = "Aplique um filtro";
    $("#transportLabel").textContent = "Faixa original carregada";
    $("#projectState").textContent = file.name.replace(/\.wav$/i, "");
    $(".form-hint").textContent = isMp4Container ? "Áudio MP4/M4A convertido automaticamente para processamento." : "Áudio pronto para processamento.";
    $("#audioStats").innerHTML = `<span>${state.originalBuffer.sampleRate.toLocaleString("pt-BR")} Hz</span><span>${state.originalBuffer.numberOfChannels} ${state.originalBuffer.numberOfChannels === 1 ? "canal" : "canais"}</span><span>${formatDuration(state.originalBuffer.duration).slice(0, 5)}</span>`;
    const nyquist = Math.floor(state.originalBuffer.sampleRate / 2) - 1;
    [$("#cutoffLow"), $("#cutoffLowNumber"), $("#cutoffHigh"), $("#cutoffHighNumber")].forEach((element) => { element.max = nyquist; });
    drawWaveform(originalCanvas, state.originalBuffer, "#28777a");
    drawWaveform(processedCanvas, null, "#ffb54a");
  drawWaveform(guitarOriginalCanvas, state.originalBuffer, "#28777a");
  drawWaveform(guitarProcessedCanvas, null, "#ffb54a");
  updatePlaybackCursor(0, state.originalBuffer.duration);
  drawSpectrum();
  drawSpectrum(guitarSpectrumCanvas, state.guitarSpectrum);
  syncSpectrumEmptyState();
    $("#guitarFileStatus").textContent = `${file.name} pronto para efeitos`;
    $("#guitarOriginalTrackLabel").textContent = file.name;
    $("#guitarProcessedTrackLabel").textContent = "Aplique os efeitos";
    updateTransportButtons();
    updateGuitarTransportButtons();
    updateSelectionDisplay();
    updateGuitarSelectionDisplay();
  } catch (error) {
    state.uploadFile = null;
    if (allowEditedOversize) throw error;
    notify(error.message || "O navegador não conseguiu decodificar o áudio. Verifique se o arquivo está íntegro.", "error");
  }
}

function selectedImplementation() {
  return $("input[name='implementation']:checked").value;
}

function currentFilterConfig() {
  return {
    filter_type: state.filterType,
    implementation: selectedImplementation(),
    cutoff_low: Number($("#cutoffLowNumber").value),
    cutoff_high: state.filterType === "bandpass" ? Number($("#cutoffHighNumber").value) : null,
    order: Number($("#filterOrder").value),
  };
}

// [ARQ-03-ENVIO] FormData leva o arquivo e os parâmetros até POST /api/process.
async function submitFilter(event) {
  event.preventDefault(); //
  if (!state.file) return;
  const config = currentFilterConfig();
  const body = new FormData();
  body.append("file", state.uploadFile || state.file);
  Object.entries(config).forEach(([key, value]) => { if (value !== null) body.append(key, String(value)); }); //
  loadingLayer.hidden = false;
  try {
    // A API devolve metadados, FFT integral e URLs; o WAV é buscado em outra requisição.
    // A interface calcula sua estimativa com o buffer decodificado para manter a edição consistente.
    const result = await api("/api/process", { method: "POST", headers: apiHeaders(), body }); // Envia /api/process
    state.currentJob = result.job; // guarda os metadados do resultado.
    const processedUrl = appendSession(result.job.processed_url); // obtém a URL
    const processedBlob = await fetch(processedUrl).then((response) => response.blob()); // baixa o áudio.
    state.processedBuffer = await decodeBlob(processedBlob); // decodifica o áudio processado em um buffer.
    state.spectrum = buildSpectrum(state.originalBuffer, state.processedBuffer);
    processedAudio.src = processedUrl; //
    drawWaveform(processedCanvas, state.processedBuffer, "#ffb54a");
    updatePlaybackCursor(state.cursorTime, state.originalBuffer?.duration || state.processedBuffer.duration);
    updateSelectionDisplay();
    drawSpectrum();
    syncSpectrumEmptyState();
    $("#processedTrackLabel").textContent = `${config.implementation} · ${filterLabel(config.filter_type)}`;
    $("#downloadProcessed").href = appendSession(result.job.processed_url, true);
    $("#downloadProcessed").classList.remove("disabled");
    $("#processingSummary").innerHTML = `<span><small>Latência</small><strong>${result.job.processing_ms} ms</strong></span><span><small>Amostragem</small><strong>${result.job.sample_rate.toLocaleString("pt-BR")} Hz</strong></span><span><small>Canais</small><strong>${result.job.channels}</strong></span>`;
    updateTransportButtons();
    await loadHistory();
    notify("Filtro aplicado. Compare as duas faixas e o espectro FFT.");
  } catch (error) {
    notify(error.message, "error");
  } finally {
    loadingLayer.hidden = true;
  }
}

function guitarPercent(value) {
  return `${Math.round(Number(value) * 100)}%`;
}

function guitarDecimal(value) {
  return Number(value).toLocaleString("pt-BR", { maximumFractionDigits: 2 });
}

function updateGuitarOutputs() {
  $("#guitarOverdriveDriveOutput").textContent = guitarPercent($("#guitarOverdriveDrive").value);
  $("#guitarOverdriveToneOutput").textContent = guitarPercent($("#guitarOverdriveTone").value);
  $("#guitarOverdriveMixOutput").textContent = guitarPercent($("#guitarOverdriveMix").value);
  $("#guitarDistortionDriveOutput").textContent = guitarPercent($("#guitarDistortionDrive").value);
  $("#guitarDistortionToneOutput").textContent = guitarPercent($("#guitarDistortionTone").value);
  $("#guitarDistortionMixOutput").textContent = guitarPercent($("#guitarDistortionMix").value);
  $("#guitarDelayTimeOutput").textContent = `${Math.round(Number($("#guitarDelayTime").value))} ms`;
  $("#guitarDelayFeedbackOutput").textContent = guitarPercent($("#guitarDelayFeedback").value);
  $("#guitarDelayMixOutput").textContent = guitarPercent($("#guitarDelayMix").value);
  $("#guitarReverbSizeOutput").textContent = guitarPercent($("#guitarReverbSize").value);
  $("#guitarReverbDampingOutput").textContent = guitarPercent($("#guitarReverbDamping").value);
  $("#guitarReverbMixOutput").textContent = guitarPercent($("#guitarReverbMix").value);
  $("#guitarChorusRateOutput").textContent = `${guitarDecimal($("#guitarChorusRate").value)} Hz`;
  $("#guitarChorusDepthOutput").textContent = `${guitarDecimal($("#guitarChorusDepth").value)} ms`;
  $("#guitarChorusMixOutput").textContent = guitarPercent($("#guitarChorusMix").value);
  $("#guitarWahPositionOutput").textContent = guitarPercent($("#guitarWahPosition").value);
  $("#guitarWahRateOutput").textContent = `${guitarDecimal($("#guitarWahRate").value)} Hz`;
  $("#guitarWahResonanceOutput").textContent = guitarPercent($("#guitarWahResonance").value);
  $("#guitarWahMixOutput").textContent = guitarPercent($("#guitarWahMix").value);
}

function guitarEffectEnabled(type) {
  return !$(`[data-guitar-effect='${type}']`).classList.contains("bypassed");
}

function guitarConfig() {
  return [
    { type: "overdrive", enabled: guitarEffectEnabled("overdrive"), drive: Number($("#guitarOverdriveDrive").value), tone: Number($("#guitarOverdriveTone").value), mix: Number($("#guitarOverdriveMix").value), level: 0.85 },
    { type: "distortion", enabled: guitarEffectEnabled("distortion"), drive: Number($("#guitarDistortionDrive").value), tone: Number($("#guitarDistortionTone").value), mix: Number($("#guitarDistortionMix").value), level: 0.85 },
    { type: "delay", enabled: guitarEffectEnabled("delay"), time_ms: Number($("#guitarDelayTime").value), feedback: Number($("#guitarDelayFeedback").value), mix: Number($("#guitarDelayMix").value) },
    { type: "reverb", enabled: guitarEffectEnabled("reverb"), size: Number($("#guitarReverbSize").value), damping: Number($("#guitarReverbDamping").value), mix: Number($("#guitarReverbMix").value) },
    { type: "chorus", enabled: guitarEffectEnabled("chorus"), rate_hz: Number($("#guitarChorusRate").value), depth_ms: Number($("#guitarChorusDepth").value), mix: Number($("#guitarChorusMix").value) },
    { type: "wah", enabled: guitarEffectEnabled("wah"), position: Number($("#guitarWahPosition").value), rate_hz: Number($("#guitarWahRate").value), resonance: Number($("#guitarWahResonance").value), mix: Number($("#guitarWahMix").value) },
  ];
}

function setGuitarValues(values) {
  Object.entries(values).forEach(([id, value]) => { const input = $(`#${id}`); if (input) input.value = value; });
  updateGuitarOutputs();
}

function setAllGuitarEffectsEnabled(enabled) {
  $$("[data-guitar-effect]").forEach((card) => {
    card.classList.toggle("bypassed", !enabled);
    const button = card.querySelector("[data-guitar-toggle]");
    button.textContent = enabled ? "Ativo" : "Bypass";
    button.setAttribute("aria-pressed", String(enabled));
  });
}

function setGuitarEffectEnabled(type, enabled) {
  const card = $(`[data-guitar-effect='${type}']`);
  if (!card) return;
  card.classList.toggle("bypassed", !enabled);
  const button = card.querySelector("[data-guitar-toggle]");
  button.textContent = enabled ? "Ativo" : "Bypass";
  button.setAttribute("aria-pressed", String(enabled));
}

function applyGuitarPreset(name) {
  setAllGuitarEffectsEnabled(true);
  if (name === "rock") {
    setGuitarValues({ guitarOverdriveDrive: 0.18, guitarOverdriveTone: 0.58, guitarOverdriveMix: 0.15, guitarDistortionDrive: 0.72, guitarDistortionTone: 0.58, guitarDistortionMix: 0.9, guitarDelayTime: 170, guitarDelayFeedback: 0.28, guitarDelayMix: 0.2, guitarReverbSize: 0.35, guitarReverbDamping: 0.42, guitarReverbMix: 0.16, guitarChorusRate: 0.35, guitarChorusDepth: 3, guitarChorusMix: 0.08, guitarWahPosition: 0.5, guitarWahRate: 0, guitarWahResonance: 0.5, guitarWahMix: 0 });
    setGuitarEffectEnabled("overdrive", false);
  } else if (name === "ambient") {
    setGuitarValues({ guitarOverdriveDrive: 0.18, guitarOverdriveTone: 0.68, guitarOverdriveMix: 0.25, guitarDistortionDrive: 0.5, guitarDistortionTone: 0.55, guitarDistortionMix: 0.2, guitarDelayTime: 460, guitarDelayFeedback: 0.52, guitarDelayMix: 0.42, guitarReverbSize: 0.82, guitarReverbDamping: 0.2, guitarReverbMix: 0.58, guitarChorusRate: 0.55, guitarChorusDepth: 11, guitarChorusMix: 0.32, guitarWahPosition: 0.5, guitarWahRate: 0, guitarWahResonance: 0.5, guitarWahMix: 0 });
    setGuitarEffectEnabled("distortion", false);
  } else {
    setGuitarValues({ guitarOverdriveDrive: 0.08, guitarOverdriveTone: 0.72, guitarOverdriveMix: 0.12, guitarDistortionDrive: 0.35, guitarDistortionTone: 0.65, guitarDistortionMix: 0.1, guitarDelayTime: 260, guitarDelayFeedback: 0.18, guitarDelayMix: 0.18, guitarReverbSize: 0.45, guitarReverbDamping: 0.38, guitarReverbMix: 0.24, guitarChorusRate: 0.8, guitarChorusDepth: 8, guitarChorusMix: 0.42, guitarWahPosition: 0.5, guitarWahRate: 0, guitarWahResonance: 0.55, guitarWahMix: 0 });
    setGuitarEffectEnabled("distortion", false);
  }
  notify("Preset de guitarra carregado.");
}

// Envia a cadeia de efeitos em JSON dentro do formulário, junto com o áudio.
async function submitGuitar() {
  if (!state.uploadFile) {
    notify("Importe ou grave um áudio antes de aplicar os efeitos.", "error");
    return;
  }
  const body = new FormData();
  body.append("file", state.uploadFile, state.file?.name || "guitarra.wav");
  body.append("effects", JSON.stringify(guitarConfig()));
  loadingLayer.hidden = false;
  try {
    const result = await api("/api/guitar/process", { method: "POST", headers: apiHeaders(), body });
    state.guitarJob = result.job;
    const audioUrl = appendSession(result.job.audio_url);
    guitarAudio.src = audioUrl;
    const processedBlob = await fetch(audioUrl).then((response) => response.blob());
    state.guitarProcessedBuffer = await decodeBlob(processedBlob);
    state.guitarSpectrum = buildSpectrum(state.originalBuffer, state.guitarProcessedBuffer);
    drawWaveform(guitarOriginalCanvas, state.originalBuffer, "#28777a");
    drawWaveform(guitarProcessedCanvas, state.guitarProcessedBuffer, "#ffb54a");
    updateGuitarPlaybackCursor(state.guitarCursorTime);
    updateGuitarSelectionDisplay();
    drawSpectrum(guitarSpectrumCanvas, state.guitarSpectrum);
    syncSpectrumEmptyState();
    $("#downloadGuitar").href = appendSession(result.job.audio_url, true);
    $("#guitarResultLabel").textContent = `Resultado · ${result.job.processing_ms} ms · ${result.job.sample_rate.toLocaleString("pt-BR")} Hz`;
    $("#guitarProcessedTrackLabel").textContent = "Efeitos aplicados";
    $("#guitarResult").hidden = false;
    updateGuitarTransportButtons();
    $("#guitarFileStatus").textContent = `${state.file?.name || "Áudio"} processado com efeitos`;
    await loadGuitarHistory();
    notify("Efeitos de guitarra aplicados.");
  } catch (error) {
    notify(error.message, "error");
  } finally {
    loadingLayer.hidden = true;
  }
}

function updateGuitarTrackControlOutputs() {
  ["original", "processed"].forEach((track) => {
    const gain = Number($(`#guitar${track[0].toUpperCase() + track.slice(1)}Gain`).value);
    const pan = Number($(`#guitar${track[0].toUpperCase() + track.slice(1)}Pan`).value);
    $(`#guitar${track[0].toUpperCase() + track.slice(1)}GainValue`).value = String(Math.round(gain * 100));
    $(`#guitar${track[0].toUpperCase() + track.slice(1)}PanValue`).value = String(Math.round(pan * 100));
  });
}

function updateGuitarTrackMix() {
  const originalMuted = state.guitarMuteOriginal || (state.guitarSoloProcessed && !state.guitarSoloOriginal);
  const processedMuted = state.guitarMuteProcessed || (state.guitarSoloOriginal && !state.guitarSoloProcessed);
  guitarOriginalAudio.muted = originalMuted;
  guitarAudio.muted = processedMuted;
  $("#muteGuitarOriginal").classList.toggle("active", state.guitarMuteOriginal);
  $("#muteGuitarProcessed").classList.toggle("active", state.guitarMuteProcessed);
  $("#soloGuitarOriginal").classList.toggle("active", state.guitarSoloOriginal);
  $("#soloGuitarProcessed").classList.toggle("active", state.guitarSoloProcessed);
}

function updateGuitarPlaybackButtons() {
  const playing = Boolean(state.guitarActiveAudio && !state.guitarActiveAudio.paused && !state.guitarActiveAudio.ended);
  const originalPlaying = state.guitarActiveAudio === guitarOriginalAudio && playing;
  const processedPlaying = state.guitarActiveAudio === guitarAudio && playing;
  $("#playGuitarOriginal").innerHTML = `<span aria-hidden="true">${originalPlaying ? "Ⅱ" : "▶"}</span> ${originalPlaying ? "Pausar original" : "Ouvir original"}`;
  $("#playGuitarProcessed").innerHTML = `<span aria-hidden="true">${processedPlaying ? "Ⅱ" : "▶"}</span> ${processedPlaying ? "Pausar processada" : "Ouvir processada"}`;
}

function updateGuitarTransportButtons() {
  $("#playGuitarOriginal").disabled = !guitarOriginalAudio.src;
  $("#playGuitarProcessed").disabled = !guitarAudio.src;
  $("#stopGuitarAudio").disabled = !guitarOriginalAudio.src && !guitarAudio.src;
}

function updateGuitarPlaybackCursor(time = state.guitarCursorTime, follow = false) {
  state.guitarCursorTime = Math.max(0, Number(time) || 0);
  const tracks = [
    { wrap: $("#guitarOriginalWaveWrap"), canvas: guitarOriginalCanvas, cursor: guitarOriginalPlayhead, ready: Boolean(state.originalBuffer), duration: guitarOriginalAudio.duration || state.originalBuffer?.duration || 0 },
    { wrap: $("#guitarProcessedWaveWrap"), canvas: guitarProcessedCanvas, cursor: guitarProcessedPlayhead, ready: Boolean(state.guitarProcessedBuffer), duration: guitarAudio.duration || state.guitarProcessedBuffer?.duration || 0 },
  ];
  tracks.forEach(({ wrap, canvas, cursor, ready, duration }) => {
    cursor.hidden = !ready || !duration;
    if (!ready || !duration) return;
    const width = canvas.getBoundingClientRect().width;
    const clampedTime = Math.max(0, Math.min(duration, state.guitarCursorTime));
    const x = Math.max(0, Math.min(width, (clampedTime / duration) * width));
    cursor.style.left = `${x}px`;
    cursor.setAttribute("aria-valuemax", String(duration));
    cursor.setAttribute("aria-valuenow", String(clampedTime));
    if (follow && (x < wrap.scrollLeft + 16 || x > wrap.scrollLeft + wrap.clientWidth - 24)) wrap.scrollLeft = Math.max(0, x - wrap.clientWidth * .25);
  });
}

function updateGuitarPlaybackPosition(follow = false) {
  const audio = state.guitarActiveAudio;
  const time = audio ? audio.currentTime : state.guitarCursorTime;
  $("#guitarTransportTime").textContent = formatDuration(time);
  updateGuitarPlaybackCursor(time, follow);
  updateGuitarPlaybackButtons();
}

function seekGuitarToTime(time) {
  const duration = Math.max(guitarOriginalAudio.duration || 0, guitarAudio.duration || 0, state.originalBuffer?.duration || 0, state.guitarProcessedBuffer?.duration || 0);
  const nextTime = Math.max(0, Math.min(duration || 0, Number(time) || 0));
  state.guitarCursorTime = nextTime;
  [guitarOriginalAudio, guitarAudio].forEach((audio) => { if (audio.duration) audio.currentTime = Math.min(nextTime, audio.duration); });
  $("#guitarTransportTime").textContent = formatDuration(nextTime);
  updateGuitarPlaybackCursor(nextTime);
}

function stopGuitarPlayback() {
  stopExperimentPlayback();
  [guitarOriginalAudio, guitarAudio].forEach((audio) => { audio.pause(); audio.currentTime = 0; });
  state.guitarActiveAudio = null;
  state.guitarCursorTime = 0;
  clearInterval(state.guitarTimer);
  $("#guitarTransportTime").textContent = "00:00.000";
  updateGuitarPlaybackCursor(0);
  updateGuitarPlaybackButtons();
}

function playGuitarAudio(audio, label) {
  if (!audio?.src) return;
  if (state.guitarActiveAudio === audio && !audio.paused && !audio.ended) {
    audio.pause();
    updateGuitarPlaybackButtons();
    return;
  }
  experimentAudio.pause();
  [guitarOriginalAudio, guitarAudio].filter((item) => item !== audio).forEach((item) => item.pause());
  originalAudio.pause();
  processedAudio.pause();
  state.guitarActiveAudio = audio;
  $("#guitarTransportLabel").textContent = label;
  const hasSelection = state.guitarSelectionEnd > state.guitarSelectionStart;
  if (audio.ended || (hasSelection && audio.currentTime >= state.guitarSelectionEnd - 0.001) || (!hasSelection && audio.currentTime <= 0.001)) audio.currentTime = hasSelection ? state.guitarSelectionStart : 0;
  const original = audio === guitarOriginalAudio;
  const graph = getAudioGraph(audio, original ? "#guitarOriginalGain" : "#guitarProcessedGain", original ? "#guitarOriginalPan" : "#guitarProcessedPan");
  graph.gain.gain.value = Number($(original ? "#guitarOriginalGain" : "#guitarProcessedGain").value);
  graph.pan.pan.value = Number($(original ? "#guitarOriginalPan" : "#guitarProcessedPan").value);
  updateGuitarTrackMix();
  state.audioContext.resume();
  audio.play().catch(() => notify("O navegador bloqueou a reprodução da guitarra.", "error"));
  clearInterval(state.guitarTimer);
  state.guitarTimer = setInterval(() => {
    updateGuitarPlaybackPosition(true);
    const activeSelection = state.guitarSelectionEnd > state.guitarSelectionStart;
    if (activeSelection && audio.currentTime >= state.guitarSelectionEnd) {
      audio.pause();
      audio.currentTime = state.guitarSelectionEnd;
      updateGuitarPlaybackPosition(true);
      clearInterval(state.guitarTimer);
    } else if (audio.ended) clearInterval(state.guitarTimer);
    updateGuitarPlaybackButtons();
  }, 45);
  updateGuitarPlaybackButtons();
}

function updateGuitarSelectionDisplay() {
  const tracks = [
    { overlay: $("#guitarSelectionOverlay"), canvas: guitarOriginalCanvas, duration: state.originalBuffer?.duration || 0 },
    { overlay: $("#guitarProcessedSelectionOverlay"), canvas: guitarProcessedCanvas, duration: state.guitarProcessedBuffer?.duration || state.originalBuffer?.duration || 0 },
  ];
  tracks.forEach(({ overlay, canvas, duration }) => {
    if (!overlay) return;
    if (!duration || state.guitarSelectionEnd <= state.guitarSelectionStart) {
      overlay.style.left = "0";
      overlay.style.width = "0";
      return;
    }
    const width = canvas.getBoundingClientRect().width;
    overlay.style.left = `${(state.guitarSelectionStart / duration) * width}px`;
    overlay.style.width = `${((state.guitarSelectionEnd - state.guitarSelectionStart) / duration) * width}px`;
  });
}

function bindGuitarWaveInteractions() {
  let selectionPointer = null;
  const selectionTime = (event, canvas, buffer) => {
    if (!buffer) return 0;
    const rect = canvas.getBoundingClientRect();
    const ratio = rect.width ? (event.clientX - rect.left) / rect.width : 0;
    return Math.max(0, Math.min(buffer.duration, ratio * buffer.duration));
  };
  const begin = (event, canvas, wrap, buffer) => {
    if (!buffer) return;
    selectionPointer = { canvas, wrap, pointerId: event.pointerId, anchor: selectionTime(event, canvas, buffer), moved: false };
    canvas.setPointerCapture(event.pointerId);
    wrap.classList.add("selecting");
    state.guitarSelectionStart = selectionPointer.anchor;
    state.guitarSelectionEnd = selectionPointer.anchor;
    updateGuitarSelectionDisplay();
  };
  const move = (event, buffer) => {
    if (!selectionPointer || selectionPointer.pointerId !== event.pointerId) return;
    const time = selectionTime(event, selectionPointer.canvas, buffer);
    if (Math.abs(time - selectionPointer.anchor) > 0.01) selectionPointer.moved = true;
    if (!selectionPointer.moved) return;
    state.guitarSelectionStart = Math.min(selectionPointer.anchor, time);
    state.guitarSelectionEnd = Math.max(selectionPointer.anchor, time);
    updateGuitarSelectionDisplay();
  };
  const end = (event, buffer) => {
    if (!selectionPointer || selectionPointer.pointerId !== event.pointerId) return;
    const current = selectionPointer;
    const time = selectionTime(event, current.canvas, buffer);
    if (!current.moved) seekGuitarToTime(time); else seekGuitarToTime(state.guitarSelectionStart);
    current.wrap.classList.remove("selecting");
    selectionPointer = null;
  };
  [[guitarOriginalCanvas, $("#guitarOriginalWaveWrap"), () => state.originalBuffer], [guitarProcessedCanvas, $("#guitarProcessedWaveWrap"), () => state.guitarProcessedBuffer]].forEach(([canvas, wrap, getBuffer]) => {
    canvas.addEventListener("pointerdown", (event) => begin(event, canvas, wrap, getBuffer()));
    canvas.addEventListener("pointermove", (event) => move(event, getBuffer()));
    canvas.addEventListener("pointerup", (event) => end(event, getBuffer()));
    canvas.addEventListener("pointercancel", (event) => end(event, getBuffer()));
  });
  const bindCursor = (cursor, canvas, wrap, getBuffer) => {
    let dragging = false;
    cursor.addEventListener("pointerdown", (event) => {
      if (!getBuffer()) return;
      event.preventDefault();
      event.stopPropagation();
      dragging = true;
      cursor.setPointerCapture(event.pointerId);
      wrap.classList.add("selecting");
      seekGuitarToTime(selectionTime(event, canvas, getBuffer()));
    });
    cursor.addEventListener("pointermove", (event) => { if (dragging) seekGuitarToTime(selectionTime(event, canvas, getBuffer())); });
    const finish = (event) => {
      if (!dragging) return;
      dragging = false;
      wrap.classList.remove("selecting");
      if (cursor.hasPointerCapture(event.pointerId)) cursor.releasePointerCapture(event.pointerId);
    };
    cursor.addEventListener("pointerup", finish);
    cursor.addEventListener("pointercancel", finish);
    cursor.addEventListener("keydown", (event) => {
      if (!getBuffer()) return;
      const step = event.shiftKey ? 1 : 0.1;
      if (event.key === "ArrowLeft") { event.preventDefault(); seekGuitarToTime(state.guitarCursorTime - step); }
      if (event.key === "ArrowRight") { event.preventDefault(); seekGuitarToTime(state.guitarCursorTime + step); }
    });
  };
  bindCursor(guitarOriginalPlayhead, guitarOriginalCanvas, $("#guitarOriginalWaveWrap"), () => state.originalBuffer);
  bindCursor(guitarProcessedPlayhead, guitarProcessedCanvas, $("#guitarProcessedWaveWrap"), () => state.guitarProcessedBuffer);
}

function switchMode(mode) {
  const guitar = mode === "guitar";
  $("#filtersModePanel").hidden = guitar;
  $("#guitarModePanel").hidden = !guitar;
  $$(".mode-tab").forEach((tab) => { const active = tab.dataset.mode === mode; tab.classList.toggle("active", active); tab.setAttribute("aria-selected", String(active)); });
  if (guitar) requestAnimationFrame(() => {
    drawWaveform(guitarOriginalCanvas, state.originalBuffer, "#28777a");
    drawWaveform(guitarProcessedCanvas, state.guitarProcessedBuffer, "#ffb54a");
    updateGuitarSelectionDisplay();
    updateGuitarPlaybackCursor();
    drawSpectrum(guitarSpectrumCanvas, state.guitarSpectrum);
  });
}

// Os atalhos inferiores abrem Experimentos/Presets da aba atualmente visível.
function focusLibrary(tabName) {
  const guitar = !$("#guitarModePanel").hidden;
  const tab = guitar ? $(`[data-guitar-library-tab='${tabName}']`) : $(`[data-tab='${tabName}']`);
  tab.click();
  const section = guitar ? $(".guitar-library") : $("#librarySection");
  section.scrollIntoView({ behavior: "smooth", block: "start" });
}

function filterLabel(type) {
  return ({ lowpass: "passa-baixa", highpass: "passa-alta", bandpass: "passa-banda" })[type] || type;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>'"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[character]);
}

function updateFilterType(type) {
  state.filterType = type;
  $$(".filter-type").forEach((button) => button.classList.toggle("active", button.dataset.filter === type));
  $("#cutoffHighGroup").classList.toggle("hidden", type !== "bandpass");
  $("#cutoffLowLabel").textContent = type === "bandpass" ? "Corte inferior" : "Frequência de corte";
}

function updateImplementation() {
  const fir = selectedImplementation() === "FIR";
  const order = $("#filterOrder");
  const previousOrder = Number(order.value);
  if (!fir && previousOrder > 12) order.value = 4;
  order.min = fir ? 2 : 1;
  order.max = fir ? 512 : 12;
  if (fir && Number(order.value) < 2) order.value = 32;
  $("#orderOutput").textContent = order.value;
  $("#orderHint").textContent = fir ? "FIR: 2 a 512. O sistema ajusta o número de coeficientes quando necessário." : "IIR: 1 a 12. Ordens altas podem causar instabilidade numérica.";
}

function bindPair(rangeSelector, numberSelector, outputSelector) {
  const range = $(rangeSelector);
  const number = $(numberSelector);
  const output = $(outputSelector);
  const sync = (source, target) => {
    target.value = source.value;
    output.textContent = formatFrequency(source.value);
  };
  range.addEventListener("input", () => sync(range, number));
  number.addEventListener("input", () => sync(number, range));
}

// O histórico é persistido pela API. duration_seconds é a duração do áudio, não a latência do filtro.
async function loadHistory() {
  try {
    const records = await api("/api/history", { headers: apiHeaders() });
    $("#historyCount").textContent = records.length;
    $("#historyEmpty").classList.toggle("hidden", records.length > 0);
    $("#historyList").innerHTML = records.map((job) => {
      const cutoff = job.cutoff_high ? `${formatFrequency(job.cutoff_low)}–${formatFrequency(job.cutoff_high)}` : formatFrequency(job.cutoff_low);
      return `<article class="history-item">
        <div class="item-main"><strong>${escapeHtml(job.original_name)}</strong><small>${new Date(job.created_at).toLocaleString("pt-BR")}</small></div>
        <div class="data-cell"><small>Filtro</small><strong>${escapeHtml(filterLabel(job.filter_type))}</strong></div>
        <div class="data-cell"><small>Implementação</small><strong>${job.implementation} · ordem ${job.filter_order}</strong></div>
        <div class="data-cell"><small>Corte</small><strong>${cutoff}</strong></div>
        <div class="data-cell" title="Duração total do áudio (minutos:segundos)"><small>Duração</small><strong>${formatDuration(job.duration_seconds).split(".")[0]}</strong></div>
        <div class="item-actions"><button type="button" data-play="${job.id}" data-url="${job.processed_url}" title="Reproduzir">▶</button><a href="${appendSession(job.processed_url, true)}" download title="Baixar">↓</a><button class="delete" type="button" data-delete-job="${job.id}" title="Excluir">×</button></div>
      </article>`;
    }).join("");
    syncExperimentPlaybackButtons();
  } catch (error) {
    notify(`Não foi possível carregar o histórico: ${error.message}`, "error");
  }
}

async function loadPresets() {
  try {
    const records = await api("/api/presets", { headers: apiHeaders() });
    $("#presetCount").textContent = records.length;
    $("#presetsEmpty").classList.toggle("hidden", records.length > 0);
    $("#presetList").innerHTML = records.map((preset) => `<article class="preset-item">
      <div class="item-main"><strong>${escapeHtml(preset.name)}</strong><small>${new Date(preset.created_at).toLocaleString("pt-BR")}</small></div>
      <div class="data-cell"><small>Filtro</small><strong>${filterLabel(preset.filter_type)}</strong></div>
      <div class="data-cell"><small>Implementação</small><strong>${preset.implementation}</strong></div>
      <div class="data-cell"><small>Parâmetros</small><strong>${formatFrequency(preset.cutoff_low)} · ordem ${preset.filter_order}</strong></div>
      <div class="item-actions"><button type="button" data-load-preset='${escapeHtml(JSON.stringify(preset))}' title="Carregar">↗</button><button class="delete" type="button" data-delete-preset="${preset.id}" title="Excluir">×</button></div>
    </article>`).join("");
  } catch (error) {
    notify(`Não foi possível carregar os presets: ${error.message}`, "error");
  }
}

function guitarEffectLabel(type) {
  return ({ overdrive: "Overdrive", distortion: "Distorção", delay: "Delay", reverb: "Reverb", chorus: "Chorus", wah: "Wah-Wah" })[type] || type;
}

function applyGuitarConfig(effects) {
  effects.forEach((effect) => {
    const cardType = effect.type;
    const card = $(`[data-guitar-effect='${cardType}']`);
    if (!card) return;
    if (cardType === "overdrive") {
      setGuitarValues({ guitarOverdriveDrive: effect.drive ?? 0.55, guitarOverdriveTone: effect.tone ?? 0.6, guitarOverdriveMix: effect.mix ?? 0.8 });
    } else if (cardType === "distortion") {
      setGuitarValues({ guitarDistortionDrive: effect.drive ?? 0.7, guitarDistortionTone: effect.tone ?? 0.55, guitarDistortionMix: effect.mix ?? 0.75 });
    } else if (cardType === "delay") {
      setGuitarValues({ guitarDelayTime: effect.time_ms ?? 320, guitarDelayFeedback: effect.feedback ?? 0.35, guitarDelayMix: effect.mix ?? 0.32 });
    } else if (cardType === "reverb") {
      setGuitarValues({ guitarReverbSize: effect.size ?? 0.55, guitarReverbDamping: effect.damping ?? 0.35, guitarReverbMix: effect.mix ?? 0.28 });
    } else if (cardType === "chorus") {
      setGuitarValues({ guitarChorusRate: effect.rate_hz ?? 0.8, guitarChorusDepth: effect.depth_ms ?? 7, guitarChorusMix: effect.mix ?? 0.35 });
    } else if (cardType === "wah") {
      setGuitarValues({ guitarWahPosition: effect.position ?? 0.5, guitarWahRate: effect.rate_hz ?? 0.65, guitarWahResonance: effect.resonance ?? 0.55, guitarWahMix: effect.mix ?? 0.72 });
    }
    const enabled = effect.enabled !== false;
    card.classList.toggle("bypassed", !enabled);
    const button = card.querySelector("[data-guitar-toggle]");
    button.textContent = enabled ? "Ativo" : "Bypass";
    button.setAttribute("aria-pressed", String(enabled));
  });
  updateGuitarOutputs();
  switchMode("guitar");
}

async function loadGuitarHistory() {
  try {
    const records = await api("/api/guitar/history", { headers: apiHeaders() });
    $("#guitarHistoryCount").textContent = records.length;
    $("#guitarHistoryEmpty").classList.toggle("hidden", records.length > 0);
    $("#guitarHistoryList").innerHTML = records.map((job) => `<article class="guitar-history-item"><div class="item-main"><strong>${escapeHtml(job.original_name)}</strong><small>${new Date(job.created_at).toLocaleString("pt-BR")}</small></div><div class="data-cell"><small>Efeitos</small><strong>${job.effects.filter((effect) => effect.enabled !== false).map((effect) => guitarEffectLabel(effect.type)).join(" · ")}</strong></div><div class="data-cell" title="Duração total do áudio (minutos:segundos)"><small>Duração</small><strong>${formatDuration(job.duration_seconds).split(".")[0]}</strong></div><div class="item-actions"><button type="button" data-play-guitar="${job.audio_url}" title="Reproduzir">▶</button><a href="${appendSession(job.audio_url, true)}" download title="Baixar">↓</a><button class="delete" type="button" data-delete-guitar-job="${job.id}" title="Excluir">×</button></div></article>`).join("");
    syncExperimentPlaybackButtons();
  } catch (error) { notify(`Não foi possível carregar os experimentos de guitarra: ${error.message}`, "error"); }
}

function syncExperimentPlaybackButtons() {
  const playing = !experimentAudio.paused && !experimentAudio.ended;
  $$("[data-play], [data-play-guitar]").forEach((button) => {
    const url = appendSession(button.dataset.url || button.dataset.playGuitar);
    const active = playing && experimentAudio.getAttribute("src") === url;
    button.textContent = active ? "Ⅱ" : "▶";
    button.title = active ? "Pausar experimento" : "Reproduzir experimento";
    button.setAttribute("aria-label", button.title);
    button.setAttribute("aria-pressed", String(active));
  });
}

function stopExperimentPlayback() {
  experimentAudio.pause();
  if (experimentAudio.getAttribute("src")) experimentAudio.currentTime = 0;
  syncExperimentPlaybackButtons();
}

// Preserva currentTime ao pausar/retomar o mesmo experimento; trocar de URL inicia outro áudio.
async function toggleExperimentPlayback(url) {
  const source = appendSession(url);
  if (experimentAudio.getAttribute("src") === source && !experimentAudio.paused && !experimentAudio.ended) {
    experimentAudio.pause();
    return;
  }
  [originalAudio, processedAudio, guitarOriginalAudio, guitarAudio].forEach((audio) => audio.pause());
  if (experimentAudio.getAttribute("src") !== source) experimentAudio.src = source;
  else if (experimentAudio.ended) experimentAudio.currentTime = 0;
  try {
    await experimentAudio.play();
  } catch (error) {
    if (error.name !== "AbortError") notify("Não foi possível reproduzir o experimento. Verifique se o arquivo está disponível.", "error");
  }
  syncExperimentPlaybackButtons();
}

async function loadGuitarPresets() {
  try {
    const records = await api("/api/guitar/presets", { headers: apiHeaders() });
    $("#guitarPresetCount").textContent = records.length;
    $("#guitarPresetsEmpty").classList.toggle("hidden", records.length > 0);
    $("#guitarPresetsList").innerHTML = records.map((preset) => `<article class="guitar-preset-item"><div class="item-main"><strong>${escapeHtml(preset.name)}</strong><small>${new Date(preset.created_at).toLocaleString("pt-BR")}</small></div><div class="data-cell"><small>Efeitos</small><strong>${preset.effects.map((effect) => guitarEffectLabel(effect.type)).join(" · ")}</strong></div><div class="item-actions"><button type="button" data-load-guitar-preset='${escapeHtml(JSON.stringify(preset.effects))}' title="Carregar">↗</button><button class="delete" type="button" data-delete-guitar-preset="${preset.id}" title="Excluir">×</button></div></article>`).join("");
  } catch (error) { notify(`Não foi possível carregar os presets de guitarra: ${error.message}`, "error"); }
}

async function saveGuitarPreset() {
  const input = $("#guitarPresetName");
  if (!input.value.trim()) {
    notify("Informe um nome para o preset de guitarra.", "error");
    input.focus();
    return;
  }
  try {
    await api("/api/guitar/presets", { method: "POST", headers: apiHeaders(true), body: JSON.stringify({ name: input.value.trim(), effects: guitarConfig() }) });
    input.value = "";
    await loadGuitarPresets();
    notify("Preset de guitarra salvo na biblioteca.");
  } catch (error) { notify(error.message, "error"); }
}

async function savePreset() {
  const input = $("#presetName");
  if (input.classList.contains("hidden")) {
    input.classList.remove("hidden");
    input.focus();
    return;
  }
  if (!input.value.trim()) {
    notify("Informe um nome para o preset.", "error");
    input.focus();
    return;
  }
  try {
    await api("/api/presets", { method: "POST", headers: apiHeaders(true), body: JSON.stringify({ name: input.value.trim(), ...currentFilterConfig() }) });
    input.value = "";
    input.classList.add("hidden");
    await loadPresets();
    notify("Preset salvo na biblioteca.");
  } catch (error) { notify(error.message, "error"); }
}

function applyPreset(preset) {
  updateFilterType(preset.filter_type);
  const implementation = $(`input[name='implementation'][value='${preset.implementation}']`);
  if (implementation) implementation.checked = true;
  updateImplementation();
  $("#cutoffLow").value = $("#cutoffLowNumber").value = preset.cutoff_low;
  $("#cutoffLowOutput").textContent = formatFrequency(preset.cutoff_low);
  if (preset.cutoff_high) {
    $("#cutoffHigh").value = $("#cutoffHighNumber").value = preset.cutoff_high;
    $("#cutoffHighOutput").textContent = formatFrequency(preset.cutoff_high);
  }
  $("#filterOrder").value = preset.filter_order;
  $("#orderOutput").textContent = preset.filter_order;
  $("#filterPanel").scrollIntoView({ behavior: "smooth", block: "center" });
  notify(`Preset “${preset.name}” carregado.`);
}

function audioBufferToWavBlob(buffer, forceMono = false) {
  const channels = forceMono ? 1 : buffer.numberOfChannels;
  const sampleRate = buffer.sampleRate;
  const frameCount = buffer.length;
  const bytesPerSample = 2;
  const dataSize = frameCount * channels * bytesPerSample;
  const arrayBuffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(arrayBuffer);
  const writeText = (offset, text) => [...text].forEach((char, index) => view.setUint8(offset + index, char.charCodeAt(0)));
  writeText(0, "RIFF"); view.setUint32(4, 36 + dataSize, true); writeText(8, "WAVE"); writeText(12, "fmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * channels * bytesPerSample, true);
  view.setUint16(32, channels * bytesPerSample, true); view.setUint16(34, 16, true); writeText(36, "data"); view.setUint32(40, dataSize, true);
  const source = Array.from({ length: buffer.numberOfChannels }, (_, channel) => buffer.getChannelData(channel));
  let offset = 44;
  for (let frame = 0; frame < frameCount; frame += 1) {
    for (let channel = 0; channel < channels; channel += 1) {
      const rawSample = forceMono ? source.reduce((sum, values) => sum + values[frame], 0) / source.length : source[channel][frame];
      const sample = Math.max(-1, Math.min(1, rawSample));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }
  return new Blob([arrayBuffer], { type: "audio/wav" });
}

function fileFromBuffer(buffer, name = "audio-editado.wav", fitUploadLimit = false) {
  const stereoBytes = 44 + buffer.length * buffer.numberOfChannels * 2;
  const forceMono = fitUploadLimit && stereoBytes > 30 * 1024 * 1024;
  return new File([audioBufferToWavBlob(buffer, forceMono)], name.replace(/\.[^.]+$/, "") + ".wav", { type: "audio/wav" });
}

function updateSelectionDisplay() {
  $("#selectionStart").textContent = formatDuration(state.selectionStart);
  $("#selectionEnd").textContent = formatDuration(state.selectionEnd);
  const tracks = [
    { overlay: $("#selectionOverlay"), canvas: originalCanvas, duration: state.originalBuffer?.duration || 0 },
    { overlay: $("#processedSelectionOverlay"), canvas: processedCanvas, duration: state.processedBuffer?.duration || state.originalBuffer?.duration || 0 },
  ];
  tracks.forEach(({ overlay, canvas, duration }) => {
    if (!overlay) return;
    if (!duration || state.selectionEnd <= state.selectionStart) {
      overlay.style.left = "0";
      overlay.style.width = "0";
      return;
    }
    const width = canvas.getBoundingClientRect().width;
    overlay.style.left = `${(state.selectionStart / duration) * width}px`;
    overlay.style.width = `${((state.selectionEnd - state.selectionStart) / duration) * width}px`;
  });
}

function seekToTime(time) {
  const duration = Math.max(originalAudio.duration || 0, processedAudio.duration || 0, state.originalBuffer?.duration || 0, state.processedBuffer?.duration || 0);
  const nextTime = Math.max(0, Math.min(duration || 0, Number(time) || 0));
  state.cursorTime = nextTime;
  [originalAudio, processedAudio].forEach((audio) => {
    if (audio.duration) audio.currentTime = Math.min(nextTime, audio.duration);
  });
  $("#transportTime").textContent = formatDuration(nextTime);
  updatePlaybackCursor(nextTime, duration);
  updateMainPlayButton();
}

function setZoom(value) {
  state.zoom = Math.max(1, Math.min(8, value));
  document.documentElement.style.setProperty("--zoom", state.zoom);
  $("#zoomLabel").value = Math.round(state.zoom * 100);
  [originalCanvas, processedCanvas].forEach((canvas) => { canvas.style.width = `${Math.round(state.zoom * 100)}%`; });
  requestAnimationFrame(() => {
    drawWaveform(originalCanvas, state.originalBuffer, "#28777a");
    drawWaveform(processedCanvas, state.processedBuffer, "#ffb54a");
    updateSelectionDisplay();
    updatePlaybackPosition();
  });
}

// Ganho e panorama pertencem à reprodução no navegador; não reaplicam o filtro no servidor.
function getAudioGraph(audio, gainSelector, panSelector) {
  if (state.audioGraphs.has(audio)) return state.audioGraphs.get(audio);
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  state.audioContext ||= new AudioContextClass();
  const source = state.audioContext.createMediaElementSource(audio);
  const gain = state.audioContext.createGain();
  const pan = state.audioContext.createStereoPanner();
  gain.gain.value = Number($(gainSelector).value);
  pan.pan.value = Number($(panSelector).value);
  source.connect(gain).connect(pan).connect(state.audioContext.destination);
  const graph = { gain, pan };
  state.audioGraphs.set(audio, graph);
  return graph;
}

function updateTrackMix() {
  const originalMuted = state.muteOriginal || (state.soloProcessed && !state.soloOriginal);
  const processedMuted = state.muteProcessed || (state.soloOriginal && !state.soloProcessed);
  originalAudio.muted = originalMuted;
  processedAudio.muted = processedMuted;
  $("#muteOriginal").classList.toggle("active", state.muteOriginal);
  $("#muteProcessed").classList.toggle("active", state.muteProcessed);
  $("#soloOriginal").classList.toggle("active", state.soloOriginal);
  $("#soloProcessed").classList.toggle("active", state.soloProcessed);
}

function updateTrackControlOutputs() {
  ["original", "processed"].forEach((track) => {
    const gain = Number($(`#${track}Gain`).value);
    const pan = Number($(`#${track}Pan`).value);
    $(`#${track}GainValue`).value = String(Math.round(gain * 100));
    $(`#${track}PanValue`).value = String(Math.round(pan * 100));
  });
}

async function editAudioBuffer(buffer, startTime, endTime, keepSelection) {
  const start = Math.max(0, Math.min(buffer.duration, startTime));
  const end = Math.max(start, Math.min(buffer.duration, endTime));
  const ranges = keepSelection ? [[start, end]] : [[0, start], [end, buffer.duration]];
  const frameRanges = ranges.map(([from, to]) => [Math.floor(from * buffer.sampleRate), Math.ceil(to * buffer.sampleRate)]).filter(([from, to]) => to > from);
  const frameCount = frameRanges.reduce((total, [from, to]) => total + (to - from), 0);
  if (!frameCount) return null;
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  const context = new AudioContextClass({ sampleRate: buffer.sampleRate });
  try {
    const edited = context.createBuffer(buffer.numberOfChannels, frameCount, buffer.sampleRate);
    for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
      const source = buffer.getChannelData(channel);
      const target = edited.getChannelData(channel);
      let offset = 0;
      frameRanges.forEach(([from, to]) => {
        target.set(source.subarray(from, to), offset);
        offset += to - from;
      });
    }
    return edited;
  } finally { await context.close(); }
}

function attachProcessedBuffer(buffer, label) {
  state.processedBuffer = buffer;
  const file = fileFromBuffer(buffer, "audio-filtrado.wav");
  const url = URL.createObjectURL(file);
  processedAudio.src = url;
  processedAudio.load();
  drawWaveform(processedCanvas, buffer, "#ffb54a");
  $("#processedTrackLabel").textContent = label;
  $("#downloadProcessed").href = url;
  $("#downloadProcessed").download = "audio-filtrado.wav";
  $("#downloadProcessed").classList.remove("disabled");
  state.spectrum = buildSpectrum(state.originalBuffer, buffer);
  updateTransportButtons();
  updatePlaybackCursor(state.cursorTime);
  updateSelectionDisplay();
  drawSpectrum();
  syncSpectrumEmptyState();
}

function attachGuitarProcessedBuffer(buffer, label) {
  state.guitarProcessedBuffer = buffer;
  const file = fileFromBuffer(buffer, "guitarra-processada.wav");
  const url = URL.createObjectURL(file);
  guitarAudio.src = url;
  guitarAudio.load();
  drawWaveform(guitarProcessedCanvas, buffer, "#ffb54a");
  $("#guitarProcessedTrackLabel").textContent = label;
  $("#downloadGuitar").href = url;
  $("#downloadGuitar").download = "guitarra-processada.wav";
  $("#guitarResult").hidden = false;
  state.guitarSpectrum = buildSpectrum(state.originalBuffer, buffer);
  updateGuitarTransportButtons();
  updateGuitarPlaybackCursor(state.guitarCursorTime);
  updateGuitarSelectionDisplay();
  drawSpectrum(guitarSpectrumCanvas, state.guitarSpectrum);
  syncSpectrumEmptyState();
}

// [ARQ-08-HISTORICO] Guarda arquivo, buffers original/filtrado/guitarra e rótulos de cada passo.
// A FFT é recalculada na restauração, em vez de reutilizar curvas potencialmente desatualizadas.
// Esse histórico de edição é temporário e difere dos Experimentos persistidos no SQLite.
function createHistorySnapshot() {
  return {
    file: state.file,
    originalBuffer: state.originalBuffer,
    processedBuffer: state.processedBuffer,
    guitarProcessedBuffer: state.guitarProcessedBuffer,
    processedLabel: $("#processedTrackLabel").textContent,
    guitarProcessedLabel: $("#guitarProcessedTrackLabel").textContent,
    guitarResultLabel: $("#guitarResultLabel").textContent,
  };
}

function pushHistorySnapshot() {
  if (!state.file) return;
  state.undoStack.push(createHistorySnapshot());
  state.redoStack = [];
}

function normalizeHistorySnapshot(snapshot) {
  if (snapshot?.file) return snapshot;
  return {
    file: snapshot,
    processedBuffer: null,
    guitarProcessedBuffer: null,
    spectrum: null,
    guitarSpectrum: null,
    processedLabel: "Aplique um filtro",
    guitarProcessedLabel: "Aplique os efeitos",
    guitarResultLabel: "",
  };
}

async function restoreHistorySnapshot(snapshot) {
  const saved = normalizeHistorySnapshot(snapshot);
  if (!saved.file) return;
  // Reutiliza o buffer exato para não recodificar ou reamostrar o áudio a cada passo.
  await loadFile(saved.file, true, saved.originalBuffer);
  if (saved.processedBuffer) {
    attachProcessedBuffer(saved.processedBuffer, saved.processedLabel);
  }
  if (saved.guitarProcessedBuffer) {
    attachGuitarProcessedBuffer(saved.guitarProcessedBuffer, saved.guitarProcessedLabel);
    $("#guitarResultLabel").textContent = saved.guitarResultLabel;
  }
  refreshSpectra();
  updateSelectionDisplay();
  updateGuitarSelectionDisplay();
}

// [ARQ-08] Aplica o mesmo intervalo aos buffers original, filtrado e de guitarra existentes.
// A edição e o recálculo acontecem no navegador; os registros antigos da API não são sobrescritos.
// Impede que cortar, desfazer e refazer alterem as pilhas ao mesmo tempo.
function setEditing(busy) {
  state.editing = busy;
  ["#undoEdit", "#redoEdit", "#cutSelection", "#deleteMainSelection", "#keepMainSelection", "#deleteGuitarSelection", "#keepGuitarSelection"].forEach((selector) => {
    $(selector).disabled = busy;
  });
}

// [ARQ-08-CORTE] false remove o intervalo; true conserva apenas a seleção em todas as faixas.
async function applySelectionEdit(start, end, keepSelection, source) {
  if (state.editing) return;
  const buffer = state.originalBuffer;
  if (!buffer || end <= start) {
    notify("Selecione um trecho na forma de onda antes de editar.", "error");
    return;
  }
  if (!keepSelection && end - start >= buffer.duration - (1 / buffer.sampleRate)) {
    notify("A seleção não pode remover todo o áudio.", "error");
    return;
  }
  const processedBuffer = state.processedBuffer;
  const guitarProcessedBuffer = state.guitarProcessedBuffer;
  const processedLabel = $("#processedTrackLabel").textContent;
  const guitarProcessedLabel = $("#guitarProcessedTrackLabel").textContent;
  const guitarResultLabel = $("#guitarResultLabel").textContent;
  setEditing(true);
  try {
    const editedOriginal = await editAudioBuffer(buffer, start, end, keepSelection);
    if (!editedOriginal) throw new Error("A edição não gerou áudio. Ajuste a seleção e tente novamente.");
    const editedProcessed = processedBuffer ? await editAudioBuffer(processedBuffer, start, end, keepSelection) : null;
    const editedGuitar = guitarProcessedBuffer ? await editAudioBuffer(guitarProcessedBuffer, start, end, keepSelection) : null;
    // Salva o estado anterior antes de substituir o áudio pelos novos buffers recortados.
    pushHistorySnapshot();
    stopPlayback();
    stopGuitarPlayback();
    await loadFile(fileFromBuffer(editedOriginal, state.file?.name || "audio-editado.wav", true), true, editedOriginal);
    if (editedProcessed) attachProcessedBuffer(editedProcessed, processedLabel);
    if (editedGuitar) {
      attachGuitarProcessedBuffer(editedGuitar, guitarProcessedLabel);
      $("#guitarResultLabel").textContent = guitarResultLabel;
    }
    refreshSpectra();
    state.selectionStart = 0;
    state.selectionEnd = 0;
    state.guitarSelectionStart = 0;
    state.guitarSelectionEnd = 0;
    updateSelectionDisplay();
    updateGuitarSelectionDisplay();
    notify(keepSelection ? `Somente a seleção foi mantida na aba ${source}.` : `Trecho selecionado apagado na aba ${source}.`);
  } catch (error) {
    notify(error.message || "Não foi possível editar o áudio selecionado.", "error");
  } finally {
    setEditing(false);
  }
}

function cutSelection() {
  return applySelectionEdit(state.selectionStart, state.selectionEnd, false, "Filtros e FFT");
}

function keepSelection() {
  return applySelectionEdit(state.selectionStart, state.selectionEnd, true, "Filtros e FFT");
}

function cutGuitarSelection() {
  return applySelectionEdit(state.guitarSelectionStart, state.guitarSelectionEnd, false, "Guitarra");
}

function keepGuitarSelection() {
  return applySelectionEdit(state.guitarSelectionStart, state.guitarSelectionEnd, true, "Guitarra");
}

// [ARQ-08-DESFAZER] Leva o estado atual para refazer e restaura apenas o último passo anterior.
async function undoEdit() {
  if (state.editing) return;
  const snapshot = state.undoStack.pop();
  if (!snapshot) return notify("Não há edição para desfazer.", "error");
  if (state.file) state.redoStack.push(createHistorySnapshot());
  setEditing(true);
  try {
    await restoreHistorySnapshot(snapshot);
    notify("Edição desfeita.");
  } finally {
    setEditing(false);
  }
}

// [ARQ-08-REFAZER] Faz o caminho inverso; restoreHistorySnapshot atualiza também as duas FFTs.
async function redoEdit() {
  if (state.editing) return;
  const snapshot = state.redoStack.pop();
  if (!snapshot) return notify("Não há edição para refazer.", "error");
  if (state.file) state.undoStack.push(createHistorySnapshot());
  setEditing(true);
  try {
    await restoreHistorySnapshot(snapshot);
    notify("Edição refeita.");
  } finally {
    setEditing(false);
  }
}

// MediaRecorder captura o microfone; o áudio gravado depois entra no mesmo fluxo de importação.
async function toggleRecording() {
  if (state.recorder?.state === "recording") {
    state.recorder.stop();
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    notify("Este navegador não oferece gravação pelo microfone.", "error");
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const recorder = new MediaRecorder(stream);
    const chunks = [];
    state.recorder = recorder;
    state.recordStream = stream;
    recorder.addEventListener("dataavailable", (event) => { if (event.data.size) chunks.push(event.data); });
    recorder.addEventListener("stop", async () => {
      $("#recordAudio").classList.remove("active");
      $("#recordGuitar").classList.remove("active");
      stream.getTracks().forEach((track) => track.stop());
      try {
        const decoded = await decodeBlob(new Blob(chunks, { type: recorder.mimeType }));
        pushHistorySnapshot();
        await loadFile(fileFromBuffer(decoded, `gravacao-${new Date().toISOString().slice(0,19).replace(/[:T]/g,"-")}.wav`));
        notify("Gravação adicionada ao projeto.");
      } catch (_) { notify("Não foi possível converter a gravação.", "error"); }
    });
    recorder.start();
    $("#recordAudio").classList.add("active");
    $("#recordGuitar").classList.add("active");
    notify("Gravando. Clique no botão vermelho novamente para concluir.");
  } catch (_) { notify("Permissão de microfone não concedida.", "error"); }
}

function saveProjectSnapshot() {
  const snapshot = { name: $("#projectState").textContent, saved_at: new Date().toISOString(), audio: state.file?.name || null, duration: state.originalBuffer?.duration || 0, filter: currentFilterConfig(), selection: [state.selectionStart, state.selectionEnd] };
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([JSON.stringify(snapshot, null, 2)], { type: "application/json" }));
  link.download = `${snapshot.name || "projeto-audio"}.signal-forge.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  notify("Configuração do projeto salva.");
}

function bindEvents() {
  // Abrir um arquivo mantém a sessão e os Experimentos/Presets já salvos nas duas abas.
  [$("#newProject"), $("#openFileTop"), $("#openFileButton"), dropOverlay].forEach((button) => button.addEventListener("click", () => fileInput.click()));
  fileInput.addEventListener("change", () => loadFile(fileInput.files[0]));
  $("#saveProject").addEventListener("click", saveProjectSnapshot);
  $("#applyGuitar").addEventListener("click", submitGuitar);
  $("#guitarImportButton").addEventListener("click", () => fileInput.click());
  $("#recordGuitar").addEventListener("click", toggleRecording);
  $$(".mode-tab").forEach((tab) => tab.addEventListener("click", () => switchMode(tab.dataset.mode)));
  $$("[data-guitar-preset]").forEach((button) => button.addEventListener("click", () => applyGuitarPreset(button.dataset.guitarPreset)));
  $$("#guitarEffects input[type='range']").forEach((input) => input.addEventListener("input", updateGuitarOutputs));
  $$("[data-guitar-toggle]").forEach((button) => button.addEventListener("click", () => {
    const card = button.closest("[data-guitar-effect]");
    const enabled = card.classList.toggle("bypassed") === false;
    button.textContent = enabled ? "Ativo" : "Bypass";
    button.setAttribute("aria-pressed", String(enabled));
  }));
  $("#undoEdit").addEventListener("click", undoEdit);
  $("#redoEdit").addEventListener("click", redoEdit);
  $("#cutSelection").addEventListener("click", cutSelection);
  $("#deleteMainSelection").addEventListener("click", cutSelection);
  $("#keepMainSelection").addEventListener("click", keepSelection);
  $("#recordAudio").addEventListener("click", toggleRecording);
  $("#zoomIn").addEventListener("click", () => setZoom(state.zoom * 1.5));
  $("#zoomOut").addEventListener("click", () => setZoom(state.zoom / 1.5));
  $("#zoomFit").addEventListener("click", () => setZoom(1));
  $("#zoomLabel").addEventListener("change", (event) => setZoom(Number(event.target.value) / 100));
  $("#playMain").addEventListener("click", () => {
    if (state.activeAudio && !state.activeAudio.paused && !state.activeAudio.ended) {
      state.activeAudio.pause();
      updateMainPlayButton();
    } else if (state.activeAudio && state.activeAudio.currentTime < state.activeAudio.duration) {
      playAudio(state.activeAudio, state.activeAudio === processedAudio ? "Reproduzindo faixa filtrada" : "Reproduzindo faixa original");
    } else if (processedAudio.src) playAudio(processedAudio, "Reproduzindo faixa filtrada");
    else if (originalAudio.src) playAudio(originalAudio, "Reproduzindo faixa original");
    else notify("Importe ou grave um áudio primeiro.", "error");
  });
  $("#stopMain").addEventListener("click", stopPlayback);
  $("#skipStart").addEventListener("click", () => seekToTime(0));
  $("#skipEnd").addEventListener("click", () => { const audio = state.activeAudio || (processedAudio.src ? processedAudio : originalAudio); if (audio?.duration) seekToTime(audio.duration); });
  [originalAudio, processedAudio].forEach((audio) => {
    audio.addEventListener("play", updateMainPlayButton);
    audio.addEventListener("pause", updateMainPlayButton);
    audio.addEventListener("ended", () => { updatePlaybackPosition(); updateMainPlayButton(); });
  });

  [["muteOriginal", "muteOriginal"], ["muteProcessed", "muteProcessed"], ["soloOriginal", "soloOriginal"], ["soloProcessed", "soloProcessed"]].forEach(([id, key]) => {
    $(`#${id}`).addEventListener("click", () => { state[key] = !state[key]; updateTrackMix(); });
  });
  [["#originalGain", originalAudio, "gain"], ["#originalPan", originalAudio, "pan"], ["#processedGain", processedAudio, "gain"], ["#processedPan", processedAudio, "pan"]].forEach(([selector, audio, property]) => {
    $(selector).addEventListener("input", (event) => {
      const graph = state.audioGraphs.get(audio);
      if (graph) graph[property][property].value = Number(event.target.value);
      updateTrackControlOutputs();
    });
  });
  [["#guitarOriginalGain", guitarOriginalAudio, "gain"], ["#guitarOriginalPan", guitarOriginalAudio, "pan"], ["#guitarProcessedGain", guitarAudio, "gain"], ["#guitarProcessedPan", guitarAudio, "pan"]].forEach(([selector, audio, property]) => {
    $(selector).addEventListener("input", (event) => {
      const graph = state.audioGraphs.get(audio);
      if (graph) graph[property][property].value = Number(event.target.value);
      updateGuitarTrackControlOutputs();
    });
  });
  [["original", "Gain", 0, 200], ["original", "Pan", -100, 100], ["processed", "Gain", 0, 200], ["processed", "Pan", -100, 100]].forEach(([track, parameter, min, max]) => {
    $(`#${track}${parameter}Value`).addEventListener("change", (event) => {
      const entered = Number(event.target.value);
      const percent = Number.isFinite(entered) ? Math.max(min, Math.min(max, entered)) : 0;
      event.target.value = String(percent);
      $(`#${track}${parameter}`).value = String(percent / 100 * (parameter === "Gain" ? 1 : 1));
      $(`#${track}${parameter}`).dispatchEvent(new Event("input", { bubbles: true }));
    });
  });
  [["guitarOriginal", "Gain", 0, 200], ["guitarOriginal", "Pan", -100, 100], ["guitarProcessed", "Gain", 0, 200], ["guitarProcessed", "Pan", -100, 100]].forEach(([track, parameter, min, max]) => {
    $(`#${track}${parameter}Value`).addEventListener("change", (event) => {
      const entered = Number(event.target.value);
      const percent = Number.isFinite(entered) ? Math.max(min, Math.min(max, entered)) : 0;
      event.target.value = String(percent);
      $(`#${track}${parameter}`).value = String(percent / 100);
      $(`#${track}${parameter}`).dispatchEvent(new Event("input", { bubbles: true }));
    });
  });
  [["muteGuitarOriginal", "guitarMuteOriginal"], ["muteGuitarProcessed", "guitarMuteProcessed"], ["soloGuitarOriginal", "guitarSoloOriginal"], ["soloGuitarProcessed", "guitarSoloProcessed"]].forEach(([id, key]) => {
    $(`#${id}`).addEventListener("click", () => { state[key] = !state[key]; updateGuitarTrackMix(); });
  });

  let selectionPointer = null;
  const selectionTime = (event, canvas, buffer) => {
    if (!buffer) return 0;
    const rect = canvas.getBoundingClientRect();
    const ratio = rect.width ? (event.clientX - rect.left) / rect.width : 0;
    return Math.max(0, Math.min(buffer.duration, ratio * buffer.duration));
  };
  const beginSelection = (event, canvas, wrap, buffer) => {
    if (!buffer) return;
    selectionPointer = { canvas, wrap, pointerId: event.pointerId, anchor: selectionTime(event, canvas, buffer), moved: false };
    canvas.setPointerCapture(event.pointerId);
    wrap.classList.add("selecting");
    state.selectionStart = selectionPointer.anchor;
    state.selectionEnd = selectionPointer.anchor;
    updateSelectionDisplay();
  };
  const moveSelection = (event, buffer) => {
    if (!selectionPointer || selectionPointer.pointerId !== event.pointerId) return;
    const time = selectionTime(event, selectionPointer.canvas, buffer);
    if (Math.abs(time - selectionPointer.anchor) > 0.01) selectionPointer.moved = true;
    if (!selectionPointer.moved) return;
    state.selectionStart = Math.min(selectionPointer.anchor, time);
    state.selectionEnd = Math.max(selectionPointer.anchor, time);
    updateSelectionDisplay();
  };
  const endSelection = (event, buffer) => {
    if (!selectionPointer || selectionPointer.pointerId !== event.pointerId) return;
    const current = selectionPointer;
    const time = selectionTime(event, current.canvas, buffer);
    if (!current.moved) seekToTime(time);
    else seekToTime(state.selectionStart);
    current.wrap.classList.remove("selecting");
    selectionPointer = null;
  };
  [[originalCanvas, $("#originalWaveWrap"), () => state.originalBuffer], [processedCanvas, $("#processedWaveWrap"), () => state.processedBuffer]].forEach(([canvas, wrap, getBuffer]) => {
    canvas.addEventListener("pointerdown", (event) => beginSelection(event, canvas, wrap, getBuffer()));
    canvas.addEventListener("pointermove", (event) => moveSelection(event, getBuffer()));
    canvas.addEventListener("pointerup", (event) => endSelection(event, getBuffer()));
    canvas.addEventListener("pointercancel", (event) => endSelection(event, getBuffer()));
  });
  const bindCursorDrag = (cursor, canvas, wrap, getBuffer) => {
    let dragging = false;
    const move = (event) => {
      if (!dragging) return;
      seekToTime(selectionTime(event, canvas, getBuffer()));
    };
    cursor.addEventListener("pointerdown", (event) => {
      if (!getBuffer()) return;
      event.preventDefault();
      event.stopPropagation();
      dragging = true;
      cursor.setPointerCapture(event.pointerId);
      wrap.classList.add("selecting");
      seekToTime(selectionTime(event, canvas, getBuffer()));
    });
    cursor.addEventListener("pointermove", move);
    const end = (event) => {
      if (!dragging) return;
      dragging = false;
      wrap.classList.remove("selecting");
      if (cursor.hasPointerCapture(event.pointerId)) cursor.releasePointerCapture(event.pointerId);
    };
    cursor.addEventListener("pointerup", end);
    cursor.addEventListener("pointercancel", end);
    cursor.addEventListener("keydown", (event) => {
      const buffer = getBuffer();
      if (!buffer) return;
      const step = event.shiftKey ? 1 : 0.1;
      if (event.key === "ArrowLeft") { event.preventDefault(); seekToTime(state.cursorTime - step); }
      if (event.key === "ArrowRight") { event.preventDefault(); seekToTime(state.cursorTime + step); }
    });
  };
  bindCursorDrag(originalPlayhead, originalCanvas, $("#originalWaveWrap"), () => state.originalBuffer);
  bindCursorDrag(processedPlayhead, processedCanvas, $("#processedWaveWrap"), () => state.processedBuffer);
  $("#resetSelection").addEventListener("click", () => {
    state.selectionStart = 0;
    state.selectionEnd = 0;
    updateSelectionDisplay();
    notify("Seleção limpa.");
  });
  document.addEventListener("keydown", (event) => {
    if (event.target.matches("input, textarea")) return;
    if (event.code === "Space") {
      event.preventDefault();
      $("#playMain").click();
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") { event.preventDefault(); undoEdit(); }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "y") { event.preventDefault(); redoEdit(); }
    if (event.key === "Delete") { event.preventDefault(); cutSelection(); }
  });
  ["dragenter", "dragover"].forEach((eventName) => dropZone.addEventListener(eventName, (event) => { event.preventDefault(); dropOverlay.classList.add("dragover"); }));
  ["dragleave", "drop"].forEach((eventName) => dropZone.addEventListener(eventName, (event) => { event.preventDefault(); dropOverlay.classList.remove("dragover"); }));
  dropZone.addEventListener("drop", (event) => loadFile(event.dataTransfer.files[0]));

  $$(".filter-type").forEach((button) => button.addEventListener("click", () => updateFilterType(button.dataset.filter)));
  $$("input[name='implementation']").forEach((radio) => radio.addEventListener("change", updateImplementation));
  bindPair("#cutoffLow", "#cutoffLowNumber", "#cutoffLowOutput");
  bindPair("#cutoffHigh", "#cutoffHighNumber", "#cutoffHighOutput");
  updateGuitarOutputs();
  updateTrackControlOutputs();
  $("#filterOrder").addEventListener("input", (event) => { $("#orderOutput").textContent = event.target.value; });
  filterForm.addEventListener("submit", submitFilter);
  $("#savePresetButton").addEventListener("click", savePreset);
  $("#presetName").addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); savePreset(); } });
  $$("[data-default-preset]").forEach((button) => button.addEventListener("click", () => applyPreset(DEFAULT_PRESETS[button.dataset.defaultPreset])));

  $("#playOriginal").addEventListener("click", () => playAudio(originalAudio, "Reproduzindo faixa original"));
  $("#playProcessed").addEventListener("click", () => playAudio(processedAudio, "Reproduzindo faixa filtrada"));
  $("#stopAudio").addEventListener("click", stopPlayback);
  $("#playGuitarOriginal").addEventListener("click", () => playGuitarAudio(guitarOriginalAudio, "Reproduzindo guitarra original"));
  $("#playGuitarProcessed").addEventListener("click", () => playGuitarAudio(guitarAudio, "Reproduzindo guitarra processada"));
  $("#stopGuitarAudio").addEventListener("click", stopGuitarPlayback);
  $("#deleteGuitarSelection").addEventListener("click", cutGuitarSelection);
  $("#keepGuitarSelection").addEventListener("click", keepGuitarSelection);
  $("#resetGuitarSelection").addEventListener("click", () => {
    state.guitarSelectionStart = 0;
    state.guitarSelectionEnd = 0;
    updateGuitarSelectionDisplay();
    notify("Seleção da guitarra limpa.");
  });
  [guitarOriginalAudio, guitarAudio].forEach((audio) => {
    audio.addEventListener("play", updateGuitarPlaybackButtons);
    audio.addEventListener("pause", updateGuitarPlaybackButtons);
    audio.addEventListener("ended", () => { updateGuitarPlaybackPosition(); updateGuitarPlaybackButtons(); });
  });
  bindGuitarWaveInteractions();
  $(".bottom-nav [data-target='studioTop']").addEventListener("click", () => $("#studioTop").scrollIntoView({ behavior: "smooth" }));
  $("#focusFilters").addEventListener("click", () => focusLibrary("presets"));
  $("#focusSpectrum").addEventListener("click", () => focusLibrary("history"));

  const aboutDialog = $("#aboutDialog");
  $("#openAbout").addEventListener("click", () => aboutDialog.showModal());
  $(".dialog-close").addEventListener("click", () => aboutDialog.close());

  $$("[data-tab]").forEach((tab) => tab.addEventListener("click", () => {
    $$("[data-tab]").forEach((item) => { item.classList.toggle("active", item === tab); item.setAttribute("aria-selected", item === tab); });
    const history = tab.dataset.tab === "history";
    $("#historyPanel").hidden = !history;
    $("#presetsPanel").hidden = history;
  }));

  $("#historyList").addEventListener("click", async (event) => {
    const play = event.target.closest("[data-play]");
    const remove = event.target.closest("[data-delete-job]");
    if (play) {
      await toggleExperimentPlayback(play.dataset.url);
    }
    if (remove) {
      const audioUrl = remove.closest("article").querySelector("[data-play]").dataset.url;
      if (experimentAudio.getAttribute("src") === appendSession(audioUrl)) stopExperimentPlayback();
      try { await api(`/api/history/${remove.dataset.deleteJob}`, { method: "DELETE", headers: apiHeaders() }); await loadHistory(); notify("Item removido do histórico."); }
      catch (error) { notify(error.message, "error"); }
    }
  });

  $("#presetList").addEventListener("click", async (event) => {
    const load = event.target.closest("[data-load-preset]");
    const remove = event.target.closest("[data-delete-preset]");
    if (load) applyPreset(JSON.parse(load.dataset.loadPreset));
    if (remove) {
      try { await api(`/api/presets/${remove.dataset.deletePreset}`, { method: "DELETE", headers: apiHeaders() }); await loadPresets(); notify("Preset excluído."); }
      catch (error) { notify(error.message, "error"); }
    }
  });

  $("#saveGuitarPreset").addEventListener("click", saveGuitarPreset);
  $$('[data-guitar-library-tab]').forEach((tab) => tab.addEventListener("click", () => {
    $$('[data-guitar-library-tab]').forEach((item) => { item.classList.toggle("active", item === tab); item.setAttribute("aria-selected", item === tab); });
    const history = tab.dataset.guitarLibraryTab === "history";
    $("#guitarHistoryPanel").hidden = !history;
    $("#guitarPresetsPanel").hidden = history;
  }));
  $("#guitarHistoryList").addEventListener("click", async (event) => {
    const play = event.target.closest("[data-play-guitar]");
    const remove = event.target.closest("[data-delete-guitar-job]");
    if (play) {
      await toggleExperimentPlayback(play.dataset.playGuitar);
    }
    if (remove) {
      const audioUrl = remove.closest("article").querySelector("[data-play-guitar]").dataset.playGuitar;
      if (experimentAudio.getAttribute("src") === appendSession(audioUrl)) stopExperimentPlayback();
      try { await api(`/api/guitar/history/${remove.dataset.deleteGuitarJob}`, { method: "DELETE", headers: apiHeaders() }); await loadGuitarHistory(); notify("Experimento de guitarra removido."); }
      catch (error) { notify(error.message, "error"); }
    }
  });
  $("#guitarPresetsList").addEventListener("click", async (event) => {
    const load = event.target.closest("[data-load-guitar-preset]");
    const remove = event.target.closest("[data-delete-guitar-preset]");
    if (load) applyGuitarConfig(JSON.parse(load.dataset.loadGuitarPreset));
    if (remove) {
      try { await api(`/api/guitar/presets/${remove.dataset.deleteGuitarPreset}`, { method: "DELETE", headers: apiHeaders() }); await loadGuitarPresets(); notify("Preset de guitarra excluído."); }
      catch (error) { notify(error.message, "error"); }
    }
  });

  ["play", "pause", "ended", "error", "emptied"].forEach((eventName) => experimentAudio.addEventListener(eventName, syncExperimentPlaybackButtons));

  const resizeObserver = new ResizeObserver(() => {
    drawWaveform(originalCanvas, state.originalBuffer, "#28777a");
    drawWaveform(processedCanvas, state.processedBuffer, "#ffb54a");
    drawSpectrum();
    drawWaveform(guitarOriginalCanvas, state.originalBuffer, "#28777a");
    drawWaveform(guitarProcessedCanvas, state.guitarProcessedBuffer, "#ffb54a");
    updateGuitarSelectionDisplay();
    updateGuitarPlaybackCursor();
    drawSpectrum(guitarSpectrumCanvas, state.guitarSpectrum);
  });
  [originalCanvas, processedCanvas, spectrumCanvas, guitarOriginalCanvas, guitarProcessedCanvas, guitarSpectrumCanvas].forEach((canvas) => resizeObserver.observe(canvas));
}

// Recupera a biblioteca local antes de carregar os Experimentos/Presets das duas abas.
async function init() {
  try {
    await initializeLibrarySession();
  } catch (error) {
    notify(`Não foi possível abrir a biblioteca salva: ${error.message}. Recarregue a página.`, "error");
    return;
  }
  bindEvents();
  updateImplementation();
  updateTrackMix();
  updateGuitarTrackControlOutputs();
  updateGuitarTrackMix();
  updateGuitarTransportButtons();
  updateGuitarPlaybackButtons();
  setZoom(1);
  drawSpectrum();
  await Promise.all([loadHistory(), loadPresets(), loadGuitarHistory(), loadGuitarPresets()]);
}

init();
