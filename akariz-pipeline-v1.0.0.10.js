/**
 * AkarizTranslator-pro v1.0.0.10 Core Pipeline Module
 * - 4 Slots (Provider + API Key + Dynamic Model Selector per slot)
 * - Groq Whisper STT with tailored prompt, temperature & tail/boundary safeguard
 * - Gemini Fallback STT (gemini-3.5-transcribe or multimodal Gemini)
 * - Burmese character / glyph corruption cleanup filter
 */

export const PROVIDER_MODELS = {
  groq: {
    label: "Groq",
    stt: [
      { id: "whisper-large-v3", name: "whisper-large-v3 (High Accuracy STT)" },
      { id: "whisper-large-v3-turbo", name: "whisper-large-v3-turbo (Fast / Quota Friendly STT)" }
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
      { id: "gemini-3.5-flash-lite", name: "gemini-3.5-flash-lite (Fast Batch Translate)" },
      { id: "gemini-3.1-flash-lite", name: "gemini-3.1-flash-lite (High Throughput Translate)" },
      { id: "gemini-3.6-flash", name: "gemini-3.6-flash (Multimodal Translate)" },
      { id: "gemini-3.8-flash", name: "gemini-3.8-flash (Complex Context Translate)" },
      { id: "gemini-4-hydrogen", name: "gemini-4-hydrogen (Fast Everyday / Multimodal)" },
      { id: "gemini-4-argon", name: "gemini-4-argon (High Reasoning Translate)" },
      { id: "gemini-4-carbon", name: "gemini-4-carbon (Max Reasoning)" }
    ]
  },
  openai: {
    label: "OpenAI (Optional)",
    stt: [
      { id: "gpt-transcribe", name: "gpt-transcribe (Dictation / File STT)" },
      { id: "whisper-1", name: "whisper-1 (Timestamps / SRT STT)" }
    ],
    llm: [
      { id: "gpt-4o-mini", name: "gpt-4o-mini (Translate)" }
    ]
  }
};

export const DEFAULT_SLOT_CONFIG = [
  {
    slot: 1,
    role: "primary_stt",
    roleLabel: "Slot #1 · Primary STT",
    provider: "groq",
    model: "whisper-large-v3",
    apiKey: ""
  },
  {
    slot: 2,
    role: "fallback_stt",
    roleLabel: "Slot #2 · Fallback STT",
    provider: "gemini",
    model: "gemini-3.5-transcribe",
    apiKey: ""
  },
  {
    slot: 3,
    role: "primary_translate",
    roleLabel: "Slot #3 · Primary Translate",
    provider: "gemini",
    model: "gemini-3.5-flash-lite",
    apiKey: ""
  },
  {
    slot: 4,
    role: "backup_translate",
    roleLabel: "Slot #4 · Backup Translate",
    provider: "groq",
    model: "openai/gpt-oss-120b",
    apiKey: ""
  }
];

/**
 * Returns available models for a given provider & intended role ('stt' | 'translate' | 'all')
 */
export function getModelsForProvider(provider, role = "all") {
  const p = PROVIDER_MODELS[provider];
  if (!p) return [];
  if (role === "stt") return p.stt;
  if (role === "translate") return p.llm;
  // Deduplicate by id
  const map = new Map();
  [...p.stt, ...p.llm].forEach((m) => map.set(m.id, m));
  return Array.from(map.values());
}

/**
 * Burmese character / glyph corruption cleanup filter
 * Fixes stray Latin/non-Burmese characters mixed inside Burmese words (e.g., "ဘاကြောင့်", "ဂုဏ်သرامင်းအိမ်")
 * and normalizes broken stacking / virama / spacing artifacts.
 */
export function cleanBurmeseText(text) {
  if (!text || typeof text !== "string") return "";

  const BURMESE_BLOCK = "\\u1000-\\u109F\\uAA60-\\uAA7F\\uA9E0-\\uA9FF";

  let out = text
    // Remove stray non-Burmese letters/symbols embedded directly inside Burmese words
    // e.g. "ဘاကြောင့်" -> "ဘာကြောင့်" (when followed by Burmese), or strip stray Latin letters inside Burmese tokens
    .replace(
      new RegExp(`([${BURMESE_BLOCK}])[A-Za-z]+([${BURMESE_BLOCK}])`, "g"),
      "$1$2"
    )
    .replace(
      new RegExp(`([${BURMESE_BLOCK}])[A-Za-z]{1,3}(?=\\s|$|[${BURMESE_BLOCK}])`, "g"),
      "$1"
    )
    .replace(
      new RegExp(`(?<=^|\\s|[${BURMESE_BLOCK}])[A-Za-z]{1,2}([${BURMESE_BLOCK}])`, "g"),
      "$1"
    )
    // Remove stray Arabic/Indic/random non-Burmese/non-CJK/non-ASCII-punctuation artifacts inside Burmese lines
    .replace(
      new RegExp(`([${BURMESE_BLOCK}])[^\\u1000-\\u109F\\uAA60-\\uAA7F\\uA9E0-\\uA9FF\\s0-9.,!?;:'"()\\-–—…]+([${BURMESE_BLOCK}])`, "g"),
      "$1$2"
    )
    // Fix common "ဘا" -> "ဘာ" typo specifically
    .replace(/ဘ[aA](?=[က-အ\s])/g, "ဘာ")
    // Clean duplicate asat / virama (်် -> ်) and stray spaces before punctuation
    .replace(/်{2,}/g, "်")
    .replace(/\s+([၊။!?;:,])/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .trim();

  return out;
}

/**
 * Tail & boundary safeguard for short/medium audio clips:
 * Ensures chunks don't leave a tiny trailing tail (< 4s) that Whisper drops,
 * by merging a tiny final remainder into the previous chunk if duration allows.
 */
export function planAudioChunks(totalDurationSec, requestedChunkSec = 120, minTailSec = 4) {
  const chunkLen = Math.max(15, Number(requestedChunkSec) || 120);
  if (!totalDurationSec || totalDurationSec <= chunkLen) {
    return [{ index: 0, start: 0, end: totalDurationSec || 0 }];
  }

  const chunks = [];
  let cursor = 0;
  let idx = 0;

  while (cursor < totalDurationSec) {
    let nextEnd = Math.min(cursor + chunkLen, totalDurationSec);
    const remainingAfter = totalDurationSec - nextEnd;

    // If remaining tail is tiny (< minTailSec), extend current chunk to capture the tail cleanly
    if (remainingAfter > 0 && remainingAfter < minTailSec) {
      nextEnd = totalDurationSec;
    }

    chunks.push({
      index: idx++,
      start: Number(cursor.toFixed(3)),
      end: Number(nextEnd.toFixed(3)),
      duration: Number((nextEnd - cursor).toFixed(3))
    });
    cursor = nextEnd;
  }

  return chunks;
}

/**
 * Builds an anti-skip, dialogue-friendly Whisper prompt
 */
export function buildWhisperPrompt(customContext = "", glossaryText = "") {
  const terms = (glossaryText || "")
    .split("\n")
    .map((line) => line.split("=")[1]?.trim() || line.split("=")[0]?.trim())
    .filter(Boolean)
    .slice(0, 25)
    .join(", ");

  const base =
    "Short drama dialogue with continuous speech from start to end, including early opening lines and final ending lines.";
  const termPart = terms ? ` Key names and terms: ${terms}.` : "";
  const extraPart = customContext ? ` ${customContext.trim()}` : "";
  return `${base}${termPart}${extraPart}`.trim();
}

/**
 * Calls Groq Whisper STT with anti-skip & tail settings
 */
export async function transcribeWithGroqWhisper({
  apiKey,
  model = "whisper-large-v3",
  audioBlob,
  language = "zh",
  prompt = "",
  temperature = 0,
  chunkOffsetSec = 0
}) {
  if (!apiKey) throw new Error("Groq API key is missing.");

  const formData = new FormData();
  const ext = audioBlob.type?.includes("wav") ? "wav" : "mp3";
  formData.append("file", audioBlob, `chunk_${chunkOffsetSec}.${ext}`);
  formData.append("model", model);
  if (language) formData.append("language", language);
  if (prompt) formData.append("prompt", prompt);
  // verbose_json gives segments + timestamps so we can check coverage & offset
  formData.append("response_format", "verbose_json");
  formData.append("temperature", String(temperature ?? 0));

  const res = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`
    },
    body: formData
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Groq Whisper error (${res.status}): ${errText}`);
  }

  const data = await res.json();
  const segments = Array.isArray(data.segments)
    ? data.segments.map((s) => ({
        start: Number(((s.start ?? 0) + chunkOffsetSec).toFixed(2)),
        end: Number(((s.end ?? 0) + chunkOffsetSec).toFixed(2)),
        text: (s.text || "").trim()
      }))
    : [];

  return {
    text: (data.text || "").trim(),
    segments,
    raw: data
  };
}

/**
 * Converts a Blob to base64 string (without data URI prefix)
 */
async function blobToBase64(blob) {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

/**
 * Fallback STT via Gemini (supports gemini-3.5-transcribe or multimodal Gemini models)
 */
export async function transcribeWithGeminiFallback({
  apiKey,
  model = "gemini-3.5-transcribe",
  audioBlob,
  sourceLang = "Chinese",
  promptHint = "",
  chunkOffsetSec = 0
}) {
  if (!apiKey) throw new Error("Gemini API key is missing.");

  const base64Audio = await blobToBase64(audioBlob);
  const mimeType = audioBlob.type || "audio/mp3";

  const instruction = [
    `Transcribe all spoken ${sourceLang} dialogue accurately from beginning to end without skipping early or final lines.`,
    `Add offset ${chunkOffsetSec}s if providing timestamps.`,
    promptHint ? `Context/Terms: ${promptHint}` : "",
    "Return clean transcript lines only."
  ]
    .filter(Boolean)
    .join(" ");

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const body = {
    contents: [
      {
        parts: [
          {
            inlineData: {
              mimeType,
              data: base64Audio
            }
          },
          { text: instruction }
        ]
      }
    ],
    generationConfig: {
      temperature: 0
    }
  };

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gemini STT fallback error (${res.status}): ${errText}`);
  }

  const data = await res.json();
  const text =
    data?.candidates?.[0]?.content?.parts
      ?.map((p) => p.text || "")
      .join("\n")
      .trim() || "";

  return {
    text,
    segments: [],
    raw: data
  };
}

/**
 * Detects if primary STT likely missed early dialogue (e.g., 0-30s) or ended too early
 */
export function shouldTriggerSttFallback(sttResult, expectedDurationSec = 0, mode = "auto_suspicious") {
  if (mode === "never") return false;
  if (mode === "always") return true;

  const text = (sttResult?.text || "").trim();
  if (!text) return true;

  const segs = sttResult?.segments || [];
  if (segs.length > 0) {
    const firstStart = segs[0].start ?? 0;
    const lastEnd = segs[segs.length - 1].end ?? 0;
    // Missed opening dialogue (e.g. starts > 12s into a clip)
    if (firstStart > 12 && expectedDurationSec >= 15) return true;
    // Truncated near the end (> 5s short of expected duration)
    if (expectedDurationSec > 0 && expectedDurationSec - lastEnd > 5) return true;
  }

  // Very short output relative to duration (rough heuristic: < 12 chars per 15s)
  if (expectedDurationSec >= 20 && text.length < Math.floor(expectedDurationSec / 15) * 12) {
    return true;
  }

  return false;
}

/**
 * Unified STT runner using Slot #1 (Primary) and Slot #2 (Fallback)
 */
export async function runSttWithFallback({
  slot1,
  slot2,
  audioBlob,
  durationSec = 0,
  chunkOffsetSec = 0,
  language = "zh",
  prompt = "",
  temperature = 0,
  fallbackMode = "auto_suspicious"
}) {
  let primaryResult = null;
  let primaryError = null;

  try {
    if (slot1?.provider === "gemini") {
      primaryResult = await transcribeWithGeminiFallback({
        apiKey: slot1.apiKey,
        model: slot1.model,
        audioBlob,
        promptHint: prompt,
        chunkOffsetSec
      });
    } else {
      // Default Groq Whisper
      primaryResult = await transcribeWithGroqWhisper({
        apiKey: slot1.apiKey,
        model: slot1.model || "whisper-large-v3",
        audioBlob,
        language,
        prompt,
        temperature,
        chunkOffsetSec
      });
    }
  } catch (err) {
    primaryError = err;
  }

  const needsFallback =
    Boolean(primaryError) ||
    shouldTriggerSttFallback(primaryResult, durationSec, fallbackMode);

  if (needsFallback && slot2?.apiKey) {
    try {
      const fallbackRes =
        slot2.provider === "groq"
          ? await transcribeWithGroqWhisper({
              apiKey: slot2.apiKey,
              model: slot2.model || "whisper-large-v3",
              audioBlob,
              language,
              prompt,
              // Slightly higher temperature on retry if primary had repetition/skip issues
              temperature: Math.min(1, (Number(temperature) || 0) + 0.2),
              chunkOffsetSec
            })
          : await transcribeWithGeminiFallback({
              apiKey: slot2.apiKey,
              model: slot2.model || "gemini-3.5-transcribe",
              audioBlob,
              promptHint: prompt,
              chunkOffsetSec
            });

      if (fallbackRes?.text) {
        return {
          ...fallbackRes,
          usedFallback: true,
          primaryError: primaryError?.message || null
        };
      }
    } catch (fbErr) {
      if (primaryResult) {
        return {
          ...primaryResult,
          usedFallback: false,
          fallbackError: fbErr.message
        };
      }
      throw fbErr;
    }
  }

  if (primaryError) throw primaryError;
  return { ...primaryResult, usedFallback: false };
}

/**
 * Translates text using Slot #3 (Primary Translate) with Slot #4 (Backup Translate) fallback,
 * then runs cleanBurmeseText() on the output.
 */
export async function translateToBurmese({
  slot3,
  slot4,
  linesOrText,
  glossaryText = "",
  targetLanguage = "Burmese"
}) {
  const inputText = Array.isArray(linesOrText)
    ? linesOrText.join("\n")
    : String(linesOrText || "");

  if (!inputText.trim()) return "";

  const systemPrompt = [
    `You are a subtitle translator translating into natural, clean ${targetLanguage}.`,
    "Output ONLY the translated lines in the exact same line order. Do not add explanations or notes.",
    "Use valid Burmese orthography and spelling without stray Latin or broken characters.",
    glossaryText.trim() ? `Glossary mappings:\n${glossaryText.trim()}` : ""
  ]
    .filter(Boolean)
    .join("\n\n");

  async function callTranslatorSlot(slot) {
    if (!slot?.apiKey) throw new Error("Translator slot API key missing.");

    if (slot.provider === "groq") {
      const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${slot.apiKey}`
        },
        body: JSON.stringify({
          model: slot.model || "openai/gpt-oss-120b",
          temperature: 0.2,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: inputText }
          ]
        })
      });
      if (!res.ok) {
        throw new Error(`Groq translate error (${res.status}): ${await res.text()}`);
      }
      const data = await res.json();
      return data?.choices?.[0]?.message?.content || "";
    }

    // Default Gemini
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      slot.model || "gemini-3.5-flash-lite"
    )}:generateContent?key=${encodeURIComponent(slot.apiKey)}`;

    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ parts: [{ text: inputText }] }],
        generationConfig: { temperature: 0.2 }
      })
    });
    if (!res.ok) {
      throw new Error(`Gemini translate error (${res.status}): ${await res.text()}`);
    }
    const data = await res.json();
    return (
      data?.candidates?.[0]?.content?.parts
        ?.map((p) => p.text || "")
        .join("\n") || ""
    );
  }

  let rawTranslated = "";
  try {
    rawTranslated = await callTranslatorSlot(slot3);
  } catch (err) {
    if (!slot4?.apiKey) throw err;
    rawTranslated = await callTranslatorSlot(slot4);
  }

  // Apply Burmese cleanup line-by-line so line structure stays intact
  return rawTranslated
    .split("\n")
    .map((line) => cleanBurmeseText(line))
    .join("\n")
    .trim();
}
