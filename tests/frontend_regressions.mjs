import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";
import { webcrypto } from "node:crypto";

// [ARQ-09-JS] Executa funções da interface em um contexto simulado, sem iniciar a página inteira.
const source = (await readFile(new URL("../app/static/app.js", import.meta.url), "utf8")).replace(/init\(\);\s*$/, "");

function audioBuffer(channels, length, sampleRate) {
  const data = Array.from({ length: channels }, () => new Float32Array(length));
  return { length, sampleRate, duration: length / sampleRate, numberOfChannels: channels, getChannelData: (index) => data[index] };
}

function setup() {
  class Element {
    constructor() {
      this.attributes = new Map();
      this.listeners = new Map();
      this.dataset = {};
      this.classList = { toggle() {}, add() {}, remove() {} };
      this.paused = true;
      this.ended = false;
      this.currentTime = 0;
      this.loads = 0;
    }
    set src(value) { this.attributes.set("src", value); this.currentTime = 0; this.ended = false; this.loads += 1; }
    get src() { return this.attributes.get("src") || ""; }
    getAttribute(name) { return this.attributes.get(name) ?? null; }
    setAttribute(name, value) { this.attributes.set(name, value); }
    addEventListener(name, handler) {
      if (!this.listeners.has(name)) this.listeners.set(name, []);
      this.listeners.get(name).push(handler);
    }
    dispatch(name) { for (const handler of this.listeners.get(name) || []) handler(); }
    click() { this.clicks = (this.clicks || 0) + 1; this.dispatch("click"); }
    pause() { this.paused = true; this.dispatch("pause"); }
    async play() {
      if (this.failPlayback) throw new Error("Missing audio");
      this.paused = false;
      this.ended = false;
      this.dispatch("play");
    }
  }
  const nodes = new Map();
  const buttons = [new Element(), new Element()];
  buttons[0].dataset.url = "/api/history/filter-1/audio/processed";
  buttons[1].dataset.playGuitar = "/api/guitar/guitar-1/audio";
  const document = {
    addEventListener() {},
    querySelector(selector) {
      if (!nodes.has(selector)) nodes.set(selector, new Element());
      return nodes.get(selector);
    },
    querySelectorAll: (selector) => selector === "[data-play], [data-play-guitar]" ? buttons : [],
  };
  class AudioContext {
    createBuffer(...args) { return audioBuffer(...args); }
    async close() {}
  }
  const storage = new Map([["signal-forge-session", "test-session-frontend"]]);
  const browserLocation = { reloads: 0, reload() { this.reloads += 1; } };
  const context = vm.createContext({
    document, localStorage: {
      getItem: (name) => storage.get(name) ?? null,
      setItem: (name, value) => storage.set(name, String(value)),
      removeItem: (name) => storage.delete(name),
    },
    location: browserLocation,
    ResizeObserver: class { observe() {} },
    crypto: webcrypto, Audio: Element, URL, URLSearchParams,
    setTimeout: () => 0, clearTimeout() {},
    window: { AudioContext },
  });
  vm.runInContext(source, context);
  vm.runInContext('["play", "pause", "ended", "error"].forEach(name => experimentAudio.addEventListener(name, syncExperimentPlaybackButtons));', context);
  const run = (code) => vm.runInContext(code, context);
  return { run, nodes, buttons, storage, browserLocation, preview: run("experimentAudio") };
}

test("server library replaces a stale or missing browser session before history requests", async () => {
  const { run, storage } = setup();
  run("globalThis.fetch = async () => ({ok: true, status: 200, json: async () => ({session_id: 'local-recovered-library'})});");
  for (const previous of ["obsolete-session", null]) {
    if (previous) storage.set("signal-forge-session", previous);
    else storage.delete("signal-forge-session");
    await run("initializeLibrarySession()");
    assert.equal(run("state.sessionId"), "local-recovered-library");
    assert.equal(storage.get("signal-forge-session"), "local-recovered-library");
    assert.equal(run("apiHeaders()['X-Session-ID']"), "local-recovered-library");
    assert.match(run("appendSession('/api/history/saved/audio/processed')"), /session_id=local-recovered-library/);
  }
});

test("experiments pause and resume from the same position in both tabs", async () => {
  for (const key of ["url", "playGuitar"]) {
    const { run, buttons, preview } = setup();
    const button = buttons.find((item) => item.dataset[key]);
    const url = button.dataset[key];
    await run(`toggleExperimentPlayback(${JSON.stringify(url)})`);
    assert.equal(preview.paused, false);
    assert.equal(button.textContent, "Ⅱ");
    preview.currentTime = 2.5;
    await run(`toggleExperimentPlayback(${JSON.stringify(url)})`);
    assert.equal(preview.paused, true);
    assert.equal(button.textContent, "▶");
    assert.equal(preview.currentTime, 2.5);
    await run(`toggleExperimentPlayback(${JSON.stringify(url)})`);
    assert.equal(preview.paused, false);
    assert.equal(preview.currentTime, 2.5);
    assert.equal(preview.loads, 1);
  }
});

test("opening files and switching experiments preserve session and studio sources", async () => {
  const { run, buttons, preview, nodes, storage, browserLocation } = setup();
  run("bindEvents()");
  run('for (const audio of [originalAudio, processedAudio, guitarOriginalAudio, guitarAudio]) { audio.src = "blob:studio"; audio.paused = false; }');
  const session = storage.get("signal-forge-session");
  nodes.get("#historyList").innerHTML = "saved filter experiment";
  nodes.get("#guitarHistoryList").innerHTML = "saved guitar experiment";
  nodes.get("#newProject").click();
  assert.equal(nodes.get("#fileInput").clicks, 1);
  assert.equal(storage.get("signal-forge-session"), session);
  assert.equal(browserLocation.reloads, 0);
  assert.equal(nodes.get("#historyList").innerHTML, "saved filter experiment");
  assert.equal(nodes.get("#guitarHistoryList").innerHTML, "saved guitar experiment");
  assert.equal(run('[originalAudio, processedAudio, guitarOriginalAudio, guitarAudio].every(audio => audio.src === "blob:studio")'), true);
  await run('toggleExperimentPlayback("/api/history/filter-1/audio/processed")');
  preview.currentTime = 3;
  await run('toggleExperimentPlayback("/api/guitar/guitar-1/audio")');
  assert.equal(preview.currentTime, 0);
  assert.equal(buttons[0].textContent, "▶");
  assert.equal(buttons[1].textContent, "Ⅱ");
  assert.equal(run('[originalAudio, processedAudio, guitarOriginalAudio, guitarAudio].every(audio => audio.paused && audio.src === "blob:studio")'), true);
});

test("end of playback resets the button and allows replay", async () => {
  const { run, buttons, preview } = setup();
  await run('toggleExperimentPlayback("/api/guitar/guitar-1/audio")');
  preview.currentTime = 6;
  preview.ended = true;
  preview.paused = true;
  preview.dispatch("ended");
  assert.equal(buttons[1].textContent, "▶");
  await run('toggleExperimentPlayback("/api/guitar/guitar-1/audio")');
  assert.equal(preview.currentTime, 0);
  assert.equal(preview.paused, false);
});

test("unavailable experiment audio leaves the button idle and shows an error", async () => {
  const { run, preview, buttons, nodes } = setup();
  preview.failPlayback = true;
  await run('toggleExperimentPlayback("/api/guitar/guitar-1/audio")');
  assert.equal(buttons[1].getAttribute("aria-pressed"), "false");
  assert.match(nodes.get("#toast").textContent, /Não foi possível reproduzir/);
});

function signalBuffer() {
  const buffer = audioBuffer(1, 16000 * 6, 16000);
  const samples = buffer.getChannelData(0);
  for (let i = 0; i < samples.length; i += 1) {
    const t = i / buffer.sampleRate;
    const frequency = t < 2 ? 440 : t < 4 ? 1500 : 3000;
    samples[i] = 0.5 * Math.sin(2 * Math.PI * frequency * t);
  }
  return buffer;
}

test("spectra change after keeping and deleting a region outside the midpoint", async () => {
  const { run } = setup();
  const spectrum = run("buildSpectrum");
  const edit = run("editAudioBuffer");
  const original = signalBuffer();
  const before = spectrum(original, original);
  const kept = await edit(original, 0, 2, true);
  const deleted = await edit(original, 0, 2, false);
  const afterKeep = spectrum(kept, kept);
  const afterDelete = spectrum(deleted, deleted);
  const bin = Math.round(440 * 1024 / original.sampleRate);
  assert.ok(before.original_db[bin] - afterDelete.original_db[bin] > 30);
  assert.ok(afterKeep.original_db[bin] > before.original_db[bin]);
  assert.equal(kept.duration, 2);
  assert.equal(deleted.duration, 4);
  assert.equal(afterKeep.processed_db.length, afterKeep.frequencies.length);
  assert.equal(afterDelete.processed_db.length, afterDelete.frequencies.length);
});

test("guitar spectrum remains available for an edited original without effects", async () => {
  const { run } = setup();
  const original = signalBuffer();
  const kept = await run("editAudioBuffer")(original, 0, 1, true);
  const result = run("buildSpectrum")(kept, null);
  assert.ok(result.frequencies.length > 0);
  assert.ok(result.original_db.every(Number.isFinite));
  assert.equal(result.processed_db.length, 0);
});

// [ARQ-09-EDICAO] Compara curvas e duração em vários passos das duas abas, com e sem efeitos.
test("cut, keep, undo and redo rebuild both FFTs from the audio of each step", async () => {
  for (const mode of ["filters", "guitar"]) {
    for (const withEffects of [false, true]) {
      const { run } = setup();
      // Simula apenas a apresentação e a importação; usa a edição e o histórico reais.
      run(`
        drawSpectrum = () => {};
        stopPlayback = stopGuitarPlayback = () => {};
        updateSelectionDisplay = updateGuitarSelectionDisplay = () => {};
        fileFromBuffer = (buffer) => ({name: 'edited.wav', buffer});
        loadFile = async (file, edited, decodedBuffer) => {
          state.file = file;
          state.originalBuffer = decodedBuffer || file.buffer;
          state.processedBuffer = state.guitarProcessedBuffer = null;
          state.spectrum = state.guitarSpectrum = null;
        };
        attachProcessedBuffer = buffer => { state.processedBuffer = buffer; };
        attachGuitarProcessedBuffer = buffer => { state.guitarProcessedBuffer = buffer; };
      `);
      const state = run("state");
      const original = signalBuffer();
      state.file = { name: "test.wav", buffer: original };
      state.originalBuffer = original;
      if (withEffects) {
        state.processedBuffer = signalBuffer();
        state.guitarProcessedBuffer = signalBuffer();
        state.processedBuffer.getChannelData(0).forEach((value, i, data) => { data[i] = value * .5; });
      }
      const expectCurrent = (duration) => {
        assert.equal(state.originalBuffer.duration, duration);
        for (const [spectrumKey, bufferKey] of [["spectrum", "processedBuffer"], ["guitarSpectrum", "guitarProcessedBuffer"]]) {
          const expected = run("buildSpectrum")(state.originalBuffer, state[bufferKey]);
          assert.deepEqual(state[spectrumKey], expected);
          assert.ok(state[spectrumKey].frequencies.length);
          assert.equal(Boolean(state[bufferKey]), withEffects);
          if (withEffects) assert.equal(state[bufferKey].duration, duration);
        }
        assert.equal(run("$('#spectrumEmpty').hidden && $('#guitarSpectrumEmpty').hidden"), true);
      };
      run("refreshSpectra()");
      const before = JSON.stringify([state.spectrum, state.guitarSpectrum]);
      state.selectionStart = state.guitarSelectionStart = 0;
      state.selectionEnd = state.guitarSelectionEnd = 2;
      await run(mode === "filters" ? "cutSelection()" : "cutGuitarSelection()");
      expectCurrent(4);
      const cut = JSON.stringify([state.spectrum, state.guitarSpectrum]);
      assert.notEqual(cut, before);
      // Uma curva antiga em um snapshot nunca deve prevalecer sobre os buffers restaurados.
      state.undoStack[0].spectrum = { frequencies: [999], original_db: [0], processed_db: [0] };
      state.selectionStart = state.guitarSelectionStart = 0;
      state.selectionEnd = state.guitarSelectionEnd = 2;
      await run(mode === "filters" ? "keepSelection()" : "keepGuitarSelection()");
      expectCurrent(2);
      const kept = JSON.stringify([state.spectrum, state.guitarSpectrum]);
      assert.notEqual(kept, cut);
      await run("undoEdit()"); expectCurrent(4);
      assert.equal(JSON.stringify([state.spectrum, state.guitarSpectrum]), cut);
      await run("undoEdit()"); expectCurrent(6);
      assert.equal(JSON.stringify([state.spectrum, state.guitarSpectrum]), before);
      await run("redoEdit()"); expectCurrent(4);
      assert.equal(JSON.stringify([state.spectrum, state.guitarSpectrum]), cut);
      await run("redoEdit()"); expectCurrent(2);
      assert.equal(JSON.stringify([state.spectrum, state.guitarSpectrum]), kept);
    }
  }
});
