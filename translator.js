// translator.js — Groq 3-Step Smart Dual-Pass STT + Gemini 3-Way Parallel Tiered Translation

const CJK_RE = /[\u4E00-\u9FFF]/;
const MYANMAR_CHAR_RE = /[\u1000-\u109F]/;
const BROKEN_MYANMAR_RE = /[\u25CC\uFFFD]|[\u102B-\u103E]{3,}|[\u1000-\u1021][\u103A][\u103B-\u103E]{2,}/;

export function cleanSttLine(text) {
  if (!text) return "";
  let cleaned = String(text)
    .replace(/<\|[^>]*\|>/g, " ")
    .replace(/\[[^\]]*(music|applause|laughter|bgm|sfx)[^\]]*\]/gi, " ")
    .replace(/\((music|applause|laughter|bgm|sfx)\)/gi, " ")
    .replace(/\u25CC/g, "")
    .replace(/\s+/g, " ")
    .trim();

  const blockedPatterns = [
    /^thank you for watching\.?$/i,
    /^subscribe to (my|our) channel\.?$/i,
    /^subtitles by .*/i,
    /^translated by .*/i,
    /^www\.\S+/i
  ];
  if (blockedPatterns.some((re) => re.test(cleaned))) {
    return "";
  }
  return cleaned;
}

export function cleanTargetText(text) {
  if (!text) return "";
  return String(text)
    .replace(/^\s*\[?\d+\]?\s*[:.\-–—)）]?\s*/u, "")
    .replace(/[\u200B-\u200D\uFEFF\u25CC]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeAndInspectTargetLine(line, targetLangCode = "my") {
  const cleaned = cleanTargetText(line);
  if (!cleaned) {
    return { text: "", needsRetranslate: false, hasBrokenGlyphs: false, hasSourceLeak: false };
  }

  let normalized = typeof cleaned.normalize === "function" ? cleaned.normalize("NFC") : cleaned;
  normalized = normalized
    .replace(/\u25CC/g, "")
    .replace(/\u103A\u103A+/g, "\u103A")
    .replace(/([\u102B-\u103E])\1{2,}/g, "$1$1")
    .replace(/\s+/g, " ")
    .trim();

  const hasBrokenGlyphs = BROKEN_MYANMAR_RE.test(normalized);
  const hasSourceLeak = targetLangCode === "my" && CJK_RE.test(normalized);
  const lacksTargetScript =
    targetLangCode === "my" &&
    !MYANMAR_CHAR_RE.test(normalized) &&
    !/^[0-9\s.,!?'"()\-–—:;/]+$/.test(normalized);

  if (hasBrokenGlyphs && targetLangCode === "my") {
    normalized = normalized
      .replace(/[\u25CC\uFFFD]/g, "")
      .replace(/([\u102B-\u103E])\1+/g, "$1")
      .replace(/([\u1000-\u1021])[\u1039][\u1000-\u102A]([\u1039][\u1000-\u102A])+/g, "$1\u1039\u1004\u103A")
      .trim();
  }

  const needsRetranslate = Boolean(hasBrokenGlyphs || hasSourceLeak || lacksTargetScript);
  return {
    text: normalized,
    needsRetranslate,
    hasBrokenGlyphs,
    hasSourceLeak
  };
}

export function sanitizeTranslatedLine(line, targetLangCode = "my") {
  const inspected = normalizeAndInspectTargetLine(line, targetLangCode);
  const cleaned = inspected.text;
  if (!cleaned) return "";
  if (
    /^[\[\(【（].*[\]\)】）]$/.test(cleaned) &&
    !/[\u1000-\u109F\u0E00-\u0E7F\u4E00-\u9FFF\uAC00-\uD7AF\u3040-\u30FF]/.test(cleaned)
  ) {
    return "";
  }
  return cleaned;
}

export function applyTimingOffsetAndSanitize(cues, offsetSec = 0, targetLangCode = "my") {
  const offset = Number(offsetSec) || 0;
  if (!Array.isArray(cues)) return [];
  return cues
    .map((c) => {
      const start = Math.max(0, (Number(c.start) || 0) + offset);
      const end = Math.max(start + 0.35, (Number(c.end) || start + 1.5) + offset);
      const text = sanitizeTranslatedLine(c.text, targetLangCode);
      const originalText = cleanSttLine(c.originalText || "");
      if (!text) return null;
      return {
        start: Number(start.toFixed(2)),
        end: Number(end.toFixed(2)),
        text,
        originalText
      };
    })
    .filter(Boolean);
}

function normalizeSegmentsFromGroqResponse(data, chunkStartSec, chunkDurationSec) {
  const rawSegments =
    Array.isArray(data?.segments) && data.segments.length > 0
      ? data.segments
      : data?.text
        ? [{ start: 0, end: chunkDurationSec, text: data.text }]
        : [];

  const out = [];
  for (const seg of rawSegments) {
    const text = cleanSttLine(seg?.text || "");
    if (!text) continue;
    const relStart = Math.max(0, Number(seg?.start) || 0);
    const relEnd = Math.max(relStart + 0.4, Number(seg?.end) || Math.min(chunkDurationSec, relStart + 2.5));
    const absStart = chunkStartSec + Math.min(chunkDurationSec, relStart);
    const absEnd = chunkStartSec + Math.min(chunkDurationSec + 2, relEnd);
    out.push({
      start: Number(absStart.toFixed(2)),
      end: Number(Math.max(absStart + 0.4, absEnd).toFixed(2)),
      text
    });
  }
  return out;
}

async function callGroqWhisper({ apiKey, model, wavBlob, temperature = 0, prompt = "", language = "", signal }) {
  if (!apiKey) {
    throw new Error("Missing Groq API key");
  }
  const form = new FormData();
  form.append("file", wavBlob, "chunk.wav");
  form.append("model", model || "whisper-large-v3");
  form.append("response_format", "verbose_json");
  form.append("temperature", String(temperature));
  if (language && language !== "auto") {
    form.append("language", language);
  }
  if (prompt && prompt.trim()) {
    form.append("prompt", prompt.trim().slice(0, 500));
  }

  const res = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
    signal
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    const err = new Error(`Groq HTTP ${res.status}: ${errText.slice(0, 180)}`);
    err.status = res.status;
    throw err;
  }

  return res.json();
}

function findGapIntervals(segments, chunkStartSec, chunkEndSec, gapThresholdSec = 6.0) {
  const gaps = [];
  if (!Array.isArray(segments) || segments.length === 0) {
    if (chunkEndSec - chunkStartSec >= 1.5) {
      gaps.push({ start: chunkStartSec, end: chunkEndSec });
    }
    return gaps;
  }

  const sorted = [...segments].sort((a, b) => a.start - b.start);
  if (sorted[0].start - chunkStartSec >= gapThresholdSec) {
    gaps.push({ start: chunkStartSec, end: sorted[0].start });
  }

  for (let i = 0; i < sorted.length - 1; i++) {
    const currEnd = sorted[i].end;
    const nextStart = sorted[i + 1].start;
    if (nextStart - currEnd >= gapThresholdSec) {
      gaps.push({ start: currEnd, end: nextStart });
    }
  }

  const lastEnd = sorted[sorted.length - 1].end;
  if (chunkEndSec - lastEnd >= gapThresholdSec) {
    gaps.push({ start: lastEnd, end: chunkEndSec });
  }

  return gaps;
}

function isSegmentInsideAnyGap(seg, gaps) {
  const mid = (seg.start + seg.end) / 2;
  return gaps.some((g) => mid >= g.start - 0.5 && mid <= g.end + 0.5);
}

function mergeSegmentsSmart(baseSegments, recoverySegments, gaps, chunkStartSec, chunkEndSec) {
  const base = Array.isArray(baseSegments) ? [...baseSegments] : [];
  const rec = Array.isArray(recoverySegments) ? [...recoverySegments] : [];

  if (base.length === 0) return rec.sort((a, b) => a.start - b.start);
  if (rec.length === 0) return base.sort((a, b) => a.start - b.start);

  const additions = [];
  for (const rSeg of rec) {
    const inGap = gaps.length === 0 || isSegmentInsideAnyGap(rSeg, gaps);
    const overlapsExisting = base.some((bSeg) => {
      const overlapStart = Math.max(bSeg.start, rSeg.start);
      const overlapEnd = Math.min(bSeg.end, rSeg.end);
      return overlapEnd > overlapStart + 0.35;
    });

    if (!overlapsExisting && (inGap || base.length <= 2)) {
      const clampedStart = Math.max(chunkStartSec, rSeg.start);
      const clampedEnd = Math.min(chunkEndSec + 2, Math.max(clampedStart + 0.4, rSeg.end));
      additions.push({
        start: Number(clampedStart.toFixed(2)),
        end: Number(clampedEnd.toFixed(2)),
        text: rSeg.text
      });
    }
  }

  return [...base, ...additions].sort((a, b) => a.start - b.start);
}

export async function transcribeChunkWithGroqDualPass({
  wavBlob,
  chunkStartSec = 0,
  chunkDurationSec = 0,
  sttConfig = {},
  glossaryPrompt = "",
  sourceLanguage = "auto",
  signal,
  onLog = () => {}
}) {
  const key1 = (sttConfig.primaryKey || "").trim();
  const key2 = (sttConfig.recoveryKey || "").trim();
  const model1 = sttConfig.primaryModel || "whisper-large-v3";
  const model2 = sttConfig.recoveryModel || "whisper-large-v3";
  const temp1 = Number.isFinite(Number(sttConfig.primaryTemperature)) ? Number(sttConfig.primaryTemperature) : 0;
  const temp2 = Number.isFinite(Number(sttConfig.recoveryTemperature)) ? Number(sttConfig.recoveryTemperature) : 0.2;
  const gapThresholdSec = Number.isFinite(Number(sttConfig.gapThresholdSec)) ? Number(sttConfig.gapThresholdSec) : 6.0;

  if (!key1 && !key2) {
    throw new Error("Groq API Key #1 or #2 is required for STT.");
  }

  let primarySegments = [];
  let key1Succeeded = false;

  if (key1) {
    try {
      const data1 = await callGroqWhisper({
        apiKey: key1,
        model: model1,
        wavBlob,
        temperature: temp1,
        prompt: glossaryPrompt,
        language: sourceLanguage,
        signal
      });
      primarySegments = normalizeSegmentsFromGroqResponse(data1, chunkStartSec, chunkDurationSec);
      key1Succeeded = true;
      onLog(`[STT Step 1 · Key #1 (${model1})] ${primarySegments.length} lines`);
    } catch (err1) {
      if (signal?.aborted) throw err1;
      onLog(`[STT Step 1 Warning · Key #1 failed] ${err1.message} -> Step 3 Key #2 fallback`);
    }
  }

  if (!key1Succeeded) {
    if (!key2) return [];
    const dataFallback = await callGroqWhisper({
      apiKey: key2,
      model: model2,
      wavBlob,
      temperature: temp1,
      prompt: glossaryPrompt,
      language: sourceLanguage,
      signal
    });
    const fallbackSegments = normalizeSegmentsFromGroqResponse(dataFallback, chunkStartSec, chunkDurationSec);
    onLog(`[STT Step 3 Fallback · Key #2 (${model2})] ${fallbackSegments.length} lines`);
    return fallbackSegments;
  }

  const minExpectedLines = Math.max(1, Math.floor((Number(chunkDurationSec) || 0) / 20));
  const chunkEndSec = chunkStartSec + Math.max(1, Number(chunkDurationSec) || 1);
  const gaps = findGapIntervals(primarySegments, chunkStartSec, chunkEndSec, gapThresholdSec);
  const lowLineCount = primarySegments.length < minExpectedLines;
  const hasLargeGap = gaps.length > 0;

  if (key2 && (lowLineCount || hasLargeGap)) {
    const reason = [
      lowLineCount ? `low-lines (${primarySegments.length}/${minExpectedLines})` : "",
      hasLargeGap ? `gaps (${gaps.length}x >=${gapThresholdSec}s)` : ""
    ]
      .filter(Boolean)
      .join(" + ");

    try {
      const recoveryHint = `${glossaryPrompt ? glossaryPrompt + ". " : ""}Transcribe all spoken dialogue clearly.`;
      const data2 = await callGroqWhisper({
        apiKey: key2,
        model: model2,
        wavBlob,
        temperature: temp2,
        prompt: recoveryHint,
        language: sourceLanguage,
        signal
      });
      const recoverySegments = normalizeSegmentsFromGroqResponse(data2, chunkStartSec, chunkDurationSec);
      const merged = mergeSegmentsSmart(primarySegments, recoverySegments, gaps, chunkStartSec, chunkEndSec);
      const added = Math.max(0, merged.length - primarySegments.length);
      onLog(`[STT Step 2 · Key #2 (${reason})] +${added} recovered -> ${merged.length} lines`);
      return merged;
    } catch (err2) {
      if (signal?.aborted) throw err2;
      onLog(`[STT Step 2 Safe Fail-Safe] Key #2 skipped (${err2.message}), keeping Key #1 lines`);
      return primarySegments;
    }
  }

  return primarySegments;
}

function getTargetLanguageName(targetLangCode = "my") {
  const map = {
    my: "Burmese (Myanmar)",
    en: "English",
    th: "Thai"
  };
  return map[targetLangCode] || "Burmese (Myanmar)";
}

function resolveAutoBatchSize(totalSegments, configuredBatchSize, workerCount) {
  const num = Number(configuredBatchSize) || 0;
  if (num > 0) {
    return Math.max(4, Math.min(40, num));
  }
  const slots = Math.max(1, workerCount || 3);
  if (totalSegments <= 28) {
    return Math.max(10, Math.ceil(totalSegments / Math.min(2, slots)));
  }
  if (totalSegments <= 75) {
    return Math.max(14, Math.ceil(totalSegments / slots));
  }
  return 20;
}

function buildTranslationPrompt(lines, glossaryText = "", contextAnchorSummary = "", targetLangCode = "my", strictFix = false) {
  const targetName = getTargetLanguageName(targetLangCode);
  const numbered = lines.map((line, idx) => `[${idx}] ${line}`).join("\n");
  return [
    `Translate every numbered dialogue line into natural, accurate, well-formed ${targetName} subtitles.`,
    "Rules:",
    `1. Keep natural spoken ${targetName} tone and preserve character/glossary names consistently.`,
    targetLangCode === "my"
      ? "2. Write clean, valid Myanmar Unicode without malformed stacked characters or untranslated Chinese text."
      : "2. Write clean target-language subtitles without untranslated source text.",
    strictFix
      ? "3. Fix any untranslated source text or malformed characters cleanly."
      : "3. Output ONLY lines formatted as [index] translation.",
    glossaryText ? `Glossary:\n${glossaryText.trim()}` : "",
    contextAnchorSummary ? `Context Anchor:\n${contextAnchorSummary.trim()}` : "",
    "Lines:",
    numbered
  ]
    .filter(Boolean)
    .join("\n\n");
}

function parseNumberedTranslations(rawText, expectedCount, targetLangCode = "my") {
  const result = new Array(expectedCount).fill("");
  if (!rawText) return result;

  const lines = String(rawText).split(/\r?\n/);
  let matchedAnyIndex = false;

  for (const rawLine of lines) {
    const m = rawLine.match(/^\s*\[?(\d+)\]?\s*[:.\-–—)）]?\s*(.+)$/);
    if (m) {
      const idx = Number(m[1]);
      if (idx >= 0 && idx < expectedCount) {
        const clean = sanitizeTranslatedLine(m[2], targetLangCode);
        if (clean) {
          result[idx] = clean;
          matchedAnyIndex = true;
        }
      }
    }
  }

  if (!matchedAnyIndex) {
    const fallbackLines = lines.map((l) => sanitizeTranslatedLine(l, targetLangCode)).filter(Boolean);
    for (let i = 0; i < Math.min(expectedCount, fallbackLines.length); i++) {
      result[i] = fallbackLines[i];
    }
  }

  return result;
}

function sleepAbortable(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      reject(new DOMException("Aborted", "AbortError"));
    };
    const cleanup = () => {
      signal?.removeEventListener("abort", onAbort);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function callGeminiTranslate({ apiKey, model, prompt, signal, onLog = () => {} }) {
  if (!apiKey) throw new Error("Missing Gemini API key");
  const cleanModel = String(model || "gemini-2.5-flash").replace(/^models\//, "");
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cleanModel)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  // Fast single retry on transient 503/429 so short videos finish quickly
  const maxAttempts = 2;
  let lastErr = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.2 }
        }),
        signal
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        const err = new Error(`Gemini HTTP ${res.status}: ${errText.slice(0, 140)}`);
        err.status = res.status;
        lastErr = err;

        if ((res.status === 503 || res.status === 429 || res.status >= 500) && attempt < maxAttempts) {
          onLog(`[Gemini Fast Retry · ${cleanModel}] HTTP ${res.status}`);
          await sleepAbortable(450, signal);
          continue;
        }
        throw err;
      }

      const data = await res.json();
      const parts = data?.candidates?.[0]?.content?.parts || [];
      const text = parts.map((p) => p?.text || "").join("\n").trim();
      if (!text) throw new Error("Gemini returned empty response");
      return text;
    } catch (err) {
      if (signal?.aborted || err?.name === "AbortError") throw err;
      lastErr = err;
      if (attempt < maxAttempts) {
        await sleepAbortable(450, signal);
        continue;
      }
      throw lastErr;
    }
  }

  throw lastErr || new Error("Gemini translation failed");
}

export async function translateSegmentsWithGeminiTiered({
  segments,
  translateConfig = {},
  glossaryText = "",
  targetLanguage = "my",
  signal,
  onLog = () => {}
}) {
  if (!Array.isArray(segments) || segments.length === 0) return [];

  const liteKey1 = (translateConfig.liteKey1 || "").trim();
  const liteKey2 = (translateConfig.liteKey2 || "").trim();
  const qualityKey3 = (translateConfig.qualityKey3 || "").trim();
  const liteModel = translateConfig.speedModel || "gemini-2.5-flash-lite";
  const qualityModel = translateConfig.qualityModel || "gemini-2.5-flash";

  const workers = [
    liteKey1 ? { apiKey: liteKey1, model: liteModel, label: `${liteModel} #1` } : null,
    liteKey2 ? { apiKey: liteKey2, model: liteModel, label: `${liteModel} #2` } : null,
    qualityKey3 ? { apiKey: qualityKey3, model: qualityModel, label: `${qualityModel} #3` } : null
  ].filter(Boolean);

  if (workers.length === 0) {
    throw new Error("At least one Gemini API key is required for translation.");
  }

  const batchSize = resolveAutoBatchSize(segments.length, translateConfig.batchSize, workers.length);
  const batches = [];
  for (let i = 0; i < segments.length; i += batchSize) {
    batches.push({
      batchIndex: batches.length,
      startIdx: i,
      items: segments.slice(i, i + batchSize)
    });
  }
  onLog(`[Auto Batch] ${segments.length} lines -> ${batches.length} batch(es) of ~${batchSize} across ${workers.length} key slot(s)`);

  const translatedByIndex = new Array(segments.length).fill("");
  let contextAnchorSummary = "";

  // Batch #0 (Anchor): prefer Key #3 quality model first with fast fallback to available workers
  const firstBatch = batches[0];
  const firstSourceLines = firstBatch.items.map((s) => s.text);
  const firstPrompt = buildTranslationPrompt(firstSourceLines, glossaryText, "", targetLanguage, false);
  const anchorOrder = qualityKey3
    ? [{ apiKey: qualityKey3, model: qualityModel, label: `${qualityModel} #3 (Anchor)` }, ...workers.filter((w) => w.apiKey !== qualityKey3)]
    : workers;

  for (const cand of anchorOrder) {
    try {
      const raw0 = await callGeminiTranslate({
        apiKey: cand.apiKey,
        model: cand.model,
        prompt: firstPrompt,
        signal,
        onLog
      });
      const parsed0 = parseNumberedTranslations(raw0, firstSourceLines.length, targetLanguage);
      for (let j = 0; j < firstSourceLines.length; j++) {
        translatedByIndex[firstBatch.startIdx + j] = parsed0[j] || "";
      }
      contextAnchorSummary = parsed0.filter(Boolean).slice(0, 5).join(" / ");
      onLog(`[Translate Batch #0 · ${cand.label}] ${firstSourceLines.length} lines`);
      break;
    } catch (err0) {
      if (signal?.aborted || err0?.name === "AbortError") throw err0;
      onLog(`[Translate Batch #0 · ${cand.label}] ${err0.message} -> next key`);
    }
  }

  // Remaining batches run in 3-way parallel waves across Key #1, Key #2, and Key #3
  const remaining = batches.slice(1);
  const waveSize = workers.length;

  for (let i = 0; i < remaining.length; i += waveSize) {
    if (signal?.aborted) break;
    const wave = remaining.slice(i, i + waveSize);

    await Promise.all(
      wave.map(async (batch, slotIdx) => {
        const primaryWorker = workers[slotIdx % workers.length];
        const sourceLines = batch.items.map((s) => s.text);
        const prompt = buildTranslationPrompt(sourceLines, glossaryText, contextAnchorSummary, targetLanguage, false);

        const tryOrder = [
          primaryWorker,
          ...workers.filter((_, idx) => idx !== slotIdx % workers.length)
        ];

        for (const w of tryOrder) {
          try {
            const raw = await callGeminiTranslate({
              apiKey: w.apiKey,
              model: w.model,
              prompt,
              signal,
              onLog
            });
            const parsed = parseNumberedTranslations(raw, sourceLines.length, targetLanguage);
            for (let j = 0; j < sourceLines.length; j++) {
              translatedByIndex[batch.startIdx + j] = parsed[j] || "";
            }
            onLog(`[Translate Batch #${batch.batchIndex} · ${w.label}] ${sourceLines.length} lines`);
            return;
          } catch (err) {
            if (signal?.aborted || err?.name === "AbortError") throw err;
          }
        }
        onLog(`[Translate Batch #${batch.batchIndex}] Fallback to clean source/normalize`);
      })
    );
  }

  // Single quick normalization & re-translation pass only for lines with source leak or broken clusters
  const fixIndices = [];
  for (let i = 0; i < segments.length; i++) {
    const inspected = normalizeAndInspectTargetLine(translatedByIndex[i], targetLanguage);
    if (!inspected.text || inspected.needsRetranslate) {
      fixIndices.push(i);
    } else {
      translatedByIndex[i] = inspected.text;
    }
  }

  if (fixIndices.length > 0 && !signal?.aborted) {
    const fixWorker = workers[workers.length - 1] || workers[0];
    const srcSubset = fixIndices.map((idx) => segments[idx].text);
    const fixPrompt = buildTranslationPrompt(srcSubset, glossaryText, contextAnchorSummary, targetLanguage, true);
    onLog(`[Quick Fix Pass · ${fixWorker.label}] ${fixIndices.length} line(s)`);

    try {
      const rawFix = await callGeminiTranslate({
        apiKey: fixWorker.apiKey,
        model: fixWorker.model,
        prompt: fixPrompt,
        signal,
        onLog
      });
      const fixedArr = parseNumberedTranslations(rawFix, srcSubset.length, targetLanguage);
      for (let k = 0; k < fixIndices.length; k++) {
        const targetIdx = fixIndices[k];
        const inspectedFix = normalizeAndInspectTargetLine(fixedArr[k], targetLanguage);
        if (inspectedFix.text) {
          translatedByIndex[targetIdx] = inspectedFix.text;
        }
      }
    } catch (fixErr) {
      if (signal?.aborted || fixErr?.name === "AbortError") throw fixErr;
      onLog(`[Quick Fix Pass Notice] ${fixErr.message}`);
    }
  }

  return segments.map((seg, idx) => {
    const finalInspected = normalizeAndInspectTargetLine(translatedByIndex[idx], targetLanguage);
    const safeText = finalInspected.text || cleanSttLine(seg.text);
    return {
      start: seg.start,
      end: seg.end,
      text: safeText,
      originalText: seg.text
    };
  });
}
