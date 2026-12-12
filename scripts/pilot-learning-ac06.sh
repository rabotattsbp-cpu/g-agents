#!/usr/bin/env bash
# Called from the pinned supervised-pilot checkout. No external API or new runtime.
set -euo pipefail
test "$(git rev-parse HEAD)" = 86ba43821411c64559030a4be89c103202c4ed00
test "$(git hash-object pilot/run.sh)" = 1cb77f0b42147b7e7e32503a158cb385586cf806
test "$(git -C "$GITHUB_WORKSPACE" rev-parse HEAD)" = "$G_AC06_CANDIDATE_SHA"
export G_AC06_ROOT="$GITHUB_WORKSPACE"
export G_AC06_NODE="$(command -v node)"
export G_AC06_CANDIDATE_SHA="$(git -C "$G_AC06_ROOT" rev-parse HEAD)"
wrapper=$(mktemp "$RUNNER_TEMP/ac06-pilot.XXXXXX")
trap 'rm -f "$wrapper"' EXIT
python3 - "$wrapper" <<'PY'
from pathlib import Path
import sys
source=Path("pilot/run.sh").read_text()
marker='\ndocker rm -f g-pilot-model\n'
assert source.count(marker)==1
hook=r'''
# AC-06: eight bounded, isolated, stateless requests before existing cleanup.
sudo -n nsenter -t "$pid" -n -- setpriv --reuid "$(id -u)" --regid "$(id -g)" --init-groups -- env -i PATH=/usr/bin:/bin LANG=C.UTF-8 G_AC06_CANDIDATE_SHA="$G_AC06_CANDIDATE_SHA" "$G_AC06_NODE" "$G_AC06_ROOT/scripts/pilot-learning-ac06.mjs"
'''
Path(sys.argv[1]).write_text(source.replace(marker,"\n"+hook+marker,1))
PY
bash "$wrapper"
