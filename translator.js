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
  /人物对白/g,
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

export function sanitizeSttLine(text) {
  if (!text) return "";
  let cleaned = String(text).trim();
  for (const pat of WHISPER_PROMPT_LEAK_PATTERNS) {
    cleaned = cleaned.replace(pat, "").trim();
  }
  cleaned = cleaned.replace(/^[，。、,\s]+|[，。、,\s]+$/g, "").trim();
  if (!cleaned || isKnownHallucinationText(cleaned)) {
    return "";
  }
  return cleaned;
}

export function isKnownHallucinationText(text) {
  if (!text) return false;
  const t = String(text).trim();
  if (!t) return false;
  return HALLUCINATION_PATTERNS.some((re) => re.test(t));
}

export function clampSubtitleDurations(cues, maxDurationSec = 4.5) {
  if (!Array.isArray(cues)) return [];
  return cues
    .map((cue, idx) => {
      const start = Number(cue.start) || 0;
      let end = Number(cue.end) || start + 2.0;
      if (end - start > maxDurationSec) {
        end = start + maxDurationSec;
      }
      const nextCue = cues[idx + 1];
      if (nextCue && typeof nextCue.start === "number" && end > nextCue.start) {
        end = Math.max(start + 0.8, nextCue.start - 0.1);
      }
      return { ...cue, start, end: Math.max(start + 0.5, end) };
    })
    .filter((cue) => {
      const cleanText = sanitizeSttLine(cue.text || "");
      return cleanText.length > 0;
    })
    .map((cue) => ({ ...cue, text: sanitizeSttLine(cue.text) }));
}

export function buildBatchTranslatePrompt({
  targetLang = "Burmese",
  srcLangLabel = "Chinese",
  contextHint = "",
  glossarySlice = "",
  numberedLines = []
}) {
  const joined = Array.isArray(numberedLines) ? numberedLines.join("\n") : String(numberedLines || "");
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
