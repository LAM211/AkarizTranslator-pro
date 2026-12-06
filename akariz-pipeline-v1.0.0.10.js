/**
 * AkarizTranslator-pro v1.0.0.10 Core Pipeline Module
 * Keep as ./akariz-pipeline-v1.0.0.10.js alongside index.html
 */

export const PROVIDER_MODELS = {
  groq: {
    label: "Groq",
    stt: [
      { id: "whisper-large-v3-turbo", name: "whisper-large-v3-turbo (Fast / Quota Friendly STT)" },
      { id: "whisper-large-v3", name: "whisper-large-v3 (High Accuracy STT)" }
    ],
    llm: [
      { id: "openai/gpt-oss-120b", name: "openai/gpt-oss-120b (Strong Translate)" },
      { id: "openai/gpt-oss-20b", name: "openai/gpt-oss-20b (Fast Backup Translate)" },
      { id: "qwen/qwen3.8-27b", name: "qwen/qwen3.8-27b (Chinese / Context Translate)" },
      { id: "llama-3.3-70b-versatile", name: "llama-3.3-70b-versatile (General Translate)" },
      { id: "llama-3.1-8b-instant", name: "llama-3.1-8b-instant (Ultra-Fast Translate)" }
    ]
  },
  gemini: {
    label: "Gemini",
    stt: [
      { id: "gemini-3.5-transcribe", name: "gemini-3.5-transcribe (Dedicated STT)" },
      { id: "gemini-3.8-flash", name: "gemini-3.8-flash (Multimodal Audio Fallback)" },
      { id: "gemini-3.6-flash", name: "gemini-3.6-flash (Multimodal Audio)" }
    ],
    llm: [
      { id: "gemini-3.8-flash", name: "gemini-3.8-flash (Gemini 3.8)" },
      { id: "gemini-3.5-flash-lite", name: "gemini-3.5-flash-lite (Gemini 3.5)" },
      { id: "gemini-3.1-flash-lite", name: "gemini-3.1-flash-lite (Gemini 3.1)" },
      { id: "gemini-3.6-flash", name: "gemini-3.6-flash (Gemini 3.6)" },
      { id: "gemini-4-hydrogen", name: "gemini-4-hydrogen (Gemini 4)" },
      { id: "gemini-4-argon", name: "gemini-4-argon (High Reasoning)" },
      { id: "gemini-4-carbon", name: "gemini-4-carbon (Max Reasoning)" },
      { id: "gemini-3-flash-preview", name: "gemini-3-flash-preview (Gemini 3)" },
      { id: "gemini-2.5-flash-lite", name: "gemini-2.5-flash-lite (Gemini 2.5)" },
      { id: "gemini-2.5-flash", name: "gemini-2.5-flash (Gemini 2.5)" }
    ]
  },
  openai: {
    label: "OpenAI",
    stt: [
      { id: "gpt-transcribe", name: "gpt-transcribe (STT)" },
      { id: "whisper-1", name: "whisper-1 (Timestamps STT)" }
    ],
    llm: [
      { id: "gpt-4o-mini", name: "gpt-4o-mini (Translate)" }
    ]
  }
};

export const DEFAULT_FOUR_SLOTS = [
  {
    slot: 1,
    role: "primary_stt",
    label: "Slot #1 (Primary STT)",
    provider: "groq",
    model: "whisper-large-v3-turbo",
    apiKey: ""
  },
  {
    slot: 2,
    role: "fallback_stt",
    label: "Slot #2 (Fallback / Backup STT)",
    provider: "gemini",
    model: "gemini-3.5-transcribe",
    apiKey: ""
  },
  {
    slot: 3,
    role: "primary_translate",
    label: "Slot #3 (Primary Translate)",
    provider: "gemini",
    model: "gemini-3.8-flash",
    apiKey: ""
  },
  {
    slot: 4,
    role: "backup_translate",
    label: "Slot #4 (Backup Translate)",
    provider: "groq",
    model: "openai/gpt-oss-120b",
    apiKey: ""
  }
];

export function getModelsForProvider(provider, role = "all") {
  const p = PROVIDER_MODELS[provider];
  if (!p) return [];
  if (role === "stt") return p.stt;
  if (role === "translate") return p.llm;
  const map = new Map();
  [...p.stt, ...p.llm].forEach((m) => map.set(m.id, m));
  return Array.from(map.values());
}

/**
 * Fixes stray Latin/non-Burmese characters inside Burmese words (e.g. "ဘاကြောင့်" -> "ဘာကြောင့်")
 * and cleans duplicate virama/asat or broken spacing.
 */
export function cleanBurmeseText(text) {
  if (!text || typeof text !== "string") return "";
  const MY = "\\u1000-\\u109F\\uAA60-\\uAA7F\\uA9E0-\\uA9FF";
  return text
    .replace(new RegExp(`([${MY}])[A-Za-z]+([${MY}])`, "g"), "$1$2")
    .replace(new RegExp(`([${MY}])[A-Za-z]{1,3}(?=\\s|$|[${MY}])`, "g"), "$1")
    .replace(new RegExp(`(?<=^|\\s|[${MY}])[A-Za-z]{1,2}([${MY}])`, "g"), "$1")
    .replace(new RegExp(`([${MY}])[^\\u1000-\\u109F\\uAA60-\\uAA7F\\uA9E0-\\uA9FF\\s0-9.,!?;:'"()\\-–—…]+([${MY}])`, "g"), "$1$2")
    .replace(/ဘ[aA](?=[က-အ\s])/g, "ဘာ")
    .replace(/်{2,}/g, "်")
    .replace(/\s+([၊။!?;:,])/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

/**
 * Prevents tiny trailing tails (< minTailSec) from getting cut off or skipped at the end.
 */
export function planAudioChunks(totalDurationSec, requestedChunkSec = 120, minTailSec = 4) {
  const chunkLen = Math.max(20, Number(requestedChunkSec) || 120);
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
  const parts = [
    "Continuous spoken dialogue from the very beginning (0s) to the very end, do not skip opening or closing speech.",
    basePrompt || "",
    terms ? `Names/Terms: ${terms}` : "",
    extraPrompt || ""
  ].filter(Boolean);
  return parts.join(" ").trim();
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
    `Transcribe every spoken line in this ${dur > 0 ? dur.toFixed(1) + "s " : ""}audio clip from start (${startSec.toFixed(1)}s) to end without skipping early or final lines.`,
    promptHint ? `Context: ${promptHint}` : "",
    "Return plain dialogue lines only."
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
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0) return [];
  const span = Math.max(1, dur || lines.length * 2.5);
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
  if (!Array.isArray(segments) || segments.length === 0) return dur >= 8;
  const firstStart = Number(segments[0].start) || chunkStartSec;
  const lastEnd = Number(segments[segments.length - 1].end) || chunkStartSec;
  // Missed opening speech (e.g. 0-30s skip)
  if (dur >= 15 && firstStart - chunkStartSec > 12) return true;
  // Truncated tail near end of chunk
  if (dur >= 15 && chunkEndSec - lastEnd > 5) return true;
  return false;
}
