export const TIKTOK_EXTRACTOR_URL = "https://tiktok-extractor.onrender.com/extract";

export function isTikTokLink(url) {
  return /(?:^https?:\/\/)?(?:www\.|m\.|vm\.|vt\.)?tiktok\.com\//i.test(String(url || "").trim());
}

export function toTikTokAudioEndpoint(ep = TIKTOK_EXTRACTOR_URL) {
  const clean = (ep || TIKTOK_EXTRACTOR_URL).trim();
  if (/\/extract\/?$/i.test(clean)) return clean.replace(/\/extract\/?$/i, "/audio");
  return clean.replace(/\/+$/, "") + "/audio";
}

export async function fetchMediaBlobFromLink(url, { workerBase = "", cookiesVal = "", logLine = () => {} } = {}) {
  if (isTikTokLink(url)) {
    const audioEp = toTikTokAudioEndpoint(TIKTOK_EXTRACTOR_URL);
    const res = await fetch(audioEp, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url, cookies: cookiesVal })
    });

    if (res.status === 422) {
      const err422 = await res.text().catch(() => "");
      logLine(`TikTok /audio 422: ${err422.slice(0, 140)} -> trying /extract fallback...`);
      const extRes = await fetch(TIKTOK_EXTRACTOR_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url, cookies: cookiesVal })
      });
      if (!extRes.ok) {
        const extErr = await extRes.text().catch(() => "");
        throw new Error(`TikTok HTTP ${extRes.status}: ${extErr.slice(0, 120)}`);
      }
      const extData = await extRes.json().catch(() => ({}));
      const mediaUrl = extData.mediaUrl || extData.url || extData.videoUrl || extData.audioUrl || extData.streamUrl;
      if (!mediaUrl) throw new Error("No mediaUrl in /extract response.");
      const mediaRes = await fetch(mediaUrl);
      if (!mediaRes.ok) throw new Error("Media fetch HTTP " + mediaRes.status);
      const blob = await mediaRes.blob();
      blob.name = "tiktok_media.mp4";
      return blob;
    }

    if (!res.ok) {
      const errTxt = await res.text().catch(() => "");
      throw new Error(`TikTok HTTP ${res.status}: ${errTxt.slice(0, 120)}`);
    }
    const blob = await res.blob();
    blob.name = "tiktok_media.mp4";
    return blob;
  }

  const cleanWorker = (workerBase || "").trim().replace(/\/+$/, "");
  if (!cleanWorker) throw new Error("Worker URL not configured.");
  const res = cookiesVal
    ? await fetch(cleanWorker, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url, cookies: cookiesVal })
      })
    : await fetch(cleanWorker + "/?url=" + encodeURIComponent(url));

  if (!res.ok) throw new Error("Worker HTTP " + res.status);
  const data = await res.json();
  const streamUrl = data.url || data.videoUrl || data.streamUrl || data.downloadUrl || data.mediaUrl;
  if (!streamUrl) throw new Error("No playable stream URL.");
  const blob = await (await fetch(streamUrl)).blob();
  blob.name = "online_video.mp4";
  return blob;
}
