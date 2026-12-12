#!/usr/bin/env bash
set -euo pipefail
image=ollama/ollama@sha256:2c9595c555fd70a28363489ac03bd5bf9e7c5bdf2890373c3a830ffd7252ce6d
model=qwen3:4b-instruct
expected=0edcdef34593eac1aa2be9c7d06c432dcf81945adca5eca2f27662c18f168ba0
nodeimage=node@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb
cleanup() { docker rm -fv g-pilot-fetch g-pilot-model 2>/dev/null || true; docker volume rm g-pilot-weights 2>/dev/null || true; }
trap cleanup EXIT
docker pull "$image"
docker pull "$nodeimage"
export G_PILOT_NODE_ID=$(docker image inspect "$nodeimage" --format '{{.Id}}')
docker volume create g-pilot-weights
docker run -d --pull=never --name g-pilot-fetch --cpus=2 --memory=5g --memory-swap=5g --pids-limit=256 --cap-drop=ALL --security-opt=no-new-privileges -v g-pilot-weights:/root/.ollama -e OLLAMA_NO_CLOUD=1 "$image"
for i in $(seq 1 30); do if docker exec g-pilot-fetch ollama list >/dev/null 2>&1; then break; fi; sleep 2; done
timeout 360 docker exec g-pilot-fetch ollama pull "$model"
file="/root/.ollama/models/manifests/registry.ollama.ai/library/${model/:/\/}"
manifest=$(docker exec g-pilot-fetch sha256sum "$file" | cut -d' ' -f1)
test "$manifest" = "$expected"
docker exec g-pilot-fetch cat "$file" > "$RUNNER_TEMP/g-pilot-manifest.json"
python3 - "$RUNNER_TEMP/g-pilot-manifest.json" <<'PY' > "$RUNNER_TEMP/g-pilot-blobs.txt"
import json,re,sys
x=json.load(open(sys.argv[1]));d=[z["digest"] for z in [x["config"],*x["layers"]]]
assert 0<len(d)<=32 and all(re.fullmatch(r"sha256:[a-f0-9]{64}",s) for s in d)
print("\n".join(sorted(set(d))))
PY
while IFS= read -r digest; do
  actual=$(docker exec g-pilot-fetch sha256sum "/root/.ollama/models/blobs/${digest/:/-}" | cut -d' ' -f1)
  test "$actual" = "${digest#sha256:}"
done < "$RUNNER_TEMP/g-pilot-blobs.txt"
echo "PILOT_MODEL_HASHES_OK $manifest"
docker rm -f g-pilot-fetch
docker run -d --pull=never --name g-pilot-model --network none --cpus=2 --memory=5g --memory-swap=5g --pids-limit=256 --cap-drop=ALL --security-opt=no-new-privileges -v g-pilot-weights:/root/.ollama -e OLLAMA_NO_CLOUD=1 -e OLLAMA_NUM_PARALLEL=1 -e OLLAMA_MAX_LOADED_MODELS=1 "$image"
test "$(docker inspect g-pilot-model --format '{{.HostConfig.NetworkMode}}')" = none
pid=$(docker inspect g-pilot-model --format '{{.State.Pid}}')
test "$pid" -gt 1
test "$(sudo -n nsenter -t "$pid" -n -- ip -o link show | wc -l)" -eq 1
test -z "$(sudo -n nsenter -t "$pid" -n -- ip route show)"
for i in $(seq 1 30); do if sudo -n nsenter -t "$pid" -n -- curl -fsS --max-time 2 http://127.0.0.1:11434/api/version; then break; fi; sleep 2; done
sudo -n nsenter -t "$pid" -n -- curl -fsS --max-time 3 http://127.0.0.1:11434/api/version
failed=0
for task in mapping time_search; do
  proposal="$RUNNER_TEMP/pilot-proposal-$task.json"
  if ! sudo -n nsenter -t "$pid" -n -- setpriv --reuid "$(id -u)" --regid "$(id -g)" --init-groups -- env -i PATH=/usr/bin:/bin LANG=C.UTF-8 /usr/bin/python3 -m pilot.infer "$proposal" "$task"; then
    docker inspect g-pilot-model --format 'PILOT_MODEL_STATE running={{.State.Running}} oom={{.State.OOMKilled}} exit={{.State.ExitCode}}'
    docker logs --tail 30 g-pilot-model 2>&1 || true
    exit 1
  fi
  if ! python3 -m pilot.run "$proposal" "$task"; then
    echo "PILOT_TASK_FAILED $task"
    failed=1
  fi
done
docker rm -f g-pilot-model
# Both isolated tasks must succeed before composing their actual model outputs.
if [ "$failed" -eq 0 ]; then
  combined="$RUNNER_TEMP/pilot-proposal-combined.json"
  python3 -m pilot.combined_search "$RUNNER_TEMP/pilot-proposal-mapping.json" "$RUNNER_TEMP/pilot-proposal-time_search.json" "$combined"
  python3 -m pilot.run "$combined" combined || failed=1
fi
test -z "$(docker ps -aq --filter name=g-sandbox-)"
exit "$failed"
