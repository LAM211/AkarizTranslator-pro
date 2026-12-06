/**
 * Groq Whisper STT caller.
 * Accepts `chunk` as { blob, startSec, endSec } or a Blob/File directly.
 */
export async function transcribeChunkWithGroq({
  apiKey,
  chunk,
  model = "whisper-large-v3-turbo",
  prompt = ""
}) {
  if (!apiKey) throw new Error("Missing Groq API key.");

  const blob = chunk instanceof Blob || chunk instanceof File ? chunk : chunk?.blob;
  if (!blob) throw new Error("Missing audio blob for Groq STT.");

  const formData = new FormData();
  formData.append("file", blob, "audio-chunk.wav");
  formData.append("model", model);
  formData.append("response_format", "verbose_json");
  formData.append("temperature", "0");
  if (prompt) {
    formData.append("prompt", prompt);
  }

  const response = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`
    },
    body: formData
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    throw new Error(`Groq HTTP ${response.status}: ${errText.slice(0, 180)}`);
  }

  const data = await response.json();
  if (Array.isArray(data?.segments) && data.segments.length > 0) {
    return {
      segments: data.segments.map((s) => ({
        start: Number(s.start) || 0,
        end: Number(s.end) || 0,
        text: (s.text || "").trim()
      }))
    };
  }

  const fallbackText = (data?.text || "").trim();
  if (!fallbackText) {
    return { segments: [] };
  }

  return {
    segments: [
      {
        start: 0,
        end: Number(data?.duration) || Number(chunk?.durationSec) || 5,
        text: fallbackText
      }
    ]
  };
}

export function parseGeminiJsonArray(rawText) {
  if (!rawText || typeof rawText !== "string") return [];

  const cleaned = rawText
    .replace(/```json\s*/gi, "")
    .replace(/```\s*/g, "")
    .trim();

  try {
    const parsed = JSON.parse(cleaned);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && Array.isArray(parsed.items)) return parsed.items;
    if (parsed && Array.isArray(parsed.results)) return parsed.results;
  } catch (_) {
    // Fallback to bracket extraction below
  }

  const startBracket = cleaned.indexOf("[");
  const endBracket = cleaned.lastIndexOf("]");
  if (startBracket !== -1 && endBracket !== -1 && endBracket > startBracket) {
    const slice = cleaned.slice(startBracket, endBracket + 1);
    try {
      const parsedSlice = JSON.parse(slice);
      if (Array.isArray(parsedSlice)) return parsedSlice;
    } catch (_) {
      return [];
    }
  }

  return [];
}

function buildBatchTranslatePrompt(items = [], glossary = []) {
  const glossaryLine =
    Array.isArray(glossary) && glossary.length > 0
      ? `Glossary / Proper Names (keep consistent): ${glossary.join(", ")}\n`
      : "";

  return [
    "You are an expert Myanmar video subtitle translator.",
    "Translate each line into natural, fluent, conversational Burmese suitable for video subtitles.",
    "Quality rules:",
    "1. Use natural spoken/subtitle Burmese rather than stiff literary phrasing.",
    "2. Keep each subtitle concise (ideally under 65 characters) so viewers can read easily.",
    "3. Keep character names and glossary terms consistent across all lines.",
    "4. Do NOT skip any line; every input item must produce a Burmese subtitle.",
    "5. Return ONLY a valid JSON array: [{\"id\": <number>, \"text\": \"<Burmese subtitle>\"}].",
    glossaryLine,
    "Lines to translate:",
    JSON.stringify(items)
  ]
    .filter(Boolean)
    .join("\n");
}

function buildTargetedPolishPrompt(items = [], glossary = []) {
  const glossaryLine =
    Array.isArray(glossary) && glossary.length > 0
      ? `Glossary / Proper Names (keep consistent): ${glossary.join(", ")}\n`
      : "";

  const compactItems = items.map((item) => ({
    id: item.id,
    reasons: item.reasons,
    origText: item.origText,
    draftText: item.currentText
  }));

  return [
    "You are a senior Myanmar subtitle editor doing a targeted final polish.",
    "Fix ONLY the suspect lines listed below so they are accurate, natural Burmese subtitles.",
    "Rules:",
    "1. Return ONLY a valid JSON array: [{\"id\": <number>, \"text\": \"<Burmese subtitle>\"}].",
    "2. Make the Burmese sound natural and clear for video viewing.",
    "3. Keep lines concise (ideally under 65 characters) and remove accidental duplicate lines.",
    "4. Do not leave untranslated English/Chinese words unless they are proper names in the glossary.",
    glossaryLine,
    "Suspect lines:",
    JSON.stringify(compactItems)
  ]
    .filter(Boolean)
    .join("\n");
}

export async function translateWithGemini({
  apiKey,
  mode = "batch_translate",
  model = "gemini-2.5-flash",
  items = [],
  glossary = []
}) {
  if (!apiKey) throw new Error("Missing Gemini API key.");
  if (!Array.isArray(items) || items.length === 0) return [];

  const prompt =
    mode === "polish_suspects"
      ? buildTargetedPolishPrompt(items, glossary)
      : buildBatchTranslatePrompt(items, glossary);

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.25,
        responseMimeType: "application/json"
      }
    })
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    throw new Error(`Gemini HTTP ${response.status}: ${errText.slice(0, 180)}`);
  }

  const data = await response.json();
  const rawText =
    data?.candidates?.[0]?.content?.parts?.map((p) => p?.text || "").join("") || "";

  const parsed = parseGeminiJsonArray(rawText);
  return parsed
    .filter((row) => row && typeof row.id === "number" && typeof row.text === "string")
    .map((row) => ({ id: row.id, text: row.text.trim() }));
}
