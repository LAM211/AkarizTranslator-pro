import { PIPELINE_LIMITS } from "./pipeline-routing.js";

const MYANMAR_REGEX = /[\u1000-\u109F]/;
const LATIN_OR_CJK_REGEX = /[A-Za-z\u4E00-\u9FFF]/;

export function normalizeSubtitleTimings(segments, timingOffsetSec = 0, totalDurationSec = null) {
  if (!Array.isArray(segments) || segments.length === 0) return [];

  const offset = Number(timingOffsetSec) || 0;
  const maxTotal = typeof totalDurationSec === "number" && totalDurationSec > 0 ? totalDurationSec : null;

  const sorted = segments
    .map((seg, idx) => {
      const start = Math.max(0, (Number(seg.start) || 0) + offset);
      const rawEnd = (Number(seg.end) || 0) + offset;
      const end = Math.max(start + PIPELINE_LIMITS.MIN_DISPLAY_DURATION_SEC, rawEnd);
      return {
        ...seg,
        index: idx,
        start,
        end
      };
    })
    .sort((a, b) => a.start - b.start);

  for (let i = 0; i < sorted.length; i++) {
    const curr = sorted[i];
    const next = sorted[i + 1];

    let targetEnd = Math.min(curr.end, curr.start + PIPELINE_LIMITS.MAX_DISPLAY_DURATION_SEC);

    if (next && next.start > curr.start) {
      const safeBeforeNext = Math.max(curr.start + 0.4, next.start - 0.04);
      if (targetEnd > safeBeforeNext) {
        targetEnd = safeBeforeNext;
      }
    }

    if (maxTotal !== null) {
      targetEnd = Math.min(targetEnd, maxTotal);
    }

    curr.start = Number(curr.start.toFixed(3));
    curr.end = Number(Math.max(curr.start + 0.25, targetEnd).toFixed(3));
  }

  return sorted;
}

export function findSuspectLines(lines, glossaryTerms = []) {
  if (!Array.isArray(lines)) return [];
  const suspects = [];

  lines.forEach((item, idx) => {
    const text = (item.translatedText || "").trim();
    const orig = (item.origText || "").trim();
    if (!orig) return;

    const reasons = [];

    if (!text || !MYANMAR_REGEX.test(text)) {
      reasons.push("missing_myanmar");
    }

    if (text && LATIN_OR_CJK_REGEX.test(text) && !isAllowedProperNoun(text, glossaryTerms)) {
      reasons.push("untranslated_foreign_chars");
    }

    if (text.length > 85) {
      reasons.push("overlong_line");
    }

    if (idx > 0 && (lines[idx - 1].translatedText || "").trim() === text && text.length > 0) {
      reasons.push("duplicate_adjacent");
    }

    if (reasons.length > 0) {
      suspects.push({
        idx,
        reasons,
        origText: orig,
        currentText: text
      });
    }
  });

  return suspects;
}

function isAllowedProperNoun(text, glossaryTerms) {
  if (!Array.isArray(glossaryTerms) || glossaryTerms.length === 0) return false;
  return glossaryTerms.some((term) => term && text.includes(term));
}

export function applyTargetedPolishResults(lines, polishedMap, { keepRawFallback = true } = {}) {
  if (!Array.isArray(lines)) return [];

  return lines.map((item, idx) => {
    const candidate = polishedMap instanceof Map ? polishedMap.get(idx) : undefined;
    const cleanedCandidate = typeof candidate === "string" ? candidate.trim() : "";

    if (cleanedCandidate && MYANMAR_REGEX.test(cleanedCandidate)) {
      return {
        ...item,
        translatedText: cleanedCandidate,
        polished: true,
        needsManualCheck: false
      };
    }

    const existing = (item.translatedText || "").trim();
    if (existing && MYANMAR_REGEX.test(existing)) {
      return {
        ...item,
        translatedText: existing,
        polished: false,
        needsManualCheck: false
      };
    }

    if (keepRawFallback && (item.origText || "").trim()) {
      return {
        ...item,
        translatedText: existing || `[Raw] ${(item.origText || "").trim()}`,
        polished: false,
        needsManualCheck: true
      };
    }

    return {
      ...item,
      translatedText: "",
      polished: false,
      needsManualCheck: true
    };
  });
}
