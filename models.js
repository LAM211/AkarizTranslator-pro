// models.js — Provider & Model definitions for AkarizTranslator-pro V1.0.0.10

export const CUSTOM_MODEL_VALUE = "__custom__";

export const SOURCE_LANGUAGES = [
  { id: "auto", label: "Auto Detect" },
  { id: "zh", label: "Chinese (Mandarin)" },
  { id: "en", label: "English" },
  { id: "ja", label: "Japanese" },
  { id: "ko", label: "Korean" },
  { id: "th", label: "Thai" },
  { id: "my", label: "Burmese" }
];

export const TARGET_LANGUAGES = [
  { id: "my", label: "Burmese (Myanmar)" },
  { id: "en", label: "English" },
  { id: "th", label: "Thai" }
];

export const PROVIDERS = {
  groq: {
    id: "groq",
    label: "Groq",
    sttModels: [
      { id: "whisper-large-v3", label: "whisper-large-v3 (High Accuracy STT)" },
      { id: "whisper-large-v3-turbo", label: "whisper-large-v3-turbo (Fast STT)" }
    ],
    translateModels: []
  },
  gemini: {
    id: "gemini",
    label: "Gemini",
    sttModels: [],
    translateModels: [
      // Gemini 4 Series (Latest)
      { id: "gemini-4-hydrogen", label: "gemini-4-hydrogen (Gemini 4 Series)" },
      { id: "gemini-4-neon", label: "gemini-4-neon (Gemini 4 Series)" },
      { id: "gemini-4-argon", label: "gemini-4-argon (Gemini 4 Series)" },
      { id: "gemini-4-carbon", label: "gemini-4-carbon (Gemini 4 Series)" },

      // Gemini 3 Series
      { id: "gemini-3.8-flash", label: "gemini-3.8-flash (Gemini 3.8 Flash)" },
      { id: "gemini-3.6-flash", label: "gemini-3.6-flash (Gemini 3.6 Flash)" },
      { id: "gemini-3.5-flash-preview", label: "gemini-3.5-flash-preview (Gemini 3.5 Preview)" },
      { id: "gemini-3.5-flash-lite", label: "gemini-3.5-flash-lite (Gemini 3.5 Flash-Lite)" },
      { id: "gemini-3.1-flash-lite", label: "gemini-3.1-flash-lite (Gemini 3.1 Flash-Lite)" },
      { id: "gemini-3.1-pro-preview", label: "gemini-3.1-pro-preview (Gemini 3.1 Pro)" },
      { id: "gemini-3-flash-preview", label: "gemini-3-flash-preview (Gemini 3 Flash)" },

      // Gemini 2.5 Series
      { id: "gemini-2.5-flash", label: "gemini-2.5-flash (Gemini 2.5 Flash)" },
      { id: "gemini-2.5-flash-lite", label: "gemini-2.5-flash-lite (Gemini 2.5 Flash-Lite)" },
      { id: "gemini-2.5-pro", label: "gemini-2.5-pro (Gemini 2.5 Pro)" },

      // Custom Model ID
      { id: CUSTOM_MODEL_VALUE, label: "Custom Model ID (Type manually...)" }
    ]
  }
};

export const DEFAULT_FOUR_SLOTS = [
  {
    id: "slot-1",
    role: "stt-primary",
    title: "Slot #1 (Groq Key #1 · Primary STT)",
    provider: "groq",
    model: "whisper-large-v3",
    apiKey: ""
  },
  {
    id: "slot-2",
    role: "stt-recovery",
    title: "Slot #2 (Groq Key #2 · Smart Dual-Pass STT)",
    provider: "groq",
    model: "whisper-large-v3",
    apiKey: ""
  },
  {
    id: "slot-3",
    role: "translate-lite-pair",
    title: "Slot #3 (Gemini Key #1 & #2 · Parallel Flash-Lite)",
    provider: "gemini",
    model: "gemini-2.5-flash-lite",
    apiKey: "",
    secondaryKey: ""
  },
  {
    id: "slot-4",
    role: "translate-quality",
    title: "Slot #4 (Gemini Key #3 · Anchor & Rescue Flash)",
    provider: "gemini",
    model: "gemini-2.5-flash",
    apiKey: ""
  }
];

export function getModelsForProvider(providerId, mode = "stt") {
  const prov = PROVIDERS[providerId] || PROVIDERS.groq;
  return mode === "translate" ? prov.translateModels : prov.sttModels;
}

export function resolveModelId(selectedModel, customModel) {
  if (selectedModel === CUSTOM_MODEL_VALUE) {
    return (customModel || "").trim() || "gemini-2.5-flash";
  }
  return (selectedModel || "").trim() || "gemini-2.5-flash";
}

export function normalizeSlotConfig(rawSlot, index = 0) {
  const fallback = DEFAULT_FOUR_SLOTS[index] || DEFAULT_FOUR_SLOTS[0];
  const isSttSlot = index < 2;
  const provider = isSttSlot ? "groq" : "gemini";
  const candidate = typeof rawSlot?.model === "string" ? rawSlot.model.trim() : "";
  const model = candidate || fallback.model;

  return {
    id: rawSlot?.id || fallback.id,
    role: fallback.role,
    title: fallback.title,
    provider,
    model,
    apiKey: typeof rawSlot?.apiKey === "string" ? rawSlot.apiKey.trim() : "",
    secondaryKey: typeof rawSlot?.secondaryKey === "string" ? rawSlot.secondaryKey.trim() : ""
  };
}
