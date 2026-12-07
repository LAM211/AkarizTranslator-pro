import { DEFAULT_FOUR_SLOTS, getModelsForProvider } from "./models.js?v=1.0.0.10";
import { fetchMediaBlobFromLink } from "./extractor.js?v=1.0.0.10";
import {
  cleanBurmeseText,
  planAudioChunks,
  transcribeChunkWithSlots,
  translateBatchWithSlots,
  isKnownHallucinationText,
  sanitizeSttLine,
  sanitizeTranslatedLine
} from "./translator.js?v=1.0.0.10";

const STORAGE_KEY = "akariz_v10010_5keys_settings";
const TARGET_SAMPLE_RATE = 16000;
const SILENCE_RMS_THRESHOLD = 0.007;
const MAX_QUEUE_LINKS = 10;
const TRANSLATE_BATCH_SIZE = 16;
const MIN_SUB_DURATION_SEC = 1.1;
const MAX_SUB_DURATION_SEC = 4.5;
const PRO_TAP_WINDOW_MS = 2500;
const PRO_TAP_REQUIRED = 5;
const WORKER_AUTO_HIDE_MS = 20000;
const ROTATE_CYCLE = [0, 90, -90];
const DEFAULT_MY_FONT = "'Noto Sans Myanmar', 'Padauk', 'Myanmar3', sans-serif";

const SOURCE_LANG_OPTIONS = [
  { code: "auto", label: "Auto Detect", chip: "Src: Auto Detect", whisperPrompt: "短剧对白。" },
  { code: "zh", label: "Chinese", chip: "Src: Chinese", whisperPrompt: "普通话，短剧对白。" },
  { code: "ja", label: "Japanese", chip: "Src: Japanese", whisperPrompt: "ショートドラマの自然な会話。" },
  { code: "ko", label: "Korean", chip: "Src: Korean", whisperPrompt: "숏폼 드라마 대화." },
  { code: "th", label: "Thai", chip: "Src: Thai", whisperPrompt: "บทสนทนาในละครสั้น" },
  { code: "en", label: "English", chip: "Src: English", whisperPrompt: "Short drama dialogue." },
  { code: "my", label: "Burmese", chip: "Src: Burmese", whisperPrompt: "ဇာတ်လမ်းစကားပြော။" }
];

const TARGET_LANG_OPTIONS = [
  { value: "Burmese (Myanmar)", label: "Burmese" },
  { value: "English", label: "English" },
  { value: "Thai", label: "Thai" },
  { value: "Japanese", label: "Japanese" },
  { value: "Korean", label: "Korean" },
  { value: "Chinese", label: "Chinese" }
];

let fourSlots = structuredClone(DEFAULT_FOUR_SLOTS);
let activeTabKey = "player";
let selectedSourceLang = "auto";
let selectedTargetLang = "Burmese (Myanmar)";
let openLangKind = null;
let subtitleTimingOffsetSec = 0;

let linkQueue = [];
let selectedQueueIndex = 0;
let manualQueueSelection = false;
let savedLinkTranslations = {};
let sessionBlobByUrl = {};
let userManualChunkOverride = false;
let autoChainEnabled = false;
let advancingQueueLock = false;

let currentMediaFile = null;
let currentMediaUrl = null;
let currentMediaDuration = 0;
let currentMediaKey = "";
let loadedSrtFileName = "";
let lastMediaLabel = "";
let lastPlaybackKey = "";
let lastPlaybackTime = 0;

let rotateCycleIdx = 0;
let cancelToken = 0;
let isRunning = false;
let timerHandle = null;
let startTimeMs = 0;

let audioChunks = [];
let rawTranslatedSubtitles = [];
let mergedSubtitles = [];
let activeGlossaryMap = new Map();

let proTapTimestamps = [];
let workerHideTimer = null;

function byId(id) { return document.getElementById(id); }
function setElValue(id, val) { const el = byId(id); if (el && val !== undefined && val !== null) el.value = val; }
function setElChecked(id, checked) { const el = byId(id); if (el) el.checked = Boolean(checked); }
function getElValue(id, fallback) { const el = byId(id); return el && typeof el.value === "string" ? el.value : (fallback || ""); }
function triggerFilePick(inputId) { const inp = byId(inputId); if (inp) inp.click(); }
function clearConsoleLog() { const box = byId("consoleLogBox"); if (box) box.textContent = ""; }
function escapeHtml(str) {
  return String(str || "").replace(/[&<>"']/g, function(m) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m];
  });
}

function logLine(msg) {
  const box = byId("consoleLogBox");
  if (!box) return;
  const t = new Date().toLocaleTimeString();
  box.textContent += "[" + t + "] " + msg + "\n";
  box.scrollTop = box.scrollHeight;
}

async function copyConsoleLog(btnEl) {
  const box =
    byId("consoleLogBox") ||
    byId("pipelineConsoleLog") ||
    byId("consoleLog");
  const text = box ? (box.innerText || box.textContent || "").trim() : "";
  if (!text) {
    setReadyStatus("Console log is empty.", "err");
    return false;
  }

  let copied = false;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(text);
      copied = true;
    }
  } catch (e) {
    copied = false;
  }

  if (!copied) {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      copied = document.execCommand("copy");
      document.body.removeChild(ta);
    } catch (e) {
      copied = false;
    }
  }

  if (copied) {
    setReadyStatus("Console log copied to clipboard.", "ok");
    const targetBtn = btnEl || byId("btnCopyLog");
    if (targetBtn) {
      const origText = targetBtn.textContent;
      targetBtn.textContent = "Copied!";
      setTimeout(() => {
        targetBtn.textContent = origText || "Copy";
      }, 1500);
    }
  } else {
    setReadyStatus("Failed to copy console log.", "err");
  }
  return copied;
}

function collectGroqSttKeys() {
  const keys = [];
  for (const s of fourSlots) {
    if (s?.provider === "groq" && (s?.apiKey || "").trim()) keys.push(s.apiKey.trim());
    if ((s?.backupApiKey || "").trim()) keys.push(s.backupApiKey.trim());
  }
  return Array.from(new Set(keys));
}

function collectGeminiTranslationKeys() {
  const list = [];
  const seen = new Set();
  for (let i = 0; i < fourSlots.length; i++) {
    const s = fourSlots[i];
    if (!s) continue;
    const isTranslateSlot = String(s.role || "").includes("translate") || i >= 2;
    if (s.provider === "gemini" && (s.apiKey || "").trim()) {
      const k = s.apiKey.trim();
      if (!seen.has(k)) {
        seen.add(k);
        list.push({
          key: k,
          model: s.model || "gemini-2.5-flash",
          label: `Gemini Key #${list.length + 1}`
        });
      }
    }
    if (isTranslateSlot && (s.backupApiKey || "").trim()) {
      const bk = s.backupApiKey.trim();
      if (!seen.has(bk)) {
        seen.add(bk);
        list.push({
          key: bk,
          model: s.model || "gemini-2.5-flash",
          label: `Gemini Key #${list.length + 1}`
        });
      }
    }
  }
  return list;
}

function setReadyStatus(text, state) {
  const st = state || "ok";
  if (byId("statusText")) byId("statusText").textContent = text;
  if (byId("statusDot")) byId("statusDot").className = "dot" + (st === "busy" ? " busy" : st === "err" ? " err" : "");
  const hudToast = byId("playerHudToast"), hudPill = byId("playerHudPill");
  if (hudToast && hudPill) {
    hudPill.textContent = text;
    hudToast.classList.toggle("visible", st === "busy" || st === "err");
  }
}

function setProgressPct(pct) {
  if (byId("pipelineProgFill")) byId("pipelineProgFill").style.width = Math.max(0, Math.min(100, pct)).toFixed(1) + "%";
}

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return (bytes / Math.pow(1024, idx)).toFixed(idx === 0 ? 0 : 2) + " " + units[idx];
}

function formatClock(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}` : `${m}:${String(r).padStart(2, "0")}`;
}

function formatSignedSec(val) {
  const n = Number(val) || 0;
  return (n > 0 ? "+" : "") + n.toFixed(1) + "s";
}

function formatSrtTime(sec) {
  const msTotal = Math.max(0, Math.round((Number(sec) || 0) * 1000));
  const h = Math.floor(msTotal / 3600000), m = Math.floor((msTotal % 3600000) / 60000);
  const s = Math.floor((msTotal % 60000) / 1000), ms = msTotal % 1000;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
}

function renderFourSlotsUi() {
  const wrap = byId("fourSlotContainer");
  if (!wrap) return;
  wrap.innerHTML = "";

  fourSlots.forEach((slotObj, idx) => {
    const isTranslate = slotObj.role.includes("translate");
    const roleType = isTranslate ? "translate" : "stt";

    if (isTranslate && slotObj.provider === "groq") {
      slotObj.provider = "gemini";
    }
    if (!isTranslate && slotObj.provider === "gemini") {
      slotObj.provider = "groq";
    }

    const models = getModelsForProvider(slotObj.provider, roleType);
    if (!models.some((m) => m.id === slotObj.model)) {
      slotObj.model = models[0]?.id || "";
    }

    const providerOptions = isTranslate
      ? `
        <option value="gemini" ${slotObj.provider === "gemini" ? "selected" : ""}>Gemini</option>
        <option value="openai" ${slotObj.provider === "openai" ? "selected" : ""}>OpenAI</option>
      `
      : `
        <option value="groq" ${slotObj.provider === "groq" ? "selected" : ""}>Groq</option>
        <option value="openai" ${slotObj.provider === "openai" ? "selected" : ""}>OpenAI</option>
      `;

    const isPrimaryStt = idx === 0 && !isTranslate;
    const backupKeyHtml = isPrimaryStt
      ? `
        <div class="field-group" style="margin-bottom:0;margin-top:6px;">
          <label>Backup API Key #2 (Extra Groq Key for STT Fallback)</label>
          <input class="dark-input" type="password" data-slot-idx="${idx}" data-field="backupApiKey" value="${escapeHtml(slotObj.backupApiKey || "")}" placeholder="gsk_... (Extra Groq Key for STT Backup)" />
        </div>
      `
      : "";

    const box = document.createElement("div");
    box.className = "slot-subcard";
    box.innerHTML = `
      <div class="slot-subcard-title">${escapeHtml(slotObj.label)}</div>
      <div class="grid-2">
        <div class="field-group">
          <label>Provider</label>
          <select class="dark-select" data-slot-idx="${idx}" data-field="provider">
            ${providerOptions}
          </select>
        </div>
        <div class="field-group">
          <label>Model (${roleType.toUpperCase()})</label>
          <select class="dark-select" data-slot-idx="${idx}" data-field="model">
            ${models.map((m) => `<option value="${escapeHtml(m.id)}" ${slotObj.model === m.id ? "selected" : ""}>${escapeHtml(m.name)}</option>`).join("")}
          </select>
        </div>
      </div>
      <div class="field-group" style="margin-bottom:0;">
        <label>${isPrimaryStt ? "Primary API Key #1" : "API Key"}</label>
        <input class="dark-input" type="password" data-slot-idx="${idx}" data-field="apiKey" value="${escapeHtml(slotObj.apiKey || "")}" placeholder="Enter API Key for ${escapeHtml(slotObj.label)}..." />
      </div>
      ${backupKeyHtml}
    `;
    wrap.appendChild(box);
  });

  wrap.onchange = (e) => {
    const el = e.target;
    const idx = Number(el.dataset?.slotIdx);
    const field = el.dataset?.field;
    if (Number.isNaN(idx) || !field || !fourSlots[idx]) return;
    if (field === "provider") {
      const isTranslate = fourSlots[idx].role.includes("translate");
      let nextProv = el.value;
      if (isTranslate && nextProv === "groq") nextProv = "gemini";
      if (!isTranslate && nextProv === "gemini") nextProv = "groq";
      fourSlots[idx].provider = nextProv;
      const roleType = isTranslate ? "translate" : "stt";
      const list = getModelsForProvider(nextProv, roleType);
      fourSlots[idx].model = list[0]?.id || "";
      saveAllSettings(true);
      renderFourSlotsUi();
    } else {
      fourSlots[idx][field] = el.value;
      saveAllSettings(true);
    }
  };

  wrap.oninput = (e) => {
    const el = e.target;
    const idx = Number(el.dataset?.slotIdx);
    const field = el.dataset?.field;
    if (Number.isNaN(idx) || !["apiKey", "backupApiKey"].includes(field) || !fourSlots[idx]) return;
    fourSlots[idx][field] = el.value;
    saveAllSettings(true);
  };
}

function computeAutoChunkSeconds(durationSec) {
  const mins = Math.max(0, (Number(durationSec) || 0) / 60);
  if (mins <= 3) return 60;
  if (mins <= 10) return 90;
  if (mins <= 25) return 120;
  return 150;
}

function applyAutoChunkByDuration(durationSec, reasonLabel) {
  if (userManualChunkOverride || !durationSec || durationSec <= 0) return;
  const recommended = computeAutoChunkSeconds(durationSec);
  const inp = byId("chunkDurationSec");
  if (inp && Number(inp.value) !== recommended) {
    inp.value = String(recommended);
    logLine("Auto chunk length set to " + recommended + "s (" + (reasonLabel || formatClock(durationSec)) + ").");
  }
}

function buildMediaCacheKey(fileOrBlob, fallbackLabel) {
  return ((fileOrBlob && fileOrBlob.name) || fallbackLabel || "media") + "::" + ((fileOrBlob && fileOrBlob.size) || 0) + "::" + ((fileOrBlob && fileOrBlob.lastModified) || 0);
}

function updateMediaBadgeText() {
  const parts = [];
  if (currentMediaFile) parts.push(currentMediaFile.name + " (" + formatBytes(currentMediaFile.size) + ")");
  else if (linkQueue.length > 0 && linkQueue[selectedQueueIndex]) parts.push("#" + (selectedQueueIndex + 1) + ": " + linkQueue[selectedQueueIndex]);
  else if (lastMediaLabel) parts.push("Last: " + lastMediaLabel);
  if (loadedSrtFileName) parts.push("SRT: " + loadedSrtFileName);
  if (byId("localMediaBadge")) byId("localMediaBadge").textContent = parts.join(" · ");
}

function setPlayerHasMedia(hasMedia) {
  if (byId("playerFrame")) byId("playerFrame").classList.toggle("has-media", Boolean(hasMedia));
}

function updatePlayerQueueNavState() {
  const prevBtn = byId("btnPrevQueueItem"), nextBtn = byId("btnNextQueueItem"), epBadge = byId("playerQueueBadge");
  if (!prevBtn || !nextBtn || !epBadge) return;
  if (linkQueue.length === 0) { prevBtn.disabled = true; nextBtn.disabled = true; epBadge.classList.remove("visible"); return; }
  if (selectedQueueIndex < 0 || selectedQueueIndex >= linkQueue.length) selectedQueueIndex = 0;
  prevBtn.disabled = isRunning || selectedQueueIndex <= 0;
  nextBtn.disabled = isRunning || selectedQueueIndex >= linkQueue.length - 1;
  epBadge.textContent = "#" + (selectedQueueIndex + 1) + "/" + linkQueue.length;
  epBadge.classList.add("visible");
}

function renderLangPopovers() {
  const srcMenu = byId("sourceLangMenu"), tgtMenu = byId("targetLangMenu");
  if (!srcMenu || !tgtMenu) return;
  srcMenu.innerHTML = SOURCE_LANG_OPTIONS.map((opt) =>
    `<button type="button" class="${opt.code === selectedSourceLang ? "lang-pop-item active" : "lang-pop-item"}" onclick="event.stopPropagation();selectSourceLanguage('${opt.code}')">${escapeHtml(opt.label)}</button>`
  ).join("");
  tgtMenu.innerHTML = TARGET_LANG_OPTIONS.map((opt) =>
    `<button type="button" class="${opt.value === selectedTargetLang ? "lang-pop-item active" : "lang-pop-item"}" onclick="event.stopPropagation();selectTargetLanguage('${opt.value.replace(/'/g, "\\'")}')">${escapeHtml(opt.label)}</button>`
  ).join("");
  const srcObj = SOURCE_LANG_OPTIONS.find((o) => o.code === selectedSourceLang) || SOURCE_LANG_OPTIONS[0];
  const tgtObj = TARGET_LANG_OPTIONS.find((o) => o.value === selectedTargetLang) || TARGET_LANG_OPTIONS[0];
  if (byId("sourceLangBtn")) byId("sourceLangBtn").textContent = srcObj.chip;
  if (byId("targetLangBtn")) byId("targetLangBtn").textContent = tgtObj.label;
}

function selectSourceLanguage(nextSrc) { selectedSourceLang = nextSrc; closeAllLangPopovers(); renderLangPopovers(); saveAllSettings(true); }
function selectTargetLanguage(nextTgt) { selectedTargetLang = nextTgt; closeAllLangPopovers(); renderLangPopovers(); saveAllSettings(true); }
function closeAllLangPopovers() { openLangKind = null; byId("sourceLangMenu")?.classList.remove("open"); byId("targetLangMenu")?.classList.remove("open"); }
function toggleLangPopover(kind) {
  if (openLangKind === kind) { closeAllLangPopovers(); return; }
  closeAllLangPopovers();
  const m = byId(kind === "source" ? "sourceLangMenu" : "targetLangMenu");
  if (m) { m.classList.add("open"); openLangKind = kind; }
}

function toggleDrawer(open) {
  closeAllLangPopovers();
  byId("navDrawer")?.classList.toggle("open", Boolean(open));
  byId("drawerBackdrop")?.classList.toggle("open", Boolean(open));
}

function switchTab(tabKey, btnEl, skipSave) {
  closeAllLangPopovers();
  const valid = ["player", "playerSetting", "aiPipeline", "extractorCookies"];
  activeTabKey = valid.includes(tabKey) ? tabKey : "player";
  document.querySelectorAll(".tab-view").forEach((el) => el.classList.remove("active"));
  document.querySelectorAll(".nav-item").forEach((el) => el.classList.remove("active"));
  byId("tab-" + activeTabKey)?.classList.add("active");
  (btnEl || document.querySelector('#navDrawer .nav-item[data-tab="' + activeTabKey + '"]'))?.classList.add("active");
  if (activeTabKey !== "extractorCookies") hideWorkerUrlField();
  toggleDrawer(false);
  if (!skipSave) saveAllSettings(true);
}

function hideWorkerUrlField() {
  if (workerHideTimer) { clearTimeout(workerHideTimer); workerHideTimer = null; }
  byId("workerSecretGroup")?.classList.remove("revealed");
}

function revealWorkerUrlField() {
  const grp = byId("workerSecretGroup");
  if (!grp) return;
  grp.classList.add("revealed");
  if (workerHideTimer) clearTimeout(workerHideTimer);
  workerHideTimer = setTimeout(() => { hideWorkerUrlField(); }, WORKER_AUTO_HIDE_MS);
}

function handleProSecretTap() {
  const now = performance.now();
  proTapTimestamps = proTapTimestamps.filter((ts) => (now - ts) <= PRO_TAP_WINDOW_MS);
  proTapTimestamps.push(now);
  if (proTapTimestamps.length >= PRO_TAP_REQUIRED) {
    proTapTimestamps = [];
    revealWorkerUrlField();
    switchTab("extractorCookies", document.querySelector('.nav-item[data-tab="extractorCookies"]'));
  }
}

function getSourceLanguageConfig() {
  return SOURCE_LANG_OPTIONS.find((o) => o.code === selectedSourceLang) || SOURCE_LANG_OPTIONS[0];
}

function startTimer() {
  stopTimer(); startTimeMs = performance.now();
  timerHandle = setInterval(() => {
    if (byId("elapsedLabel")) byId("elapsedLabel").textContent = ((performance.now() - startTimeMs) / 1000).toFixed(1) + "s";
  }, 200);
}

function stopTimer() {
  if (timerHandle) { clearInterval(timerHandle); timerHandle = null; }
  if (startTimeMs > 0 && byId("elapsedLabel")) byId("elapsedLabel").textContent = ((performance.now() - startTimeMs) / 1000).toFixed(1) + "s";
}

function updateQueueMeta() {
  if (byId("queueMetaText")) {
    byId("queueMetaText").textContent =
      "Queue: " + linkQueue.length + "/" + MAX_QUEUE_LINKS + " · Total " + formatClock(currentMediaDuration) + "/25:00 · Stream <= 250MB · Local <= 450MB";
  }
}

function setBusyState(busy) {
  isRunning = Boolean(busy);
  if (byId("btnAiTranslate")) byId("btnAiTranslate").disabled = isRunning;
  if (byId("btnTestApis")) byId("btnTestApis").disabled = isRunning;
  if (byId("btnCancelRun")) byId("btnCancelRun").disabled = !isRunning;
  if (byId("btnSaveFullOrigAudio")) byId("btnSaveFullOrigAudio").disabled = isRunning || !currentMediaFile;
  updatePlayerQueueNavState();
}

function cancelActivePipeline() {
  autoChainEnabled = false; advancingQueueLock = false; cancelToken += 1;
  stopTimer(); setBusyState(false); setReadyStatus("Cancelled by user.", "err");
}

function triggerAutoPlayVideo(token) {
  if (token !== cancelToken) return;
  const p = byId("mainVideoPlayer");
  if (p && p.src) { p.currentTime = 0; p.play().catch(() => {}); refreshSubtitleAtCurrentTime(); }
}

function syncFontColorFromPreset() {
  const sel = byId("subFontColorSelect"), picker = byId("subFontColorPicker");
  if (sel && picker && sel.value !== "custom") picker.value = sel.value;
}

function syncFontColorFromPicker() {
  const sel = byId("subFontColorSelect"), picker = byId("subFontColorPicker");
  if (!sel || !picker) return;
  const val = picker.value.toLowerCase();
  const match = Array.from(sel.options).find((o) => o.value.toLowerCase() === val);
  sel.value = match ? match.value : "custom";
}

function applyPlayerPrefs() {
  const sz = Math.max(11, Math.min(28, Number(byId("subFontSizeInput")?.value) || 14));
  const mode = byId("subDisplayMode")?.value || "dual";
  const fontColor = byId("subFontColorPicker")?.value || "#ffffff";
  const fontFamily = byId("myFontFamilySelect")?.value || DEFAULT_MY_FONT;
  const bgRgb = byId("subBgColorSelect")?.value || "0, 0, 0";
  const opacityPct = Math.max(0, Math.min(100, Number(byId("subBgOpacityRange")?.value) || 85));
  const bottomPx = Math.max(10, Math.min(150, Number(byId("subBottomOffsetRange")?.value) || 58));
  const rawOffset = Number(byId("subTimingOffsetRange")?.value);
  subtitleTimingOffsetSec = Number.isFinite(rawOffset) ? Math.max(-5, Math.min(15, Number(rawOffset.toFixed(1)))) : 0;

  const bgCss = "rgba(" + bgRgb + ", " + (opacityPct / 100).toFixed(2) + ")";
  document.documentElement.style.setProperty("--my-font", fontFamily);
  const overlay = byId("videoSubOverlay"), myEl = byId("overlayLineMy"), origEl = byId("overlayLineOrig");
  if (overlay) overlay.style.bottom = bottomPx + "px";
  if (myEl) { myEl.style.fontSize = sz + "px"; myEl.style.color = fontColor; myEl.style.fontFamily = fontFamily; myEl.style.backgroundColor = bgCss; }
  if (origEl) {
    origEl.style.fontFamily = fontFamily;
    origEl.style.backgroundColor = "rgba(" + bgRgb + ", " + (Math.min(100, opacityPct + 5) / 100).toFixed(2) + ")";
    origEl.classList.toggle("hidden", mode !== "dual");
  }
  if (byId("subBgOpacityLabel")) byId("subBgOpacityLabel").textContent = opacityPct + "%";
  if (byId("subBottomOffsetLabel")) byId("subBottomOffsetLabel").textContent = bottomPx + "px";
  if (byId("subTimingOffsetLabel")) byId("subTimingOffsetLabel").textContent = formatSignedSec(subtitleTimingOffsetSec);

  if (rawTranslatedSubtitles.length > 0) {
    mergedSubtitles = applyTimingOffsetAndSanitize(rawTranslatedSubtitles, subtitleTimingOffsetSec);
    if (byId("btnExportSrt")) byId("btnExportSrt").disabled = mergedSubtitles.length === 0;
  }
  refreshSubtitleAtCurrentTime();
}

function loadAllSettings() {
  hideWorkerUrlField();
  try {
    const d = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
    if (Array.isArray(d.fourSlots) && d.fourSlots.length === 4) {
      fourSlots = DEFAULT_FOUR_SLOTS.map((def, i) => {
        const merged = { ...def, ...d.fourSlots[i], slot: i + 1, role: def.role, label: def.label };
        if (merged.role.includes("translate") && merged.provider === "groq") merged.provider = "gemini";
        if (!merged.role.includes("translate") && merged.provider === "gemini") merged.provider = "groq";
        return merged;
      });
    }
    if (typeof d.whisperTemp === "number") setElValue("whisperTempInput", d.whisperTemp);
    if (d.sttFallbackMode) setElValue("sttFallbackModeSelect", d.sttFallbackMode);
    if (typeof d.whisperExtraPrompt === "string") setElValue("whisperExtraPromptInput", d.whisperExtraPrompt);
    if (d.sourceLang && SOURCE_LANG_OPTIONS.some((o) => o.code === d.sourceLang)) selectedSourceLang = d.sourceLang;
    if (d.targetLang && TARGET_LANG_OPTIONS.some((o) => o.value === d.targetLang)) selectedTargetLang = d.targetLang;
    if (typeof d.userManualChunkOverride === "boolean") userManualChunkOverride = d.userManualChunkOverride;
    if (d.chunkSec) setElValue("chunkDurationSec", d.chunkSec);
    setElValue("glossaryInput", d.glossaryText);
    if (d.subFontSize) setElValue("subFontSizeInput", d.subFontSize);
    if (d.subDisplayMode) setElValue("subDisplayMode", d.subDisplayMode);
    if (d.subFontColor) { setElValue("subFontColorPicker", d.subFontColor); syncFontColorFromPicker(); }
    if (d.myFontFamily && byId("myFontFamilySelect")) byId("myFontFamilySelect").value = d.myFontFamily;
    if (d.subBgColor) setElValue("subBgColorSelect", d.subBgColor);
    if (typeof d.subBgOpacity === "number") setElValue("subBgOpacityRange", d.subBgOpacity);
    if (typeof d.subBottomOffset === "number") setElValue("subBottomOffsetRange", d.subBottomOffset);
    if (typeof d.timingOffsetSec === "number") setElValue("subTimingOffsetRange", d.timingOffsetSec);
    if (typeof d.skipSilence === "boolean") setElChecked("chkSkipSilence", d.skipSilence);
    if (d.workerUrl) setElValue("workerEndpointInput", d.workerUrl);
    setElValue("cookiesTextInput", d.cookiesText);
    if (Array.isArray(d.linkQueue)) linkQueue = d.linkQueue.filter((u) => typeof u === "string" && u.trim()).slice(0, MAX_QUEUE_LINKS);
    if (typeof d.manualQueueSelection === "boolean") manualQueueSelection = d.manualQueueSelection;
    selectedQueueIndex = typeof d.selectedQueueIndex === "number" ? Math.max(0, Math.min(Math.max(0, linkQueue.length - 1), d.selectedQueueIndex)) : 0;
    if (d.savedLinkTranslations && typeof d.savedLinkTranslations === "object") savedLinkTranslations = d.savedLinkTranslations;
    if (typeof d.linkInputVal === "string") setElValue("linkInputBox", d.linkInputVal);
    if (typeof d.lastMediaLabel === "string") lastMediaLabel = d.lastMediaLabel;
    if (typeof d.lastPlaybackKey === "string") lastPlaybackKey = d.lastPlaybackKey;
    if (typeof d.lastPlaybackTime === "number") lastPlaybackTime = d.lastPlaybackTime;
    if (typeof d.activeTab === "string") activeTabKey = d.activeTab;
  } catch (e) {}

  hideWorkerUrlField();
  renderFourSlotsUi();
  renderLangPopovers();
  renderLinkChips();
  updateMediaBadgeText();
  applyPlayerPrefs();
  switchTab(activeTabKey, null, true);
}

function saveAllSettings(silent) {
  const pruned = {};
  for (let i = 0; i < linkQueue.length; i++) {
    if (savedLinkTranslations[linkQueue[i]]) pruned[linkQueue[i]] = savedLinkTranslations[linkQueue[i]];
  }
  savedLinkTranslations = pruned;

  const payload = {
    activeTab: activeTabKey || "player",
    fourSlots: fourSlots.map((s) => ({
      slot: s.slot, role: s.role, label: s.label,
      provider: s.role.includes("translate")
        ? (s.provider === "groq" ? "gemini" : s.provider)
        : (s.provider === "gemini" ? "groq" : s.provider),
      model: s.model,
      apiKey: (s.apiKey || "").trim(),
      backupApiKey: (s.backupApiKey || "").trim()
    })),
    whisperTemp: Math.max(0, Math.min(1, Number(getElValue("whisperTempInput", "0")) || 0)),
    sttFallbackMode: getElValue("sttFallbackModeSelect", "auto_suspicious"),
    whisperExtraPrompt: getElValue("whisperExtraPromptInput", ""),
    sourceLang: selectedSourceLang,
    targetLang: selectedTargetLang,
    userManualChunkOverride,
    chunkSec: Number(getElValue("chunkDurationSec", "90")) || 90,
    glossaryText: getElValue("glossaryInput"),
    subFontSize: Number(getElValue("subFontSizeInput", "14")) || 14,
    subDisplayMode: getElValue("subDisplayMode", "dual"),
    subFontColor: getElValue("subFontColorPicker", "#ffffff") || "#ffffff",
    myFontFamily: getElValue("myFontFamilySelect", DEFAULT_MY_FONT),
    subBgColor: getElValue("subBgColorSelect", "0, 0, 0"),
    subBgOpacity: Number(getElValue("subBgOpacityRange", "85")) || 85,
    subBottomOffset: Number(getElValue("subBottomOffsetRange", "58")) || 58,
    timingOffsetSec: subtitleTimingOffsetSec,
    skipSilence: Boolean(byId("chkSkipSilence")?.checked),
    workerUrl: getElValue("workerEndpointInput").trim(),
    cookiesText: getElValue("cookiesTextInput"),
    linkQueue: linkQueue.slice(0, MAX_QUEUE_LINKS),
    selectedQueueIndex,
    manualQueueSelection,
    savedLinkTranslations,
    linkInputVal: getElValue("linkInputBox"),
    lastMediaLabel,
    lastPlaybackKey,
    lastPlaybackTime
  };
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(payload)); } catch (e) {}
  if (!silent) { setReadyStatus("Settings saved.", "ok"); logLine("Saved 5-key / 4-slot settings."); }
}

async function testAllConfiguredApis() {
  if (isRunning) return;
  saveAllSettings(false);
  const tests = [];
  fourSlots.forEach((s) => {
    if ((s.apiKey || "").trim()) tests.push({ name: s.label + " Primary", provider: s.provider, model: s.model, key: s.apiKey.trim() });
    if ((s.backupApiKey || "").trim()) tests.push({ name: s.label + " Backup", provider: s.provider, model: s.model, key: s.backupApiKey.trim() });
  });

  if (tests.length === 0) { setReadyStatus("No API keys entered.", "err"); return; }
  setBusyState(true);
  setReadyStatus("Testing " + tests.length + " API key(s)...", "busy");
  let ok = 0;
  for (const t of tests) {
    try {
      if (t.provider === "groq") {
        const res = await fetch("https://api.groq.com/openai/v1/models/" + encodeURIComponent(t.model), {
          headers: { Authorization: "Bearer " + t.key }
        });
        if (!res.ok) throw new Error("HTTP " + res.status);
      } else if (t.provider === "gemini") {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(t.model)}:generateContent?key=${encodeURIComponent(t.key)}`;
        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ contents: [{ parts: [{ text: "hi" }] }], generationConfig: { maxOutputTokens: 8, temperature: 0 } })
        });
        if (!res.ok) throw new Error("HTTP " + res.status);
      } else {
        const res = await fetch("https://api.openai.com/v1/models", { headers: { Authorization: "Bearer " + t.key } });
        if (!res.ok) throw new Error("HTTP " + res.status);
      }
      ok++;
      logLine(`${t.name} (${t.provider}/${t.model}): OK`);
    } catch (err) {
      logLine(`${t.name} (${t.provider}/${t.model}): FAIL (${err.message})`);
    }
  }
  setBusyState(false);
  setReadyStatus(`API test: ${ok}/${tests.length} working.`, ok === tests.length ? "ok" : "err");
}

function parseManualGlossary() {
  const map = new Map();
  for (const line of getElValue("glossaryInput").split(/\r?\n/)) {
    const idx = line.indexOf("=");
    if (idx <= 0) continue;
    const left = line.slice(0, idx).trim(), right = line.slice(idx + 1).trim();
    if (left && right) map.set(left.toLowerCase(), { src: left, dst: right });
  }
  return map;
}

function buildGlossaryPromptSlice(glossaryMap, linesText) {
  if (!glossaryMap || glossaryMap.size === 0) return "";
  const hay = String(linesText || "").toLowerCase(), hits = [];
  glossaryMap.forEach((item) => {
    if (hits.length < 40 && (hay.includes(item.src.toLowerCase()) || hay.includes(item.dst.toLowerCase()))) {
      hits.push(item.src + "=" + item.dst);
    }
  });
  if (hits.length === 0) glossaryMap.forEach((item) => { if (hits.length < 25) hits.push(item.src + "=" + item.dst); });
  return hits.length > 0 ? "Mandatory Terms: " + hits.join(" | ") + "\n" : "";
}

function findFirstDuplicateIndex(url, currentIdx) {
  for (let i = 0; i < currentIdx; i++) if (linkQueue[i] === url) return i;
  return -1;
}

function renderLinkChips() {
  const box = byId("linkQueueChips");
  if (!box) return;
  if (linkQueue.length === 0) selectedQueueIndex = 0;
  else if (selectedQueueIndex < 0 || selectedQueueIndex >= linkQueue.length) selectedQueueIndex = 0;

  box.innerHTML = linkQueue.map((url, idx) => {
    const isActive = idx === selectedQueueIndex;
    const hasSaved = Boolean(savedLinkTranslations[url]?.rawSubs?.length > 0);
    const dupOfIdx = findFirstDuplicateIndex(url, idx);
    const cls = ["q-chip"];
    if (hasSaved) cls.push("translated");
    if (dupOfIdx !== -1) cls.push("duplicate");
    if (isActive) cls.push("active");
    return `<div class="${cls.join(" ")}" onclick="activateQueueIndex(${idx},{translateIfNew:false,autoPlay:true,manualSelect:true})">
      ${hasSaved ? '<span class="q-chip-dot"></span>' : ""}
      <span>#${idx + 1} ${escapeHtml(url.slice(0, 24) + (url.length > 24 ? "..." : ""))}</span>
      ${dupOfIdx !== -1 ? `<span class="q-dup-badge">Dup #${dupOfIdx + 1}</span>` : ""}
      <button type="button" onclick="event.stopPropagation();removeQueueIndex(${idx})">&#10005;</button>
    </div>`;
  }).join("");
  if (byId("linkInputBox")) byId("linkInputBox").placeholder = "#" + (linkQueue.length + 1) + " Link (TikTok / FB / URL / Direct MP4)";
  updateQueueMeta(); updatePlayerQueueNavState();
}

function removeQueueIndex(rmIdx) {
  const removed = linkQueue[rmIdx];
  if (removed) {
    delete savedLinkTranslations[removed];
    if (sessionBlobByUrl[removed]) { try { URL.revokeObjectURL(sessionBlobByUrl[removed]); } catch (e) {} delete sessionBlobByUrl[removed]; }
  }
  linkQueue.splice(rmIdx, 1);
  if (linkQueue.length === 0) { selectedQueueIndex = 0; manualQueueSelection = false; }
  else if (!manualQueueSelection) selectedQueueIndex = 0;
  else if (selectedQueueIndex >= linkQueue.length) selectedQueueIndex = linkQueue.length - 1;
  renderLinkChips(); updateMediaBadgeText(); saveAllSettings(true);
}

async function activateQueueIndex(idx, opts) {
  if (isRunning || idx < 0 || idx >= linkQueue.length) return;
  const url = linkQueue[idx];
  selectedQueueIndex = idx;
  if (opts?.manualSelect || opts?.fromAutoChain) manualQueueSelection = true;
  if (currentMediaFile) { currentMediaFile = null; currentMediaKey = ""; }
  renderLinkChips(); updateMediaBadgeText(); saveAllSettings(true);

  const saved = savedLinkTranslations[url];
  if (saved?.rawSubs?.length > 0) {
    rawTranslatedSubtitles = saved.rawSubs.slice();
    mergedSubtitles = applyTimingOffsetAndSanitize(rawTranslatedSubtitles, subtitleTimingOffsetSec);
    if (byId("btnExportSrt")) byId("btnExportSrt").disabled = mergedSubtitles.length === 0;
    if (sessionBlobByUrl[url] && byId("mainVideoPlayer")) {
      byId("mainVideoPlayer").src = sessionBlobByUrl[url]; setPlayerHasMedia(true);
      if (opts?.autoPlay !== false) { byId("mainVideoPlayer").currentTime = 0; byId("mainVideoPlayer").play().catch(() => {}); }
    }
    refreshSubtitleAtCurrentTime();
    setReadyStatus("Loaded saved #" + (idx + 1) + " (" + mergedSubtitles.length + " lines).", "ok");
    return;
  }
  if (opts?.translateIfNew) {
    if (opts?.fromAutoChain) autoChainEnabled = true;
    await runOnlineLinkPipeline(url, { autoPlay: opts?.autoPlay !== false });
  }
}

function stepQueueSelection(delta) {
  if (isRunning || linkQueue.length === 0) return;
  const nextIdx = selectedQueueIndex + delta;
  if (nextIdx >= 0 && nextIdx < linkQueue.length) activateQueueIndex(nextIdx, { translateIfNew: true, autoPlay: true, manualSelect: true });
}

async function handleQueueVideoEnded() {
  if (isRunning || advancingQueueLock || currentMediaFile || linkQueue.length === 0) return;
  const nextIdx = selectedQueueIndex + 1;
  if (nextIdx >= linkQueue.length) { autoChainEnabled = false; setReadyStatus("Finished all " + linkQueue.length + " queued item(s).", "ok"); return; }
  advancingQueueLock = true;
  try { await activateQueueIndex(nextIdx, { translateIfNew: true, autoPlay: true, fromAutoChain: true, manualSelect: true }); }
  finally { advancingQueueLock = false; }
}

function addLinkToQueue() {
  const inp = byId("linkInputBox");
  if (!inp) return;
  const val = inp.value.trim();
  if (!val) { setReadyStatus("Enter a link first.", "err"); inp.focus(); return; }
  if (linkQueue.length >= MAX_QUEUE_LINKS) { setReadyStatus("Queue limit reached.", "err"); return; }
  const dupIdx = linkQueue.indexOf(val);
  linkQueue.push(val);
  if (!manualQueueSelection) selectedQueueIndex = 0;
  inp.value = "";
  renderLinkChips(); updateMediaBadgeText(); saveAllSettings(true);
  setReadyStatus(dupIdx !== -1 ? `Duplicate link #${linkQueue.length} (matches #${dupIdx + 1}).` : `Added link #${linkQueue.length}.`, dupIdx !== -1 ? "err" : "ok");
  inp.focus();
}

function clearLinksQueue() {
  autoChainEnabled = false; manualQueueSelection = false;
  Object.keys(sessionBlobByUrl).forEach((k) => { try { URL.revokeObjectURL(sessionBlobByUrl[k]); } catch (e) {} });
  sessionBlobByUrl = {}; savedLinkTranslations = {}; linkQueue = []; selectedQueueIndex = 0;
  setElValue("linkInputBox", ""); renderLinkChips(); updateMediaBadgeText(); saveAllSettings(true);
  setReadyStatus("Links cleared.", "ok");
}

async function importLinksFromTxt(e) {
  const f = e?.target?.files?.[0]; if (e?.target) e.target.value = ""; if (!f) return;
  const lines = (await f.text()).split(/\r?\n/).map((s) => s.trim()).filter((s) => /^https?:\/\//i.test(s));
  const seen = new Set(linkQueue);
  let added = 0, dups = 0;
  for (const u of lines) {
    if (linkQueue.length >= MAX_QUEUE_LINKS) break;
    if (seen.has(u)) dups++;
    seen.add(u); linkQueue.push(u); added++;
  }
  if (!manualQueueSelection && linkQueue.length > 0) selectedQueueIndex = 0;
  renderLinkChips(); updateMediaBadgeText(); saveAllSettings(true);
  setReadyStatus(`Loaded ${added} link(s)${dups > 0 ? ` (${dups} duplicate)` : ""}.`, dups > 0 ? "err" : "ok");
}

function cleanupChunksAndSubtitles() {
  audioChunks = []; rawTranslatedSubtitles = []; mergedSubtitles = []; loadedSrtFileName = "";
  activeGlossaryMap = parseManualGlossary();
  if (byId("btnExportSrt")) byId("btnExportSrt").disabled = true;
  byId("videoSubOverlay")?.classList.remove("visible");
}

function clearLocalMediaOnly() {
  autoChainEnabled = false; cancelToken += 1; stopTimer(); cleanupChunksAndSubtitles(); setProgressPct(0);
  if (currentMediaUrl) { try { URL.revokeObjectURL(currentMediaUrl); } catch (e) {} currentMediaUrl = null; }
  currentMediaFile = null; currentMediaDuration = 0; currentMediaKey = ""; lastMediaLabel = ""; lastPlaybackKey = ""; lastPlaybackTime = 0;
  const p = byId("mainVideoPlayer"); if (p) { p.pause(); p.removeAttribute("src"); p.load(); }
  setPlayerHasMedia(false); updateMediaBadgeText(); updateQueueMeta(); saveAllSettings(true); setBusyState(false); setReadyStatus("Ready", "ok");
}

function clearPlayerAll() { clearLinksQueue(); clearLocalMediaOnly(); }

function applyRotateClasses() {
  const frame = byId("playerFrame"); if (!frame) return;
  const deg = ROTATE_CYCLE[rotateCycleIdx % ROTATE_CYCLE.length];
  frame.classList.remove("rot-90", "rot-neg90");
  if (deg === 90) frame.classList.add("rot-90");
  if (deg === -90) frame.classList.add("rot-neg90");
  if (byId("btnRotatePlayer")) byId("btnRotatePlayer").textContent = deg === 0 ? "Rotate" : `Rotate (${deg}°)`;
  refreshSubtitleAtCurrentTime();
}

function toggleRotatePlayer() { rotateCycleIdx = (rotateCycleIdx + 1) % ROTATE_CYCLE.length; applyRotateClasses(); }
function toggleFullViewPlayer() {
  const frame = byId("playerFrame"); if (!frame) return;
  const isFs = Boolean(document.fullscreenElement || document.webkitFullscreenElement || frame.classList.contains("pseudo-fullscreen"));
  if (!isFs) {
    const req = frame.requestFullscreen || frame.webkitRequestFullscreen;
    if (req) Promise.resolve(req.call(frame)).catch(() => frame.classList.add("pseudo-fullscreen"));
    else frame.classList.add("pseudo-fullscreen");
  } else {
    frame.classList.remove("pseudo-fullscreen");
    const exit = document.exitFullscreen || document.webkitExitFullscreen;
    if ((document.fullscreenElement || document.webkitFullscreenElement) && exit) Promise.resolve(exit.call(document)).catch(() => {});
  }
}

async function onLocalVideoPicked(e) { const f = e?.target?.files?.[0]; if (e?.target) e.target.value = ""; if (f) await loadLocalMediaFile(f, "video"); }
async function onLocalAudioPicked(e) { const f = e?.target?.files?.[0]; if (e?.target) e.target.value = ""; if (f) await loadLocalMediaFile(f, "audio"); }

async function loadLocalMediaFile(file, kind) {
  autoChainEnabled = false;
  const prevRaw = rawTranslatedSubtitles.slice(), prevMerged = mergedSubtitles.slice(), prevSrtName = loadedSrtFileName;
  cancelToken += 1; stopTimer(); cleanupChunksAndSubtitles(); setProgressPct(0);
  if (prevMerged.length > 0) { rawTranslatedSubtitles = prevRaw; mergedSubtitles = prevMerged; loadedSrtFileName = prevSrtName; if (byId("btnExportSrt")) byId("btnExportSrt").disabled = false; }
  if (currentMediaUrl) { try { URL.revokeObjectURL(currentMediaUrl); } catch (e) {} }
  currentMediaFile = file; currentMediaKey = buildMediaCacheKey(file, kind); lastMediaLabel = file.name + " (" + formatBytes(file.size) + ")";
  currentMediaUrl = URL.createObjectURL(file);
  const player = byId("mainVideoPlayer"); if (player) { player.pause(); player.src = currentMediaUrl; }
  setPlayerHasMedia(true); updateMediaBadgeText(); setBusyState(false);

  const dur = player ? await new Promise((resolve) => {
    player.addEventListener("loadedmetadata", () => resolve(Number.isFinite(player.duration) ? player.duration : 0), { once: true });
    player.addEventListener("error", () => resolve(0), { once: true });
  }) : 0;
  currentMediaDuration = dur; applyAutoChunkByDuration(dur, file.name); updateQueueMeta(); refreshSubtitleAtCurrentTime();
  setReadyStatus(mergedSubtitles.length > 0 ? `Loaded video + SRT (${mergedSubtitles.length} lines).` : "Loaded. Tap AI Translate or Load .SRT.", "ok");
}

function parseSrtTimestampToSec(ts) {
  const m = String(ts || "").trim().match(/^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})$/);
  if (!m) return null;
  return (Number(m[1]) || 0) * 3600 + (Number(m[2]) || 0) * 60 + (Number(m[3]) || 0) + (Number(m[4].padEnd(3, "0").slice(0, 3)) || 0) / 1000;
}

function parseSrtContent(raw) {
  const blocks = String(raw || "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").split(/\n{2,}/);
  const out = [];
  for (const b of blocks) {
    const lines = b.split("\n").map((l) => l.trim()).filter(Boolean);
    if (lines.length < 2) continue;
    const tlIdx = !lines[0].includes("-->") && lines[1]?.includes("-->") ? 1 : 0;
    if (!lines[tlIdx]?.includes("-->")) continue;
    const [a, bPart] = lines[tlIdx].split("-->");
    const s = parseSrtTimestampToSec(a), e = parseSrtTimestampToSec((bPart || "").split(/\s+/)[0]);
    if (s === null || e === null) continue;
    const txtLines = lines.slice(tlIdx + 1);
    if (txtLines.length > 0) out.push({ start: s, end: Math.max(s + 0.3, e), myText: txtLines[0], origText: txtLines.slice(1).join(" ") });
  }
  return out;
}

async function onLocalSrtPicked(e) {
  const f = e?.target?.files?.[0]; if (e?.target) e.target.value = ""; if (!f) return;
  const items = parseSrtContent(await f.text());
  if (!items.length) { setReadyStatus("Invalid or empty .SRT file.", "err"); return; }
  rawTranslatedSubtitles = items.slice();
  mergedSubtitles = applyTimingOffsetAndSanitize(rawTranslatedSubtitles, subtitleTimingOffsetSec);
  loadedSrtFileName = f.name;
  if (byId("btnExportSrt")) byId("btnExportSrt").disabled = false;
  updateMediaBadgeText(); refreshSubtitleAtCurrentTime();
  setReadyStatus(`Loaded SRT (${mergedSubtitles.length} lines).`, "ok");
}

async function handleMainAiTranslate() {
  if (isRunning) return;
  if (currentMediaFile) { autoChainEnabled = false; await runMediaPipeline(currentMediaFile, "local", currentMediaKey || buildMediaCacheKey(currentMediaFile, "local"), null, { autoPlay: true }); return; }
  if (linkQueue.length > 0) {
    const idx = manualQueueSelection ? Math.max(0, Math.min(linkQueue.length - 1, selectedQueueIndex)) : 0;
    selectedQueueIndex = idx; renderLinkChips(); updateMediaBadgeText(); autoChainEnabled = true;
    await runOnlineLinkPipeline(linkQueue[idx], { autoPlay: true }); return;
  }
  const direct = getElValue("linkInputBox").trim();
  if (!direct) { setReadyStatus("Select a Local Video/Audio file or enter a Link first.", "err"); return; }
  await runOnlineLinkPipeline(direct, { autoPlay: true });
}

function computeRms(arr) {
  if (!arr || !arr.length) return 0;
  let sum = 0, cnt = 0;
  const step = Math.max(1, Math.floor(arr.length / 4000));
  for (let i = 0; i < arr.length; i += step) { sum += arr[i] * arr[i]; cnt++; }
  return cnt > 0 ? Math.sqrt(sum / cnt) : 0;
}

function applyVoiceFocusHighPassAndNormalize(mono, sampleRate = TARGET_SAMPLE_RATE) {
  if (!mono || !mono.length) return mono;
  const rc = 1 / (2 * Math.PI * 95);
  const dt = 1 / sampleRate;
  const alpha = rc / (rc + dt);
  const hp = new Float32Array(mono.length);
  hp[0] = mono[0];
  for (let i = 1; i < mono.length; i++) {
    hp[i] = alpha * (hp[i - 1] + mono[i] - mono[i - 1]);
  }

  let peak = 0;
  for (let i = 0; i < hp.length; i++) {
    const abs = Math.abs(hp[i]);
    if (abs > peak) peak = abs;
  }
  if (peak > 0.01 && peak < 0.75) {
    const gain = Math.min(2.5, 0.75 / peak);
    for (let i = 0; i < hp.length; i++) {
      hp[i] = Math.max(-1, Math.min(1, hp[i] * gain));
    }
  }
  return hp;
}

function encodeMonoWavBlob(mono, rate) {
  const len = mono.length, dataSize = len * 2, buf = new ArrayBuffer(44 + dataSize), view = new DataView(buf);
  const wStr = (off, s) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
  wStr(0, "RIFF"); view.setUint32(4, 36 + dataSize, true); wStr(8, "WAVE"); wStr(12, "fmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  wStr(36, "data"); view.setUint32(40, dataSize, true);
  let off = 44;
  for (let i = 0; i < len; i++) {
    const v = Math.max(-1, Math.min(1, mono[i] || 0));
    view.setInt16(off, v < 0 ? v * 0x8000 : v * 0x7fff, true); off += 2;
  }
  return new Blob([buf], { type: "audio/wav" });
}

function linearDownsampleMono(mono, srcRate, dstRate) {
  if (srcRate === dstRate) return mono;
  const ratio = srcRate / dstRate, outLen = Math.max(1, Math.floor(mono.length / ratio)), out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio, idx = Math.floor(pos), frac = pos - idx;
    const a = mono[idx] || 0, b = mono[Math.min(mono.length - 1, idx + 1)] || 0;
    out[i] = a + (b - a) * frac;
  }
  return out;
}

async function extractChunkedMonoWavInMemory(fileOrBlob, chunkSec, token) {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) throw new Error("Web Audio API not supported.");
  setReadyStatus("Extracting clean 16kHz dialogue audio...", "busy");
  const arrBuf = await fileOrBlob.arrayBuffer();
  if (token !== cancelToken) throw new Error("Cancelled");
  const ctx = new AudioCtx();
  let decoded;
  try { decoded = await ctx.decodeAudioData(arrBuf); } finally { try { await ctx.close(); } catch (e) {} }
  if (token !== cancelToken) throw new Error("Cancelled");

  if (!currentMediaDuration || currentMediaDuration <= 0) { currentMediaDuration = decoded.duration || 0; updateQueueMeta(); }
  applyAutoChunkByDuration(decoded.duration, fileOrBlob.name);
  const effSec = Math.max(30, Math.min(300, Number(getElValue("chunkDurationSec", String(chunkSec || 90))) || chunkSec || 90));
  const planned = planAudioChunks(decoded.duration, effSec, 4);
  const srcRate = decoded.sampleRate, numCh = decoded.numberOfChannels || 1;
  const baseName = (fileOrBlob.name || "stream_media").replace(/\.[^/.]+$/, "");

  for (let c = 0; c < planned.length; c++) {
    if (token !== cancelToken) throw new Error("Cancelled");
    const p = planned[c];
    const sSample = Math.max(0, Math.floor(p.start * srcRate)), eSample = Math.min(decoded.length, Math.ceil(p.end * srcRate));
    const len = Math.max(1, eSample - sSample), mono = new Float32Array(len);
    for (let ch = 0; ch < numCh; ch++) {
      const chData = decoded.getChannelData(ch);
      for (let i = 0; i < len; i++) mono[i] += chData[sSample + i] / numCh;
    }
    const resampled = linearDownsampleMono(mono, srcRate, TARGET_SAMPLE_RATE);
    const processed = applyVoiceFocusHighPassAndNormalize(resampled, TARGET_SAMPLE_RATE);
    audioChunks.push({
      index: c, startSec: p.start, endSec: p.end,
      blob: encodeMonoWavBlob(processed, TARGET_SAMPLE_RATE),
      name: `${baseName}_part${String(c + 1).padStart(2, "0")}_16k.wav`,
      rms: computeRms(processed)
    });
    setProgressPct(5 + ((c + 1) / planned.length) * 20);
  }
}

function splitLongCueIntoSubCues(item, isBurmese) {
  const cleanedRaw = isBurmese
    ? cleanBurmeseText(sanitizeTranslatedLine(item.myText, "Burmese (Myanmar)"))
    : sanitizeTranslatedLine(item.myText, selectedTargetLang);
  if (!cleanedRaw || isKnownHallucinationText(cleanedRaw)) return [];

  const startBase = Number(item.start) || 0;
  const rawEnd = Number(item.end) || (startBase + 2.2);
  const clampedDur = Math.max(
    MIN_SUB_DURATION_SEC,
    Math.min(MAX_SUB_DURATION_SEC, rawEnd - startBase)
  );
  const endBase = startBase + clampedDur;
  const totalDur = endBase - startBase;

  let pieces = cleanedRaw.split(/\r?\n/).map((p) => p.trim()).filter(Boolean);
  if (pieces.length === 1 && cleanedRaw.length > 48) {
    const bySentence = cleanedRaw
      .split(/(?<=[။!?.?])\s*/)
      .map((p) => p.trim())
      .filter(Boolean);
    if (bySentence.length > 1) pieces = bySentence;
  }

  const finalPieces = [];
  for (const p of pieces) {
    if (p.length <= 52) {
      finalPieces.push(p);
    } else {
      const clauses = p.split(/(?<=[၊,;:])\s*/).map((c) => c.trim()).filter(Boolean);
      if (clauses.length > 1) finalPieces.push(...clauses);
      else finalPieces.push(p);
    }
  }

  if (finalPieces.length <= 1) {
    return [{
      start: Number(startBase.toFixed(3)),
      end: Number(endBase.toFixed(3)),
      origText: sanitizeSttLine(item.origText || ""),
      myText: cleanedRaw
    }];
  }

  const totalChars = finalPieces.reduce((acc, s) => acc + Math.max(1, s.length), 0);
  let cursor = startBase;
  return finalPieces.map((txt, idx) => {
    const weight = Math.max(1, txt.length) / totalChars;
    const dur = idx === finalPieces.length - 1
      ? Math.max(0.85, endBase - cursor)
      : Math.max(0.85, totalDur * weight);
    const s = cursor;
    const e = Math.min(endBase, s + dur);
    cursor = e;
    return {
      start: Number(s.toFixed(3)),
      end: Number(Math.max(s + 0.5, e).toFixed(3)),
      origText: idx === 0 ? sanitizeSttLine(item.origText || "") : "",
      myText: isBurmese ? cleanBurmeseText(txt) : txt
    };
  });
}

function applyTimingOffsetAndSanitize(baseList, offsetSec) {
  const shift = Number(offsetSec) || 0;
  const isBurmese = /burmese|myanmar/i.test(String(selectedTargetLang || ""));
  const expanded = [];

  for (const item of baseList) {
    const s = Math.max(0, Number(((Number(item.start) || 0) + shift).toFixed(3)));
    const rawDur = Math.max(
      MIN_SUB_DURATION_SEC,
      Math.min(MAX_SUB_DURATION_SEC, (Number(item.end) || (s + MIN_SUB_DURATION_SEC)) - (Number(item.start) || 0))
    );
    const e = Math.max(s + 0.5, Number((s + rawDur).toFixed(3)));
    const parts = splitLongCueIntoSubCues({ ...item, start: s, end: e }, isBurmese);
    expanded.push(...parts);
  }

  for (let i = 0; i < expanded.length - 1; i++) {
    const cur = expanded[i];
    const nxt = expanded[i + 1];
    if (cur.end > nxt.start) {
      cur.end = Number(Math.max(cur.start + 0.5, nxt.start - 0.1).toFixed(3));
    }
  }

  return expanded.filter((x) => x.myText && !isKnownHallucinationText(x.myText));
}

async function runMediaPipeline(fileOrBlob, sourceKind, mediaKey, originalLinkUrl, opts) {
  if (!fileOrBlob || isRunning) return;
  const [slot1, slot2, slot3, slot4] = fourSlots;
  const groqKeys = collectGroqSttKeys();
  const geminiKeys = collectGeminiTranslationKeys();

  if (groqKeys.length === 0) { setReadyStatus("Add Groq STT Key in Slot #1 / Backup.", "err"); return; }
  if (geminiKeys.length === 0) { setReadyStatus("Add Gemini Translate Key in Slot #3 / #4.", "err"); return; }

  saveAllSettings(true); cancelToken += 1; const token = cancelToken;
  const srcCfg = getSourceLanguageConfig();
  const tempVal = Math.max(0, Math.min(1, Number(getElValue("whisperTempInput", "0")) || 0));
  const extraPrompt = getElValue("whisperExtraPromptInput", "");
  const skipSilence = Boolean(byId("chkSkipSilence")?.checked);

  cleanupChunksAndSubtitles(); setBusyState(true); setProgressPct(2); startTimer();

  try {
    const baseChunkSec = Math.max(30, Math.min(300, Number(getElValue("chunkDurationSec", "90")) || 90));
    await extractChunkedMonoWavInMemory(fileOrBlob, baseChunkSec, token);
    if (token !== cancelToken) return;

    const flatRawSegments = [];
    for (let i = 0; i < audioChunks.length; i++) {
      if (token !== cancelToken) return;
      const ch = audioChunks[i];
      setReadyStatus(`STT chunk ${i + 1}/${audioChunks.length} (Groq · ${groqKeys.length} key(s))...`, "busy");
      if (skipSilence && ch.rms < SILENCE_RMS_THRESHOLD) {
        logLine(`Chunk #${i + 1} skipped (silent, rms=${ch.rms.toFixed(4)}).`);
      } else {
        const segs = await transcribeChunkWithSlots({
          chunk: ch,
          slot1,
          slot2,
          srcLangCfg: srcCfg,
          glossaryMap: activeGlossaryMap,
          tempVal,
          extraPrompt,
          checkCancelled: () => token !== cancelToken,
          logLine
        });
        const cleanSegs = [];
        let droppedInChunk = 0;
        for (const seg of (segs || [])) {
          const cleanedOrig = sanitizeSttLine(seg?.origText || "");
          if (!cleanedOrig || isKnownHallucinationText(cleanedOrig)) {
            droppedInChunk++;
            continue;
          }
          cleanSegs.push({ ...seg, origText: cleanedOrig });
        }
        if (droppedInChunk > 0) {
          logLine(`Chunk #${i + 1} filtered ${droppedInChunk} hallucinated/prompt-leak STT line(s).`);
        }
        logLine(`Chunk #${i + 1} STT (${cleanSegs.length} lines): ${cleanSegs.slice(0, 2).map((x) => x.origText).join(" / ").slice(0, 90)}`);
        flatRawSegments.push(...cleanSegs);
      }
      setProgressPct(25 + ((i + 1) / audioChunks.length) * 30);
    }

    const translatedAll = [];
    let recentContext = "";
    let batchCounter = 0;
    for (let s = 0; s < flatRawSegments.length; s += TRANSLATE_BATCH_SIZE) {
      if (token !== cancelToken) return;
      const batch = flatRawSegments.slice(s, s + TRANSLATE_BATCH_SIZE);
      const batchText = batch.map((b) => b.origText).join("\n");
      const glossarySlice = buildGlossaryPromptSlice(activeGlossaryMap, batchText);
      setReadyStatus(`Translating ${Math.min(flatRawSegments.length, s + batch.length)}/${flatRawSegments.length} lines (Gemini · ${geminiKeys.length} key(s))...`, "busy");
      const batchOut = await translateBatchWithSlots({
        segments: batch,
        glossarySlice,
        contextHint: recentContext,
        slot3,
        slot4,
        geminiKeys,
        batchIndex: batchCounter++,
        srcLangLabel: srcCfg.label,
        targetLang: selectedTargetLang,
        checkCancelled: () => token !== cancelToken,
        logLine
      });
      const cleanBatchOut = (batchOut || []).map((x) => {
        const sanitized = sanitizeTranslatedLine(x?.myText || "", selectedTargetLang);
        if (!sanitized || isKnownHallucinationText(sanitized)) return null;
        return { ...x, myText: sanitized };
      }).filter(Boolean);

      translatedAll.push(...cleanBatchOut);
      if (cleanBatchOut.length > 0) {
        recentContext = cleanBatchOut.slice(-2).map((x) => x.myText).join(" | ").slice(0, 120);
      }
      setProgressPct(55 + (Math.min(1, (s + batch.length) / Math.max(1, flatRawSegments.length)) * 40));
    }

    rawTranslatedSubtitles = translatedAll;
    mergedSubtitles = applyTimingOffsetAndSanitize(rawTranslatedSubtitles, subtitleTimingOffsetSec);
    if (originalLinkUrl && rawTranslatedSubtitles.length > 0) {
      savedLinkTranslations[originalLinkUrl] = { rawSubs: rawTranslatedSubtitles.slice(), savedAt: Date.now() };
      renderLinkChips(); saveAllSettings(true);
    }
    if (byId("btnExportSrt")) byId("btnExportSrt").disabled = mergedSubtitles.length === 0;
    setProgressPct(100); stopTimer();
    setReadyStatus(`Completed in ${((performance.now() - startTimeMs) / 1000).toFixed(1)}s · ${mergedSubtitles.length} lines.`, "ok");
    refreshSubtitleAtCurrentTime();
    if (opts?.autoPlay !== false) triggerAutoPlayVideo(token);
  } catch (err) {
    stopTimer();
    if (token === cancelToken && err?.message !== "Cancelled") {
      setReadyStatus("Error: " + (err.message || err), "err");
      logLine("Error: " + (err.message || err));
    }
  } finally {
    if (token === cancelToken) setBusyState(false);
  }
}

async function runOnlineLinkPipeline(url, opts) {
  const workerBase = getElValue("workerEndpointInput").trim().replace(/\/+$/, "");
  const cookiesVal = getElValue("cookiesTextInput").trim();
  cancelToken += 1; const token = cancelToken;
  setBusyState(true); setProgressPct(5); startTimer(); setReadyStatus("Extracting stream...", "busy");
  try {
    const blob = await fetchMediaBlobFromLink(url, { workerBase, cookiesVal, logLine });
    if (token !== cancelToken) return;
    const objUrl = URL.createObjectURL(blob); sessionBlobByUrl[url] = objUrl;
    if (byId("mainVideoPlayer")) byId("mainVideoPlayer").src = objUrl;
    setPlayerHasMedia(true); setBusyState(false);
    await runMediaPipeline(blob, "online", "link::" + url, url, opts);
  } catch (err) {
    stopTimer();
    if (token === cancelToken && err?.message !== "Cancelled") {
      setReadyStatus("Link error: " + err.message, "err");
      logLine("Link error: " + err.message);
    }
  } finally {
    if (token === cancelToken && isRunning) setBusyState(false);
  }
}

function persistPlaybackPosition() {
  const p = byId("mainVideoPlayer");
  if (p?.src) { lastPlaybackTime = Number((p.currentTime || 0).toFixed(2)); saveAllSettings(true); }
}

function refreshSubtitleAtCurrentTime() {
  const t = byId("mainVideoPlayer")?.currentTime || 0, overlay = byId("videoSubOverlay");
  if (!overlay) return;
  if (!mergedSubtitles.length) { overlay.classList.remove("visible"); return; }
  const seg = mergedSubtitles.find((s) => t >= s.start && t <= s.end);
  if (seg) {
    if (byId("overlayLineMy")) byId("overlayLineMy").textContent = seg.myText;
    if (byId("overlayLineOrig")) byId("overlayLineOrig").textContent = seg.origText || "";
    overlay.classList.add("visible");
  } else { overlay.classList.remove("visible"); }
}

async function saveFullOriginalAudioManual() {
  if (!currentMediaFile || isRunning) return;
  const a = document.createElement("a");
  a.href = URL.createObjectURL(currentMediaFile);
  a.download = currentMediaFile.name;
  a.click();
}

function exportSubtitlesSrt() {
  if (!mergedSubtitles.length) return;
  const srt = mergedSubtitles.map((seg, i) => `${i + 1}\n${formatSrtTime(seg.start)} --> ${formatSrtTime(seg.end)}\n${seg.myText}\n`).join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([srt], { type: "text/plain;charset=utf-8" }));
  a.download = ((currentMediaFile?.name || "subtitles").replace(/\.[^/.]+$/, "")) + "_translated.srt";
  a.click();
}

Object.assign(window, {
  toggleDrawer, switchTab, handleProSecretTap, hideWorkerUrlField, triggerFilePick,
  addLinkToQueue, importLinksFromTxt, clearLinksQueue, clearPlayerAll, removeQueueIndex,
  activateQueueIndex, stepQueueSelection, handleQueueVideoEnded, handleMainAiTranslate,
  onLocalVideoPicked, onLocalAudioPicked, onLocalSrtPicked, clearLocalMediaOnly,
  toggleLangPopover, selectSourceLanguage, selectTargetLanguage, saveFullOriginalAudioManual,
  cancelActivePipeline, toggleRotatePlayer, toggleFullViewPlayer, persistPlaybackPosition,
  refreshSubtitleAtCurrentTime, exportSubtitlesSrt, applyPlayerPrefs, syncFontColorFromPreset,
  syncFontColorFromPicker, saveAllSettings, testAllConfiguredApis, clearConsoleLog, copyConsoleLog
});

document.addEventListener("click", (ev) => { if (!ev?.target?.closest?.(".lang-pop-wrap")) closeAllLangPopovers(); });
loadAllSettings(); applyRotateClasses(); updateQueueMeta();
