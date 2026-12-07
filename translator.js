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

  out = out.replace(/[^\u1000-\u109F\uAA60-\uAA7F\uA9E0-\uA9FF0-9A-Za-z\s၊။!?;:(),\-–—'"…]/g, "");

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
    const cleanText = String(cue?.text || "").trim();
    if (!cleanText || isKnownHallucinationText(cleanText)) continue;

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
  targetLang = "Burmese (Myanmar)",
  srcLangLabel = "Chinese",
  contextHint = "",
  glossarySlice = "",
  numberedLines = []
}) {
  const joined = Array.isArray(numberedLines)
    ? numberedLines.join("\n")
    : String(numberedLines || "");

  return (
    `Translate EACH numbered short-drama dialogue line into natural, concise, everyday spoken ${targetLang} (Source: ${srcLangLabel}).\n` +
    `Strict Rules:\n` +
    `1. Keep [index] at the start of every line and translate every spoken line clearly.\n` +
    `2. Stay faithful to the actual line; NEVER add social-media outro/CTA lines (like/subscribe/share).\n` +
    `3. If a line is pure noise or unintelligible, output [index] [skip].\n` +
    `4. Output ONLY ${targetLang} translation text for each line.\n` +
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
    "Short drama spoken dialogue only. Transcribe exact spoken words faithfully without adding BGM or sound effects.",
    basePrompt || "",
    terms ? `Key terms: ${terms}` : "",
    extraPrompt || ""
  ].filter(Boolean).join(" ").trim();
}

export function filterSttHallucinations(segments) {
  const cleaned = [];
  let prev = "";
  for (const seg of (segments || [])) {
    const txt = sanitizeSttLine(seg.origText || "");
    if (!txt || isKnownHallucinationText(txt)) continue;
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
  const validKeys = keys.map((k) => String(k || "").trim()).filter(Boolean);
  if (validKeys.length === 0) throw new Error("Groq STT API key missing.");

  let lastErr = null;
  const safeTemp = Math.max(0, Math.min(0.4, Number(tempVal) || 0));

  for (let kIdx = 0; kIdx < validKeys.length; kIdx++) {
    const key = validKeys[kIdx];
    const keyLabel = kIdx === 0 ? "Groq Key #1" : `Groq Key #${kIdx + 1} (Backup)`;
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

        const filtered = filterSttHallucinations(mapped);
        if (filtered.length > 0 || kIdx === validKeys.length - 1) {
          logLine(`Chunk #${chunk.index + 1} STT [${keyLabel}]: ${filtered.length} lines`);
          return filtered;
        }
        logLine(`Chunk #${chunk.index + 1} ${keyLabel} returned 0 lines, trying next Groq key...`);
      } catch (err) {
        lastErr = err;
        logLine(`Chunk #${chunk.index + 1} ${keyLabel} attempt ${attempt + 1} failed: ${err.message}`);
        await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
      }
    }
  }
  throw lastErr || new Error("Groq STT failed across all Groq keys.");
}

// Groq-only STT entry point (Gemini is dedicated exclusively to Translation)
export async function transcribeChunkWithSlots({
  chunk,
  slot1,
  slot2,
  srcLangCfg,
  glossaryMap,
  tempVal = 0,
  extraPrompt = "",
  checkCancelled = () => false,
  logLine = () => {}
}) {
  const groqKeys = [
    slot1?.provider === "groq" ? slot1?.apiKey : "",
    slot1?.backupApiKey || "",
    slot2?.provider === "groq" ? slot2?.apiKey : "",
    slot2?.backupApiKey || ""
  ].map((k) => String(k || "").trim()).filter(Boolean);

  const uniqueKeys = Array.from(new Set(groqKeys));
  if (uniqueKeys.length === 0) {
    throw new Error("No Groq STT API key configured.");
  }

  const groqModel =
    (slot1?.provider === "groq" && slot1?.model) ||
    (slot2?.provider === "groq" && slot2?.model) ||
    "whisper-large-v3";

  return transcribeChunkGroqWithKeys({
    chunk,
    keys: uniqueKeys,
    model: groqModel,
    srcLangCfg,
    glossaryMap,
    tempVal,
    extraPrompt,
    maxRetries: 1,
    checkCancelled,
    logLine
  });
}

export function sanitizeTranslatedLine(rawLine, targetLang) {
  let line = String(rawLine || "").trim();
  if (!line || /^\[?skip\]?$/i.test(line)) return "";
  if (line.includes("->")) line = line.split("->").pop().trim();
  line = line.replace(/^\[?\d+\]?\s*[|:\-–—.]?\s*/, "").trim();
  if (!line) return "";

  if (/burmese|myanmar/i.test(String(targetLang || ""))) {
    line = cleanBurmeseText(line);
    const mmChars = (line.match(/[\u1000-\u109F]/g) || []).length;
    const latinChars = (line.match(/[A-Za-z0-9]/g) || []).length;
    if (mmChars === 0 && latinChars === 0) return "";
  }

  return (!line || isKnownHallucinationText(line)) ? "" : line;
}

export async function callGeminiTranslator(apiKey, model, prompt, checkCancelled = () => false) {
  if (checkCancelled()) throw new Error("Cancelled");
  const cleanKey = String(apiKey || "").trim();
  if (!cleanKey) throw new Error("Gemini API key missing.");
  const targetModel = model || "gemini-2.5-flash";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    targetModel
  )}:generateContent?key=${encodeURIComponent(cleanKey)}`;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 25000);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.1, maxOutputTokens: 4096 }
      })
    });
    if (!res.ok) {
      const errSnippet = (await res.text().catch(() => "")).slice(0, 120);
      throw new Error(`Gemini HTTP ${res.status}${errSnippet ? ": " + errSnippet : ""}`);
    }
    const data = await res.json();
    return (data?.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("\n");
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function translateBatchWithSlots({
  segments = [],
  glossarySlice = "",
  contextHint = "",
  slot3,
  slot4,
  geminiKeys = [],
  batchIndex = 0,
  srcLangLabel = "Auto Detect",
  targetLang = "Burmese (Myanmar)",
  checkCancelled = () => false,
  logLine = () => {}
}) {
  if (!segments || segments.length === 0) return [];

  const numberedLines = segments.map((s, i) => `[${i}] ${s.origText}`);
  const prompt = buildBatchTranslatePrompt({
    targetLang,
    srcLangLabel,
    contextHint,
    glossarySlice,
    numberedLines
  });

  const pool = [];
  if (Array.isArray(geminiKeys)) {
    for (const entry of geminiKeys) {
      if (typeof entry === "string" && entry.trim()) {
        pool.push({
          key: entry.trim(),
          model: slot3?.model || slot4?.model || "gemini-2.5-flash",
          label: "Gemini Key"
        });
      } else if (entry && entry.key && String(entry.key).trim()) {
        pool.push({
          key: String(entry.key).trim(),
          model: entry.model || slot3?.model || slot4?.model || "gemini-2.5-flash",
          label: entry.label || "Gemini Key"
        });
      }
    }
  }

  if (pool.length === 0) {
    if ((slot3?.apiKey || "").trim()) {
      pool.push({ key: slot3.apiKey.trim(), model: slot3.model || "gemini-2.5-flash", label: "Gemini Key #1" });
    }
    if ((slot3?.backupApiKey || "").trim()) {
      pool.push({ key: slot3.backupApiKey.trim(), model: slot3.model || "gemini-2.5-flash", label: "Gemini Key #2" });
    }
    if ((slot4?.apiKey || "").trim()) {
      pool.push({ key: slot4.apiKey.trim(), model: slot4.model || "gemini-2.5-flash", label: "Gemini Key #3" });
    }
    if ((slot4?.backupApiKey || "").trim()) {
      pool.push({ key: slot4.backupApiKey.trim(), model: slot4.model || "gemini-2.5-flash", label: "Gemini Key #4" });
    }
  }

  const dedupedPool = [];
  const seenKeys = new Set();
  for (const item of pool) {
    if (!seenKeys.has(item.key)) {
      seenKeys.add(item.key);
      dedupedPool.push({ ...item, label: `Gemini Key #${dedupedPool.length + 1}` });
    }
  }

  if (dedupedPool.length === 0) {
    throw new Error("Gemini translation API key missing.");
  }

  const startIdx = Math.abs(Number(batchIndex) || 0) % dedupedPool.length;
  const orderedPool = [
    ...dedupedPool.slice(startIdx),
    ...dedupedPool.slice(0, startIdx)
  ];

  let rawOut = "";
  let lastErr = null;
  let usedLabel = "";

  for (let i = 0; i < orderedPool.length; i++) {
    if (checkCancelled()) throw new Error("Cancelled");
    const candidate = orderedPool[i];
    try {
      rawOut = await callGeminiTranslator(candidate.key, candidate.model, prompt, checkCancelled);
      if (String(rawOut || "").trim()) {
        usedLabel = `${candidate.label} (${candidate.model})`;
        break;
      }
      throw new Error("Empty response from Gemini.");
    } catch (err) {
      lastErr = err;
      logLine(`Batch #${Number(batchIndex) + 1} ${candidate.label} failed: ${err.message}`);
    }
  }

  if (!String(rawOut || "").trim()) {
    throw lastErr || new Error("All Gemini translation keys failed.");
  }

  const lines = String(rawOut || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  logLine(`Batch #${Number(batchIndex) + 1} [${usedLabel}] raw lines: ${lines.length} for ${segments.length} segments`);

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
