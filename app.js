// app.js — Main controller for AkarizTranslator-pro V1.0.0.10

import { getModelsForProvider, normalizeSlotConfig } from "./models.js?v=1.0.0.10";
import {
  applyTimingOffsetAndSanitize,
  transcribeChunkWithGroqDualPass,
  translateSegmentsWithGeminiTiered
} from "./translator.js?v=1.0.0.10";

const STORAGE_KEY = "akariz_translator_pro_state_v1_0_0_10";
const DEFAULT_SILENCE_RMS = 0.007;
const MAX_QUEUE = 10;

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
  gapThresholdSec: 6.0,
  silenceRmsThreshold: DEFAULT_SILENCE_RMS,
  skipSilentChunks: true,

  subtitleFontSize: 14,
  subtitleDisplayMode: "dual",
  fontColor: "#ffffff",
  myanmarFont: '"Noto Sans Myanmar", "Padauk", system-ui, sans-serif',
  bgColor: "#000000",
  bgOpacity: 85,
  bottomOffset: 58,
  timingOffset: 0,

  links: [""],
  workerUrl: "",
  cookiesText: "",
  cues: [],
  totalMediaSec: 0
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

  queueSummaryText: document.getElementById("queueSummaryText"),
  addLinkBtn: document.getElementById("addLinkBtn"),
  batchTxtInput: document.getElementById("batchTxtInput"),
  clearLinksBtn: document.getElementById("clearLinksBtn"),
  clearPlayerBtn: document.getElementById("clearPlayerBtn"),
  linkQueueList: document.getElementById("linkQueueList"),

  mediaPlayer: document.getElementById("mediaPlayer"),
  subtitleOverlay: document.getElementById("subtitleOverlay"),
  runPipelineBtn: document.getElementById("runPipelineBtn"),
  stopPipelineBtn: document.getElementById("stopPipelineBtn"),
  clearCuesBtn: document.getElementById("clearCuesBtn"),
  localVideoInput: document.getElementById("localVideoInput"),
  localSrtInput: document.getElementById("localSrtInput"),
  exportSrtBtn: document.getElementById("exportSrtBtn"),
  progressText: document.getElementById("progressText"),

  subtitleFontSizeInput: document.getElementById("subtitleFontSizeInput"),
  subtitleDisplayModeSelect: document.getElementById("subtitleDisplayModeSelect"),
  fontColorSelect: document.getElementById("fontColorSelect"),
  fontColorPicker: document.getElementById("fontColorPicker"),
  myanmarFontSelect: document.getElementById("myanmarFontSelect"),
  bgColorSelect: document.getElementById("bgColorSelect"),
  bgOpacityRange: document.getElementById("bgOpacityRange"),
  bgOpacityVal: document.getElementById("bgOpacityVal"),
  bottomOffsetRange: document.getElementById("bottomOffsetRange"),
  bottomOffsetVal: document.getElementById("bottomOffsetVal"),
  timingOffsetRange: document.getElementById("timingOffsetRange"),
  timingOffsetVal: document.getElementById("timingOffsetVal"),
  skipSilentCheckbox: document.getElementById("skipSilentCheckbox"),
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
  silenceRmsInput: document.getElementById("silenceRmsInput"),
  glossaryInput: document.getElementById("glossaryInput"),
  fourSlotsContainer: document.getElementById("fourSlotsContainer"),
  savePipelineBtn: document.getElementById("savePipelineBtn"),
  testApisBtn: document.getElementById("testApisBtn"),

  workerUrlInput: document.getElementById("workerUrlInput"),
  cookiesInput: document.getElementById("cookiesInput"),
  saveExtractorBtn: document.getElementById("saveExtractorBtn"),

  consoleLog: document.getElementById("consoleLog"),
  copyLogBtn: document.getElementById("copyLogBtn"),
  clearLogBtn: document.getElementById("clearLogBtn")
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

function formatClock(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, "0")}`;
}

function updateQueueSummary() {
  const filledCount = state.links.filter((u) => u && u.trim()).length;
  el.queueSummaryText.textContent = `Queue: ${filledCount}/${MAX_QUEUE} · Total ${formatClock(state.totalMediaSec)}/25:00 · Stream <= 250MB · Local <= 450MB`;
}

function resolveMediaUrl(rawUrl) {
  const trimmed = (rawUrl || "").trim();
  if (!trimmed) return "";
  if (state.workerUrl) {
    return `${state.workerUrl.replace(/\/+$/, "")}?url=${encodeURIComponent(trimmed)}`;
  }
  return trimmed;
}

function loadLinkIntoPlayer(rawUrl, idx) {
  const url = (rawUrl || "").trim();
  if (!url) {
    log(`Link #${idx + 1} is empty.`);
    return;
  }
  const finalUrl = resolveMediaUrl(url);
  el.mediaPlayer.src = finalUrl;
  log(`Loaded #${idx + 1} into player: ${finalUrl}`);
  setProgress(`Loaded #${idx + 1} stream.`);
}

function renderLinkQueueInputs() {
  if (!Array.isArray(state.links) || state.links.length === 0) {
    state.links = [""];
  }
  if (state.links.length > MAX_QUEUE) {
    state.links = state.links.slice(0, MAX_QUEUE);
  }

  el.linkQueueList.innerHTML = "";
  state.links.forEach((val, idx) => {
    const wrap = document.createElement("div");
    wrap.style.marginBottom = "8px";

    const badge = document.createElement("div");
    badge.className = "queue-badge";
    badge.textContent = `Link #${idx + 1}`;

    const row = document.createElement("div");
    row.className = "queue-item-row";

    const input = document.createElement("input");
    input.type = "text";
    input.value = val || "";
    input.placeholder = `#${idx + 1} Link (TikTok / FB / URL / Direct)`;
    input.addEventListener("input", (e) => {
      state.links[idx] = e.target.value;
      updateQueueSummary();
    });

    const loadBtn = document.createElement("button");
    loadBtn.type = "button";
    loadBtn.className = "btn btn-sm";
    loadBtn.textContent = "Load";
    loadBtn.addEventListener("click", () => loadLinkIntoPlayer(state.links[idx], idx));

    row.appendChild(input);
    row.appendChild(loadBtn);
    wrap.appendChild(badge);
    wrap.appendChild(row);
    el.linkQueueList.appendChild(wrap);
  });

  updateQueueSummary();
}

function addLinkSlot(prefill = "") {
  if (state.links.length >= MAX_QUEUE) {
    log(`Maximum queue size is ${MAX_QUEUE} links.`);
    return;
  }
  const trimmed = (prefill || "").trim();
  if (trimmed && state.links.some((item) => (item || "").trim() === trimmed)) {
    log(`Duplicate link skipped: ${trimmed}`);
    return;
  }
  state.links.push(trimmed);
  renderLinkQueueInputs();
}

function importLinksFromTxt(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    const lines = String(reader.result || "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    let added = 0;
    let dupes = 0;
    for (const line of lines) {
      if (state.links.length >= MAX_QUEUE) break;
      if (state.links.some((existing) => (existing || "").trim() === line)) {
        dupes++;
        continue;
      }
      const emptyIdx = state.links.findIndex((x) => !x || !x.trim());
      if (emptyIdx !== -1) {
        state.links[emptyIdx] = line;
      } else {
        state.links.push(line);
      }
      added++;
    }
    renderLinkQueueInputs();
    log(`TXT import: +${added} links added${dupes ? `, ${dupes} duplicates skipped` : ""}.`);
  };
  reader.readAsText(file);
}

function hexToRgba(hex, opacityPercent) {
  const clean = (hex || "#000000").replace("#", "");
  const full = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean.padEnd(6, "0");
  const r = parseInt(full.slice(0, 2), 16) || 0;
  const g = parseInt(full.slice(2, 4), 16) || 0;
  const b = parseInt(full.slice(4, 6), 16) || 0;
  const a = Math.max(0, Math.min(1, (Number(opacityPercent) || 0) / 100));
  return `rgba(${r}, ${g}, ${b}, ${a.toFixed(2)})`;
}

function applyPlayerVisualSettings() {
  const px = Math.max(10, Math.min(48, Number(state.subtitleFontSize) || 14));
  const opacity = Math.max(0, Math.min(100, Number(state.bgOpacity) ?? 85));
  const bottomPx = Math.max(10, Math.min(220, Number(state.bottomOffset) ?? 58));
  const offsetSec = Number(state.timingOffset) || 0;

  el.subtitleOverlay.style.fontSize = `${px}px`;
  el.subtitleOverlay.style.fontFamily = state.myanmarFont;
  el.subtitleOverlay.style.color = state.fontColor || "#ffffff";
  el.subtitleOverlay.style.backgroundColor = hexToRgba(state.bgColor || "#000000", opacity);
  el.subtitleOverlay.style.bottom = `${bottomPx}px`;

  el.bgOpacityVal.textContent = `${opacity}%`;
  el.bottomOffsetVal.textContent = `${bottomPx}px`;
  el.timingOffsetVal.textContent = `${offsetSec >= 0 ? "+" : ""}${offsetSec.toFixed(1)}s`;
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
  el.silenceRmsInput.value = state.silenceRmsThreshold;
  el.glossaryInput.value = state.glossary;

  el.subtitleFontSizeInput.value = state.subtitleFontSize;
  el.subtitleDisplayModeSelect.value = state.subtitleDisplayMode;
  el.fontColorPicker.value = state.fontColor;
  const presetMatch = Array.from(el.fontColorSelect.options).find(
    (o) => o.value.toLowerCase() === (state.fontColor || "").toLowerCase()
  );
  if (presetMatch) el.fontColorSelect.value = presetMatch.value;
  el.myanmarFontSelect.value = state.myanmarFont;
  el.bgColorSelect.value = state.bgColor;
  el.bgOpacityRange.value = state.bgOpacity;
  el.bottomOffsetRange.value = state.bottomOffset;
  el.timingOffsetRange.value = state.timingOffset;
  el.skipSilentCheckbox.checked = Boolean(state.skipSilentChunks);

  el.workerUrlInput.value = state.workerUrl;
  el.cookiesInput.value = state.cookiesText;

  renderLinkQueueInputs();
  applyPlayerVisualSettings();
  renderFourSlotsUi();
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
  state.silenceRmsThreshold = Math.max(0.0005, Number(el.silenceRmsInput.value) || DEFAULT_SILENCE_RMS);
  state.glossary = el.glossaryInput.value;

  state.subtitleFontSize = Math.max(10, Math.min(48, Number(el.subtitleFontSizeInput.value) || 14));
  state.subtitleDisplayMode = el.subtitleDisplayModeSelect.value || "dual";
  state.fontColor = el.fontColorPicker.value || "#ffffff";
  state.myanmarFont = el.myanmarFontSelect.value;
  state.bgColor = el.bgColorSelect.value || "#000000";
  state.bgOpacity = Math.max(0, Math.min(100, Number(el.bgOpacityRange.value) ?? 85));
  state.bottomOffset = Math.max(10, Math.min(220, Number(el.bottomOffsetRange.value) ?? 58));
  state.timingOffset = Number(el.timingOffsetRange.value) || 0;
  state.skipSilentChunks = Boolean(el.skipSilentCheckbox.checked);

  state.workerUrl = el.workerUrlInput.value.trim();
  state.cookiesText = el.cookiesInput.value.trim();
}

function saveStateToStorage(message = "Settings saved.") {
  readUiToState();
  applyPlayerVisualSettings();
  renderFourSlotsUi();
  updateSubtitleOverlay();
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
    gapThresholdSec: state.gapThresholdSec,
    silenceRmsThreshold: state.silenceRmsThreshold,
    skipSilentChunks: state.skipSilentChunks,
    subtitleFontSize: state.subtitleFontSize,
    subtitleDisplayMode: state.subtitleDisplayMode,
    fontColor: state.fontColor,
    myanmarFont: state.myanmarFont,
    bgColor: state.bgColor,
    bgOpacity: state.bgOpacity,
    bottomOffset: state.bottomOffset,
    timingOffset: state.timingOffset,
    links: state.links,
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

function updateSubtitleOverlay() {
  const t = el.mediaPlayer.currentTime || 0;
  const active = state.cues.find((c) => t >= c.start && t <= c.end);
  if (active && active.text) {
    if (state.subtitleDisplayMode === "dual" && active.originalText) {
      el.subtitleOverlay.innerHTML = `${active.text}<span class="sub-orig">${active.originalText}</span>`;
    } else {
      el.subtitleOverlay.textContent = active.text;
    }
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
    .map((c, idx) => {
      const body =
        state.subtitleDisplayMode === "dual" && c.originalText
          ? `${c.text}\n${c.originalText}`
          : c.text;
      return `${idx + 1}\n${formatSrtTime(c.start)} --> ${formatSrtTime(c.end)}\n${body}\n`;
    })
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
    const textLines = lines.slice(timeIdx + 1);
    const text = (textLines[0] || "").trim();
    const originalText = textLines.slice(1).join(" ").trim();
    if (text) parsed.push({ start, end, text, originalText });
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

async function fetchMediaArrayBufferForPipeline() {
  const currentSrc = el.mediaPlayer.currentSrc || el.mediaPlayer.src;
  if (!currentSrc) {
    const firstValid = state.links.find((u) => u && u.trim());
    if (firstValid) {
      el.mediaPlayer.src = resolveMediaUrl(firstValid);
    }
  }
  const activeSrc = el.mediaPlayer.currentSrc || el.mediaPlayer.src;
  if (!activeSrc) throw new Error("No media loaded in player.");
  const headers = {};
  if (state.cookiesText) {
    headers["X-Custom-Cookie"] = state.cookiesText;
  }
  const res = await fetch(activeSrc, { headers, signal: abortController?.signal });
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
    state.totalMediaSec = durationSec;
    updateQueueSummary();
    log(`Extracted ${chunks.length} chunks (${effectiveChunkSec}s each, total ${durationSec.toFixed(1)}s).`);

    const allRawSegments = [];
    for (const ch of chunks) {
      if (signal.aborted) break;
      if (state.skipSilentChunks && ch.rms < state.silenceRmsThreshold) {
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

  el.addLinkBtn.addEventListener("click", () => addLinkSlot(""));
  el.batchTxtInput.addEventListener("change", (e) => {
    importLinksFromTxt(e.target.files?.[0]);
    e.target.value = "";
  });
  el.clearLinksBtn.addEventListener("click", () => {
    state.links = [""];
    renderLinkQueueInputs();
    log("Cleared link queue.");
  });
  el.clearPlayerBtn.addEventListener("click", () => {
    el.mediaPlayer.pause();
    el.mediaPlayer.removeAttribute("src");
    el.mediaPlayer.load();
    state.totalMediaSec = 0;
    updateQueueSummary();
    updateSubtitleOverlay();
    setProgress("Ready.");
    log("Cleared player media.");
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
    updateSubtitleOverlay();
    log(`Imported ${state.cues.length} cues from ${file.name}`);
  });

  el.exportSrtBtn.addEventListener("click", exportSubtitlesSrt);
  el.runPipelineBtn.addEventListener("click", runMediaPipeline);
  el.stopPipelineBtn.addEventListener("click", stopPipeline);
  el.clearCuesBtn.addEventListener("click", () => {
    state.cues = [];
    updateSubtitleOverlay();
    log("Cleared subtitles.");
  });

  el.mediaPlayer.addEventListener("loadedmetadata", () => {
    if (Number.isFinite(el.mediaPlayer.duration) && el.mediaPlayer.duration > 0) {
      state.totalMediaSec = el.mediaPlayer.duration;
      updateQueueSummary();
    }
  });
  el.mediaPlayer.addEventListener("timeupdate", updateSubtitleOverlay);

  // Live preview for Player Setting sliders & pickers
  el.fontColorSelect.addEventListener("change", () => {
    el.fontColorPicker.value = el.fontColorSelect.value;
    state.fontColor = el.fontColorPicker.value;
    applyPlayerVisualSettings();
    updateSubtitleOverlay();
  });
  el.fontColorPicker.addEventListener("input", () => {
    state.fontColor = el.fontColorPicker.value;
    applyPlayerVisualSettings();
    updateSubtitleOverlay();
  });
  el.subtitleFontSizeInput.addEventListener("input", () => {
    state.subtitleFontSize = Number(el.subtitleFontSizeInput.value) || 14;
    applyPlayerVisualSettings();
  });
  el.subtitleDisplayModeSelect.addEventListener("change", () => {
    state.subtitleDisplayMode = el.subtitleDisplayModeSelect.value;
    updateSubtitleOverlay();
  });
  el.myanmarFontSelect.addEventListener("change", () => {
    state.myanmarFont = el.myanmarFontSelect.value;
    applyPlayerVisualSettings();
  });
  el.bgColorSelect.addEventListener("change", () => {
    state.bgColor = el.bgColorSelect.value;
    applyPlayerVisualSettings();
  });
  el.bgOpacityRange.addEventListener("input", () => {
    state.bgOpacity = Number(el.bgOpacityRange.value);
    applyPlayerVisualSettings();
  });
  el.bottomOffsetRange.addEventListener("input", () => {
    state.bottomOffset = Number(el.bottomOffsetRange.value);
    applyPlayerVisualSettings();
  });
  el.timingOffsetRange.addEventListener("input", () => {
    state.timingOffset = Number(el.timingOffsetRange.value) || 0;
    applyPlayerVisualSettings();
  });

  el.savePlayerSettingBtn.addEventListener("click", () => saveStateToStorage("Saved player settings."));
  el.savePipelineBtn.addEventListener("click", () => saveStateToStorage("Saved AI Pipeline settings."));
  el.testApisBtn.addEventListener("click", testApis);
  el.saveExtractorBtn.addEventListener("click", () => saveStateToStorage("Saved extractor settings."));

  el.copyLogBtn.addEventListener("click", copyConsoleLog);
  el.clearLogBtn.addEventListener("click", () => {
    el.consoleLog.textContent = "";
  });
}

loadStateFromStorage();
syncUiFromState();
bindEvents();
log("AkarizTranslator-pro V1.0.0.10 initialized.");
