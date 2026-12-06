export function buildTargetedPolishPrompt(items = [], glossary = []) {
  const glossaryBlock =
    Array.isArray(glossary) && glossary.length > 0
      ? `Glossary / Proper Nouns (keep consistent): ${glossary.join(", ")}\n`
      : "";

  const payloadLines = items.map((item) => ({
    id: item.id,
    reasons: item.reasons,
    origText: item.origText,
    draftText: item.currentText
  }));

  return [
    "You are a professional Myanmar subtitle editor.",
    "Fix ONLY the suspect lines listed below into natural, concise, accurate Burmese subtitles.",
    "Rules:",
    "1. Output strictly valid JSON array of objects: [{\"id\": <number>, \"text\": \"<Burmese subtitle>\"}].",
    "2. Keep each line concise (ideally under 65 characters) and suitable for video subtitles.",
    "3. Do NOT leave untranslated English/Chinese words unless they are proper names/terms in the glossary.",
    "4. Do NOT repeat the same line as an adjacent line unless genuinely spoken twice.",
    "5. Never omit meaning or leave a line empty when origText has speech.",
    glossaryBlock,
    "Suspect lines JSON:",
    JSON.stringify(payloadLines)
  ]
    .filter(Boolean)
    .join("\n");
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

export async function requestGeminiTargetedPolish({
  apiKey,
  model = "gemini-2.5-flash",
  items = [],
  glossary = []
}) {
  if (!apiKey || !Array.isArray(items) || items.length === 0) return [];

  const prompt = buildTargetedPolishPrompt(items, glossary);
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.2,
        responseMimeType: "application/json"
      }
    })
  });

  if (!response.ok) {
    const errBody = await response.text().catch(() => "");
    throw new Error(`Gemini HTTP ${response.status}: ${errBody.slice(0, 180)}`);
  }

  const data = await response.json();
  const candidateText =
    data?.candidates?.[0]?.content?.parts?.map((p) => p?.text || "").join("") || "";

  const parsedItems = parseGeminiJsonArray(candidateText);
  return parsedItems
    .filter((row) => row && typeof row.id === "number" && typeof row.text === "string")
    .map((row) => ({ id: row.id, text: row.text.trim() }));
}
