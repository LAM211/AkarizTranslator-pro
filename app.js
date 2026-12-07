// app.js — Main controller for AkarizTranslator-pro V1.0.0.10

import { getModelsForProvider, normalizeSlotConfig } from "./models.js?v=1.0.0.10";
import {
  applyTimingOffsetAndSanitize,
  transcribeChunkWithGroqDualPass,
  translateSegmentsWithGeminiTiered
} from "./translator.js?v=1.0.0.10";

const STORAGE_KEY = "akariz_translator_pro_state_v1_0_0_10";
const DEFAULT_SILENCE_RMS = 0.007;

const state = {
  groqKey1: "",
  groqKey2: "",
  sttModel1: "whisper-large-v3",
  sttModel2: "whisper-large-v3",
  geminiKey1: "",
  geminiKey2: "",
  geminiKey3: "",
  translateLiteModel: "gemini-2.5-flash-lite",
  translateQualityModel: "gemini-2.5-flash",
  batchSize: 12,
  glossary: "",
  chunkSec: 0,
  timingOffset: 0,
  subtitleFontSize: 18,
  gapThresholdSec: 6.0,
  silenceRmsThreshold: DEFAULT_SILENCE_RMS,
  videoUrl: "",
  workerUrl: "",
  cookiesText: "",
  cues: []
};

let abortController = null;
let isRunning = false;
let audioCtx = null;

const el = {
  menuOpenBtn: document.getElementById("menuOpenBtn"),
  menuCloseBtn: document.getElementById("menuCloseBtn"),
  drawerBackdrop: document.getElementById("drawerBackdrop"),
  sideDrawer: document.getElementById("sideDrawer"),
  navItems: document.querySelectorAll(".nav-item"),
  pages: document.querySelectorAll(".page"),

  mediaPlayer: document.getElementById("mediaPlayer"),
  subtitleOverlay: document.getElementById("subtitleOverlay"),
  runPipelineBtn: document.getElementById("runPipelineBtn"),
  stopPipelineBtn: document.getElementById("stopPipelineBtn"),
  clearCuesBtn: document.getElementById("clearCuesBtn"),
  localVideoInput: document.getElementById("localVideoInput"),
  localSrtInput: document.getElementById("localSrtInput"),
  exportSrtBtn: document.getElementById("exportSrtBtn"),
  progressText: document.getElementById("progressText"),
  cueList: document.getElementById("cueList"),
  consoleLog: document.getElementById("consoleLog"),
  copyLogBtn: document.getElementById("copyLogBtn"),
  clearLogBtn: document.getElementById("clearLogBtn"),

  timingOffsetInput: document.getElementById("timingOffsetInput"),
  subtitleFontSizeInput: document.getElementById("subtitleFontSizeInput"),
  silenceRmsInput: document.getElementById("silenceRmsInput"),
  savePlayerSettingBtn: document.getElementById("savePlayerSettingBtn"),

  groqKey1Input: document.getElementById("groqKey1Input"),
  groqKey2Input: document.getElementById("groqKey2Input"),
  sttModel1Select: document.getElementById("sttModel1Select"),
  sttModel2Select: document.getElementById("sttModel2Select"),
  geminiKey1Input: document.getElementById("geminiKey1Input"),
  geminiKey2Input: document.getElementById("geminiKey2Input"),
  geminiKey3Input: document.getElementById("geminiKey3Input"),
  translateLiteModelSelect: document.getElementById("translateLiteModelSelect"),
  translateQualityModelSelect: document.getElementById("translateQualityModelSelect"),
  chunkSecInput: document.getElementById("chunkSecInput"),
  gapThresholdInput: document.getElementById("gapThresholdInput"),
  batchSizeInput: document.getElementById("batchSizeInput"),
  glossaryInput: document.getElementById("glossaryInput"),
  fourSlotsContainer: document.getElementById("fourSlotsContainer"),
  savePipelineBtn: document.getElementById("savePipelineBtn"),
  testApisBtn: document.getElementById("testApisBtn"),

  videoUrlInput: document.getElementById("videoUrlInput"),
  workerUrlInput: document.getElementById("workerUrlInput"),
  cookiesInput: document.getElementById("cookiesInput"),
  loadUrlFromExtractorBtn: document.getElementById("loadUrlFromExtractorBtn"),
  saveExtractorBtn: document.getElementById("saveExtractorBtn")
};

function log(msg) {
  const stamp = new Date().toLocaleTimeString("en-GB", { hour12: false });
  el.consoleLog.textContent += `[${stamp}] ${msg}\n`;
  el.consoleLog.scrollTop = el.consoleLog.scrollHeight;
}

function setProgress(msg) {
  el.progressText.textContent = msg;
}

function openDrawer() {
  el.sideDrawer.classList.add("open");
  el.drawerBackdrop.classList.add("open");
}

function closeDrawer() {
  el.sideDrawer.classList.remove("open");
  el.drawerBackdrop.classList.remove("open");
}

function switchPage(pageKey) {
  el.navItems.forEach((btn) => btn.classList.toggle("active", btn.dataset.page === pageKey));
  el.pages.forEach((sec) => sec.classList.toggle("active", sec.id === `page-${pageKey}`));
  closeDrawer();
}

function populateSelect(selectEl, options, selectedValue) {
  selectEl.innerHTML = "";
  for (const opt of options) {
    const o = document.createElement("option");
    o.value = opt.id;
    o.textContent = opt.label;
    if (opt.id === selectedValue) o.selected = true;
    selectEl.appendChild(o);
  }
  if (!selectEl.value && options[0]) selectEl.value = options[0].id;
}

function renderFourSlotsUi() {
  const slots = [
    normalizeSlotConfig({ id: "slot-1", model: state.sttModel1, apiKey: state.groqKey1 }, 0),
    normalizeSlotConfig({ id: "slot-2", model: state.sttModel2, apiKey: state.groqKey2 }, 1),
    normalizeSlotConfig(
      { id: "slot-3", model: state.translateLiteModel, apiKey: state.geminiKey1, secondaryKey: state.geminiKey2 },
      2
    ),
    normalizeSlotConfig({ id: "slot-4", model: state.translateQualityModel, apiKey: state.geminiKey3 }, 3)
  ];

  el.fourSlotsContainer.innerHTML = "";
  for (const s of slots) {
    const div = document.createElement("div");
    div.className = "slot-box";
    const keyInfo =
      s.id === "slot-3"
        ? `Key #1: ${s.apiKey ? "Set" : "Empty"} · Key #2: ${s.secondaryKey ? "Set" : "Empty"}`
        : `Key: ${s.apiKey ? "Set" : "Empty"}`;

    div.innerHTML = `
      <div class="slot-title">${s.title}</div>
      <div class="slot-sub">${s.provider.toUpperCase()} · ${s.model}</div>
      <div class="slot-sub">${keyInfo}</div>
    `;
    el.fourSlotsContainer.appendChild(div);
  }
}

function applyOverlayFontSize() {
  const px = Math.max(12, Math.min(42, Number(state.subtitleFontSize) || 18));
  el.subtitleOverlay.style.fontSize = `${px}px`;
}

function syncUiFromState() {
  populateSelect(el.sttModel1Select, getModelsForProvider("groq", "stt"), state.sttModel1);
  populateSelect(el.sttModel2Select, getModelsForProvider("groq", "stt"), state.sttModel2);
  populateSelect(el.translateLiteModelSelect, getModelsForProvider("gemini", "translate"), state.translateLiteModel);
  populateSelect(el.translateQualityModelSelect, getModelsForProvider("gemini", "translate"), state.translateQualityModel);

  el.groqKey1Input.value = state.groqKey1;
  el.groqKey2Input.value = state.groqKey2;
  el.geminiKey1Input.value = state.geminiKey1;
  el.geminiKey2Input.value = state.geminiKey2;
  el.geminiKey3Input.value = state.geminiKey3;

  el.chunkSecInput.value = state.chunkSec;
  el.gapThresholdInput.value = state.gapThresholdSec;
  el.batchSizeInput.value = state.batchSize;
  el.glossaryInput.value = state.glossary;

  el.timingOffsetInput.value = state.timingOffset;
  el.subtitleFontSizeInput.value = state.subtitleFontSize;
  el.silenceRmsInput.value = state.silenceRmsThreshold;

  el.videoUrlInput.value = state.videoUrl;
  el.workerUrlInput.value = state.workerUrl;
  el.cookiesInput.value = state.cookiesText;

  applyOverlayFontSize();
  renderFourSlotsUi();
  renderCuesList();
}

function readUiToState() {
  state.groqKey1 = el.groqKey1Input.value.trim();
  state.groqKey2 = el.groqKey2Input.value.trim();
  state.sttModel1 = el.sttModel1Select.value || "whisper-large-v3";
  state.sttModel2 = el.sttModel2Select.value || "whisper-large-v3";

  state.geminiKey1 = el.geminiKey1Input.value.trim();
  state.geminiKey2 = el.geminiKey2Input.value.trim();
  state.geminiKey3 = el.geminiKey3Input.value.trim();
  state.translateLiteModel = el.translateLiteModelSelect.value || "gemini-2.5-flash-lite";
  state.translateQualityModel = el.translateQualityModelSelect.value || "gemini-2.5-flash";

  state.chunkSec = Math.max(0, Number(el.chunkSecInput.value) || 0);
  state.gapThresholdSec = Math.max(2, Number(el.gapThresholdInput.value) || 6);
  state.batchSize = Math.max(4, Math.min(40, Number(el.batchSizeInput.value) || 12));
  state.glossary = el.glossaryInput.value;

  state.timingOffset = Number(el.timingOffsetInput.value) || 0;
  state.subtitleFontSize = Math.max(12, Math.min(42, Number(el.subtitleFontSizeInput.value) || 18));
  state.silenceRmsThreshold = Math.max(0.0005, Number(el.silenceRmsInput.value) || DEFAULT_SILENCE_RMS);

  state.videoUrl = el.videoUrlInput.value.trim();
  state.workerUrl = el.workerUrlInput.value.trim();
  state.cookiesText = el.cookiesInput.value.trim();
}

function saveStateToStorage(message = "Settings saved.") {
  readUiToState();
  applyOverlayFontSize();
  renderFourSlotsUi();
  const payload = {
    groqKey1: state.groqKey1,
    groqKey2: state.groqKey2,
    sttModel1: state.sttModel1,
    sttModel2: state.sttModel2,
    geminiKey1: state.geminiKey1,
    geminiKey2: state.geminiKey2,
    geminiKey3: state.geminiKey3,
    translateLiteModel: state.translateLiteModel,
    translateQualityModel: state.translateQualityModel,
    batchSize: state.batchSize,
    glossary: state.glossary,
    chunkSec: state.chunkSec,
    timingOffset: state.timingOffset,
    subtitleFontSize: state.subtitleFontSize,
    gapThresholdSec: state.gapThresholdSec,
    silenceRmsThreshold: state.silenceRmsThreshold,
    videoUrl: state.videoUrl,
    workerUrl: state.workerUrl,
    cookiesText: state.cookiesText
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  log(message);
}

function loadStateFromStorage() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    Object.assign(state, JSON.parse(raw));
  } catch (e) {
    log(`Storage load warning: ${e.message}`);
  }
}

function renderCuesList() {
  el.cueList.innerHTML = "";
  if (!state.cues.length) {
    el.cueList.innerHTML = `<div class="slot-sub">No subtitles yet.</div>`;
    return;
  }
  for (const c of state.cues) {
    const row = document.createElement("div");
    row.className = "cue-item";
    row.innerHTML = `<div class="cue-time">[${c.start.toFixed(2)}s -> ${c.end.toFixed(2)}s]</div><div>${c.text}</div>`;
    el.cueList.appendChild(row);
  }
}

function updateSubtitleOverlay() {
  const t = el.mediaPlayer.currentTime || 0;
  const active = state.cues.find((c) => t >= c.start && t <= c.end);
  if (active && active.text) {
    el.subtitleOverlay.textContent = active.text;
    el.subtitleOverlay.classList.add("show");
  } else {
    el.subtitleOverlay.textContent = "";
    el.subtitleOverlay.classList.remove("show");
  }
}

function formatSrtTime(sec) {
  const totalMs = Math.max(0, Math.round((Number(sec) || 0) * 1000));
  const hours = Math.floor(totalMs / 3600000);
  const mins = Math.floor((totalMs % 3600000) / 60000);
  const secs = Math.floor((totalMs % 60000) / 1000);
  const ms = totalMs % 1000;
  const pad = (n, len = 2) => String(n).padStart(len, "0");
  return `${pad(hours)}:${pad(mins)}:${pad(secs)},${pad(ms, 3)}`;
}

function exportSubtitlesSrt() {
  if (!state.cues.length) {
    log("No subtitles to export.");
    return;
  }
  const srt = state.cues
    .map((c, idx) => `${idx + 1}\n${formatSrtTime(c.start)} --> ${formatSrtTime(c.end)}\n${c.text}\n`)
    .join("\n");
  const blob = new Blob([srt], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "subtitles_mm.srt";
  a.click();
  URL.revokeObjectURL(url);
  log(`Exported ${state.cues.length} cues to subtitles_mm.srt`);
}

function parseSrtContent(content) {
  const blocks = String(content).replace(/\r\n/g, "\n").split(/\n\s*\n/);
  const parsed = [];
  const toSec = (ts) => {
    const m = ts.trim().match(/(\d+):(\d+):(\d+)[,.](\d+)/);
    if (!m) return 0;
    return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000;
  };
  for (const b of blocks) {
    const lines = b.trim().split("\n").filter(Boolean);
    if (lines.length < 2) continue;
    const timeIdx = lines[0].includes("-->") ? 0 : 1;
    const parts = (lines[timeIdx] || "").split("-->");
    if (parts.length < 2) continue;
    const start = toSec(parts[0]);
    const end = toSec(parts[1]);
    const text = lines.slice(timeIdx + 1).join(" ").trim();
    if (text) parsed.push({ start, end, text });
  }
  return parsed;
}

function applyAutoChunkByDuration(durationSec) {
  if (state.chunkSec > 0) return state.chunkSec;
  if (!durationSec || durationSec <= 0) return 60;
  if (durationSec <= 180) return 45;
  if (durationSec <= 600) return 75;
  return 90;
}

function applyVoiceFocusHighPassAndNormalize(samples, sampleRate = 16000) {
  const rc = 1 / (2 * Math.PI * 90);
  const dt = 1 / sampleRate;
  const alpha = rc / (rc + dt);

  const filtered = new Float32Array(samples.length);
  let prevY = 0;
  let prevX = samples[0] || 0;
  let peak = 0;

  for (let i = 0; i < samples.length; i++) {
    const x = samples[i];
    const y = alpha * (prevY + x - prevX);
    filtered[i] = y;
    prevX = x;
    prevY = y;
    const absY = Math.abs(y);
    if (absY > peak) peak = absY;
  }

  if (peak > 0.02) {
    const gain = Math.min(3.5, 0.85 / peak);
    for (let i = 0; i < filtered.length; i++) {
      filtered[i] = Math.max(-1, Math.min(1, filtered[i] * gain));
    }
  }
  return filtered;
}

function computeRms(samples) {
  if (!samples || samples.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i++) sumSq += samples[i] * samples[i];
  return Math.sqrt(sumSq / samples.length);
}

function encodeMonoWav(samples, sampleRate = 16000) {
  const numSamples = samples.length;
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);

  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + numSamples * 2, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, numSamples * 2, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }

  return new Blob([buffer], { type: "audio/wav" });
}

async function extractChunkedMonoWavInMemory(arrayBuffer, chunkDurationSec = 60) {
  if (!audioCtx) {
    const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
    audioCtx = new AudioContextCtor();
  }
  const decoded = await audioCtx.decodeAudioData(arrayBuffer.slice(0));
  const targetSr = 16000;
  const totalSec = decoded.duration;
  const offline = new OfflineAudioContext(1, Math.max(1, Math.ceil(totalSec * targetSr)), targetSr);
  const src = offline.createBufferSource();
  src.buffer = decoded;
  src.connect(offline.destination);
  src.start(0);
  const rendered = await offline.startRendering();
  const mono = rendered.getChannelData(0);

  const chunkSamples = Math.max(1, Math.floor(chunkDurationSec * targetSr));
  const chunks = [];

  for (let startSample = 0; startSample < mono.length; startSample += chunkSamples) {
    const endSample = Math.min(mono.length, startSample + chunkSamples);
    const slice = mono.subarray(startSample, endSample);
    const rms = computeRms(slice);
    const startSec = startSample / targetSr;
    const durSec = (endSample - startSample) / targetSr;
    const processed = applyVoiceFocusHighPassAndNormalize(slice, targetSr);
    const wavBlob = encodeMonoWav(processed, targetSr);

    chunks.push({ index: chunks.length, startSec, durationSec: durSec, rms, wavBlob });
  }

  return { durationSec: totalSec, chunks };
}

function loadUrlToPlayerAndSwitch() {
  saveStateToStorage("Saved extractor & URL settings.");
  if (!state.videoUrl) {
    log("Please enter a Video / Stream URL.");
    return;
  }
  const finalUrl = state.workerUrl
    ? `${state.workerUrl.replace(/\/+$/, "")}?url=${encodeURIComponent(state.videoUrl)}`
    : state.videoUrl;
  el.mediaPlayer.src = finalUrl;
  log(`Loaded URL into player: ${finalUrl}`);
  setProgress("Loaded stream URL.");
  switchPage("player");
}

async function fetchMediaArrayBufferForPipeline() {
  const currentSrc = el.mediaPlayer.currentSrc || el.mediaPlayer.src;
  if (!currentSrc) throw new Error("No media loaded in player.");
  const headers = {};
  if (state.cookiesText) {
    headers["X-Custom-Cookie"] = state.cookiesText;
  }
  const res = await fetch(currentSrc, { headers, signal: abortController?.signal });
  if (!res.ok) throw new Error(`Failed to fetch media bytes: HTTP ${res.status}`);
  return res.arrayBuffer();
}

async function runMediaPipeline() {
  if (isRunning) {
    log("Pipeline is already running.");
    return;
  }
  readUiToState();

  if (!state.groqKey1 && !state.groqKey2) {
    log("Error: Please configure Groq Key #1 or #2 in AI Pipeline.");
    return;
  }
  if (!state.geminiKey1 && !state.geminiKey2 && !state.geminiKey3) {
    log("Error: Please configure at least one Gemini Key in AI Pipeline.");
    return;
  }

  isRunning = true;
  abortController = new AbortController();
  const signal = abortController.signal;

  try {
    setProgress("Decoding audio & building chunks...");
    const arrayBuffer = await fetchMediaArrayBufferForPipeline();
    const probeCtx = new (window.AudioContext || window.webkitAudioContext)();
    const probeBuffer = await probeCtx.decodeAudioData(arrayBuffer.slice(0));
    const effectiveChunkSec = applyAutoChunkByDuration(probeBuffer.duration);
    await probeCtx.close();

    const { durationSec, chunks } = await extractChunkedMonoWavInMemory(arrayBuffer, effectiveChunkSec);
    log(`Extracted ${chunks.length} chunks (${effectiveChunkSec}s each, total ${durationSec.toFixed(1)}s).`);

    const allRawSegments = [];
    for (const ch of chunks) {
      if (signal.aborted) break;
      if (ch.rms < state.silenceRmsThreshold) {
        log(`[Chunk #${ch.index + 1}] Skipped silence (rms=${ch.rms.toFixed(5)})`);
        continue;
      }

      setProgress(`STT Chunk #${ch.index + 1}/${chunks.length}...`);
      const segs = await transcribeChunkWithGroqDualPass({
        wavBlob: ch.wavBlob,
        chunkStartSec: ch.startSec,
        chunkDurationSec: ch.durationSec,
        sttConfig: {
          primaryKey: state.groqKey1,
          recoveryKey: state.groqKey2,
          primaryModel: state.sttModel1,
          recoveryModel: state.sttModel2,
          primaryTemperature: 0,
          recoveryTemperature: 0.2,
          gapThresholdSec: state.gapThresholdSec
        },
        glossaryPrompt: state.glossary,
        signal,
        onLog: log
      });
      allRawSegments.push(...segs);
    }

    if (signal.aborted) {
      log("Pipeline stopped by user.");
      setProgress("Stopped.");
      return;
    }

    allRawSegments.sort((a, b) => a.start - b.start);
    log(`STT complete (${allRawSegments.length} segments). Running Gemini tiered translation...`);
    setProgress(`Translating ${allRawSegments.length} segments...`);

    const translated = await translateSegmentsWithGeminiTiered({
      segments: allRawSegments,
      translateConfig: {
        liteKey1: state.geminiKey1,
        liteKey2: state.geminiKey2,
        qualityKey3: state.geminiKey3,
        speedModel: state.translateLiteModel,
        qualityModel: state.translateQualityModel,
        batchSize: state.batchSize
      },
      glossaryText: state.glossary,
      signal,
      onLog: log
    });

    state.cues = applyTimingOffsetAndSanitize(translated, state.timingOffset);
    renderCuesList();
    updateSubtitleOverlay();
    setProgress(`Complete! ${state.cues.length} Burmese cues ready.`);
    log(`Finished with ${state.cues.length} valid cues.`);
  } catch (err) {
    if (signal.aborted) {
      log("Pipeline aborted.");
      setProgress("Stopped.");
    } else {
      log(`Pipeline Error: ${err.message}`);
      setProgress(`Error: ${err.message}`);
    }
  } finally {
    isRunning = false;
    abortController = null;
  }
}

function stopPipeline() {
  if (abortController) abortController.abort();
  isRunning = false;
  setProgress("Stopped.");
}

async function copyConsoleLog() {
  const text = el.consoleLog.textContent || "";
  if (!text.trim()) {
    log("Console log is empty.");
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    log("Copied console log to clipboard.");
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
    log("Copied console log to clipboard.");
  }
}

async function testApis() {
  readUiToState();
  log("Checking API keys...");
  if (state.groqKey1) log("Groq Key #1: configured");
  if (state.groqKey2) log("Groq Key #2: configured");
  if (state.geminiKey1) log("Gemini Key #1 (Flash-Lite): configured");
  if (state.geminiKey2) log("Gemini Key #2 (Flash-Lite): configured");
  if (state.geminiKey3) log("Gemini Key #3 (Standard Flash): configured");

  const testKey = state.geminiKey3 || state.geminiKey1 || state.geminiKey2;
  const testModel = state.geminiKey3 ? state.translateQualityModel : state.translateLiteModel;
  if (!testKey) {
    log("No Gemini key provided for ping test.");
    return;
  }
  try {
    const cleanModel = String(testModel).replace(/^models\//, "");
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cleanModel)}:generateContent?key=${encodeURIComponent(testKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contents: [{ parts: [{ text: "Reply OK" }] }] })
      }
    );
    log(`Gemini ping (${cleanModel}): HTTP ${res.status}`);
  } catch (e) {
    log(`Gemini ping error: ${e.message}`);
  }
}

function bindEvents() {
  el.menuOpenBtn.addEventListener("click", openDrawer);
  el.menuCloseBtn.addEventListener("click", closeDrawer);
  el.drawerBackdrop.addEventListener("click", closeDrawer);

  el.navItems.forEach((btn) => {
    btn.addEventListener("click", () => switchPage(btn.dataset.page));
  });

  el.localVideoInput.addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    el.mediaPlayer.src = URL.createObjectURL(file);
    log(`Loaded local media: ${file.name}`);
    setProgress(`Loaded local media: ${file.name}`);
  });

  el.localSrtInput.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    state.cues = applyTimingOffsetAndSanitize(parseSrtContent(text), state.timingOffset);
    renderCuesList();
    updateSubtitleOverlay();
    log(`Imported ${state.cues.length} cues from ${file.name}`);
  });

  el.exportSrtBtn.addEventListener("click", exportSubtitlesSrt);
  el.runPipelineBtn.addEventListener("click", runMediaPipeline);
  el.stopPipelineBtn.addEventListener("click", stopPipeline);
  el.clearCuesBtn.addEventListener("click", () => {
    state.cues = [];
    renderCuesList();
    updateSubtitleOverlay();
    log("Cleared subtitles.");
  });

  el.copyLogBtn.addEventListener("click", copyConsoleLog);
  el.clearLogBtn.addEventListener("click", () => {
    el.consoleLog.textContent = "";
  });

  el.mediaPlayer.addEventListener("timeupdate", updateSubtitleOverlay);

  el.savePlayerSettingBtn.addEventListener("click", () => saveStateToStorage("Saved player settings."));
  el.savePipelineBtn.addEventListener("click", () => saveStateToStorage("Saved AI Pipeline settings."));
  el.testApisBtn.addEventListener("click", testApis);

  el.loadUrlFromExtractorBtn.addEventListener("click", loadUrlToPlayerAndSwitch);
  el.saveExtractorBtn.addEventListener("click", () => saveStateToStorage("Saved extractor settings."));
}

loadStateFromStorage();
syncUiFromState();
bindEvents();
log("AkarizTranslator-pro V1.0.0.10 initialized.");
