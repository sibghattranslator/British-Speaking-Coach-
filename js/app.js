import { ask, loadSettings, saveSettings, testConnection, HELP, buildLivePrompt, LIVE_KICKOFF, checkGrammar } from "./brain.js";
import { LiveCall } from "./live.js";
import { initAvatar, resumeAudio, lipSentence, learnTiming, stopLips, setMood, gesture } from "./avatar.js";

const $ = id => document.getElementById(id);
const SILENCE_MS = 2200;   // how long you must pause before Eleanor answers
const NOTES_KEY = "coach.notes";

let settings = loadSettings();
let history = [];
let running = false, thinking = false, speaking = false;
let finalText = "", interimText = "", silenceTimer = null;
let rec = null, recActive = false, micBlocked = false;
let stats = { answers: 0, mistakes: 0, clean: 0 };
let examplesCleared = false;

// ---------------- small UI helpers ----------------
const status = t => { $("status").textContent = t; };
const setAi = t => { $("aiState").textContent = t; };
const setMe = t => { $("meState").textContent = t; };
function caption(who, text) { $("capWho").textContent = who; $("capText").textContent = text; }
function clearExamples() {
  if (examplesCleared) return; examplesCleared = true;
  $("transcript").textContent = "";
  if ($("notes").querySelector(".empty")) $("notes").textContent = "";
}
function addLine(who, text) {
  clearExamples();
  const d = document.createElement("div"); d.className = "line";
  const b = document.createElement("b"); b.textContent = who + ": ";
  d.append(b, document.createTextNode(text)); $("transcript").append(d); $("transcript").scrollTop = 1e9;
}
function noteEl(x) {
  const n = document.createElement("div"); n.className = "note";
  [["was", x.wrong], ["now", x.right], ["why", x.why]].forEach(([c, t]) => { const e = document.createElement("div"); e.className = c; e.textContent = t || ""; n.append(e); });
  return n;
}
function savedNotes() { try { return JSON.parse(localStorage.getItem(NOTES_KEY) || "[]"); } catch { return []; } }
function addNotes(list) {
  if (!list.length) return;
  clearExamples();
  const all = savedNotes();
  list.forEach(x => { $("notes").prepend(noteEl(x)); all.unshift({ wrong: x.wrong, right: x.right, why: x.why, at: Date.now() }); });
  try { localStorage.setItem(NOTES_KEY, JSON.stringify(all.slice(0, 300))); } catch {}
}
function renderStats() {
  $("sAnswers").textContent = stats.answers; $("sMistakes").textContent = stats.mistakes;
  $("sClean").textContent = stats.answers ? stats.clean : "–";
}
// Show corrections saved from earlier practice sessions.
(function restoreNotes() {
  const all = savedNotes();
  if (!all.length) return;
  $("notes").textContent = ""; examplesCleared = false;
  all.slice(0, 100).reverse().forEach(x => $("notes").prepend(noteEl(x)));
  const p = document.createElement("p"); p.className = "empty"; p.textContent = `${all.length} corrections saved from your earlier practice.`;
  $("notes").prepend(p);
})();
$("clearBtn").addEventListener("click", () => {
  try { localStorage.removeItem(NOTES_KEY); } catch {}
  $("notes").textContent = ""; status("Saved corrections cleared.");
});

// ---------------- British voice ----------------
const voiceSel = $("voice");
const LIVE_VOICES = ["Aoede", "Kore", "Leda", "Zephyr", "Despina", "Callirrhoe", "Autonoe", "Erinome", "Sulafat", "Vindemiatrix"];
const useLive = () => settings.provider === "gemini" && !!window.WebSocket && !!navigator.mediaDevices;
function loadVoices() {
  if (useLive()) {
    const prev = localStorage.getItem("coach.liveVoice") || "Aoede";
    voiceSel.textContent = "";
    LIVE_VOICES.forEach(v => { const o = document.createElement("option"); o.value = v; o.textContent = "Voice: " + v; voiceSel.append(o); });
    voiceSel.value = LIVE_VOICES.includes(prev) ? prev : "Aoede";
    $("rate").hidden = true;
    return;
  }
  $("rate").hidden = false;
  const all = window.speechSynthesis ? speechSynthesis.getVoices() : [];
  const prev = voiceSel.value || localStorage.getItem("coach.voice") || "";
  const score = v => (/en[-_]GB/i.test(v.lang) ? 10 : 0) + (/natural|online|neural/i.test(v.name) ? 4 : 0) + (/google/i.test(v.name) ? 3 : 0)
    + (/sonia|libby|maisie|female|hazel|kate|serena/i.test(v.name) ? 2 : 0);
  let list = all.filter(v => /en[-_]GB/i.test(v.lang));
  if (!list.length) list = all.filter(v => /^en/i.test(v.lang));
  voiceSel.textContent = "";
  list.sort((a, b) => score(b) - score(a)).forEach(v => {
    const o = document.createElement("option"); o.value = v.name;
    o.textContent = v.name.replace(/^Microsoft /, "").replace(/ Online \(Natural\)/, "").replace(/ - English \(United Kingdom\)/, "") + (/GB/i.test(v.lang) ? " (British)" : "");
    voiceSel.append(o);
  });
  if (!voiceSel.options.length) { const o = document.createElement("option"); o.value = ""; o.textContent = "Default voice"; voiceSel.append(o); }
  if ([...voiceSel.options].some(o => o.value === prev)) voiceSel.value = prev;
}
if (window.speechSynthesis) speechSynthesis.onvoiceschanged = loadVoices;
loadVoices();
voiceSel.addEventListener("change", () => { try { localStorage.setItem(useLive() ? "coach.liveVoice" : "coach.voice", voiceSel.value); } catch {} });

function speak(text) {
  return new Promise(resolve => {
    const synth = window.speechSynthesis;
    if (!synth) { resolve(); return; }
    synth.cancel();
    const sentences = text.match(/[^.!?]+[.!?]*["']?\s*/g) || [text];
    const voice = synth.getVoices().find(v => v.name === voiceSel.value);
    const rate = parseFloat($("rate").value);
    let i = 0;
    speaking = true; $("aiTile").classList.add("talking"); setAi("Speaking");
    const finish = () => { speaking = false; stopLips(); $("aiTile").classList.remove("talking"); setAi("Listening"); resolve(); };
    const next = () => {
      if (i >= sentences.length || !running) { finish(); return; }
      const s = sentences[i++].trim();
      if (!s) { next(); return; }
      const u = new SpeechSynthesisUtterance(s);
      if (voice) u.voice = voice;
      u.lang = voice ? voice.lang : "en-GB"; u.rate = rate;
      let t0 = 0, done = false;
      const go = () => { if (done) return; done = true; clearTimeout(guard); stopLips(); next(); };
      // Some browsers never fire "end": move on anyway after a generous time.
      const guard = setTimeout(() => { try { synth.cancel(); } catch {} go(); }, 4000 + s.split(/\s+/).length * 700 / rate);
      u.onstart = () => { t0 = performance.now(); lipSentence(s, rate); };
      u.onend = () => { if (t0) learnTiming(s, performance.now() - t0, rate); go(); };
      u.onerror = () => go();
      synth.speak(u);
    };
    next();
  });
}

// ---------------- Listening (hands-free) ----------------
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

function setupRecognition() {
  if (!SR) return null;
  const r = new SR();
  r.lang = settings.listenLang || "en-GB"; r.continuous = true; r.interimResults = true; r.maxAlternatives = 1;
  r.onstart = () => { recActive = true; setMe("Mic on"); };
  r.onresult = e => {
    if (thinking || speaking) return;
    let interim = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const t = e.results[i][0].transcript;
      if (e.results[i].isFinal) finalText += t + " "; else interim += t;
    }
    interimText = interim;
    const shown = (finalText + interimText).trim();
    $("live").textContent = shown;
    $("meTile").classList.toggle("talking", !!interim);
    if (shown) { clearTimeout(silenceTimer); silenceTimer = setTimeout(endOfTurn, SILENCE_MS); }
  };
  r.onerror = e => {
    if (e.error === "not-allowed" || e.error === "service-not-allowed") {
      micBlocked = true; status("The microphone is blocked. Click the camera/mic icon in the address bar to allow it, or type below."); $("typebox").hidden = false;
    } else if (e.error === "network") {
      status("Speech recognition needs the internet. Check your connection.");
    }
  };
  r.onend = () => {
    recActive = false; setMe(running ? "Mic paused" : "Mic off"); $("meTile").classList.remove("talking");
    if (running && !thinking && !speaking && !micBlocked) listen(); // Chrome stops by itself now and then
  };
  return r;
}
function listen() {
  if (!rec || recActive || micBlocked) return;
  if (interimText) { finalText += interimText + " "; interimText = ""; }
  try { rec.start(); } catch {}
}
function pauseListening() {
  clearTimeout(silenceTimer); finalText = ""; interimText = ""; $("live").textContent = "";
  if (rec && recActive) { try { rec.abort(); } catch {} }
}
function endOfTurn() {
  const text = (finalText + interimText).trim();
  if (!text || thinking || speaking || !running) return;
  finalText = ""; interimText = ""; $("live").textContent = ""; $("meTile").classList.remove("talking");
  respond(text);
}

// ---------------- One turn of conversation ----------------
function interview() {
  return { role: $("role").value.trim() || "a professional role", country: $("country").value.trim() || "the United Kingdom", style: $("level").value };
}

async function respond(latest) {
  thinking = true; pauseListening(); setAi("Thinking…");
  if (latest !== null) { addLine("You", latest); caption("You", latest); }
  status(latest === null ? "Eleanor is joining the call…" : "Eleanor is thinking…");
  try {
    const r = await ask(settings, interview(), history, latest);
    if (latest !== null) {
      history.push({ r: "c", t: latest });
      const n = r.has_mistakes ? r.mistakes.length : 0;
      stats.answers++; stats.mistakes += n; if (!n) stats.clean++;
      renderStats(); if (n) addNotes(r.mistakes);
      if (!n) gesture("thumbup");
    }
    history.push({ r: "i", t: r.say });
    if (history.length > 40) history = history.slice(-40);
    addLine("Eleanor", r.say); caption("Eleanor", r.say);
    setMood(r.mood);
    thinking = false;
    status("Eleanor is speaking…");
    await speak(r.say);
  } catch (e) {
    thinking = false; setAi("Listening");
    const msg = e.message || "Something went wrong. Please say that again.";
    status(msg); caption("Problem", msg); addLine("Problem", msg);
    if (/Settings/.test(e.message || "")) { stopCall(); openSettings(); return; }
  }
  if (running) {
    status(rec && !micBlocked && $("typebox").hidden ? "Your turn. Just speak, and pause when you've finished." : "Your turn. Type your answer and press Enter.");
    listen();
  }
}

// ---------------- Live voice call (Gemini) ----------------
let live = null, lastQuestion = "";

async function gradeAnswer(text) {
  try {
    const list = await checkGrammar(settings, text, lastQuestion);
    stats.answers++; stats.mistakes += list.length; if (!list.length) { stats.clean++; gesture("thumbup"); }
    renderStats(); addNotes(list);
  } catch (e) { console.warn("grammar check failed", e); }
}

async function startLive() {
  running = true;
  $("startBtn").textContent = "End call"; $("startBtn").className = "end";
  setAi("Connecting…"); status("Connecting to Eleanor…");
  const call = new LiveCall({
    apiKey: settings.apiKey, model: "", voice: voiceSel.value || "Aoede",
    system: buildLivePrompt(interview()), kickoff: LIVE_KICKOFF,
    cb: {
      onState: st => {
        if (live !== call) return;
        if (st === "listening") {
          $("aiTile").classList.remove("talking"); setAi("Listening"); setMe("Mic on");
          status("Your turn. Just speak, and pause when you've finished.");
        } else if (st === "speaking") {
          $("aiTile").classList.add("talking"); setAi("Speaking"); setMe("Mic muted while Eleanor talks");
          $("meTile").classList.remove("talking"); status("Eleanor is speaking…");
        } else if (st === "reconnecting") status("Reconnecting…");
      },
      onYou: (text, final) => {
        if (live !== call) return;
        if (!final) { $("live").textContent = text; $("meTile").classList.add("talking"); return; }
        $("live").textContent = ""; $("meTile").classList.remove("talking");
        addLine("You", text); caption("You", text); setAi("Thinking…");
        gradeAnswer(text);
      },
      onEleanor: (text, final) => {
        if (live !== call) return;
        caption("Eleanor", text);
        if (final) { addLine("Eleanor", text); lastQuestion = text; }
      },
      onSpeakChunk: chunk => lipSentence(chunk, 1),
      onSpeakEnd: () => stopLips(),
      onError: msg => { if (live !== call) return; stopCall(); status(msg); caption("Problem", msg); },
    },
  });
  live = call;
  try {
    await call.start();
  } catch (e) {
    if (live !== call) return;
    stopCall();
    let msg = e.message || "Couldn't start the call.";
    if (e.name === "NotAllowedError") msg = "The microphone is blocked. Click the camera/mic icon in the address bar, allow the microphone, then press Start interview again.";
    else if (e.name === "NotFoundError") msg = "No microphone found. Plug in a headset or microphone and try again.";
    status(msg); caption("Problem", msg);
    if (/Settings/.test(msg)) openSettings();
  }
}

// ---------------- Start / end ----------------
function stopCall() {
  running = false; pauseListening();
  if (live) { live.stop(); live = null; }
  try { speechSynthesis.cancel(); } catch {}
  stopLips(); speaking = false;
  $("startBtn").textContent = "Start interview"; $("startBtn").className = "go"; setAi("Waiting"); setMe("Mic off");
}

$("startBtn").addEventListener("click", () => {
  if (running) { stopCall(); status("Call ended. Your corrections are saved in this browser."); return; }
  if (settings.provider !== "ollama" && !settings.apiKey) { openSettings(); status("Add your AI key first, then press Start interview."); return; }
  resumeAudio();
  if (useLive()) { startLive(); return; }
  try { speechSynthesis.speak(new SpeechSynthesisUtterance("")); } catch {}
  running = true; micBlocked = false;
  $("startBtn").textContent = "End call"; $("startBtn").className = "end";
  if (!rec) rec = setupRecognition();
  if (!rec) { $("typebox").hidden = false; status("Hands-free talking needs Chrome or Edge. Here you can type."); }
  if (!history.length) respond(null);
  else { status("Back on the call. Carry on speaking."); listen(); }
});

function sendTyped() {
  const t = $("answer").value.trim();
  if (live && t) { $("answer").value = ""; live.sendText(t); addLine("You", t); caption("You", t); gradeAnswer(t); return; }
  if (!t || thinking || !running) return;
  $("answer").value = ""; try { speechSynthesis.cancel(); } catch {}
  respond(t);
}
$("sendBtn").addEventListener("click", sendTyped);
$("answer").addEventListener("keydown", e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendTyped(); } });

// ---------------- Camera (optional, only shown to you) ----------------
let camStream = null;
$("camToggle").addEventListener("change", async e => {
  if (e.target.checked) {
    try {
      camStream = await navigator.mediaDevices.getUserMedia({ video: true });
      $("cam").srcObject = camStream; $("cam").hidden = false; $("meFace").hidden = true;
    } catch { e.target.checked = false; status("The camera is blocked or not available."); }
  } else {
    camStream?.getTracks().forEach(t => t.stop()); camStream = null;
    $("cam").hidden = true; $("meFace").hidden = false;
  }
});

// ---------------- Settings ----------------
const dlg = $("settings");
function showProviderHelp() {
  const p = $("provider").value;
  $("providerHelp").innerHTML = HELP[p];
  $("keyField").hidden = p === "ollama";
}
function openSettings() {
  $("provider").value = settings.provider; $("apiKey").value = settings.apiKey; $("model").value = settings.model; $("listenLang").value = settings.listenLang || "en-GB";
  $("testResult").textContent = ""; showProviderHelp();
  if (!dlg.open) dlg.showModal();
}
function readForm() { return { provider: $("provider").value, apiKey: $("apiKey").value.trim(), model: $("model").value.trim(), listenLang: $("listenLang").value }; }
$("provider").addEventListener("change", showProviderHelp);
$("settingsBtn").addEventListener("click", openSettings);
dlg.addEventListener("close", () => { settings = readForm(); saveSettings(settings); loadVoices(); if (rec) rec.lang = settings.listenLang || "en-GB"; });
$("testBtn").addEventListener("click", async () => {
  $("testResult").textContent = "Testing…";
  try {
    const r = await testConnection(readForm());
    $("testResult").textContent = "Working. Eleanor says: " + r.say;
  } catch (e) { $("testResult").textContent = e.message; }
});
if (settings.provider !== "ollama" && !settings.apiKey) setTimeout(openSettings, 600);

// ---------------- Avatar ----------------
initAvatar($("avatar"), pct => { $("avatarLoading").textContent = `Loading Eleanor… ${pct}%`; })
  .then(ok => { $("avatarLoading").hidden = ok; if (!ok) $("avatarLoading").textContent = "Eleanor's 3D face couldn't load on this computer, but she can still talk."; });
