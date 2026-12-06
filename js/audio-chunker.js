/**
 * Splits a decoded AudioBuffer into mono 16kHz WAV chunks.
 * - If useSinglePass is true: returns 1 chunk covering the full audio.
 * - Otherwise: splits into chunkDurationSec (e.g. 180s or 150s) slices.
 */
export function audioBufferToWavChunks(audioBuffer, { useSinglePass = false, chunkDurationSec = 180 } = {}) {
  if (!audioBuffer || typeof audioBuffer.getChannelData !== "function") {
    throw new Error("Invalid AudioBuffer provided to audioBufferToWavChunks.");
  }

  const sampleRate = audioBuffer.sampleRate || 16000;
  const totalSamples = audioBuffer.length;
  const totalDuration = totalSamples / sampleRate;

  // Mix down to mono Float32Array
  const numChannels = audioBuffer.numberOfChannels || 1;
  const monoData = new Float32Array(totalSamples);
  for (let ch = 0; ch < numChannels; ch++) {
    const channelData = audioBuffer.getChannelData(ch);
    for (let i = 0; i < totalSamples; i++) {
      monoData[i] += channelData[i] / numChannels;
    }
  }

  if (useSinglePass || !chunkDurationSec || chunkDurationSec <= 0 || totalDuration <= chunkDurationSec) {
    return [
      {
        blob: encodeWavFromFloat32(monoData, sampleRate),
        startSec: 0,
        endSec: Number(totalDuration.toFixed(3)),
        durationSec: Number(totalDuration.toFixed(3))
      }
    ];
  }

  const stepSamples = Math.max(1, Math.floor(chunkDurationSec * sampleRate));
  const chunks = [];

  for (let startSample = 0; startSample < totalSamples; startSample += stepSamples) {
    const endSample = Math.min(totalSamples, startSample + stepSamples);
    const slice = monoData.subarray(startSample, endSample);
    const startSec = Number((startSample / sampleRate).toFixed(3));
    const endSec = Number((endSample / sampleRate).toFixed(3));

    chunks.push({
      blob: encodeWavFromFloat32(slice, sampleRate),
      startSec,
      endSec,
      durationSec: Number((endSec - startSec).toFixed(3))
    });
  }

  return chunks;
}

function encodeWavFromFloat32(samples, sampleRate) {
  const numSamples = samples.length;
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);

  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + numSamples * 2, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true);  // PCM format = 1
  view.setUint16(22, 1, true);  // Mono = 1 channel
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate (16-bit mono)
  view.setUint16(32, 2, true);  // block align
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(view, 36, "data");
  view.setUint32(40, numSamples * 2, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    const int16 = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
    view.setInt16(offset, int16, true);
    offset += 2;
  }

  return new Blob([buffer], { type: "audio/wav" });
}

function writeAscii(view, offset, str) {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
}
