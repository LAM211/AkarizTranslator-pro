// models.js — Provider & Model definitions (Groq Dual-Pass STT + Gemini Tiered Translate)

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
      { id: "gemini-2.5-flash", label: "gemini-2.5-flash (Anchor & Quality Rescue)" },
      { id: "gemini-2.5-flash-lite", label: "gemini-2.5-flash-lite (Parallel Speed Batch)" },
      { id: "gemini-3.5-flash-preview", label: "gemini-3.5-flash-preview (Precision Flash)" }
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

export function normalizeSlotConfig(rawSlot, index = 0) {
  const fallback = DEFAULT_FOUR_SLOTS[index] || DEFAULT_FOUR_SLOTS[0];
  const isSttSlot = index < 2;
  const provider = isSttSlot ? "groq" : "gemini";
  const models = getModelsForProvider(provider, isSttSlot ? "stt" : "translate");
  const validIds = new Set(models.map((m) => m.id));
  const candidate = typeof rawSlot?.model === "string" ? rawSlot.model.trim() : "";
  const model = validIds.has(candidate) ? candidate : fallback.model;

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
