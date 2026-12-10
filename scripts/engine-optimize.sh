#!/usr/bin/env bash
set -euo pipefail
case "$G_PASS" in 1|3) order=(qwen2.5-coder:1.5b qwen3:4b-instruct); modes=(cold warm);; 2) order=(qwen3:4b-instruct qwen2.5-coder:1.5b); modes=(warm cold);; *) exit 1;; esac
image=ollama/ollama@sha256:2c9595c555fd70a28363489ac03bd5bf9e7c5bdf2890373c3a830ffd7252ce6d
cleanup() { docker rm -fv g-opt-lab g-opt-fetch 2>/dev/null || true; docker volume rm g-opt-weights 2>/dev/null || true; }
trap cleanup EXIT
docker pull "$image"
docker pull node@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb
for model in "${order[@]}"; do
  cleanup
  case "$model" in qwen2.5-coder:1.5b) expected=d7372fd828518a4d38b1eb196c673c31a85f2ed302b3d1e406c4c2d1b64a0668;; qwen3:4b-instruct) expected=0edcdef34593eac1aa2be9c7d06c432dcf81945adca5eca2f27662c18f168ba0;; esac
  docker volume create g-opt-weights
  docker run -d --pull=never --name g-opt-fetch --cpus=2 --memory=5g --memory-swap=5g --pids-limit=256 --cap-drop=ALL --security-opt=no-new-privileges -v g-opt-weights:/root/.ollama -e OLLAMA_NO_CLOUD=1 "$image"
  for i in $(seq 1 30); do if docker exec g-opt-fetch ollama list >/dev/null 2>&1; then break; fi; sleep 2; done
  timeout 360 docker exec g-opt-fetch ollama pull "$model"
  file="/root/.ollama/models/manifests/registry.ollama.ai/library/${model/:/\/}"
  manifest=$(docker exec g-opt-fetch sha256sum "$file" | cut -d' ' -f1)
  test "$manifest" = "$expected"
  docker exec g-opt-fetch cat "$file" > "$RUNNER_TEMP/g-opt-manifest.json"
  node -e 'const x=JSON.parse(require("fs").readFileSync(process.argv[1]));const d=[x.config,...x.layers].map(y=>y.digest);if(!d.length||d.length>32||!d.every(s=>/^sha256:[a-f0-9]{64}$/.test(s)))process.exit(1);console.log([...new Set(d)].join("\n"))' "$RUNNER_TEMP/g-opt-manifest.json" > "$RUNNER_TEMP/g-opt-blobs.txt"
  while IFS= read -r digest; do
    actual=$(docker exec g-opt-fetch sha256sum "/root/.ollama/models/blobs/${digest/:/-}" | cut -d' ' -f1)
    test "$actual" = "${digest#sha256:}"
  done < "$RUNNER_TEMP/g-opt-blobs.txt"
  echo "ENGINE_FULL_ARTIFACT_HASHES PASS $model $manifest"
  docker rm -f g-opt-fetch
  for mode in "${modes[@]}"; do
    docker run -d --pull=never --name g-opt-lab --network none --cpus=2 --memory=5g --memory-swap=5g --pids-limit=256 --cap-drop=ALL --security-opt=no-new-privileges -v g-opt-weights:/root/.ollama -e OLLAMA_NO_CLOUD=1 -e OLLAMA_NUM_PARALLEL=1 -e OLLAMA_MAX_LOADED_MODELS=1 -e OLLAMA_MAX_QUEUE=1 "$image"
    test "$(docker inspect g-opt-lab --format '{{.HostConfig.NetworkMode}}')" = none
    pid=$(docker inspect g-opt-lab --format '{{.State.Pid}}')
    test "$pid" -gt 1
    test "$(sudo -n nsenter -t "$pid" -n -- ip -o link show | wc -l)" -eq 1
    test -z "$(sudo -n nsenter -t "$pid" -n -- ip route show)"
    echo "ENGINE_OPT_NETWORK_ISOLATION PASS $model $mode"
    for i in $(seq 1 30); do if sudo -n nsenter -t "$pid" -n -- curl -fsS --max-time 2 http://127.0.0.1:11434/api/version; then break; fi; sleep 2; done
    sudo -n nsenter -t "$pid" -n -- curl -fsS --max-time 3 http://127.0.0.1:11434/api/version
    output="$RUNNER_TEMP/engine-${model//:/-}-$mode.json"
    sudo -n nsenter -t "$pid" -n -- setpriv --reuid "$(id -u)" --regid "$(id -g)" --init-groups -- env G_CANDIDATE_SHA="$G_CANDIDATE_SHA" "$(command -v node)" scripts/engine-optimize.mjs "$model" "$G_PASS" "$manifest" "$mode" "$output"
    peak=$(docker exec g-opt-lab cat /sys/fs/cgroup/memory.peak)
    [[ "$peak" =~ ^[0-9]+$ && "$peak" -gt 0 ]]
    test "$(docker inspect g-opt-lab --format '{{.State.OOMKilled}}')" = false
    node -e 'const fs=require("node:fs");const r=JSON.parse(fs.readFileSync(process.argv[1]));r.peakMiB=Math.ceil(Number(process.argv[2])/1048576);fs.writeFileSync(process.argv[1],JSON.stringify(r));console.log("ENGINE_OPT_SCORE "+JSON.stringify(r))' "$output" "$peak"
    test -z "$(docker ps -aq --filter name=g-code-)"
    docker rm -f g-opt-lab
  done
  node --input-type=module -e 'import fs from "node:fs";import {checkWarmPair} from "./src/engine-policy-v2.mjs";const read=p=>JSON.parse(fs.readFileSync(p));console.log("ENGINE_OPT_GATE "+JSON.stringify(checkWarmPair({candidateSha:process.env.G_CANDIDATE_SHA,cold:read(process.argv[1]),warm:read(process.argv[2])})))' "$RUNNER_TEMP/engine-${model//:/-}-cold.json" "$RUNNER_TEMP/engine-${model//:/-}-warm.json"
  cleanup
done
