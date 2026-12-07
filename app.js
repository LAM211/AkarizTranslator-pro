// app.js — Main controller for AkarizTranslator-pro V1.0.0.10

import {
  CUSTOM_MODEL_VALUE,
  SOURCE_LANGUAGES,
  TARGET_LANGUAGES,
  getModelsForProvider,
  normalizeSlotConfig,
  resolveModelId
} from "./models.js?v=1.0.0.10";
import {
  applyTimingOffsetAndSanitize,
  transcribeChunkWithGroqDualPass,
  translateSegmentsWithGeminiTiered
} from "./translator.js?v=1.0.0.10";

const STORAGE_KEY = "akariz_translator_pro_state_v1_0_0_10";
const DEFAULT_SILENCE_RMS = 0.007;
const MAX_QUEUE = 10;
const BUILTIN_EXTRACTOR_URL = "https://tiktok-extractor.onrender.com/extract";
const FALLBACK_TEST_URL = "https://www.tiktok.com/@tiktok/video/7106594312293805358";

const state = {
  sourceLanguage: "auto",
  targetLanguage: "my",

  groqKey1: "",
  groqKey2: "",
  sttModel1: "whisper-large-v3",
  sttModel2: "whisper-large-v3",
  geminiKey1: "",
  geminiKey2: "",
  geminiKey3: "",
  translateLiteModel: "gemini-2.5-flash-lite",
  translateLiteCustomModel: "",
  translateQualityModel: "gemini-2.5-flash",
  translateQualityCustomModel: "",
  batchSize: 0,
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
  activeLinkIndex: 0,
  workerUrl: BUILTIN_EXTRACTOR_URL,
  cookiesText: "",
  cookieTestUrl: "",
  cookieStatusLabel: "Not Verified",
  cues: [],
  totalMediaSec: 0
};

// In-memory completed translation cache per link signature (cleared on link removal/clear or page reload)
const completedLinkCache = new Map();
const keyTestStatuses = {
  groq1: "Untested",
  groq2: "Untested",
  gemini1: "Untested",
  gemini2: "Untested",
  gemini3: "Untested"
};

let abortController = null;
let isRunning = false;
let audioCtx = null;
let rotationDeg = 0;
let activeObjectUrl = null;
let viewingLinkIndex = 0;
let activePipelineLinkIndex = null;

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

  sourceLangSelect: document.getElementById("sourceLangSelect"),
  targetLangSelect: document.getElementById("targetLangSelect"),

  videoFrame: document.getElementById("videoFrame"),
  rotatePlayerSign: document.getElementById("rotatePlayerSign"),
  fullViewSign: document.getElementById("fullViewSign"),
  fullviewHud: document.getElementById("fullviewHud"),
  fullviewHudBadge: document.getElementById("fullviewHudBadge"),
  fullviewHudText: document.getElementById("fullviewHudText"),
  mediaPlayer: document.getElementById("mediaPlayer"),
  subtitleOverlay: document.getElementById("subtitleOverlay"),
  prevLinkBtn: document.getElementById("prevLinkBtn"),
  nextLinkBtn: document.getElementById("nextLinkBtn"),

  runPipelineBtn: document.getElementById("runPipelineBtn"),
  stopPipelineBtn: document.getElementById("stopPipelineBtn"),
  localVideoInput: document.getElementById("localVideoInput"),
  localSrtInput: document.getElementById("localSrtInput"),
  exportSrtBtn: document.getElementById("exportSrtBtn"),
  progressText: document.getElementById("progressText"),
  progressBarFill: document.getElementById("progressBarFill"),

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
  translateLiteCustomInput: document.getElementById("translateLiteCustomInput"),
  translateQualityModelSelect: document.getElementById("translateQualityModelSelect"),
  translateQualityCustomInput: document.getElementById("translateQualityCustomInput"),
  chunkSecInput: document.getElementById("chunkSecInput"),
  gapThresholdInput: document.getElementById("gapThresholdInput"),
  batchSizeInput: document.getElementById("batchSizeInput"),
  silenceRmsInput: document.getElementById("silenceRmsInput"),
  glossaryInput: document.getElementById("glossaryInput"),
  perKeyTestContainer: document.getElementById("perKeyTestContainer"),
  fourSlotsContainer: document.getElementById("fourSlotsContainer"),
  savePipelineBtn: document.getElementById("savePipelineBtn"),
  testApisBtn: document.getElementById("testApisBtn"),

  workerUrlInput: document.getElementById("workerUrlInput"),
  cookiesInput: document.getElementById("cookiesInput"),
  cookieTestUrlInput: document.getElementById("cookieTestUrlInput"),
  cookieBoxStatus: document.getElementById("cookieBoxStatus"),
  saveExtractorBtn: document.getElementById("saveExtractorBtn"),
  resetExtractorBtn: document.getElementById("resetExtractorBtn"),

  consoleLog: document.getElementById("consoleLog"),
  copyLogBtn: document.getElementById("copyLogBtn"),
  clearLogBtn: document.getElementById("clearLogBtn")
};

function setProgressBarLength(ratio, mode = "active") {
  if (!el.progressBarFill) return;
  const clamped = Math.max(0, Math.min(1, Number(ratio) || 0));
  el.progressBarFill.style.width = `${(clamped * 100).toFixed(1)}%`;
  el.progressBarFill.classList.toggle("is-done", mode === "done");
  el.progressBarFill.classList.toggle("is-error", mode === "error");
}

function updateFullviewHud(msg, badge = null) {
  if (el.fullviewHudText) {
    el.fullviewHudText.textContent = msg || "Ready.";
  }
  if (el.fullviewHudBadge) {
    if (badge) {
      el.fullviewHudBadge.textContent = badge;
    } else if (isRunning && Number.isInteger(activePipelineLinkIndex)) {
      el.fullviewHudBadge.textContent = `BG #${activePipelineLinkIndex + 1} · VIEW #${viewingLinkIndex + 1}`;
    } else {
      el.fullviewHudBadge.textContent = `VIEW #${viewingLinkIndex + 1}`;
    }
  }
}

function log(msg) {
  const stamp = new Date().toLocaleTimeString("en-GB", { hour12: false });
  if (el.consoleLog) {
    el.consoleLog.textContent += `[${stamp}] ${msg}\n`;
    el.consoleLog.scrollTop = el.consoleLog.scrollHeight;
  }
}

function setProgress(msg, { isError = false, progress = null, isDone = false } = {}) {
  const lower = String(msg || "").toLowerCase();
  const errState = Boolean(isError || lower.startsWith("error") || lower.includes("failed") || lower.includes("invalid"));

  if (el.progressText) {
    el.progressText.textContent = msg;
    el.progressText.classList.toggle("is-error", errState);
  }

  if (errState) {
    setProgressBarLength(progress !== null ? progress : 0.15, "error");
  } else if (isDone) {
    setProgressBarLength(1, "done");
  } else if (progress !== null) {
    setProgressBarLength(progress, "active");
  }

  updateFullviewHud(msg);
}

function openDrawer() {
  el.sideDrawer?.classList.add("open");
  el.drawerBackdrop?.classList.add("open");
}

function closeDrawer() {
  el.sideDrawer?.classList.remove("open");
  el.drawerBackdrop?.classList.remove("open");
}

function switchPage(pageKey) {
  el.navItems?.forEach((btn) => btn.classList.toggle("active", btn.dataset.page === pageKey));
  el.pages?.forEach((sec) => sec.classList.toggle("active", sec.id === `page-${pageKey}`));
  closeDrawer();
}

function bindDrawerAndLogsSafe() {
  el.menuOpenBtn?.addEventListener("click", openDrawer);
  el.menuCloseBtn?.addEventListener("click", closeDrawer);
  el.drawerBackdrop?.addEventListener("click", closeDrawer);
  el.navItems?.forEach((btn) => {
    btn.addEventListener("click", () => switchPage(btn.dataset.page));
  });
  el.copyLogBtn?.addEventListener("click", copyConsoleLog);
  el.clearLogBtn?.addEventListener("click", () => {
    if (el.consoleLog) el.consoleLog.textContent = "";
  });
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

function getExtractorEndpoint() {
  return (state.workerUrl || el.workerUrlInput?.value || BUILTIN_EXTRACTOR_URL).trim() || BUILTIN_EXTRACTOR_URL;
}

function toAudioEndpoint(extractEndpoint) {
  const clean = (extractEndpoint || BUILTIN_EXTRACTOR_URL).trim();
  if (/\/extract\/?$/i.test(clean)) {
    return clean.replace(/\/extract\/?$/i, "/audio");
  }
  return clean.replace(/\/+$/, "") + "/audio";
}

function renderCookieBoxStatus(label = state.cookieStatusLabel) {
  state.cookieStatusLabel = label || "Not Verified";
  if (!el.cookieBoxStatus) return;
  el.cookieBoxStatus.textContent = state.cookieStatusLabel;
  el.cookieBoxStatus.classList.remove("status-ok", "status-err", "status-wait");

  if (state.cookieStatusLabel.startsWith("Valid")) {
    el.cookieBoxStatus.classList.add("status-ok");
  } else if (state.cookieStatusLabel.startsWith("Testing")) {
    el.cookieBoxStatus.classList.add("status-wait");
  } else if (
    state.cookieStatusLabel.startsWith("Invalid") ||
    state.cookieStatusLabel.startsWith("Missing")
  ) {
    el.cookieBoxStatus.classList.add("status-err");
  }
}

async function verifyCookiesViaExtractor(endpoint, cookies) {
  renderCookieBoxStatus("Testing...");
  const customTestUrl = (el.cookieTestUrlInput?.value || state.cookieTestUrl || "").trim();
  const sampleUrl = customTestUrl || FALLBACK_TEST_URL;

  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: sampleUrl, cookies })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.mediaUrl) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data.mediaUrl;
}

function getCacheKeyForLink(rawUrl) {
  return `${(rawUrl || "").trim()}::${state.targetLanguage}`;
}

function tryRestoreCachedCuesForUrl(rawUrl, idx) {
  const key = getCacheKeyForLink(rawUrl);
  if (!key || !completedLinkCache.has(key)) return false;
  const cached = completedLinkCache.get(key);
  state.cues = applyTimingOffsetAndSanitize(cached.cues, state.timingOffset, state.targetLanguage);
  if (cached.durationSec > 0) {
    state.totalMediaSec = cached.durationSec;
    updateQueueSummary();
  }
  updateSubtitleOverlay();
  setProgress(`Link #${idx + 1} loaded from cache (${state.cues.length} cues).`, { progress: 1, isDone: true });
  log(`[Cache Hit · Link #${idx + 1}] Restored ${state.cues.length} cues.`);
  return true;
}

async function fetchMediaBlobForLink(rawUrl, signal) {
  const trimmed = (rawUrl || "").trim();
  if (!trimmed) throw new Error("Link is empty.");

  const extractorUrl = getExtractorEndpoint();
  const cookies = (state.cookiesText || "").trim();
  const audioEndpoint = toAudioEndpoint(extractorUrl);

  let res = await fetch(audioEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: trimmed, cookies }),
    signal
  });

  if (!res.ok) {
    const errJson = await res.json().catch(() => ({}));
    const extractRes = await fetch(extractorUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: trimmed, cookies }),
      signal
    });
    const extractData = await extractRes.json().catch(() => ({}));
    if (!extractRes.ok || !extractData.mediaUrl) {
      throw new Error(errJson.error || extractData.error || `Extractor HTTP ${res.status}`);
    }
    res = await fetch(extractData.mediaUrl, { signal });
    if (!res.ok) {
      throw new Error(`Media HTTP ${res.status}`);
    }
  }

  return res.blob();
}

function setPlayerBlob(blob, { autoPlay = false } = {}) {
  if (activeObjectUrl) {
    URL.revokeObjectURL(activeObjectUrl);
    activeObjectUrl = null;
  }
  activeObjectUrl = URL.createObjectURL(blob);
  el.mediaPlayer.src = activeObjectUrl;
  if (autoPlay) {
    el.mediaPlayer.play().catch(() => {});
  }
}

async function loadLinkIntoPlayer(rawUrl, idx, { autoPlay = false } = {}) {
  const url = (rawUrl || "").trim();
  viewingLinkIndex = idx;
  setActiveLinkIndicator(idx);
  updateFullviewHud(el.progressText?.textContent || "Ready.");

  if (!url) {
    log(`Link #${idx + 1} is empty.`);
    return;
  }

  setProgress(`Loading #${idx + 1} via extractor...`, { progress: 0.08 });
  try {
    const blob = await fetchMediaBlobForLink(url);
    setPlayerBlob(blob, { autoPlay });
    const restored = tryRestoreCachedCuesForUrl(url, idx);
    if (!restored) {
      state.cues = [];
      updateSubtitleOverlay();
      setProgress(`Loaded #${idx + 1} media.`, { progress: 0.14 });
    }
    log(`Loaded #${idx + 1} into player (${(blob.size / (1024 * 1024)).toFixed(2)} MB).`);
  } catch (err) {
    log(`Load #${idx + 1} failed: ${err.message}`);
    setProgress(`Error loading #${idx + 1}: ${err.message}`, { isError: true });
  }
}

function setActiveLinkIndicator(idx) {
  if (idx < 0 || idx >= state.links.length) return;
  state.activeLinkIndex = idx;

  const rows = el.linkQueueList?.querySelectorAll(".queue-row") || [];
  rows.forEach((row, rIdx) => {
    const isActive = rIdx === idx;
    row.classList.toggle("active-link", isActive);
    const rightGroup = row.querySelector(".queue-row-actions");
    if (!rightGroup) return;

    const existingTag = rightGroup.querySelector(".queue-status-tag");
    if (existingTag) existingTag.remove();

    const val = (state.links[rIdx] || "").trim();
    const isDone = Boolean(val && completedLinkCache.has(getCacheKeyForLink(val)));

    if (isActive) {
      const tag = document.createElement("span");
      tag.className = "queue-status-tag tag-current";
      tag.textContent = "Current";
      rightGroup.prepend(tag);
    } else if (isDone) {
      const tag = document.createElement("span");
      tag.className = "queue-status-tag tag-done";
      tag.textContent = "Done";
      rightGroup.prepend(tag);
    }
  });
}

function deleteLinkSlot(idx) {
  if (state.links.length <= 1) {
    const removed = (state.links[0] || "").trim();
    if (removed) completedLinkCache.delete(getCacheKeyForLink(removed));
    state.links = [""];
    state.activeLinkIndex = 0;
    viewingLinkIndex = 0;
  } else {
    const removed = (state.links[idx] || "").trim();
    if (removed) completedLinkCache.delete(getCacheKeyForLink(removed));
    state.links.splice(idx, 1);
    if (state.activeLinkIndex >= state.links.length) {
      state.activeLinkIndex = state.links.length - 1;
    }
    if (viewingLinkIndex >= state.links.length) {
      viewingLinkIndex = state.links.length - 1;
    }
  }
  renderLinkQueueInputs();
  log(`Removed link #${idx + 1}.`);
}

function renderLinkQueueInputs() {
  if (!Array.isArray(state.links) || state.links.length === 0) {
    state.links = [""];
  }
  if (state.links.length > MAX_QUEUE) {
    state.links = state.links.slice(0, MAX_QUEUE);
  }
  if (state.activeLinkIndex < 0 || state.activeLinkIndex >= state.links.length) {
    state.activeLinkIndex = 0;
  }

  el.linkQueueList.innerHTML = "";
  state.links.forEach((val, idx) => {
    const isActive = idx === state.activeLinkIndex;
    const isDone = val && val.trim() && completedLinkCache.has(getCacheKeyForLink(val));

    const row = document.createElement("div");
    row.className = `queue-row${isActive ? " active-link" : ""}`;

    const numSpan = document.createElement("span");
    numSpan.className = "queue-index-num";
    numSpan.textContent = String(idx + 1);

    const input = document.createElement("input");
    input.type = "text";
    input.value = val || "";
    input.placeholder = `#${idx + 1} Link (TikTok / FB / URL / Direct)`;
    input.addEventListener("input", (e) => {
      state.links[idx] = e.target.value;
      updateQueueSummary();
    });
    input.addEventListener("focus", () => {
      setActiveLinkIndicator(idx);
    });

    const rightGroup = document.createElement("div");
    rightGroup.className = "queue-row-actions";
    rightGroup.style.display = "flex";
    rightGroup.style.alignItems = "center";
    rightGroup.style.gap = "5px";

    if (isActive) {
      const tag = document.createElement("span");
      tag.className = "queue-status-tag tag-current";
      tag.textContent = "Current";
      rightGroup.appendChild(tag);
    } else if (isDone) {
      const tag = document.createElement("span");
      tag.className = "queue-status-tag tag-done";
      tag.textContent = "Done";
      rightGroup.appendChild(tag);
    }

    const loadBtn = document.createElement("button");
    loadBtn.type = "button";
    loadBtn.className = "btn btn-sm";
    loadBtn.textContent = "Load";
    loadBtn.addEventListener("click", async () => {
      const trimmedVal = (state.links[idx] || "").trim();
      await loadLinkIntoPlayer(trimmedVal, idx, { autoPlay: isDone });
      if (trimmedVal && !completedLinkCache.has(getCacheKeyForLink(trimmedVal)) && !isRunning) {
        runMediaPipeline({ targetIndex: idx, autoContinueQueue: true, switchViewToPipeline: true });
      }
    });

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "btn btn-danger btn-sm";
    delBtn.textContent = "✕";
    delBtn.title = `Delete #${idx + 1}`;
    delBtn.addEventListener("click", () => deleteLinkSlot(idx));

    rightGroup.appendChild(loadBtn);
    rightGroup.appendChild(delBtn);

    row.appendChild(numSpan);
    row.appendChild(input);
    row.appendChild(rightGroup);
    el.linkQueueList.appendChild(row);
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

function syncCustomModelInputs() {
  const liteIsCustom = el.translateLiteModelSelect.value === CUSTOM_MODEL_VALUE;
  el.translateLiteCustomInput.style.display = liteIsCustom ? "block" : "none";

  const qualIsCustom = el.translateQualityModelSelect.value === CUSTOM_MODEL_VALUE;
  el.translateQualityCustomInput.style.display = qualIsCustom ? "block" : "none";
}

function getEffectiveLiteModel() {
  return resolveModelId(el.translateLiteModelSelect.value, el.translateLiteCustomInput.value);
}

function getEffectiveQualityModel() {
  return resolveModelId(el.translateQualityModelSelect.value, el.translateQualityCustomInput.value);
}

function renderPerKeyTestRows() {
  const items = [
    { id: "groq1", label: "Groq Key #1 (Primary STT)", getKey: () => el.groqKey1Input.value.trim() },
    { id: "groq2", label: "Groq Key #2 (Recovery STT)", getKey: () => el.groqKey2Input.value.trim() },
    { id: "gemini1", label: "Gemini Key #1 (Flash-Lite A)", getKey: () => el.geminiKey1Input.value.trim() },
    { id: "gemini2", label: "Gemini Key #2 (Flash-Lite B)", getKey: () => el.geminiKey2Input.value.trim() },
    { id: "gemini3", label: "Gemini Key #3 (Quality Flash)", getKey: () => el.geminiKey3Input.value.trim() }
  ];

  el.perKeyTestContainer.innerHTML = "";
  for (const item of items) {
    const statusText = keyTestStatuses[item.id] || "Untested";
    const statusClass = statusText.startsWith("OK")
      ? "status-ok"
      : statusText === "Untested"
        ? ""
        : "status-err";

    const row = document.createElement("div");
    row.className = "key-test-row";

    const left = document.createElement("div");
    left.innerHTML = `<strong>${item.label}</strong> <span class="key-status-badge ${statusClass}">${statusText}</span>`;

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn btn-sm";
    btn.textContent = "Test";
    btn.addEventListener("click", () => testSingleKey(item.id, item.label, item.getKey()));

    row.appendChild(left);
    row.appendChild(btn);
    el.perKeyTestContainer.appendChild(row);
  }
}

function renderFourSlotsUi() {
  const effectiveLite = getEffectiveLiteModel();
  const effectiveQuality = getEffectiveQualityModel();

  const slots = [
    normalizeSlotConfig({ id: "slot-1", model: state.sttModel1, apiKey: state.groqKey1 }, 0),
    normalizeSlotConfig({ id: "slot-2", model: state.sttModel2, apiKey: state.groqKey2 }, 1),
    normalizeSlotConfig(
      { id: "slot-3", model: effectiveLite, apiKey: state.geminiKey1, secondaryKey: state.geminiKey2 },
      2
    ),
    normalizeSlotConfig({ id: "slot-4", model: effectiveQuality, apiKey: state.geminiKey3 }, 3)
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
  populateSelect(el.sourceLangSelect, SOURCE_LANGUAGES, state.sourceLanguage);
  populateSelect(el.targetLangSelect, TARGET_LANGUAGES, state.targetLanguage);

  populateSelect(el.sttModel1Select, getModelsForProvider("groq", "stt"), state.sttModel1);
  populateSelect(el.sttModel2Select, getModelsForProvider("groq", "stt"), state.sttModel2);
  populateSelect(el.translateLiteModelSelect, getModelsForProvider("gemini", "translate"), state.translateLiteModel);
  populateSelect(el.translateQualityModelSelect, getModelsForProvider("gemini", "translate"), state.translateQualityModel);

  el.translateLiteCustomInput.value = state.translateLiteCustomModel || "";
  el.translateQualityCustomInput.value = state.translateQualityCustomModel || "";
  syncCustomModelInputs();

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

  el.workerUrlInput.value = state.workerUrl || BUILTIN_EXTRACTOR_URL;
  el.cookiesInput.value = state.cookiesText;
  el.cookieTestUrlInput.value = state.cookieTestUrl || "";
  renderCookieBoxStatus(state.cookieStatusLabel);

  renderLinkQueueInputs();
  applyPlayerVisualSettings();
  renderPerKeyTestRows();
  renderFourSlotsUi();
}

function readUiToState() {
  state.sourceLanguage = el.sourceLangSelect.value || "auto";
  state.targetLanguage = el.targetLangSelect.value || "my";

  state.groqKey1 = el.groqKey1Input.value.trim();
  state.groqKey2 = el.groqKey2Input.value.trim();
  state.sttModel1 = el.sttModel1Select.value || "whisper-large-v3";
  state.sttModel2 = el.sttModel2Select.value || "whisper-large-v3";

  state.geminiKey1 = el.geminiKey1Input.value.trim();
  state.geminiKey2 = el.geminiKey2Input.value.trim();
  state.geminiKey3 = el.geminiKey3Input.value.trim();
  state.translateLiteModel = el.translateLiteModelSelect.value || "gemini-2.5-flash-lite";
  state.translateLiteCustomModel = el.translateLiteCustomInput.value.trim();
  state.translateQualityModel = el.translateQualityModelSelect.value || "gemini-2.5-flash";
  state.translateQualityCustomModel = el.translateQualityCustomInput.value.trim();

  state.chunkSec = Math.max(0, Number(el.chunkSecInput.value) || 0);
  state.gapThresholdSec = Math.max(2, Number(el.gapThresholdInput.value) || 6);
  state.batchSize = Math.max(0, Math.min(40, Number(el.batchSizeInput.value) || 0));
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

  state.workerUrl = el.workerUrlInput.value.trim() || BUILTIN_EXTRACTOR_URL;
  state.cookiesText = el.cookiesInput.value.trim();
  state.cookieTestUrl = el.cookieTestUrlInput.value.trim();
}

function saveStateToStorage(message = "Settings saved.") {
  readUiToState();
  applyPlayerVisualSettings();
  renderFourSlotsUi();
  updateSubtitleOverlay();
  const payload = {
    sourceLanguage: state.sourceLanguage,
    targetLanguage: state.targetLanguage,
    groqKey1: state.groqKey1,
    groqKey2: state.groqKey2,
    sttModel1: state.sttModel1,
    sttModel2: state.sttModel2,
    geminiKey1: state.geminiKey1,
    geminiKey2: state.geminiKey2,
    geminiKey3: state.geminiKey3,
    translateLiteModel: state.translateLiteModel,
    translateLiteCustomModel: state.translateLiteCustomModel,
    translateQualityModel: state.translateQualityModel,
    translateQualityCustomModel: state.translateQualityCustomModel,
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
    cookiesText: state.cookiesText,
    cookieTestUrl: state.cookieTestUrl,
    cookieStatusLabel: state.cookieStatusLabel
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  log(message);
}

function loadStateFromStorage() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      Object.assign(state, parsed);
    }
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

async function fetchMediaArrayBufferForPipeline(rawUrl, signal, { loadIntoPlayer = true } = {}) {
  if (rawUrl) {
    const blob = await fetchMediaBlobForLink(rawUrl, signal);
    if (loadIntoPlayer) {
      setPlayerBlob(blob, { autoPlay: false });
    }
    return blob.arrayBuffer();
  }
  const activeSrc = el.mediaPlayer.currentSrc || el.mediaPlayer.src;
  if (!activeSrc) throw new Error("No media loaded in player.");
  const res = await fetch(activeSrc, { signal });
  if (!res.ok) throw new Error(`Failed to fetch media bytes: HTTP ${res.status}`);
  return res.arrayBuffer();
}

async function runSingleLinkPipeline(linkIndex, { shouldLoadIntoPlayer = true } = {}) {
  const rawUrl = (state.links[linkIndex] || "").trim();
  activePipelineLinkIndex = linkIndex;
  setActiveLinkIndicator(linkIndex);

  if (rawUrl && tryRestoreCachedCuesForUrl(rawUrl, linkIndex)) {
    if (shouldLoadIntoPlayer && !el.mediaPlayer.src) {
      await loadLinkIntoPlayer(rawUrl, linkIndex, { autoPlay: true });
    }
    return;
  }

  const signal = abortController.signal;
  setProgress(`Link #${linkIndex + 1}: Fetching media & decoding audio...`, { progress: 0.12 });
  const arrayBuffer = await fetchMediaArrayBufferForPipeline(rawUrl, signal, { loadIntoPlayer: shouldLoadIntoPlayer });
  const probeCtx = new (window.AudioContext || window.webkitAudioContext)();
  const probeBuffer = await probeCtx.decodeAudioData(arrayBuffer.slice(0));
  const effectiveChunkSec = applyAutoChunkByDuration(probeBuffer.duration);
  await probeCtx.close();

  const { durationSec, chunks } = await extractChunkedMonoWavInMemory(arrayBuffer, effectiveChunkSec);
  if (shouldLoadIntoPlayer) {
    state.totalMediaSec = durationSec;
    updateQueueSummary();
  }
  setProgress(`Link #${linkIndex + 1}: Audio ready (${chunks.length} chunk(s))...`, { progress: 0.22 });
  log(`[Link #${linkIndex + 1}] Extracted ${chunks.length} chunks (${effectiveChunkSec}s each, ${durationSec.toFixed(1)}s).`);

  const allRawSegments = [];
  for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
    if (signal.aborted) break;
    const ch = chunks[cIdx];
    const isOpeningChunk = ch.index === 0;
    const effectiveThreshold = Math.min(state.silenceRmsThreshold, 0.0025);
    if (!isOpeningChunk && state.skipSilentChunks && ch.rms < effectiveThreshold) {
      log(`[Link #${linkIndex + 1} · Chunk #${ch.index + 1}] Skipped silence (rms=${ch.rms.toFixed(5)})`);
      continue;
    }

    const sttRatio = 0.22 + ((cIdx + 1) / Math.max(1, chunks.length)) * 0.36;
    setProgress(`Link #${linkIndex + 1}: STT Chunk #${ch.index + 1}/${chunks.length}...`, { progress: sttRatio });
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
      sourceLanguage: state.sourceLanguage,
      signal,
      onLog: log
    });
    allRawSegments.push(...segs);
  }

  if (signal.aborted) return;

  allRawSegments.sort((a, b) => a.start - b.start);
  log(`[Link #${linkIndex + 1}] STT complete (${allRawSegments.length} segments). Translating...`);
  setProgress(`Link #${linkIndex + 1}: Translating ${allRawSegments.length} segments...`, { progress: 0.68 });

  const translated = await translateSegmentsWithGeminiTiered({
    segments: allRawSegments,
    translateConfig: {
      liteKey1: state.geminiKey1,
      liteKey2: state.geminiKey2,
      qualityKey3: state.geminiKey3,
      speedModel: getEffectiveLiteModel(),
      qualityModel: getEffectiveQualityModel(),
      batchSize: state.batchSize
    },
    glossaryText: state.glossary,
    targetLanguage: state.targetLanguage,
    signal,
    onLog: log
  });

  const sanitizedCues = applyTimingOffsetAndSanitize(translated, state.timingOffset, state.targetLanguage);
  if (rawUrl) {
    completedLinkCache.set(getCacheKeyForLink(rawUrl), {
      cues: sanitizedCues.map((c) => ({ ...c })),
      durationSec
    });
  }

  if (shouldLoadIntoPlayer || viewingLinkIndex === linkIndex) {
    state.cues = sanitizedCues;
    updateSubtitleOverlay();
    if (shouldLoadIntoPlayer) {
      el.mediaPlayer.play().catch(() => {});
    }
  }

  renderLinkQueueInputs();
  setProgress(`Link #${linkIndex + 1} complete · ${sanitizedCues.length} cues ready.`, { progress: 1, isDone: true });
  log(`[Link #${linkIndex + 1}] Finished with ${sanitizedCues.length} cues.`);
}

async function runMediaPipeline({ targetIndex = null, autoContinueQueue = true, switchViewToPipeline = false } = {}) {
  if (isRunning) {
    log("Pipeline is already running.");
    return;
  }
  readUiToState();

  if (!state.groqKey1 && !state.groqKey2) {
    setProgress("Error: Please configure Groq Key #1 or #2 in AI Pipeline.", { isError: true });
    log("Error: Please configure Groq Key #1 or #2 in AI Pipeline.");
    return;
  }
  if (!state.geminiKey1 && !state.geminiKey2 && !state.geminiKey3) {
    setProgress("Error: Please configure at least one Gemini Key in AI Pipeline.", { isError: true });
    log("Error: Please configure at least one Gemini Key in AI Pipeline.");
    return;
  }

  isRunning = true;
  abortController = new AbortController();
  setProgress("Starting AI pipeline...", { progress: 0.05 });

  try {
    const startIdx = Number.isInteger(targetIndex) ? targetIndex : state.activeLinkIndex;
    const filledIndices = state.links
      .map((u, i) => ({ u: (u || "").trim(), i }))
      .filter((x) => x.u.length > 0 && x.i >= startIdx)
      .map((x) => x.i);

    if (filledIndices.length === 0) {
      await runSingleLinkPipeline(startIdx, { shouldLoadIntoPlayer: true });
    } else if (!autoContinueQueue) {
      await runSingleLinkPipeline(startIdx, { shouldLoadIntoPlayer: true });
    } else {
      for (let k = 0; k < filledIndices.length; k++) {
        if (abortController.signal.aborted) break;
        const idx = filledIndices[k];
        const isFirst = k === 0;
        const shouldLoad = isFirst && (switchViewToPipeline || !el.mediaPlayer.src);
        if (shouldLoad) {
          viewingLinkIndex = idx;
        }
        await runSingleLinkPipeline(idx, { shouldLoadIntoPlayer: shouldLoad });
      }
    }

    if (abortController.signal.aborted) {
      log("Pipeline stopped by user.");
      setProgress("Stopped.", { progress: 0 });
    }
  } catch (err) {
    if (abortController?.signal.aborted) {
      log("Pipeline aborted.");
      setProgress("Stopped.", { progress: 0 });
    } else {
      log(`Pipeline Error: ${err.message}`);
      setProgress(`Error: ${err.message}`, { isError: true });
    }
  } finally {
    isRunning = false;
    activePipelineLinkIndex = null;
    abortController = null;
    updateFullviewHud(el.progressText?.textContent || "Ready.", `VIEW #${viewingLinkIndex + 1}`);
  }
}

function stopPipeline() {
  if (abortController) abortController.abort();
  isRunning = false;
  activePipelineLinkIndex = null;
  setProgress("Stopped.", { progress: 0 });
}

function stepQueueLink(delta) {
  const nextIdx = viewingLinkIndex + delta;
  if (nextIdx < 0 || nextIdx >= state.links.length) {
    log("Reached queue boundary.");
    return;
  }
  loadLinkIntoPlayer(state.links[nextIdx], nextIdx, { autoPlay: true });
}

function rotatePlayerVideo() {
  rotationDeg = (rotationDeg + 90) % 360;
  el.mediaPlayer.style.transform = `rotate(${rotationDeg}deg)`;
  log(`Rotated video to ${rotationDeg}°`);
}

async function toggleFullView() {
  updateFullviewHud(el.progressText?.textContent || "Ready.");
  try {
    if (document.fullscreenElement) {
      await document.exitFullscreen();
      log("Exited Full View.");
      return;
    }
    if (el.videoFrame.requestFullscreen) {
      await el.videoFrame.requestFullscreen();
      log("Entered Full View.");
      return;
    }
  } catch {
    // Fallback to pseudo-fullscreen when native fullscreen is blocked in WebView
  }
  el.videoFrame.classList.toggle("pseudo-fullscreen");
  log(el.videoFrame.classList.contains("pseudo-fullscreen") ? "Entered Full View." : "Exited Full View.");
}

async function testSingleKey(keyId, label, apiKey) {
  readUiToState();
  if (!apiKey) {
    keyTestStatuses[keyId] = "Empty Key";
    renderPerKeyTestRows();
    log(`${label}: no key entered.`);
    return;
  }

  keyTestStatuses[keyId] = "Testing...";
  renderPerKeyTestRows();

  try {
    if (keyId === "groq1" || keyId === "groq2") {
      const model = keyId === "groq1" ? state.sttModel1 : state.sttModel2;
      const res = await fetch("https://api.groq.com/openai/v1/models", {
        headers: { Authorization: `Bearer ${apiKey}` }
      });
      keyTestStatuses[keyId] = res.ok ? `OK (${res.status} · ${model})` : `ERR ${res.status}`;
      log(`${label} (${model}): HTTP ${res.status}`);
    } else {
      const model = keyId === "gemini3" ? getEffectiveQualityModel() : getEffectiveLiteModel();
      const cleanModel = String(model).replace(/^models\//, "");
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cleanModel)}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ contents: [{ parts: [{ text: "Reply OK" }] }] })
        }
      );
      keyTestStatuses[keyId] = res.ok ? `OK (${res.status} · ${cleanModel})` : `ERR ${res.status}`;
      log(`${label} (${cleanModel}): HTTP ${res.status}`);
    }
  } catch (err) {
    keyTestStatuses[keyId] = `ERR: ${err.message.slice(0, 28)}`;
    log(`${label} test error: ${err.message}`);
  }
  renderPerKeyTestRows();
}

async function testApis() {
  readUiToState();
  log("Testing all configured API keys...");
  await testSingleKey("groq1", "Groq Key #1", state.groqKey1);
  await testSingleKey("groq2", "Groq Key #2", state.groqKey2);
  await testSingleKey("gemini1", "Gemini Key #1", state.geminiKey1);
  await testSingleKey("gemini2", "Gemini Key #2", state.geminiKey2);
  await testSingleKey("gemini3", "Gemini Key #3", state.geminiKey3);
}

async function copyConsoleLog() {
  const text = el.consoleLog?.textContent || "";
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

async function handleSaveAndVerifyExtractor() {
  readUiToState();
  const endpoint = getExtractorEndpoint();
  const cookies = state.cookiesText;

  if (!cookies) {
    renderCookieBoxStatus("Missing Cookies");
    saveStateToStorage("Saved extractor settings (no cookies provided).");
    return;
  }

  try {
    await verifyCookiesViaExtractor(endpoint, cookies);
    renderCookieBoxStatus("Valid");
    saveStateToStorage("Saved extractor settings. Cookies status: Valid.");
  } catch (err) {
    renderCookieBoxStatus("Invalid");
    saveStateToStorage(`Saved extractor settings. Cookies status: Invalid (${err.message})`);
  }
}

function bindEvents() {
  el.addLinkBtn.addEventListener("click", () => addLinkSlot(""));
  el.batchTxtInput.addEventListener("change", (e) => {
    importLinksFromTxt(e.target.files?.[0]);
    e.target.value = "";
  });
  el.clearLinksBtn.addEventListener("click", () => {
    completedLinkCache.clear();
    state.links = [""];
    state.activeLinkIndex = 0;
    viewingLinkIndex = 0;
    renderLinkQueueInputs();
    setProgress("Ready.", { progress: 0 });
    log("Cleared link queue and translation cache.");
  });
  el.clearPlayerBtn.addEventListener("click", () => {
    el.mediaPlayer.pause();
    el.mediaPlayer.removeAttribute("src");
    el.mediaPlayer.load();
    if (activeObjectUrl) {
      URL.revokeObjectURL(activeObjectUrl);
      activeObjectUrl = null;
    }
    rotationDeg = 0;
    el.mediaPlayer.style.transform = "rotate(0deg)";
    state.totalMediaSec = 0;
    updateQueueSummary();
    updateSubtitleOverlay();
    setProgress("Ready.", { progress: 0 });
    log("Cleared player media.");
  });

  el.prevLinkBtn.addEventListener("click", () => stepQueueLink(-1));
  el.nextLinkBtn.addEventListener("click", () => stepQueueLink(1));
  el.rotatePlayerSign?.addEventListener("click", rotatePlayerVideo);
  el.fullViewSign?.addEventListener("click", toggleFullView);

  el.localVideoInput.addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setPlayerBlob(file, { autoPlay: false });
    log(`Loaded local media: ${file.name}`);
    setProgress(`Loaded local media: ${file.name}`, { progress: 0.14 });
  });

  el.localSrtInput.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    state.cues = applyTimingOffsetAndSanitize(parseSrtContent(text), state.timingOffset, state.targetLanguage);
    updateSubtitleOverlay();
    setProgress(`Imported ${state.cues.length} cues from ${file.name}`, { progress: 1, isDone: true });
    log(`Imported ${state.cues.length} cues from ${file.name}`);
  });

  el.exportSrtBtn.addEventListener("click", exportSubtitlesSrt);
  el.runPipelineBtn.addEventListener("click", () =>
    runMediaPipeline({ autoContinueQueue: true, switchViewToPipeline: false })
  );
  el.stopPipelineBtn.addEventListener("click", stopPipeline);

  el.mediaPlayer.addEventListener("loadedmetadata", () => {
    if (Number.isFinite(el.mediaPlayer.duration) && el.mediaPlayer.duration > 0) {
      state.totalMediaSec = el.mediaPlayer.duration;
      updateQueueSummary();
    }
  });
  el.mediaPlayer.addEventListener("timeupdate", updateSubtitleOverlay);
  el.mediaPlayer.addEventListener("ended", async () => {
    if (isRunning) {
      return;
    }
    const nextIdx = viewingLinkIndex + 1;
    if (nextIdx < state.links.length && (state.links[nextIdx] || "").trim()) {
      log(`Auto-advancing to Link #${nextIdx + 1}...`);
      await loadLinkIntoPlayer(state.links[nextIdx], nextIdx, { autoPlay: true });
      if (!completedLinkCache.has(getCacheKeyForLink(state.links[nextIdx]))) {
        runMediaPipeline({ targetIndex: nextIdx, autoContinueQueue: true, switchViewToPipeline: true });
      }
    }
  });

  el.translateLiteModelSelect.addEventListener("change", () => {
    syncCustomModelInputs();
    renderFourSlotsUi();
  });
  el.translateQualityModelSelect.addEventListener("change", () => {
    syncCustomModelInputs();
    renderFourSlotsUi();
  });
  el.translateLiteCustomInput.addEventListener("input", renderFourSlotsUi);
  el.translateQualityCustomInput.addEventListener("input", renderFourSlotsUi);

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

  el.cookiesInput.addEventListener("input", () => {
    renderCookieBoxStatus("Not Verified");
  });
  el.saveExtractorBtn.addEventListener("click", handleSaveAndVerifyExtractor);
  el.resetExtractorBtn.addEventListener("click", () => {
    el.workerUrlInput.value = BUILTIN_EXTRACTOR_URL;
    state.workerUrl = BUILTIN_EXTRACTOR_URL;
    saveStateToStorage("Reset extractor URL to built-in default.");
  });

  el.savePlayerSettingBtn.addEventListener("click", () => saveStateToStorage("Saved player settings."));
  el.savePipelineBtn.addEventListener("click", () => saveStateToStorage("Saved AI Pipeline settings."));
  el.testApisBtn.addEventListener("click", testApis);
}

window.addEventListener("error", (ev) => {
  const msg = `Runtime Error: ${ev.message || "Unknown error"} (${ev.filename || ""}:${ev.lineno || ""})`;
  setProgress(msg, { isError: true });
  log(msg);
});

window.addEventListener("unhandledrejection", (ev) => {
  const reason = ev.reason?.message || String(ev.reason || "Promise rejected");
  setProgress(`Error: ${reason}`, { isError: true });
  log(`Unhandled Promise Rejection: ${reason}`);
});

bindDrawerAndLogsSafe();

try {
  loadStateFromStorage();
  viewingLinkIndex = Math.max(0, Math.min(state.activeLinkIndex || 0, (state.links?.length || 1) - 1));
  syncUiFromState();
  bindEvents();
  setProgressBarLength(0);
  updateFullviewHud("Ready.", `VIEW #${viewingLinkIndex + 1}`);
  log("AkarizTranslator-pro V1.0.0.10 initialized.");
} catch (initErr) {
  setProgress(`Init Error: ${initErr.message}`, { isError: true });
  log(`Init Error: ${initErr.message}`);
}
