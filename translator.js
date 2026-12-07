export const HALLUCINATION_PATTERNS = [
  /စာအုပ်ထဲက\s*စာကို\s*ဖတ်ပြပါမယ်/i,
  /စာအနည်းငယ်\s*ဖတ်ပြပါမယ်/i,
  /ရှင်းလင်းစွာ\s*ပြောဆိုထားသော/i,
  /ရှင်းလင်းပြတ်သားတဲ့\s*အပြောအဆို/i,
  /ပြောဆိုဆွေးနွေးသည့်\s*စကားသံ/i,
  /မိန်းကေမရှိဘူး/i,
  /ကျေးဇူးပြု၍\s*like\s*လုပ်ပါ/i,
  /like\s*လုပ်ပါ/i,
  /subscribe\s*လုပ်ပါ/i,
  /share\s*ပေးပြီး/i,
  /ထောက်ပံ့ပေးကြပါ/i,
  /ထောက်ပံ့ပေး/i,
  /mingjing/i,
  /diandian/i,
  /read\s+a\s+little\s+bit/i,
  /read\s+(?:the\s+)?text\s+(?:in|from)\s+(?:the\s+)?book/i,
  /clear\s+spoken\s+words/i,
  /spoken\s+dialogue\s+in\s+(?:the\s+)?story/i,
  /subtitles?\s+by/i,
  /thank(?:s|\s+you)\s+for\s+watching/i,
  /subscribe\s+to\s+(?:my\s+)?channel/i,
  /like\s+and\s+subscribe/i,
  /请看书中的文字/i,
  /朗读一段文字/i,
  /清晰的口语/i,
  /字幕组/i,
  /感谢观看/i,
  /请订阅/i,
  /请点赞/i,
  /感谢支持/i
];

const WHISPER_PROMPT_LEAK_PATTERNS = [
  /中文短剧口语对白/g,
  /人物对话/g,
  /人物对白/g,
  /自然口语/g,
  /背景音乐或旁白推测/g,
  /背景音乐/g,
  /旁白推测/g,
  /自然说话/g,
  /不添加/g,
  /请看书中的文字/g,
  /朗读一段文字/g,
  /清晰的口语/g,
  /字幕组/g,
  /感谢观看/g,
  /请订阅/g,
  /请点赞/g,
  /感谢支持/g
];

export function isKnownHallucinationText(text) {
  const t = String(text || "").trim();
  if (!t) return true;
  if (HALLUCINATION_PATTERNS.some((rx) => rx.test(t))) return true;
  // Pure punctuation / symbols / emojis with no letters or numbers
  const stripped = t.replace(/[\s\p{P}\p{S}]/gu, "");
  return stripped.length === 0;
}

export function sanitizeSttLine(text) {
  if (!text) return "";
  let cleaned = String(text).trim();
  for (const pat of WHISPER_PROMPT_LEAK_PATTERNS) {
    cleaned = cleaned.replace(pat, "").trim();
  }
  cleaned = cleaned.replace(/^[，。、,\s]+|[，。、,\s]+$/g, "").trim();
  if (!cleaned || isKnownHallucinationText(cleaned)) return "";
  return cleaned;
}

export function cleanBurmeseText(text) {
  if (!text || typeof text !== "string") return "";
  let out = text.normalize("NFC");

  // Remove stray non-Myanmar/non-Latin/non-digit symbols & weird unicode glyphs
  out = out.replace(/[^\u1000-\u109F\uAA60-\uAA7F\uA9E0-\uA9FF0-9A-Za-z\s၊။!?;:(),\-–—'"…]/g, "");

  // Fix broken Myanmar stacking/combining sequences
  out = out
    .replace(/\u1039+/g, "\u1039")
    .replace(/(\u1039)([\u102B-\u103E\u103A])/g, "$2")
    .replace(/[\u103A]{2,}/g, "\u103A")
    .replace(/(\s)([၊။!?;:,])/g, "$2")
    .replace(/([၊။!?])(?=\S)/g, "$1 ")
    .replace(/[ \t]{2,}/g, " ")
    .trim();

  return out;
}

export function clampSubtitleDurations(cues, maxDurationSec = 4.5) {
  if (!Array.isArray(cues)) return [];
  const result = [];

  for (let idx = 0; idx < cues.length; idx += 1) {
    const cue = cues[idx];
    const cleanText = sanitizeSttLine(cue?.text || "");
    if (!cleanText) continue;

    const start = Number(cue?.start) || 0;
    let end = Number(cue?.end) || start + 2.0;

    if (end - start > maxDurationSec) {
      end = start + maxDurationSec;
    }

    const nextCue = cues[idx + 1];
    if (nextCue && typeof nextCue.start === "number" && end > nextCue.start) {
      end = Math.max(start + 0.8, nextCue.start - 0.1);
    }

    result.push({
      ...cue,
      start,
      end: Math.max(start + 0.5, end),
      text: cleanText
    });
  }

  return result;
}

export function buildBatchTranslatePrompt({
  targetLang = "Burmese",
  srcLangLabel = "Chinese",
  contextHint = "",
  glossarySlice = "",
  numberedLines = []
}) {
  const joined = Array.isArray(numberedLines)
    ? numberedLines.join("\n")
    : String(numberedLines || "");

  return (
    `Translate EACH numbered dialogue line into natural, concise, everyday spoken ${targetLang} (Source: ${srcLangLabel}).\n` +
    `Rules:\n` +
    `1. Keep [index] at the start of each line and translate every spoken line clearly.\n` +
    `2. Stay faithful to the actual line; do NOT add YouTube/TikTok "like/subscribe/share" outro lines.\n` +
    `3. Output ONLY [index] followed by the ${targetLang} translation.\n` +
    (contextHint ? `Recent Context: ${contextHint}\n` : "") +
    (glossarySlice ? `${glossarySlice}\n` : "") +
    joined
  );
}

export function planAudioChunks(totalDurationSec, requestedChunkSec = 90, minTailSec = 4) {
  const chunkLen = Math.max(20, Number(requestedChunkSec) || 90);
  if (!totalDurationSec || totalDurationSec <= chunkLen) {
    return [{ index: 0, start: 0, end: totalDurationSec || 0 }];
  }
  const chunks = [];
  let cursor = 0;
  let idx = 0;
  while (cursor < totalDurationSec) {
    let nextEnd = Math.min(cursor + chunkLen, totalDurationSec);
    if (totalDurationSec - nextEnd > 0 && totalDurationSec - nextEnd < minTailSec) {
      nextEnd = totalDurationSec;
    }
    chunks.push({
      index: idx++,
      start: Number(cursor.toFixed(3)),
      end: Number(nextEnd.toFixed(3))
    });
    cursor = nextEnd;
  }
  return chunks;
}

export function buildWhisperDialoguePrompt(basePrompt = "", extraPrompt = "", glossaryTerms = []) {
  const terms = (Array.isArray(glossaryTerms) ? glossaryTerms : [])
    .filter(Boolean)
    .slice(0, 20)
    .join(", ");
  return [
    "Short drama spoken dialogue only. Transcribe exact spoken words faithfully from start to end without inventing words or adding BGM/sound effects.",
    basePrompt || "",
    terms ? `Key names/terms: ${terms}` : "",
    extraPrompt || ""
  ].filter(Boolean).join(" ").trim();
}

async function blobToBase64(blob) {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let bin = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return btoa(bin);
}

export async function transcribeWithGeminiAudio({
  apiKey,
  model = "gemini-3.5-transcribe",
  audioBlob,
  startSec = 0,
  endSec = 0,
  promptHint = ""
}) {
  if (!apiKey) throw new Error("Gemini API key missing.");
  const b64 = await blobToBase64(audioBlob);
  const mimeType = audioBlob.type || "audio/wav";
  const dur = Math.max(0, (endSec || 0) - (startSec || 0));
  const prompt = [
    `Listen carefully to this ${dur > 0 ? dur.toFixed(1) + "s " : ""}short drama audio (${startSec.toFixed(1)}s to ${endSec.toFixed(1)}s).`,
    "Transcribe ONLY clear spoken dialogue lines in order.",
    "Do NOT guess or invent words for unclear/muffled audio, and skip pure music or silence.",
    promptHint ? `Context: ${promptHint}` : "",
    "Output one spoken line per line."
  ].filter(Boolean).join(" ");

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ inlineData: { mimeType, data: b64 } }, { text: prompt }] }],
      generationConfig: { temperature: 0 }
    })
  });
  if (!res.ok) {
    throw new Error(`Gemini STT HTTP ${res.status}: ${(await res.text()).slice(0, 100)}`);
  }
  const data = await res.json();
  const rawText = (data?.candidates?.[0]?.content?.parts || [])
    .map((p) => p.text || "")
    .join("\n")
    .trim();

  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*[-*•\d.)\]]+\s*/, "").trim())
    .map((l) => sanitizeSttLine(l))
    .filter((l) => l && !isKnownHallucinationText(l));

  if (lines.length === 0) return [];
  const span = Math.max(1, dur || lines.length * 2.2);
  const stepSec = span / lines.length;
  return lines.map((line, i) => ({
    start: Number((startSec + i * stepSec).toFixed(2)),
    end: Number((startSec + Math.min(span, (i + 1) * stepSec)).toFixed(2)),
    origText: line
  }));
}

export function shouldFallbackStt(segments, chunkStartSec, chunkEndSec, mode = "auto_suspicious") {
  if (mode === "never") return false;
  if (mode === "always") return true;
  const dur = Math.max(0, (chunkEndSec || 0) - (chunkStartSec || 0));
  if (!Array.isArray(segments) || segments.length === 0) return dur >= 6;
  const firstStart = Number(segments[0].start) || chunkStartSec;
  const lastEnd = Number(segments[segments.length - 1].end) || chunkStartSec;
  if (dur >= 12 && firstStart - chunkStartSec > 10) return true;
  if (dur >= 12 && chunkEndSec - lastEnd > 4.5) return true;
  return false;
}

export function filterSttHallucinations(segments) {
  const cleaned = [];
  let prev = "";
  for (const seg of segments) {
    const txt = sanitizeSttLine(seg.origText || "");
    if (!txt || isKnownHallucinationText(txt)) continue;
    // Skip very short single/two-char noise fragments unless meaningful CJK/Myanmar
    const compact = txt.replace(/[^\p{L}\p{N}]/gu, "");
    if (!compact || (compact.length === 1 && !/[\u4e00-\u9fff\u1000-\u109f]/.test(compact))) continue;
    const norm = compact.toLowerCase();
    if (norm === prev) continue;
    prev = norm;
    cleaned.push({ start: seg.start, end: seg.end, origText: txt });
  }
  return cleaned;
}

export async function transcribeChunkGroqWithKeys({
  chunk,
  keys = [],
  model = "whisper-large-v3",
  srcLangCfg,
  glossaryMap,
  tempVal = 0,
  extraPrompt = "",
  maxRetries = 1,
  checkCancelled = () => false,
  logLine = () => {}
}) {
  const terms = [];
  glossaryMap?.forEach((v) => { if (terms.length < 15) terms.push(v.src); });
  const prompt = buildWhisperDialoguePrompt(srcLangCfg?.whisperPrompt, extraPrompt, terms);
  const validKeys = keys.filter(Boolean);
  let lastErr = null;
  const safeTemp = Math.max(0, Math.min(0.4, Number(tempVal) || 0));

  for (let kIdx = 0; kIdx < validKeys.length; kIdx++) {
    const key = validKeys[kIdx].trim();
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (checkCancelled()) throw new Error("Cancelled");
      try {
        const fd = new FormData();
        fd.append("file", chunk.blob, chunk.name);
        fd.append("model", model || "whisper-large-v3");
        if (srcLangCfg?.code && srcLangCfg.code !== "auto") fd.append("language", srcLangCfg.code);
        if (prompt) fd.append("prompt", prompt);
        fd.append("temperature", String(attempt === 0 ? safeTemp : Math.min(0.4, safeTemp + 0.1)));
        fd.append("response_format", "verbose_json");
        fd.append("timestamp_granularities[]", "segment");

        const res = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
          method: "POST",
          headers: { Authorization: "Bearer " + key },
          body: fd
        });
        if (!res.ok) throw new Error("Groq HTTP " + res.status);
        const data = await res.json();
        const rawSegs = Array.isArray(data.segments) && data.segments.length > 0
          ? data.segments
          : (data.text?.trim() ? [{ start: 0, end: chunk.endSec - chunk.startSec, text: data.text.trim() }] : []);
        const mapped = rawSegs.map((seg) => ({
          start: chunk.startSec + (Number(seg.start) || 0),
          end: chunk.startSec + (Number(seg.end) || 0),
          origText: sanitizeSttLine(seg.text || "")
        })).filter((s) => s.origText);
        return filterSttHallucinations(mapped);
      } catch (err) {
        lastErr = err;
        logLine(`Chunk #${chunk.index + 1} Groq key #${kIdx + 1} retry ${attempt + 1}: ${err.message}`);
        await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
      }
    }
  }
  throw lastErr || new Error("Groq STT failed");
}

export async function transcribeChunkWithSlots({
  chunk,
  slot1,
  slot2,
  srcLangCfg,
  glossaryMap,
  tempVal = 0,
  extraPrompt = "",
  fallbackMode = "auto_suspicious",
  checkCancelled = () => false,
  logLine = () => {}
}) {
  let primarySegs = [];
  let primaryErr = null;
  const terms = [];
  glossaryMap?.forEach((v) => { if (terms.length < 15) terms.push(v.src); });
  const hintPrompt = buildWhisperDialoguePrompt(srcLangCfg?.whisperPrompt, extraPrompt, terms);

  try {
    if (slot1?.provider === "gemini") {
      primarySegs = filterSttHallucinations(await transcribeWithGeminiAudio({
        apiKey: (slot1.apiKey || slot1.backupApiKey || "").trim(),
        model: slot1.model || "gemini-3.5-transcribe",
        audioBlob: chunk.blob,
        startSec: chunk.startSec,
        endSec: chunk.endSec,
        promptHint: hintPrompt
      }));
    } else {
      primarySegs = await transcribeChunkGroqWithKeys({
        chunk,
        keys: [slot1?.apiKey, slot1?.backupApiKey],
        model: slot1?.model || "whisper-large-v3",
        srcLangCfg,
        glossaryMap,
        tempVal,
        extraPrompt,
        checkCancelled,
        logLine
      });
    }
  } catch (err) {
    primaryErr = err;
  }

  const triggerFb = Boolean(primaryErr) || shouldFallbackStt(primarySegs, chunk.startSec, chunk.endSec, fallbackMode);
  if (triggerFb && (slot2?.apiKey || slot2?.backupApiKey) && !checkCancelled()) {
    try {
      const fbKey = (slot2.apiKey || slot2.backupApiKey).trim();
      logLine(`Chunk #${chunk.index + 1}: triggering Slot #2 (${slot2.provider}/${slot2.model}) fallback...`);
      let fbSegs = [];
      if (slot2.provider === "gemini") {
        fbSegs = filterSttHallucinations(await transcribeWithGeminiAudio({
          apiKey: fbKey,
          model: slot2.model || "gemini-3.5-transcribe",
          audioBlob: chunk.blob,
          startSec: chunk.startSec,
          endSec: chunk.endSec,
          promptHint: hintPrompt
        }));
      } else {
        fbSegs = await transcribeChunkGroqWithKeys({
          chunk,
          keys: [fbKey],
          model: slot2.model || "whisper-large-v3",
          srcLangCfg,
          glossaryMap,
          tempVal,
          extraPrompt,
          checkCancelled,
          logLine
        });
      }
      if (fbSegs.length > primarySegs.length || (primaryErr && fbSegs.length > 0)) {
        return fbSegs;
      }
    } catch (fbErr) {
      logLine(`Chunk #${chunk.index + 1} fallback warning: ${fbErr.message}`);
    }
  }

  if (primaryErr && primarySegs.length === 0) throw primaryErr;
  return primarySegs;
}

export function sanitizeTranslatedLine(rawLine, targetLang) {
  let line = String(rawLine || "").trim();
  if (!line || /^\[?skip\]?$/i.test(line)) return "";
  if (line.includes("->")) line = line.split("->").pop().trim();
  line = line.replace(/^\[?\d+\]?\s*[|:\-–—.]?\s*/, "").trim();
  line = sanitizeSttLine(line);
  if (!line) return "";

  if (/burmese|myanmar/i.test(String(targetLang || ""))) {
    line = cleanBurmeseText(line);
    // Reject lines that have almost no Myanmar characters when translating into Burmese
    const mmChars = (line.match(/[\u1000-\u109F]/g) || []).length;
    const latinChars = (line.match(/[A-Za-z]/g) || []).length;
    if (mmChars === 0 && latinChars === 0) return "";
    if (mmChars === 0 && latinChars > 0) return "";
  }

  return (!line || isKnownHallucinationText(line)) ? "" : line;
}

export async function callGeminiTranslator(apiKey, model, prompt, checkCancelled = () => false) {
  if (checkCancelled()) throw new Error("Cancelled");
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model || "gemini-3.5-flash-lite"
  )}:generateContent?key=${encodeURIComponent(apiKey.trim())}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.05, maxOutputTokens: 2400 }
    })
  });
  if (!res.ok) throw new Error("Gemini HTTP " + res.status);
  const data = await res.json();
  return (data?.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("\n");
}

export async function translateBatchWithSlots({
  segments = [],
  glossarySlice = "",
  contextHint = "",
  slot3,
  slot4,
  srcLangLabel = "Auto Detect",
  targetLang = "Burmese (Myanmar)",
  checkCancelled = () => false,
  logLine = () => {}
}) {
  if (!segments || segments.length === 0) return [];
  const joined = segments.map((s, i) => `[${i}] ${s.origText}`).join("\n");
  const prompt = buildBatchTranslatePrompt({
    targetLang,
    srcLangLabel,
    contextHint,
    glossarySlice,
    numberedLines: segments.map((s, i) => `[${i}] ${s.origText}`)
  });

  let rawOut = "";
  const k3 = (slot3?.apiKey || "").trim();
  const k4 = (slot4?.apiKey || "").trim();
  if (!k3 && !k4) throw new Error("Gemini translation key missing.");

  try {
    if (!k3) throw new Error("Primary translate key empty");
    rawOut = await callGeminiTranslator(k3, slot3.model || "gemini-3.5-flash-lite", prompt, checkCancelled);
  } catch (err) {
    if (!k4) throw err;
    logLine(`Slot #3 fallback to Slot #4 (${slot4.model || "gemini-3.5-flash"}): ${err.message}`);
    rawOut = await callGeminiTranslator(k4, slot4.model || "gemini-3.5-flash", prompt, checkCancelled);
  }

  const lines = String(rawOut || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  logLine(`Gemini raw lines received: ${lines.length} for ${segments.length} segments`);

  const map = new Map();
  const fallbackPool = [];
  for (const ln of lines) {
    const m = ln.match(/^\[?(\d+)\]?\s*[|:\-–—.]?\s*(.+)$/);
    if (m) {
      const idx = Number(m[1]);
      if (/^\[?skip\]?$/i.test(m[2].trim())) {
        map.set(idx, "");
        continue;
      }
      const txt = sanitizeTranslatedLine(m[2], targetLang);
      if (txt) {
        map.set(idx, txt);
        continue;
      }
    }
    // Only pool unindexed lines if they look like clean sentences (avoid raw symbols/garbled fragments)
    if (!ln.startsWith("[") && ln.length >= 2) {
      const cleanedAny = sanitizeTranslatedLine(ln, targetLang);
      if (cleanedAny) fallbackPool.push(cleanedAny);
    }
  }

  let fbPtr = 0;
  const out = [];
  for (let i = 0; i < segments.length; i++) {
    let finalText = map.has(i) ? map.get(i) : "";
    if (!finalText && !map.has(i) && fbPtr < fallbackPool.length) {
      finalText = fallbackPool[fbPtr++];
    }
    if (finalText) {
      out.push({
        start: segments[i].start,
        end: segments[i].end,
        origText: segments[i].origText,
        myText: finalText
      });
    }
  }
  return out;
}
