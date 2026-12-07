// translator.js — Groq 3-Step Dual-Pass STT + Gemini 2-Way Parallel Flash-Lite & Anchor/Rescue Translation

export function cleanSttLine(text) {
  if (!text) return "";
  let cleaned = String(text)
    .replace(/<\|[^>]*\|>/g, " ")
    .replace(/\[[^\]]*(music|applause|laughter|bgm|sfx)[^\]]*\]/gi, " ")
    .replace(/\((music|applause|laughter|bgm|sfx)\)/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

  // Filter obvious Whisper prompt/hallucination echoes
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

export function cleanBurmeseText(text) {
  if (!text) return "";
  return String(text)
    .replace(/^\s*\[?\d+\]?\s*[:.\-–—)）]?\s*/u, "")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function sanitizeTranslatedLine(line) {
  const cleaned = cleanBurmeseText(line);
  if (!cleaned) return "";
  // Drop pure bracketed artifacts
  if (/^[\[\(【（].*[\]\)】）]$/.test(cleaned) && !/[\u1000-\u109F]/.test(cleaned)) {
    return "";
  }
  return cleaned;
}

export function applyTimingOffsetAndSanitize(cues, offsetSec = 0) {
  const offset = Number(offsetSec) || 0;
  if (!Array.isArray(cues)) return [];
  return cues
    .map((c) => {
      const start = Math.max(0, (Number(c.start) || 0) + offset);
      const end = Math.max(start + 0.35, (Number(c.end) || start + 1.5) + offset);
      const text = sanitizeTranslatedLine(c.text);
      if (!text) return null;
      return {
        start: Number(start.toFixed(2)),
        end: Number(end.toFixed(2)),
        text
      };
    })
    .filter(Boolean);
}

function normalizeSegmentsFromGroqResponse(data, chunkStartSec, chunkDurationSec) {
  const rawSegments = Array.isArray(data?.segments) && data.segments.length > 0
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

async function callGroqWhisper({ apiKey, model, wavBlob, temperature = 0, prompt = "", signal }) {
  if (!apiKey) {
    throw new Error("Missing Groq API key");
  }
  const form = new FormData();
  form.append("file", wavBlob, "chunk.wav");
  form.append("model", model || "whisper-large-v3");
  form.append("response_format", "verbose_json");
  form.append("temperature", String(temperature));
  if (prompt && prompt.trim()) {
    form.append("prompt", prompt.trim().slice(0, 500));
  }

  const res = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`
    },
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

  if (base.length === 0) {
    return rec.sort((a, b) => a.start - b.start);
  }
  if (rec.length === 0) {
    return base.sort((a, b) => a.start - b.start);
  }

  // Keep recovery segments that fall into detected gaps or don't collide with existing lines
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

/**
 * 3-Step Groq Dual-Pass STT:
 * Step 1: Key #1 primary transcription (temp = 0)
 * Step 2: If lines are low or gap >= thresholdSec, Key #2 recovery pass (temp = 0.2) with try/catch fail-safe
 * Step 3: If Key #1 fails completely, Key #2 takes over as primary fallback
 */
export async function transcribeChunkWithGroqDualPass({
  wavBlob,
  chunkStartSec = 0,
  chunkDurationSec = 0,
  sttConfig = {},
  glossaryPrompt = "",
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
        signal
      });
      primarySegments = normalizeSegmentsFromGroqResponse(data1, chunkStartSec, chunkDurationSec);
      key1Succeeded = true;
      onLog(`[STT Pass 1 · Key #1 (${model1})] ${primarySegments.length} lines`);
    } catch (err1) {
      if (signal?.aborted) throw err1;
      onLog(`[STT Pass 1 Warning · Key #1 failed] ${err1.message} -> Step 3 Key #2 takeover`);
    }
  }

  // Step 3: Key #1 failed completely -> Key #2 acts as primary fallback
  if (!key1Succeeded) {
    if (!key2) {
      return [];
    }
    const dataFallback = await callGroqWhisper({
      apiKey: key2,
      model: model2,
      wavBlob,
      temperature: temp1,
      prompt: glossaryPrompt,
      signal
    });
    const fallbackSegments = normalizeSegmentsFromGroqResponse(dataFallback, chunkStartSec, chunkDurationSec);
    onLog(`[STT Step 3 Fallback · Key #2 (${model2})] ${fallbackSegments.length} lines`);
    return fallbackSegments;
  }

  // Step 2: Evaluate if Key #2 Smart Dual-Pass recovery is needed
  const minExpectedLines = Math.max(1, Math.floor((Number(chunkDurationSec) || 0) / 18));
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
      const recoveryHint = `${glossaryPrompt ? glossaryPrompt + ". " : ""}Transcribe all spoken dialogue clearly including quiet or fast speech.`;
      const data2 = await callGroqWhisper({
        apiKey: key2,
        model: model2,
        wavBlob,
        temperature: temp2,
        prompt: recoveryHint,
        signal
      });
      const recoverySegments = normalizeSegmentsFromGroqResponse(data2, chunkStartSec, chunkDurationSec);
      const merged = mergeSegmentsSmart(primarySegments, recoverySegments, gaps, chunkStartSec, chunkEndSec);
      const addedCount = Math.max(0, merged.length - primarySegments.length);
      onLog(`[STT Pass 2 · Key #2 (${reason})] +${addedCount} recovered -> ${merged.length} total lines`);
      return merged;
    } catch (err2) {
      if (signal?.aborted) throw err2;
      // Safe fail-safe: keep Key #1 segments without breaking pipeline
      onLog(`[STT Pass 2 Safe Fail-Safe] Key #2 skipped (${err2.message}), keeping Key #1 lines`);
      return primarySegments;
    }
  }

  return primarySegments;
}

function buildTranslationPrompt(lines, glossaryText = "", contextAnchorSummary = "") {
  const numbered = lines.map((line, idx) => `[${idx}] ${line}`).join("\n");
  return [
    "You are an expert subtitle translator translating dialogue into natural, clear Burmese (Myanmar).",
    "Rules:",
    "1. Translate every numbered line accurately into natural spoken Burmese suitable for short dramas.",
    "2. Keep character names and glossary terms consistent.",
    "3. Output ONLY lines formatted strictly as [index] Burmese translation. No extra commentary.",
    glossaryText ? `Glossary:\n${glossaryText.trim()}` : "",
    contextAnchorSummary ? `Story Context Anchor (from opening lines):\n${contextAnchorSummary.trim()}` : "",
    "Lines to translate:",
    numbered
  ]
    .filter(Boolean)
    .join("\n\n");
}

function parseNumberedTranslations(rawText, expectedCount) {
  const result = new Array(expectedCount).fill("");
  if (!rawText) return result;

  const lines = String(rawText).split(/\r?\n/);
  let matchedAnyIndex = false;

  for (const rawLine of lines) {
    const m = rawLine.match(/^\s*\[?(\d+)\]?\s*[:.\-–—)）]?\s*(.+)$/);
    if (m) {
      const idx = Number(m[1]);
      if (idx >= 0 && idx < expectedCount) {
        const clean = sanitizeTranslatedLine(m[2]);
        if (clean) {
          result[idx] = clean;
          matchedAnyIndex = true;
        }
      }
    }
  }

  // Fallback if model returned unindexed lines
  if (!matchedAnyIndex) {
    const fallbackLines = lines
      .map((l) => sanitizeTranslatedLine(l))
      .filter(Boolean);
    for (let i = 0; i < Math.min(expectedCount, fallbackLines.length); i++) {
      result[i] = fallbackLines[i];
    }
  }

  return result;
}

function hasQualityIssues(sourceLines, translatedLines) {
  if (!Array.isArray(translatedLines) || translatedLines.length !== sourceLines.length) {
    return true;
  }
  let nonEmpty = 0;
  for (let i = 0; i < translatedLines.length; i++) {
    const t = translatedLines[i];
    if (t && t.trim()) {
      nonEmpty++;
    }
  }
  // If more than 25% of lines are empty, trigger quality rescue
  return nonEmpty < Math.ceil(sourceLines.length * 0.75);
}

async function callGeminiTranslate({ apiKey, model, prompt, signal }) {
  if (!apiKey) {
    throw new Error("Missing Gemini API key");
  }
  const cleanModel = String(model || "gemini-2.5-flash").replace(/^models\//, "");
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cleanModel)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.25
      }
    }),
    signal
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    const err = new Error(`Gemini HTTP ${res.status}: ${errText.slice(0, 180)}`);
    err.status = res.status;
    throw err;
  }

  const data = await res.json();
  const parts = data?.candidates?.[0]?.content?.parts || [];
  const text = parts.map((p) => p?.text || "").join("\n").trim();
  if (!text) {
    throw new Error("Gemini returned empty response");
  }
  return text;
}

/**
 * Tiered Gemini Translation:
 * - Batch #0: Standard Flash (Key #3) builds Context Anchor + translates first batch
 * - Batch #1+: 2-Way Parallel Flash-Lite (Key #1 & Key #2) with Standard Flash (Key #3) Rescue & Fallback
 */
export async function translateSegmentsWithGeminiTiered({
  segments,
  translateConfig = {},
  glossaryText = "",
  signal,
  onLog = () => {}
}) {
  if (!Array.isArray(segments) || segments.length === 0) {
    return [];
  }

  const liteKey1 = (translateConfig.liteKey1 || "").trim();
  const liteKey2 = (translateConfig.liteKey2 || "").trim();
  const qualityKey3 = (translateConfig.qualityKey3 || "").trim();
  const liteModel = translateConfig.speedModel || "gemini-2.5-flash-lite";
  const qualityModel = translateConfig.qualityModel || "gemini-2.5-flash";
  const batchSize = Math.max(4, Math.min(40, Number(translateConfig.batchSize) || 12));

  const availableKeys = [liteKey1, liteKey2, qualityKey3].filter(Boolean);
  if (availableKeys.length === 0) {
    throw new Error("At least one Gemini API key is required for translation.");
  }

  const batches = [];
  for (let i = 0; i < segments.length; i += batchSize) {
    batches.push({
      batchIndex: batches.length,
      startIdx: i,
      items: segments.slice(i, i + batchSize)
    });
  }

  const translatedByIndex = new Array(segments.length).fill("");
  let contextAnchorSummary = "";

  // 1. Batch #0: Context Anchor + High-Accuracy Seed via Quality Key #3 (or fallback)
  const firstBatch = batches[0];
  const firstPrompt = buildTranslationPrompt(
    firstBatch.items.map((s) => s.text),
    glossaryText,
    ""
  );

  const anchorKey = qualityKey3 || liteKey1 || liteKey2;
  const anchorModel = qualityKey3 ? qualityModel : liteModel;

  try {
    const raw0 = await callGeminiTranslate({
      apiKey: anchorKey,
      model: anchorModel,
      prompt: firstPrompt,
      signal
    });
    const parsed0 = parseNumberedTranslations(raw0, firstBatch.items.length);
    for (let j = 0; j < firstBatch.items.length; j++) {
      translatedByIndex[firstBatch.startIdx + j] = parsed0[j] || firstBatch.items[j].text;
    }
    contextAnchorSummary = parsed0
      .filter(Boolean)
      .slice(0, 6)
      .join(" / ");
    onLog(`[Translate Batch #0 · Anchor (${anchorModel})] ${firstBatch.items.length} lines ready`);
  } catch (err0) {
    if (signal?.aborted) throw err0;
    onLog(`[Translate Batch #0 Warning] ${err0.message} -> using fallback key`);
    const fbKey = liteKey1 || liteKey2 || qualityKey3;
    const rawFb = await callGeminiTranslate({
      apiKey: fbKey,
      model: liteModel,
      prompt: firstPrompt,
      signal
    });
    const parsedFb = parseNumberedTranslations(rawFb, firstBatch.items.length);
    for (let j = 0; j < firstBatch.items.length; j++) {
      translatedByIndex[firstBatch.startIdx + j] = parsedFb[j] || firstBatch.items[j].text;
    }
  }

  // Helper to run a single batch with Flash-Lite + Rescue/Fallback via Quality Key #3
  const processSingleBatch = async (batch, slotNum) => {
    const sourceLines = batch.items.map((s) => s.text);
    const prompt = buildTranslationPrompt(sourceLines, glossaryText, contextAnchorSummary);

    const primaryLiteKey = slotNum === 0 ? liteKey1 || liteKey2 || qualityKey3 : liteKey2 || liteKey1 || qualityKey3;
    const secondaryLiteKey = slotNum === 0 ? liteKey2 || qualityKey3 : liteKey1 || qualityKey3;

    let parsed = null;
    let usedRescue = false;

    try {
      const rawLite = await callGeminiTranslate({
        apiKey: primaryLiteKey,
        model: primaryLiteKey === qualityKey3 ? qualityModel : liteModel,
        prompt,
        signal
      });
      parsed = parseNumberedTranslations(rawLite, sourceLines.length);

      if (hasQualityIssues(sourceLines, parsed) && qualityKey3) {
        onLog(`[Translate Batch #${batch.batchIndex} · Quality Check] Triggering Key #3 rescue`);
        const rawRescue = await callGeminiTranslate({
          apiKey: qualityKey3,
          model: qualityModel,
          prompt,
          signal
        });
        const rescued = parseNumberedTranslations(rawRescue, sourceLines.length);
        for (let k = 0; k < sourceLines.length; k++) {
          if (rescued[k]) parsed[k] = rescued[k];
        }
        usedRescue = true;
      }
    } catch (liteErr) {
      if (signal?.aborted) throw liteErr;
      onLog(`[Translate Batch #${batch.batchIndex} Lite Error] ${liteErr.message} -> trying backup/rescue`);

      const backupCandidates = [secondaryLiteKey, qualityKey3].filter(
        (k, idx, arr) => k && k !== primaryLiteKey && arr.indexOf(k) === idx
      );

      for (const candKey of backupCandidates) {
        try {
          const candModel = candKey === qualityKey3 ? qualityModel : liteModel;
          const rawCand = await callGeminiTranslate({
            apiKey: candKey,
            model: candModel,
            prompt,
            signal
          });
          parsed = parseNumberedTranslations(rawCand, sourceLines.length);
          usedRescue = candKey === qualityKey3;
          break;
        } catch (candErr) {
          if (signal?.aborted) throw candErr;
        }
      }
    }

    if (!parsed) {
      parsed = sourceLines.map((s) => s);
    }

    for (let j = 0; j < batch.items.length; j++) {
      translatedByIndex[batch.startIdx + j] = parsed[j] || batch.items[j].text;
    }

    const modeTag = usedRescue ? `${qualityModel} Rescue` : `${liteModel} #${slotNum + 1}`;
    onLog(`[Translate Batch #${batch.batchIndex} · ${modeTag}] ${batch.items.length} lines done`);
  };

  // 2. Remaining Batches: 2-Way Parallel Execution
  const remaining = batches.slice(1);
  for (let i = 0; i < remaining.length; i += 2) {
    if (signal?.aborted) break;
    const pair = remaining.slice(i, i + 2);
    await Promise.all(pair.map((b, idx) => processSingleBatch(b, idx)));
  }

  return segments.map((seg, idx) => ({
    start: seg.start,
    end: seg.end,
    text: sanitizeTranslatedLine(translatedByIndex[idx]) || seg.text
  }));
}
