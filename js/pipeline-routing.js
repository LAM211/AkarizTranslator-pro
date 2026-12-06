export const PIPELINE_LIMITS = {
  ONLINE_SHORT_MAX_SEC: 300,      // 5 minutes: single-pass below this
  ONLINE_CHUNK_SEC: 180,          // 3 minutes: auto chunk for 5m-10m online links
  LOCAL_DEFAULT_CHUNK_SEC: 150,   // 2.5 minutes: chunk for >= 15m local videos
  TRANSLATE_BATCH_SIZE: 18,
  POLISH_BATCH_SIZE: 15,
  MAX_DISPLAY_DURATION_SEC: 4.8,
  MIN_DISPLAY_DURATION_SEC: 1.1,
  MAX_GAP_BRIDGE_SEC: 0.35
};

export function resolvePipelinePlan({
  sourceType = "online",
  durationSec = 0,
  groqKeys = [],
  geminiKeys = [],
  glossary = []
}) {
  const cleanGroq = Array.isArray(groqKeys) ? groqKeys.map((k) => (k || "").trim()).filter(Boolean) : [];
  const cleanGemini = Array.isArray(geminiKeys) ? geminiKeys.map((k) => (k || "").trim()).filter(Boolean) : [];
  const cleanGlossary = Array.isArray(glossary) ? glossary.map((g) => (g || "").trim()).filter(Boolean) : [];
  const numericDuration = Number(durationSec) || 0;

  const isLocal = sourceType === "local" || numericDuration >= 900;

  if (!isLocal) {
    const useSinglePass = numericDuration > 0 && numericDuration < PIPELINE_LIMITS.ONLINE_SHORT_MAX_SEC;
    return {
      mode: "online_link",
      modeLabel: useSinglePass
        ? "Online Short (<5m Single-Pass)"
        : "Online Link (180s Auto-Chunk)",
      useSinglePass,
      chunkDurationSec: useSinglePass ? null : PIPELINE_LIMITS.ONLINE_CHUNK_SEC,
      sttConcurrency: 1,
      sttPrimaryIndex: 0,
      allowSttRotation: false,
      translateConcurrency: numericDuration >= 300 && cleanGemini.length > 1 ? 2 : 1,
      translatePrimaryIndex: 0,
      allowParallelGemini: numericDuration >= 300 && cleanGemini.length > 1,
      groqKeys: cleanGroq,
      geminiKeys: cleanGemini,
      glossary: cleanGlossary
    };
  }

  return {
    mode: "local_long",
    modeLabel: "Local Long Video (>=15m Chunked + Dual Pool)",
    useSinglePass: false,
    chunkDurationSec: PIPELINE_LIMITS.LOCAL_DEFAULT_CHUNK_SEC,
    sttConcurrency: Math.min(2, Math.max(1, cleanGroq.length)),
    sttPrimaryIndex: 0,
    allowSttRotation: true,
    translateConcurrency: Math.min(2, Math.max(1, cleanGemini.length)),
    translatePrimaryIndex: 0,
    allowParallelGemini: cleanGemini.length > 1,
    groqKeys: cleanGroq,
    geminiKeys: cleanGemini,
    glossary: cleanGlossary
  };
}

export function buildKeyOrder(keys, workerIndex = 0, allowRotation = false, attempt = 0) {
  if (!Array.isArray(keys) || keys.length === 0) return [];
  const baseIndex = allowRotation
    ? (Number(workerIndex || 0) + Number(attempt || 0)) % keys.length
    : Number(attempt || 0) % keys.length;

  const ordered = [];
  for (let i = 0; i < keys.length; i++) {
    const idx = (baseIndex + i) % keys.length;
    ordered.push({
      key: keys[idx],
      keySlot: idx + 1,
      isFallback: i > 0 || Number(attempt || 0) > 0
    });
  }
  return ordered;
}
