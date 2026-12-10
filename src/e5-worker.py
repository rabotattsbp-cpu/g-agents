"""Fixed local E5 CPU inference. No downloading, remote code or model-selected paths."""
import hashlib
import json
import sys
from pathlib import Path
import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

FILES = {
    "model.onnx": "ca456c06b3a9505ddfd9131408916dd79290368331e7d76bb621f1cba6bc8665",
    "tokenizer.json": "0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39",
}
def main():
    if len(sys.argv) != 2:
        raise ValueError("configuration")
    root = Path(sys.argv[1])
    for name, expected in FILES.items():
        path = root / name
        if not path.is_file() or path.is_symlink() or path.stat().st_size > 500_000_000:
            raise ValueError("artifact")
        with path.open("rb") as f:
            if hashlib.file_digest(f, "sha256").hexdigest() != expected:
                raise ValueError("artifact hash")
    data = sys.stdin.buffer.read(20001)
    if len(data) > 20000:
        raise ValueError("input limit")
    texts = json.loads(data)
    if not isinstance(texts, list) or not 1 <= len(texts) <= 16 or any(
        not isinstance(t, str) or not t.startswith(("query: ", "passage: ")) or len(t.encode("utf-8")) > 1024 for t in texts
    ):
        raise ValueError("batch")
    tokenizer = Tokenizer.from_file(str(root / "tokenizer.json"))
    tokenizer.enable_truncation(max_length=256)
    pad = tokenizer.token_to_id("<pad>")
    if pad is None:
        raise ValueError("padding")
    tokenizer.enable_padding(pad_id=pad, pad_token="<pad>")
    enc = tokenizer.encode_batch(texts, add_special_tokens=True)
    mask = np.array([e.attention_mask for e in enc], dtype=np.int64)
    values = {"input_ids": np.array([e.ids for e in enc], dtype=np.int64),
              "attention_mask": mask,
              "token_type_ids": np.array([e.type_ids for e in enc], dtype=np.int64)}
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 2
    opts.inter_op_num_threads = 1
    sess = ort.InferenceSession(str(root / "model.onnx"), sess_options=opts, providers=["CPUExecutionProvider"])
    feeds = {i.name: values[i.name] for i in sess.get_inputs()}
    output = sess.run(["last_hidden_state"], feeds)[0]
    if output.shape != (len(texts), mask.shape[1], 384):
        raise ValueError("output shape")
    mean = (output * mask[:, :, None]).sum(axis=1) / mask.sum(axis=1)[:, None]
    norm = np.linalg.norm(mean, axis=1, keepdims=True)
    if not np.isfinite(mean).all() or not (norm > 0).all():
        raise ValueError("output norm")
    print(json.dumps((mean / norm).tolist(), allow_nan=False, separators=(",", ":")))
if __name__ == "__main__":
    try:
        main()
    except Exception:
        print("G_E5_WORKER_FAILED", file=sys.stderr)
        sys.exit(1)
