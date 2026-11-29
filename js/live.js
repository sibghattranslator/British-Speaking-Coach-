// Real-time voice call with Google Gemini Live: your microphone audio goes straight to
// Gemini, which hears you (much better than the browser's speech recognition), decides
// when you have finished, and answers with its own natural voice in about half a second.
// While Eleanor is speaking the microphone is muted, so she never hears herself.

const WS_URL = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
const LIVE_MODELS = ["gemini-3.1-flash-live-preview", "gemini-2.5-flash-native-audio-latest"];
const MIC_RATE = 16000, OUT_RATE = 24000;
const ECHO_TAIL = 0.6; // seconds the mic stays muted after Eleanor stops

const CAPTURE_WORKLET = `
class Cap extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Int16Array(1600); this.n = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) for (let i = 0; i < ch.length; i++) {
      const s = Math.max(-1, Math.min(1, ch[i]));
      this.buf[this.n++] = s < 0 ? s * 0x8000 : s * 0x7fff;
      if (this.n === this.buf.length) { this.port.postMessage(this.buf.buffer.slice(0)); this.n = 0; }
    }
    return true;
  }
}
registerProcessor("cap", Cap);`;

function b64FromBuf(buf) {
  const b = new Uint8Array(buf); let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return btoa(s);
}
function int16FromB64(b64) {
  const s = atob(b64), b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
  return new Int16Array(b.buffer);
}

export class LiveCall {
  // cb: { onState(state), onYou(text, final), onEleanor(text, final), onSpeakChunk(text), onSpeakEnd(), onError(msg), onLevel(v) }
  constructor({ apiKey, model, voice, system, kickoff, cb }) {
    Object.assign(this, { apiKey, model, voice, system, kickoff, cb });
    this.models = model ? [model] : LIVE_MODELS.slice();
    this.resumeHandle = null; this.closing = false; this.started = false;
    this.youText = ""; this.herText = ""; this.playEnd = 0; this.sources = new Set();
  }

  async start() {
    // Microphone with the browser's echo cancellation and noise suppression.
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
    this.inCtx = new AudioContext({ sampleRate: MIC_RATE });
    this.outCtx = new AudioContext({ sampleRate: OUT_RATE });
    await Promise.all([this.inCtx.resume(), this.outCtx.resume()]);
    const url = URL.createObjectURL(new Blob([CAPTURE_WORKLET], { type: "application/javascript" }));
    await this.inCtx.audioWorklet.addModule(url);
    const src = this.inCtx.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(this.inCtx, "cap");
    src.connect(this.node);
    this.node.port.onmessage = e => this.sendMic(e.data);
    await this.connect();
  }

  connect() {
    return new Promise((resolve, reject) => {
      const model = this.models[0];
      const ws = new WebSocket(`${WS_URL}?key=${encodeURIComponent(this.apiKey)}`);
      this.ws = ws; this.ready = false;
      let settled = false;
      const fail = msg => { if (!settled) { settled = true; reject(new Error(msg)); } };
      const timer = setTimeout(() => { fail("Google didn't answer. Check your internet connection."); try { ws.close(); } catch {} }, 12000);
      ws.onopen = () => {
        const setup = {
          model: "models/" + model,
          generationConfig: {
            responseModalities: ["AUDIO"],
            speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: this.voice || "Aoede" } } },
          },
          systemInstruction: { parts: [{ text: this.system }] },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          realtimeInputConfig: { automaticActivityDetection: { silenceDurationMs: 900, prefixPaddingMs: 200 } },
          contextWindowCompression: { slidingWindow: {} },
          sessionResumption: this.resumeHandle ? { handle: this.resumeHandle } : {},
        };
        ws.send(JSON.stringify({ setup }));
      };
      ws.onmessage = async ev => {
        let m;
        try { m = JSON.parse(typeof ev.data === "string" ? ev.data : await ev.data.text()); } catch { return; }
        if (m.setupComplete) {
          clearTimeout(timer); this.ready = true; settled = true; resolve();
          if (!this.started) { this.started = true; this.sendText(this.kickoff); }
          this.cb.onState?.("listening");
          return;
        }
        if (m.sessionResumptionUpdate?.resumable && m.sessionResumptionUpdate.newHandle) this.resumeHandle = m.sessionResumptionUpdate.newHandle;
        if (m.goAway) { this.reconnect(); return; }
        const sc = m.serverContent;
        if (!sc) return;
        if (sc.inputTranscription?.text) {
          this.youText += sc.inputTranscription.text;
          this.cb.onYou?.(this.youText.trim(), false);
        }
        if (sc.interrupted) { this.flushAudio(); }
        for (const p of sc.modelTurn?.parts || []) {
          if (p.inlineData?.data && /audio/.test(p.inlineData.mimeType || "audio")) { this.finishYou(); this.play(int16FromB64(p.inlineData.data)); }
        }
        if (sc.outputTranscription?.text) {
          this.finishYou();
          this.herText += sc.outputTranscription.text;
          this.cb.onEleanor?.(this.herText.trim(), false);
          this.cb.onSpeakChunk?.(sc.outputTranscription.text);
        }
        if (sc.turnComplete || sc.generationComplete) {
          if (this.herText.trim()) { this.cb.onEleanor?.(this.herText.trim(), true); this.herText = ""; }
        }
      };
      ws.onerror = () => {};
      ws.onclose = ev => {
        clearTimeout(timer); this.ready = false;
        if (this.closing) return;
        const reason = ev.reason || "";
        if (!settled) {
          // Model not available for this key: try the next one.
          if (this.models.length > 1 && /model|not found|not supported/i.test(reason)) {
            this.models.shift(); settled = true; this.connect().then(resolve, reject); return;
          }
          if (/api key|API_KEY|permission|unauth/i.test(reason) || ev.code === 1008) fail("Google refused the API key. Check it in Settings.");
          else fail("Couldn't start the voice call" + (reason ? ": " + reason : ". Check your internet connection."));
          return;
        }
        // The call dropped (Google limits each session): reconnect and carry on.
        this.reconnect();
      };
    });
  }

  async reconnect() {
    if (this.closing || this.reconnecting) return;
    this.reconnecting = true;
    try { this.ws.onclose = null; this.ws.close(); } catch {}
    this.cb.onState?.("reconnecting");
    for (let i = 0; i < 3 && !this.closing; i++) {
      try { await this.connect(); this.reconnecting = false; return; }
      catch { await new Promise(r => setTimeout(r, 1500)); }
    }
    this.reconnecting = false;
    if (!this.closing) this.cb.onError?.("The call dropped. Press Start interview to carry on.");
  }

  finishYou() {
    if (this.youText.trim()) { this.cb.onYou?.(this.youText.trim(), true); this.youText = ""; }
  }

  isSpeaking() { return this.outCtx && this.outCtx.currentTime < this.playEnd + ECHO_TAIL; }

  sendMic(buf) {
    if (!this.ready || this.ws.readyState !== 1 || this.paused) return;
    // While Eleanor is talking (and a moment after), send silence so she can't hear herself.
    const muted = this.isSpeaking();
    let data = buf;
    if (muted) data = new ArrayBuffer(buf.byteLength);
    else if (this.cb.onLevel) {
      const a = new Int16Array(buf); let peak = 0;
      for (let i = 0; i < a.length; i += 8) peak = Math.max(peak, Math.abs(a[i]));
      this.cb.onLevel(peak / 32768);
    }
    this.ws.send(JSON.stringify({ realtimeInput: { audio: { data: b64FromBuf(data), mimeType: `audio/pcm;rate=${MIC_RATE}` } } }));
  }

  sendText(text) {
    if (!this.ws || this.ws.readyState !== 1) return;
    this.ws.send(JSON.stringify({ realtimeInput: { text } }));
  }

  play(pcm) {
    const ctx = this.outCtx;
    const f = new Float32Array(pcm.length);
    for (let i = 0; i < pcm.length; i++) f[i] = pcm[i] / 32768;
    const buf = ctx.createBuffer(1, f.length, OUT_RATE);
    buf.copyToChannel(f, 0);
    const s = ctx.createBufferSource();
    s.buffer = buf; s.connect(ctx.destination);
    const t = Math.max(ctx.currentTime + 0.05, this.playEnd);
    s.start(t);
    this.playEnd = t + buf.duration;
    this.sources.add(s);
    if (!this.speakingNow) { this.speakingNow = true; this.cb.onState?.("speaking"); }
    s.onended = () => {
      this.sources.delete(s);
      if (!this.sources.size && ctx.currentTime >= this.playEnd - 0.01) {
        this.speakingNow = false; this.cb.onSpeakEnd?.();
        setTimeout(() => { if (!this.speakingNow && !this.closing) this.cb.onState?.("listening"); }, ECHO_TAIL * 1000);
      }
    };
  }

  flushAudio() {
    for (const s of this.sources) { try { s.stop(); } catch {} }
    this.sources.clear(); this.playEnd = 0;
  }

  stop() {
    this.closing = true;
    this.flushAudio();
    try { this.ws?.close(); } catch {}
    try { this.node?.disconnect(); } catch {}
    this.stream?.getTracks().forEach(t => t.stop());
    try { this.inCtx?.close(); } catch {}
    try { this.outCtx?.close(); } catch {}
  }
}
