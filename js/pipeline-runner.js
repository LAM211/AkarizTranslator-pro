import { PIPELINE_LIMITS, resolvePipelinePlan, buildKeyOrder } from "./pipeline-routing.js";
import {
  normalizeSubtitleTimings,
  findSuspectLines,
  applyTargetedPolishResults
} from "./subtitle-polish.js";
import { transcribeChunkWithGroq, translateWithGemini } from "./ai-providers.js";

export async function runAkarizPipeline(config, hooks = {}, onLog = () => {}) {
  const {
    sourceType = "online",
    durationSec = 0,
    groqKeys = [],
    geminiKeys = [],
    groqModel = "whisper-large-v3-turbo",
    geminiModel = "gemini-2.5-flash",
    timingOffsetSec = 0,
    glossary = [],
    keepRawFallbackOnMissing = true
  } = config || {};

  if (typeof hooks.extractAudioChunks !== "function") {
    throw new Error("Missing required hook: extractAudioChunks({ sourceType, durationSec, useSinglePass, chunkDurationSec })");
  }

  const callGroqSttApi =
    typeof hooks.callGroqSttApi === "function"
      ? hooks.callGroqSttApi
      : ({ apiKey, chunk, prompt }) =>
          transcribeChunkWithGroq({ apiKey, chunk, model: groqModel, prompt });

  const callGeminiTranslateApi =
    typeof hooks.callGeminiTranslateApi === "function"
      ? hooks.callGeminiTranslateApi
      : ({ apiKey, mode, items, glossary: g }) =>
          translateWithGemini({ apiKey, mode, model: geminiModel, items, glossary: g });

  const plan = resolvePipelinePlan({
    sourceType,
    durationSec,
    groqKeys,
    geminiKeys,
    glossary
  });

  onLog(
    `[Mode] ${plan.modeLabel} | STT Workers=${plan.sttConcurrency} | Translate Workers=${plan.translateConcurrency}`
  );

  const chunks = await hooks.extractAudioChunks({
    sourceType,
    durationSec,
    useSinglePass: plan.useSinglePass,
    chunkDurationSec: plan.chunkDurationSec
  });

  if (!Array.isArray(chunks) || chunks.length === 0) {
    throw new Error("No audio chunks returned by extractAudioChunks.");
  }
  onLog(`[STT] Prepared ${chunks.length} audio unit(s).`);

  const rawSegments = await runSttStage(chunks, plan, callGroqSttApi, onLog);
  onLog(`[STT] Collected ${rawSegments.length} raw segment(s).`);

  const translatedLines = await runTranslateStage(rawSegments, plan, callGeminiTranslateApi, onLog);

  const suspects = findSuspectLines(translatedLines, plan.glossary);
  let finalLines = translatedLines;

  if (suspects.length > 0 && plan.geminiKeys.length > 0) {
    onLog(
      `[Final Polish] Detected ${suspects.length} suspect line(s); running targeted polish...`
    );
    const polishedMap = await runTargetedPolishPass(suspects, plan, callGeminiTranslateApi, onLog);
    finalLines = applyTargetedPolishResults(translatedLines, polishedMap, {
      keepRawFallback: keepRawFallbackOnMissing
    });
  } else {
    onLog("[Final Polish] No suspect lines found; skipped extra Gemini calls.");
  }

  const timedSubtitles = normalizeSubtitleTimings(
    finalLines,
    timingOffsetSec,
    Number(durationSec) > 0 ? Number(durationSec) : null
  );

  onLog(`[Done] Built ${timedSubtitles.length} finalized subtitle cue(s).`);
  return { plan, subtitles: timedSubtitles };
}

async function runSttStage(chunks, plan, callGroqSttApi, onLog) {
  const resultsByChunk = new Array(chunks.length);
  let nextIdx = 0;

  async function worker(workerId) {
    while (true) {
      const idx = nextIdx++;
      if (idx >= chunks.length) break;

      const chunk = chunks[idx];
      const keyChain = buildKeyOrder(plan.groqKeys, workerId, plan.allowSttRotation, 0);
      let sttResult = null;

      for (const entry of keyChain) {
        try {
          sttResult = await callGroqSttApi({
            apiKey: entry.key,
            chunk,
            chunkIndex: idx,
            prompt: plan.glossary.slice(0, 25).join(", ")
          });
          if (entry.isFallback) {
            onLog(`[STT Fallback] Chunk #${idx + 1} succeeded using Groq Key #${entry.keySlot}.`);
          }
          break;
        } catch (err) {
          onLog(
            `[STT Warn] Chunk #${idx + 1} failed on Groq Key #${entry.keySlot}: ${
              err?.message || String(err)
            }`
          );
        }
      }

      if (!sttResult) {
        onLog(`[STT Error] Chunk #${idx + 1} failed on all Groq keys.`);
        resultsByChunk[idx] = [];
        continue;
      }

      const chunkOffset = Number(chunk?.startSec) || 0;
      const rawSegs = Array.isArray(sttResult.segments) ? sttResult.segments : [];

      resultsByChunk[idx] = rawSegs
        .map((s) => ({
          start: (Number(s.start) || 0) + chunkOffset,
          end: (Number(s.end) || 0) + chunkOffset,
          origText: (s.text || "").trim()
        }))
        .filter((s) => s.origText.length > 0);
    }
  }

  const workerCount = Math.max(1, plan.sttConcurrency);
  await Promise.all(Array.from({ length: workerCount }, (_, w) => worker(w)));
  return resultsByChunk.flat();
}

async function runTranslateStage(segments, plan, callGeminiTranslateApi, onLog) {
  const lines = segments.map((s) => ({
    ...s,
    translatedText: ""
  }));

  const batchSize = PIPELINE_LIMITS.TRANSLATE_BATCH_SIZE;
  const batches = [];
  for (let i = 0; i < lines.length; i += batchSize) {
    batches.push({
      startIdx: i,
      items: lines.slice(i, i + batchSize)
    });
  }

  let nextBatchIdx = 0;

  async function worker(workerId) {
    while (true) {
      const bIdx = nextBatchIdx++;
      if (bIdx >= batches.length) break;

      const batch = batches[bIdx];
      const keyChain = buildKeyOrder(plan.geminiKeys, workerId, plan.allowParallelGemini, 0);
      let translatedArr = null;

      for (const entry of keyChain) {
        try {
          translatedArr = await callGeminiTranslateApi({
            apiKey: entry.key,
            mode: "batch_translate",
            items: batch.items.map((x, k) => ({
              id: batch.startIdx + k,
              text: x.origText
            })),
            glossary: plan.glossary
          });
          if (entry.isFallback) {
            onLog(
              `[Translate Fallback] Batch #${bIdx + 1} succeeded using Gemini Key #${entry.keySlot}.`
            );
          }
          break;
        } catch (err) {
          onLog(
            `[Translate Warn] Batch #${bIdx + 1} failed on Gemini Key #${entry.keySlot}: ${
              err?.message || String(err)
            }`
          );
        }
      }

      if (Array.isArray(translatedArr)) {
        translatedArr.forEach((row) => {
          if (row && typeof row.id === "number" && lines[row.id] && typeof row.text === "string") {
            lines[row.id].translatedText = row.text.trim();
          }
        });
      }
    }
  }

  const workerCount = Math.max(1, plan.translateConcurrency);
  await Promise.all(Array.from({ length: workerCount }, (_, w) => worker(w)));
  return lines;
}

async function runTargetedPolishPass(suspects, plan, callGeminiTranslateApi, onLog) {
  const polishedMap = new Map();
  const sliceSize = PIPELINE_LIMITS.POLISH_BATCH_SIZE;

  for (let i = 0; i < suspects.length; i += sliceSize) {
    const slice = suspects.slice(i, i + sliceSize);
    const keyChain = buildKeyOrder(plan.geminiKeys, 0, false, 0);

    for (const entry of keyChain) {
      try {
        const res = await callGeminiTranslateApi({
          apiKey: entry.key,
          mode: "polish_suspects",
          items: slice,
          glossary: plan.glossary
        });

        if (Array.isArray(res)) {
          res.forEach((row) => {
            if (row && typeof row.id === "number" && typeof row.text === "string") {
              polishedMap.set(row.id, row.text.trim());
            }
          });
        }

        if (entry.isFallback) {
          onLog(
            `[Polish Fallback] Slice #${Math.floor(i / sliceSize) + 1} used Gemini Key #${entry.keySlot}.`
          );
        }
        break;
      } catch (err) {
        onLog(
          `[Polish Warn] Slice #${Math.floor(i / sliceSize) + 1} failed on Gemini Key #${
            entry.keySlot
          }: ${err?.message || String(err)}`
        );
      }
    }
  }

  return polishedMap;
}
