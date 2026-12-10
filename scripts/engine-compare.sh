#!/usr/bin/env bash
set -euo pipefail
case "$G_PASS" in 1|3) order=(qwen2.5-coder:1.5b qwen3:4b-instruct);; 2) order=(qwen3:4b-instruct qwen2.5-coder:1.5b);; *) exit 1;; esac
image=ollama/ollama@sha256:2c9595c555fd70a28363489ac03bd5bf9e7c5bdf2890373c3a830ffd7252ce6d
cleanup() { docker rm -fv g-engine-lab g-engine-fetch 2>/dev/null || true; docker volume rm g-engine-weights 2>/dev/null || true; }
trap cleanup EXIT
docker pull "$image"
docker pull node@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb
for model in "${order[@]}"; do
  cleanup
  case "$model" in qwen2.5-coder:1.5b) prefix=d7372fd82851;; qwen3:4b-instruct) prefix=0edcdef34593;; esac
  docker volume create g-engine-weights
  docker run -d --pull=never --name g-engine-fetch --cpus=2 --memory=5g --memory-swap=5g --pids-limit=256 --cap-drop=ALL --security-opt=no-new-privileges -v g-engine-weights:/root/.ollama -e OLLAMA_NO_CLOUD=1 "$image"
  for i in $(seq 1 30); do if docker exec g-engine-fetch ollama list >/dev/null 2>&1; then break; fi; sleep 2; done
  timeout 360 docker exec g-engine-fetch ollama pull "$model"
  docker exec g-engine-fetch ollama list | awk -v model="$model" -v prefix="$prefix" '$1==model && $2==prefix {found=1} END{exit !found}'
  manifest=$(docker exec g-engine-fetch sha256sum "/root/.ollama/models/manifests/registry.ollama.ai/library/${model/:/\/}" | cut -d' ' -f1)
  [[ "$manifest" =~ ^[a-f0-9]{64}$ && "$manifest" == "$prefix"* ]]
  docker rm -f g-engine-fetch
  docker run -d --pull=never --name g-engine-lab --network none --cpus=2 --memory=5g --memory-swap=5g --pids-limit=256 --cap-drop=ALL --security-opt=no-new-privileges -v g-engine-weights:/root/.ollama -e OLLAMA_NO_CLOUD=1 -e OLLAMA_NUM_PARALLEL=1 -e OLLAMA_MAX_LOADED_MODELS=1 -e OLLAMA_MAX_QUEUE=1 "$image"
  test "$(docker inspect g-engine-lab --format '{{.HostConfig.NetworkMode}}')" = none
  pid=$(docker inspect g-engine-lab --format '{{.State.Pid}}')
  test "$pid" -gt 1
  test "$(sudo -n nsenter -t "$pid" -n -- ip -o link show | wc -l)" -eq 1
  test -z "$(sudo -n nsenter -t "$pid" -n -- ip route show)"
  echo "ENGINE_NETWORK_ISOLATION PASS $model"
  for i in $(seq 1 30); do if sudo -n nsenter -t "$pid" -n -- curl -fsS --max-time 2 http://127.0.0.1:11434/api/version; then break; fi; sleep 2; done
  sudo -n nsenter -t "$pid" -n -- curl -fsS --max-time 3 http://127.0.0.1:11434/api/version
  output="$RUNNER_TEMP/engine-${model//:/-}.json"
  sudo -n nsenter -t "$pid" -n -- setpriv --reuid "$(id -u)" --regid "$(id -g)" --init-groups -- env G_CANDIDATE_SHA="$G_CANDIDATE_SHA" "$(command -v node)" scripts/engine-compare.mjs "$model" "$G_PASS" "$manifest" "$output"
  # cgroup v2 peak includes cache and process memory, not a sampled RSS.
  peak=$(docker exec g-engine-lab cat /sys/fs/cgroup/memory.peak)
  [[ "$peak" =~ ^[0-9]+$ && "$peak" -gt 0 ]]
  test "$(docker inspect g-engine-lab --format '{{.State.OOMKilled}}')" = false
  node -e 'const fs=require("node:fs");const r=JSON.parse(fs.readFileSync(process.argv[1]));r.peakMiB=Math.ceil(Number(process.argv[2])/1048576);console.log("ENGINE_SCORE "+JSON.stringify(r))' "$output" "$peak"
  test -z "$(docker ps -aq --filter name=g-code-)"
  cleanup
done
