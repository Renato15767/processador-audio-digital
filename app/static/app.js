"use strict";

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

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
  selectionStart: 0,
  selectionEnd: 0,
  undoStack: [],
  redoStack: [],
  recorder: null,
  recordStream: null,
  audioContext: null,
  audioGraphs: new Map(),
  muteOriginal: false,
  muteProcessed: false,
  soloOriginal: false,
  soloProcessed: false,
};
localStorage.setItem("signal-forge-session", state.sessionId);

const fileInput = $("#fileInput");
const dropZone = $("#dropZone");
const dropOverlay = $("#dropOverlay");
const originalAudio = $("#originalAudio");
const processedAudio = $("#processedAudio");
const originalCanvas = $("#originalWaveform");
const processedCanvas = $("#processedWaveform");
const spectrumCanvas = $("#spectrumCanvas");
const filterForm = $("#filterForm");
const loadingLayer = $("#loadingLayer");
const toast = $("#toast");

const DEFAULT_PRESETS = {
  "voz-clara": { name: "Voz clara", filter_type: "highpass", implementation: "IIR", cutoff_low: 100, cutoff_high: null, filter_order: 4 },
  "reduzir-chiado": { name: "Reduzir chiado", filter_type: "lowpass", implementation: "IIR", cutoff_low: 8000, cutoff_high: null, filter_order: 4 },
  "som-abafado": { name: "Som abafado", filter_type: "lowpass", implementation: "IIR", cutoff_low: 4000, cutoff_high: null, filter_order: 4 },
  "efeito-telefone": { name: "Efeito telefone", filter_type: "bandpass", implementation: "IIR", cutoff_low: 300, cutoff_high: 3400, filter_order: 4 },
};

function apiHeaders(json = false) {
  const headers = { "X-Session-ID": state.sessionId };
  if (json) headers["Content-Type"] = "application/json";
  return headers;
}

async function api(path, options = {}) {
  const response = await fetch(path, options);
  if (!response.ok) {
    let message = `Erro ${response.status}`;
    try { message = (await response.json()).detail || message; } catch (_) {}
    throw new Error(message);
  }
  return response.status === 204 ? null : response.json();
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

function drawSpectrum() {
  const { context, width, height } = prepareCanvas(spectrumCanvas);
  context.clearRect(0, 0, width, height);
  context.fillStyle = "#0d131c";
  context.fillRect(0, 0, width, height);
  if (!state.spectrum?.frequencies?.length) return;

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

  const maxFrequency = state.spectrum.frequencies.at(-1) || 22050;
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
      const x = xFor(state.spectrum.frequencies[index]);
      const y = padding.top + ((0 - Math.max(-120, Math.min(0, value))) / 120) * chartH;
      if (index === 0) context.moveTo(x, y); else context.lineTo(x, y);
    });
    context.stroke();
  }
  line(state.spectrum.original_db, "#28777a");
  line(state.spectrum.processed_db, "#ffb54a");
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
}

function updatePlaybackCursor(time = 0, duration = state.activeAudio?.duration || state.originalBuffer?.duration || 0, follow = false) {
  const tracks = [
    { wrap: $("#originalWaveWrap"), canvas: originalCanvas, cursor: $("#originalPlayhead"), ready: Boolean(state.originalBuffer) },
    { wrap: $("#processedWaveWrap"), canvas: processedCanvas, cursor: $("#processedPlayhead"), ready: Boolean(state.processedBuffer) },
  ];
  tracks.forEach(({ wrap, canvas, cursor, ready }) => {
    cursor.hidden = !ready || !duration;
    if (!ready || !duration) return;
    const canvasWidth = canvas.getBoundingClientRect().width;
    const x = Math.max(0, Math.min(canvasWidth, (time / duration) * canvasWidth));
    cursor.style.left = `${x}px`;
    if (follow && (x < wrap.scrollLeft + 16 || x > wrap.scrollLeft + wrap.clientWidth - 24)) {
      wrap.scrollLeft = Math.max(0, x - wrap.clientWidth * .25);
    }
  });
}

function updatePlaybackPosition(follow = false) {
  const audio = state.activeAudio;
  const time = audio?.currentTime || 0;
  $("#transportTime").textContent = formatDuration(time);
  updatePlaybackCursor(time, audio?.duration || state.originalBuffer?.duration || 0, follow);
  updateMainPlayButton();
}

function stopPlayback() {
  [originalAudio, processedAudio].forEach((audio) => { audio.pause(); audio.currentTime = 0; });
  state.activeAudio = null;
  clearInterval(state.timer);
  $("#transportTime").textContent = "00:00.000";
  updatePlaybackCursor(0, state.originalBuffer?.duration || 0);
  updateMainPlayButton();
}

function playAudio(audio, label) {
  [originalAudio, processedAudio].filter((item) => item !== audio).forEach((item) => item.pause());
  state.activeAudio = audio;
  $("#transportLabel").textContent = label;
  const original = audio === originalAudio;
  const graph = getAudioGraph(audio, original ? "#originalGain" : "#processedGain", original ? "#originalPan" : "#processedPan");
  graph.gain.gain.value = Number($(original ? "#originalGain" : "#processedGain").value);
  graph.pan.pan.value = Number($(original ? "#originalPan" : "#processedPan").value);
  state.audioContext.resume();
  audio.play().catch(() => notify("O navegador bloqueou a reprodução automática.", "error"));
  clearInterval(state.timer);
  state.timer = setInterval(() => {
    updatePlaybackPosition(true);
    if (audio.ended) { clearInterval(state.timer); updateMainPlayButton(); }
  }, 45);
  updateMainPlayButton();
}

async function loadFile(file) {
  if (!file) return;
  if (!/\.(wav|mp3|m4a|mp4)$/i.test(file.name)) {
    notify("Selecione um arquivo WAV PCM, MP3, M4A ou MP4 de áudio.", "error");
    return;
  }
  if (file.size > 30 * 1024 * 1024) {
    notify("O arquivo excede o limite de 30 MB.", "error");
    return;
  }
  try {
    stopPlayback();
    state.file = file;
    state.originalBuffer = await decodeBlob(file);
    const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
    const isMp4Container = String.fromCharCode(...header.slice(4, 8)) === "ftyp" || /\.(m4a|mp4)$/i.test(file.name);
    state.uploadFile = isMp4Container ? fileFromBuffer(state.originalBuffer, file.name, true) : file;
    if (state.uploadFile.size > 30 * 1024 * 1024) {
      throw new Error("O áudio convertido excede o limite de 30 MB.");
    }
    state.processedBuffer = null;
    state.spectrum = null;
    state.currentJob = null;
    state.selectionStart = 0;
    state.selectionEnd = 0;
    originalAudio.src = URL.createObjectURL(file);
    processedAudio.removeAttribute("src");
    processedAudio.load();
    dropOverlay.classList.add("hidden");
    $("#applyFilter").disabled = false;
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
    updatePlaybackCursor(0, state.originalBuffer.duration);
    drawSpectrum();
    updateTransportButtons();
    updateSelectionDisplay();
  } catch (error) {
    state.uploadFile = null;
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

async function submitFilter(event) {
  event.preventDefault();
  if (!state.file) return;
  const config = currentFilterConfig();
  const body = new FormData();
  body.append("file", state.uploadFile || state.file);
  Object.entries(config).forEach(([key, value]) => { if (value !== null) body.append(key, String(value)); });
  loadingLayer.hidden = false;
  try {
    const result = await api("/api/process", { method: "POST", headers: apiHeaders(), body });
    state.currentJob = result.job;
    state.spectrum = result.spectrum;
    const processedUrl = appendSession(result.job.processed_url);
    const processedBlob = await fetch(processedUrl).then((response) => response.blob());
    state.processedBuffer = await decodeBlob(processedBlob);
    processedAudio.src = processedUrl;
    drawWaveform(processedCanvas, state.processedBuffer, "#ffb54a");
    updatePlaybackCursor(0, state.originalBuffer?.duration || state.processedBuffer.duration);
    drawSpectrum();
    $("#spectrumEmpty").classList.add("hidden");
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
        <div class="data-cell"><small>Tempo</small><strong>${job.processing_ms} ms</strong></div>
        <div class="item-actions"><button type="button" data-play="${job.id}" data-url="${job.processed_url}" title="Reproduzir">▶</button><a href="${appendSession(job.processed_url, true)}" download title="Baixar">↓</a><button class="delete" type="button" data-delete-job="${job.id}" title="Excluir">×</button></div>
      </article>`;
    }).join("");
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
    notify("Preset salvo para esta sessão.");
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
  const overlay = $("#selectionOverlay");
  const canvas = $("#originalWaveform");
  const duration = state.originalBuffer?.duration || 0;
  if (!duration || state.selectionEnd <= state.selectionStart) {
    overlay.style.width = "0";
    return;
  }
  const width = canvas.getBoundingClientRect().width;
  overlay.style.left = `${(state.selectionStart / duration) * width}px`;
  overlay.style.width = `${((state.selectionEnd - state.selectionStart) / duration) * width}px`;
}

function setZoom(value) {
  state.zoom = Math.max(1, Math.min(8, value));
  document.documentElement.style.setProperty("--zoom", state.zoom);
  $("#zoomLabel").textContent = `${Math.round(state.zoom * 100)}%`;
  requestAnimationFrame(() => {
    drawWaveform(originalCanvas, state.originalBuffer, "#28777a");
    drawWaveform(processedCanvas, state.processedBuffer, "#ffb54a");
    updateSelectionDisplay();
    updatePlaybackPosition();
  });
}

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

async function cutSelection() {
  const buffer = state.originalBuffer;
  if (!buffer || state.selectionEnd <= state.selectionStart) {
    notify("Selecione um trecho na forma de onda original antes de cortar.", "error");
    return;
  }
  const start = Math.floor(state.selectionStart * buffer.sampleRate);
  const end = Math.ceil(state.selectionEnd * buffer.sampleRate);
  if (end - start >= buffer.length - 1) {
    notify("A seleção não pode remover todo o áudio.", "error");
    return;
  }
  state.undoStack.push(state.file);
  state.redoStack = [];
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  const context = new AudioContextClass({ sampleRate: buffer.sampleRate });
  try {
    const edited = context.createBuffer(buffer.numberOfChannels, buffer.length - (end - start), buffer.sampleRate);
    for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
      const source = buffer.getChannelData(channel);
      const target = edited.getChannelData(channel);
      target.set(source.subarray(0, start), 0);
      target.set(source.subarray(end), start);
    }
    await loadFile(fileFromBuffer(edited, state.file?.name || "audio-editado.wav"));
    notify("Trecho removido. Use Desfazer para restaurar.");
  } finally { await context.close(); }
}

async function undoEdit() {
  const file = state.undoStack.pop();
  if (!file) return notify("Não há edição para desfazer.", "error");
  if (state.file) state.redoStack.push(state.file);
  await loadFile(file);
  notify("Edição desfeita.");
}

async function redoEdit() {
  const file = state.redoStack.pop();
  if (!file) return notify("Não há edição para refazer.", "error");
  if (state.file) state.undoStack.push(state.file);
  await loadFile(file);
  notify("Edição refeita.");
}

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
      stream.getTracks().forEach((track) => track.stop());
      try {
        const decoded = await decodeBlob(new Blob(chunks, { type: recorder.mimeType }));
        if (state.file) state.undoStack.push(state.file);
        state.redoStack = [];
        await loadFile(fileFromBuffer(decoded, `gravacao-${new Date().toISOString().slice(0,19).replace(/[:T]/g,"-")}.wav`));
        notify("Gravação adicionada ao projeto.");
      } catch (_) { notify("Não foi possível converter a gravação.", "error"); }
    });
    recorder.start();
    $("#recordAudio").classList.add("active");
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
  [$("#openFileTop"), $("#openFileButton"), dropOverlay].forEach((button) => button.addEventListener("click", () => fileInput.click()));
  fileInput.addEventListener("change", () => loadFile(fileInput.files[0]));
  $("#newProject").addEventListener("click", () => { localStorage.removeItem("signal-forge-session"); location.reload(); });
  $("#saveProject").addEventListener("click", saveProjectSnapshot);
  $("#undoEdit").addEventListener("click", undoEdit);
  $("#redoEdit").addEventListener("click", redoEdit);
  $("#cutSelection").addEventListener("click", cutSelection);
  $("#recordAudio").addEventListener("click", toggleRecording);
  $("#zoomIn").addEventListener("click", () => setZoom(state.zoom * 1.5));
  $("#zoomOut").addEventListener("click", () => setZoom(state.zoom / 1.5));
  $("#zoomFit").addEventListener("click", () => setZoom(1));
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
  $("#skipStart").addEventListener("click", () => { [originalAudio, processedAudio].forEach((audio) => { audio.currentTime = 0; }); updatePlaybackPosition(); });
  $("#skipEnd").addEventListener("click", () => { const audio = state.activeAudio || (processedAudio.src ? processedAudio : originalAudio); if (audio?.duration) { audio.currentTime = audio.duration; updatePlaybackPosition(); } });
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
    });
  });

  let selecting = false;
  let selectionAnchor = 0;
  const selectionTime = (event) => {
    if (!state.originalBuffer) return 0;
    const rect = originalCanvas.getBoundingClientRect();
    return Math.max(0, Math.min(state.originalBuffer.duration, ((event.clientX - rect.left) / rect.width) * state.originalBuffer.duration));
  };
  originalCanvas.addEventListener("pointerdown", (event) => {
    if (!state.originalBuffer) return;
    selecting = true;
    originalCanvas.setPointerCapture(event.pointerId);
    selectionAnchor = selectionTime(event);
    state.selectionStart = selectionAnchor;
    state.selectionEnd = selectionAnchor;
    $("#originalWaveWrap").classList.add("selecting");
    updateSelectionDisplay();
  });
  originalCanvas.addEventListener("pointermove", (event) => {
    if (!selecting) return;
    const time = selectionTime(event);
    state.selectionStart = Math.min(selectionAnchor, time);
    state.selectionEnd = Math.max(selectionAnchor, time);
    updateSelectionDisplay();
  });
  originalCanvas.addEventListener("pointerup", () => { selecting = false; $("#originalWaveWrap").classList.remove("selecting"); });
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
  $("#filterOrder").addEventListener("input", (event) => { $("#orderOutput").textContent = event.target.value; });
  filterForm.addEventListener("submit", submitFilter);
  $("#savePresetButton").addEventListener("click", savePreset);
  $("#presetName").addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); savePreset(); } });
  $$("[data-default-preset]").forEach((button) => button.addEventListener("click", () => applyPreset(DEFAULT_PRESETS[button.dataset.defaultPreset])));

  $("#playOriginal").addEventListener("click", () => playAudio(originalAudio, "Reproduzindo faixa original"));
  $("#playProcessed").addEventListener("click", () => playAudio(processedAudio, "Reproduzindo faixa filtrada"));
  $("#stopAudio").addEventListener("click", stopPlayback);
  $(".bottom-nav [data-target='studioTop']").addEventListener("click", () => $("#studioTop").scrollIntoView({ behavior: "smooth" }));
  $("#focusFilters").addEventListener("click", () => {
    $(".tab[data-tab='presets']").click();
    $("#librarySection").scrollIntoView({ behavior: "smooth" });
  });
  $("#focusSpectrum").addEventListener("click", () => {
    $(".tab[data-tab='history']").click();
    $("#librarySection").scrollIntoView({ behavior: "smooth" });
  });

  const aboutDialog = $("#aboutDialog");
  $("#openAbout").addEventListener("click", () => aboutDialog.showModal());
  $(".dialog-close").addEventListener("click", () => aboutDialog.close());

  $$(".tab").forEach((tab) => tab.addEventListener("click", () => {
    $$(".tab").forEach((item) => { item.classList.toggle("active", item === tab); item.setAttribute("aria-selected", item === tab); });
    const history = tab.dataset.tab === "history";
    $("#historyPanel").hidden = !history;
    $("#presetsPanel").hidden = history;
  }));

  $("#historyList").addEventListener("click", async (event) => {
    const play = event.target.closest("[data-play]");
    const remove = event.target.closest("[data-delete-job]");
    if (play) {
      processedAudio.src = appendSession(play.dataset.url);
      updateTransportButtons();
      playAudio(processedAudio, "Reproduzindo item do histórico");
    }
    if (remove) {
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

  const resizeObserver = new ResizeObserver(() => {
    drawWaveform(originalCanvas, state.originalBuffer, "#28777a");
    drawWaveform(processedCanvas, state.processedBuffer, "#ffb54a");
    drawSpectrum();
  });
  [originalCanvas, processedCanvas, spectrumCanvas].forEach((canvas) => resizeObserver.observe(canvas));
}

async function init() {
  bindEvents();
  updateImplementation();
  updateTrackMix();
  setZoom(1);
  drawSpectrum();
  await Promise.all([loadHistory(), loadPresets()]);
}

init();
