// 3D talking head (TalkingHead + three.js). The browser's own voice does the
// talking; this module moves the lips in time with an estimate of each sentence.

let head = null;
const AVATAR_URL = "./avatars/" + ((new URLSearchParams(location.search).get("avatar") || "avaturn").replace(/[^a-z-]/g, "")) + ".glb";
let msPerChar = 62; // learned from real speech as Eleanor talks

export async function initAvatar(node, onProgress) {
  try {
    const { TalkingHead } = await import("talkinghead");
    head = new TalkingHead(node, {
      ttsEndpoint: null,
      lipsyncModules: ["en"],
      lipsyncLang: "en",
      cameraView: "upper",
      cameraRotateEnable: false,
      avatarMood: "happy",
      avatarIdleEyeContact: 0.6,
      avatarSpeakingEyeContact: 0.8,
      modelFPS: 30,
    });
    await head.showAvatar({ url: AVATAR_URL, body: "F", avatarMood: "happy", lipsyncLang: "en" },
      ev => { if (ev.lengthComputable && onProgress) onProgress(Math.round(100 * ev.loaded / ev.total)); });
    return true;
  } catch (e) {
    console.warn("Avatar could not load", e);
    head = null;
    return false;
  }
}

export function resumeAudio() { try { head?.audioCtx?.resume(); } catch {} }

// Start lip movement for one sentence. Returns the estimated duration in ms.
export function lipSentence(text, rate = 1) {
  if (!head) return 0;
  const words = text.split(/\s+/).filter(Boolean);
  if (!words.length) return 0;
  const per = msPerChar / rate;
  const wtimes = [], wdurations = [];
  let t = 60;
  for (const w of words) {
    const d = Math.max(120, (w.length + 1) * per);
    wtimes.push(t); wdurations.push(d);
    t += d + (/[,;:]$/.test(w) ? 180 : 0);
  }
  const total = t + 150;
  try {
    const ctx = head.audioCtx;
    const buf = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * total / 1000), ctx.sampleRate);
    head.speakAudio({ audio: buf, words, wtimes, wdurations }, { lipsyncLang: "en", isRaw: true });
  } catch (e) { console.warn(e); }
  return total;
}

// Called when the browser actually finished a sentence, so the timing improves.
export function learnTiming(text, actualMs, rate = 1) {
  const chars = text.replace(/\s+/g, " ").length;
  if (chars < 12 || actualMs < 400) return;
  const measured = (actualMs * rate) / chars;
  msPerChar = Math.min(110, Math.max(40, msPerChar * 0.6 + measured * 0.4));
}

export function stopLips() { try { head?.stopSpeaking(); } catch {} }
export function setMood(m) { try { head?.setMood(m === "happy" ? "happy" : "neutral"); } catch {} }
export function gesture(name) { try { head?.playGesture(name, 2); } catch {} }
export function hasAvatar() { return !!head; }
