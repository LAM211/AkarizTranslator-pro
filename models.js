export const PROVIDER_MODELS = {
  groq: {
    label: "Groq",
    stt: [
      { id: "whisper-large-v3-turbo", name: "whisper-large-v3-turbo (Fast / Quota Friendly STT)" },
      { id: "whisper-large-v3", name: "whisper-large-v3 (High Accuracy STT)" }
    ],
    llm: []
  },
  gemini: {
    label: "Gemini",
    stt: [
      { id: "gemini-3.5-transcribe", name: "gemini-3.5-transcribe (Dedicated STT)" },
      { id: "gemini-3.5-flash", name: "gemini-3.5-flash (Gemini 3.5 Standard / Audio)" },
      { id: "gemini-3.5-flash-lite", name: "gemini-3.5-flash-lite (Gemini 3.5 Lite / Audio)" },
      { id: "gemini-3.8-flash", name: "gemini-3.8-flash (Multimodal Audio Fallback)" },
      { id: "gemini-3.6-flash", name: "gemini-3.6-flash (Multimodal Audio)" }
    ],
    llm: [
      { id: "gemini-3.5-flash", name: "gemini-3.5-flash (Gemini 3.5 Standard)" },
      { id: "gemini-3.5-flash-lite", name: "gemini-3.5-flash-lite (Gemini 3.5 Lite / Fast Batch)" },
      { id: "gemini-3.8-flash", name: "gemini-3.8-flash (Gemini 3.8 / Complex Context)" },
      { id: "gemini-3.1-flash-lite", name: "gemini-3.1-flash-lite (Gemini 3.1 / High Throughput)" },
      { id: "gemini-3.6-flash", name: "gemini-3.6-flash (Gemini 3.6)" },
      { id: "gemini-4-hydrogen", name: "gemini-4-hydrogen (Gemini 4 Fast / Multimodal)" },
      { id: "gemini-4-argon", name: "gemini-4-argon (Gemini 4 High Reasoning)" },
      { id: "gemini-4-carbon", name: "gemini-4-carbon (Gemini 4 Max Reasoning)" },
      { id: "gemini-3-flash-preview", name: "gemini-3-flash-preview (Gemini 3 Preview)" },
      { id: "gemini-2.5-flash-lite", name: "gemini-2.5-flash-lite (Gemini 2.5 Lite)" },
      { id: "gemini-2.5-flash", name: "gemini-2.5-flash (Gemini 2.5 Standard)" }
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
    label: "Slot #1 (Primary STT · Groq #1 + Backup #2)",
    provider: "groq",
    model: "whisper-large-v3",
    apiKey: "",
    backupApiKey: ""
  },
  {
    slot: 2,
    role: "fallback_stt",
    label: "Slot #2 (Fallback STT · Gemini)",
    provider: "gemini",
    model: "gemini-3.5-transcribe",
    apiKey: "",
    backupApiKey: ""
  },
  {
    slot: 3,
    role: "primary_translate",
    label: "Slot #3 (Primary Translate · Gemini)",
    provider: "gemini",
    model: "gemini-3.5-flash-lite",
    apiKey: "",
    backupApiKey: ""
  },
  {
    slot: 4,
    role: "backup_translate",
    label: "Slot #4 (Backup Translate · Gemini)",
    provider: "gemini",
    model: "gemini-3.5-flash",
    apiKey: "",
    backupApiKey: ""
  }
];

export function getModelsForProvider(provider, role = "all") {
  if (role === "translate" && provider === "groq") {
    return PROVIDER_MODELS.gemini.llm;
  }
  const p = PROVIDER_MODELS[provider];
  if (!p) return [];
  if (role === "stt") return p.stt;
  if (role === "translate") return p.llm;
  const map = new Map();
  [...p.stt, ...p.llm].forEach((m) => map.set(m.id, m));
  return Array.from(map.values());
}
