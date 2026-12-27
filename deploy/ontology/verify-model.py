import hashlib
import os
import sys

for name, digest in {
    "model.onnx": "69b353bb2aa2d09ab606ddbbc35437b03c843615a6bff28216a37fee7309c2aa",
    "model.onnx_data": "e72da961b03613124aa11317470c995ca197651a9d7f6be2b0e90aad92f71df0",
    "tokenizer.json": "3d09c84ebd10306706a79a8276b3ab736a40d8ec03251c7639f4e52c3a1a4f8e",
}.items():
    with open("/model/" + name, "rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != digest:
            raise SystemExit("Local embedding model digest mismatch")
os.execv(sys.executable, [sys.executable, "/shim.py"])
