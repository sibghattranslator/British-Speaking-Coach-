@echo off
REM Optional: run Eleanor's brain offline with Ollama (https://ollama.com/download)
REM This lets the web page talk to Ollama, downloads a small model once, and starts Ollama.
setx OLLAMA_ORIGINS "*" >nul
set OLLAMA_ORIGINS=*
ollama pull gemma3:4b
echo.
echo Ollama is starting. Keep this window open while you practise.
ollama serve
