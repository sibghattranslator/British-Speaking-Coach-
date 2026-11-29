// Eleanor's "brain": sends the conversation to the AI service chosen in Settings
// and returns {has_mistakes, corrected, mistakes[], say, mood}.

const SETTINGS_KEY = "coach.settings";

export function loadSettings() {
  try { return Object.assign({ provider: "gemini", apiKey: "", model: "" }, JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}")); }
  catch { return { provider: "gemini", apiKey: "", model: "" }; }
}
export function saveSettings(s) { try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch {} }

export const HELP = {
  gemini: 'Free. Open <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">aistudio.google.com/apikey</a>, sign in with Google, press "Create API key", copy it and paste it above.',
  ollama: 'Free and offline. Install Ollama from <a href="https://ollama.com/download" target="_blank" rel="noopener">ollama.com</a>, then double-click start-ollama.bat in the project folder. No key needed.',
  claude: 'Paid per use. Create a key at <a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noopener">console.anthropic.com</a> and add credit to your API account.',
};

export function buildSystemPrompt({ role, country, style }) {
  return `You are Eleanor, a real British hiring manager on a live video call, interviewing a candidate for "${role}" in ${country}. Interview style: ${style}.
You are also the candidate's strict British English teacher: they are a non-native speaker practising for job interviews abroad.

How you talk:
- Exactly like a real person from England speaking aloud: warm, natural, relaxed. Use natural spoken British phrases ("Right,", "Lovely,", "Brilliant,", "I see,", "That's really interesting.", "Fair enough."). React genuinely to what they said before moving on. Short sentences. Never use lists, markdown, emojis or brackets: everything you write is spoken aloud.
- Ask one question at a time, realistic for this role, building on their answers like a real interviewer. Ask a follow-up when an answer is vague or too short.
- If the candidate asks you something or wants to chat, answer naturally like a human would, then carry on with the interview.
- If the candidate says they want to finish, close the interview politely and give two sentences of honest feedback on their English.

Strict grammar checking of the candidate's LATEST words:
- Find every real mistake: tenses, articles, prepositions, plurals, subject-verb agreement, word order, wrong word, very unnatural phrasing. Their words come from speech recognition, so ignore punctuation, capital letters and fillers like "um".
- When there are mistakes, correct them out loud first, briefly and kindly but firmly, like a teacher, saying the correct sentence so they can hear it. For example: "Just a small correction: we say 'I have been working there for three years', not 'since three years'." Say at most the two most important corrections aloud, but list all of them in "mistakes".
- Then continue the conversation naturally.

Reply with ONLY one JSON object, nothing else:
{"has_mistakes": true or false,
 "corrected": "their latest words rewritten in correct, natural British English, or empty",
 "mistakes": [{"wrong": "the exact wrong words", "right": "the correct words", "why": "very short reason in simple English"}],
 "say": "everything Eleanor says aloud now: the spoken correction (if any) followed by her natural reply and next question, under 75 words",
 "mood": "one of: neutral, happy"}`;
}

export function buildUserPrompt(history, latest) {
  const transcript = history.map(h => (h.r === "i" ? "ELEANOR: " : "CANDIDATE: ") + h.t).join("\n");
  if (latest === null) {
    return `The call has just started. Greet the candidate warmly, introduce yourself in one sentence, make one line of friendly small talk, then ask your first question. There is nothing to check yet, so has_mistakes is false and mistakes is [].`;
  }
  return `Conversation so far:\n${transcript || "(none)"}\n\nCANDIDATE JUST SAID: ${latest}`;
}

function parseJson(text) {
  if (!text) throw new Error("The AI sent an empty answer.");
  try { return JSON.parse(text); } catch {}
  const m = text.match(/\{[\s\S]*\}/);
  if (m) { try { return JSON.parse(m[0]); } catch {} }
  // Last resort: treat the whole answer as speech.
  return { has_mistakes: false, mistakes: [], corrected: "", say: text.replace(/[{}"]/g, "").slice(0, 600) };
}

async function httpError(res, who) {
  let detail = "";
  try { const j = await res.json(); detail = (j.error && (j.error.message || j.error.type)) || j.message || ""; } catch {}
  if (res.status === 400 && /api key/i.test(detail)) return new Error(`${who} says the API key is not valid. Check it in Settings.`);
  if (res.status === 401 || res.status === 403) return new Error(`${who} refused the API key. Check it in Settings.`);
  if (res.status === 429) return new Error(`${who} says you have reached your limit for now. Wait a minute and try again.`);
  return new Error(`${who} error ${res.status}${detail ? ": " + detail : ""}`);
}

// ---------------- Google Gemini ----------------
let geminiModelCache = "";
async function geminiPickModel(key) {
  if (geminiModelCache) return geminiModelCache;
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}&pageSize=200`);
  if (!res.ok) throw await httpError(res, "Google Gemini");
  const data = await res.json();
  const names = (data.models || [])
    .filter(m => (m.supportedGenerationMethods || []).includes("generateContent"))
    .map(m => m.name.replace(/^models\//, ""));
  const ver = n => parseFloat((n.match(/gemini-(\d+(?:\.\d+)?)/) || [0, 0])[1]);
  const stable = names.filter(n => /^gemini-\d+(\.\d+)?-flash$/.test(n)).sort((a, b) => ver(b) - ver(a));
  const any = names.filter(n => /flash/.test(n) && !/image|tts|audio|live|embedding/.test(n)).sort((a, b) => ver(b) - ver(a));
  geminiModelCache = stable[0] || any[0] || "gemini-2.5-flash";
  return geminiModelCache;
}

async function askGemini(s, system, user) {
  if (!s.apiKey) throw new Error("Add your free Google Gemini key in Settings first.");
  const model = s.model || await geminiPickModel(s.apiKey);
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(s.apiKey)}`;
  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: "user", parts: [{ text: user }] }],
    generationConfig: { responseMimeType: "application/json", temperature: 0.8, thinkingConfig: { thinkingBudget: 0 } },
  };
  let res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (res.status === 400) { // some models don't accept the "no thinking" setting
    delete body.generationConfig.thinkingConfig;
    res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  }
  if (!res.ok) throw await httpError(res, "Google Gemini");
  const data = await res.json();
  const text = (data.candidates?.[0]?.content?.parts || []).map(p => p.text || "").join("");
  return parseJson(text);
}

// ---------------- Ollama (local) ----------------
async function ollamaPickModel() {
  const res = await fetch("http://localhost:11434/api/tags");
  const data = await res.json();
  const names = (data.models || []).map(m => m.name);
  if (!names.length) throw new Error("Ollama has no model yet. Run start-ollama.bat from the project folder.");
  return names.find(n => /gemma|llama|qwen|mistral|phi/i.test(n)) || names[0];
}
async function askOllama(s, system, user) {
  let model = s.model;
  try { if (!model) model = await ollamaPickModel(); }
  catch (e) { throw new Error(e.message.includes("model") ? e.message : "Can't reach Ollama on this computer. Run start-ollama.bat, then try again."); }
  const res = await fetch("http://localhost:11434/api/chat", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model, stream: false, format: "json", options: { temperature: 0.7 },
      messages: [{ role: "system", content: system }, { role: "user", content: user }] }),
  });
  if (!res.ok) throw await httpError(res, "Ollama");
  const data = await res.json();
  return parseJson(data.message?.content || "");
}

// ---------------- Claude (Anthropic API) ----------------
async function askClaude(s, system, user) {
  if (!s.apiKey) throw new Error("Add your Claude API key in Settings first.");
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": s.apiKey,
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true",
    },
    body: JSON.stringify({ model: s.model || "claude-sonnet-5-5", max_tokens: 700, system,
      messages: [{ role: "user", content: user }] }),
  });
  if (!res.ok) throw await httpError(res, "Claude");
  const data = await res.json();
  return parseJson((data.content || []).map(c => c.text || "").join(""));
}

export async function ask(settings, interview, history, latest) {
  const system = buildSystemPrompt(interview);
  const user = buildUserPrompt(history, latest);
  const fn = { gemini: askGemini, ollama: askOllama, claude: askClaude }[settings.provider] || askGemini;
  const r = await fn(settings, system, user);
  r.mistakes = Array.isArray(r.mistakes) ? r.mistakes : [];
  r.has_mistakes = !!r.has_mistakes && r.mistakes.length > 0;
  r.say = String(r.say || "Sorry, could you say that again?");
  return r;
}

export async function testConnection(settings) {
  geminiModelCache = "";
  const r = await ask(settings, { role: "Receptionist", country: "United Kingdom", style: "friendly" }, [], "hello, I am fine thank you, how is you?");
  return r;
}
