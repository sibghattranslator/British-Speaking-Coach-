# British Interview Coach

A hands-free job-interview practice partner. Eleanor, a British hiring manager, talks to you on a video-call style screen,
listens to your answers, corrects every grammar mistake like a strict teacher, and asks the next question.

- **Voice in:** your browser's speech recognition (British English).
- **Voice out:** your computer's British voices (best: "Sonia" or "Libby" in Microsoft Edge, or "Google UK English Female" in Chrome).
- **Face:** a free 3D talking avatar ([TalkingHead](https://github.com/met4citizen/TalkingHead) + three.js) whose lips move while she speaks.
- **Brain:** Google Gemini with your own free key (default), Ollama offline on your PC, or the Claude API.
- **Your corrections** are saved in your browser so you can revise them later.

No Claude credits are used when you talk to it. Your API key stays in your own browser and is never stored in this repository.

## Use it

1. Open the app (GitHub Pages link, or run it locally, see below) in **Google Chrome** or **Microsoft Edge**.
2. Get a free Gemini key: go to <https://aistudio.google.com/apikey>, sign in with Google, press **Create API key**, copy it.
3. In the app press **Settings**, paste the key, press **Test connection**, then **Save**.
4. Type the job and country, press **Start interview**, allow the microphone, and just talk.
   Pause for about two seconds when you finish an answer and Eleanor will reply.
5. Wear headphones so the microphone doesn't hear Eleanor.

## Run it on your own computer

Double-click `start-local.bat` (needs Python, which Windows offers to install from the Microsoft Store), then open
<http://localhost:8000>. The microphone works on `localhost` and on the GitHub Pages `https://` address, but not if you
double-click `index.html` directly.

## Put it online for free (GitHub Pages)

In the GitHub repository: **Settings → Pages → Build and deployment → Source: Deploy from a branch → Branch: `main` / root → Save**.
After a minute the app is live at `https://<your-username>.github.io/<repo-name>/`.

## Offline brain (optional)

Install Ollama from <https://ollama.com/download>, double-click `start-ollama.bat`, and choose **Ollama** in Settings.
It is slower and less accurate than Gemini on an ordinary laptop.

## Files

| Path | What it is |
| --- | --- |
| `index.html`, `css/style.css` | The page |
| `js/app.js` | Conversation loop, listening, speaking, corrections |
| `js/brain.js` | Gemini / Ollama / Claude connection and Eleanor's instructions |
| `js/avatar.js` | 3D face and lip movement |
| `vendor/` | three.js (MIT) and TalkingHead (MIT), copied so the app works without extra downloads |
| `avatars/` | 3D avatars (non-commercial licences, see `avatars/NOTICE.md`) |
