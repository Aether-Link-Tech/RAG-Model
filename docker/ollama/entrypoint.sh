#!/bin/sh
set -eu

/bin/ollama serve &
SERVER_PID=$!

trap 'kill -TERM "$SERVER_PID" 2>/dev/null || true' INT TERM

echo "Waiting for Ollama server..."
until curl -fsS http://127.0.0.1:11434/api/tags >/dev/null 2>&1; do
  sleep 1
done

for model in ${OLLAMA_MODELS:-qwen2.5:3b nomic-embed-text}; do
  if ! /bin/ollama list | awk 'NR>1 {print $1}' | grep -q "^${model}"; then
    echo "Pulling model: ${model}"
    /bin/ollama pull "${model}"
  else
    echo "Model already present: ${model}"
  fi
done

wait "$SERVER_PID"
