# /// script
# requires-python = ">=3.12,<3.13"
# dependencies = ["mlx-whisper==0.4.3", "huggingface-hub==0.36.2", "python-multipart==0.0.22"]
# ///
"""Run with uv run scripts/voice-mlx.py on an Apple Silicon Mac with ffmpeg."""
import argparse
import getpass
import hashlib
import hmac
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer

from python_multipart.multipart import FormParser, parse_options_header

HOST, PORT = "127.0.0.1", 8765
MODEL = "whisper-small-mlx"
REVISION = "45f3915923c7a79a5a5b5a7d909d39aeb0e5630e"
FILES = {
    "config.json": "e8f58e638208af66d5d5d67801259dc7a12d199e971967a9f9d33a8e3635668e",
    "weights.npz": "55b6674c9b339702d486e2b1573839a66f8ec8f821ed2886993ef717a86b09f5",
}
MAX_AUDIO = 8 * 1024 * 1024
MAX_BODY = MAX_AUDIO + 16384


def local_model(directory):
    if directory is None:
        from huggingface_hub import hf_hub_download
        # Try each file separately so an interrupted first download can resume.
        for name in FILES:
            options = dict(repo_id="mlx-community/" + MODEL, revision=REVISION, filename=name, token=False)
            try:
                path = hf_hub_download(**options, local_files_only=True)
            except FileNotFoundError:
                path = hf_hub_download(**options)
            directory = Path(path).parent
    # mlx-whisper prefers safetensors over the verified npz file.
    if (directory / "weights.safetensors").exists():
        raise SystemExit("请使用只包含指定版本的模型目录。")
    for name, digest in FILES.items():
        with (directory / name).open("rb") as file:
            if hashlib.file_digest(file, "sha256").hexdigest() != digest:
                raise SystemExit("本机语音模型文件校验失败。")
    return str(directory.resolve())


def parse_request(content_type, body):
    # No upload paths or model locations come from the client.
    mime, params = parse_options_header(content_type)
    boundary = params.get(b"boundary")
    if mime != b"multipart/form-data" or not boundary or len(boundary) > 70:
        raise ValueError
    fields = {}
    audio = None
    complete = False

    def field(part):
        name = part.field_name
        if name not in (b"model", b"language", b"prompt") or name in fields or not part.value or len(part.value) > 1600:
            raise ValueError
        fields[name] = part.value.decode("utf-8")

    def upload(part):
        nonlocal audio
        if part.field_name != b"file" or audio is not None or not 0 < part.size <= MAX_AUDIO:
            raise ValueError
        part.file_object.seek(0)
        audio = part.file_object.read()

    def finish():
        nonlocal complete
        complete = True

    parser = FormParser("multipart/form-data", field, upload, finish, boundary=boundary,
                        config={"MAX_MEMORY_FILE_SIZE": MAX_BODY, "MAX_BODY_SIZE": MAX_BODY})
    parser.write(body)
    parser.finalize()
    if not complete or not audio or fields.get(b"model") != MODEL:
        raise ValueError
    return audio, fields.get(b"language"), fields.get(b"prompt")


def decode(audio):
    # Only accept self-contained media on stdin. Refuse rather than truncate a long turn.
    result = subprocess.run([
        "ffmpeg", "-v", "error", "-nostdin", "-protocol_whitelist", "pipe",
        "-format_whitelist", "wav,ogg,mp3,mov,matroska,webm", "-i", "pipe:0",
        "-t", "60.1", "-map", "0:a:0", "-ac", "1", "-ar", "16000", "-f", "s16le", "pipe:1",
    ], input=audio, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=8)
    if result.returncode or not 0 < len(result.stdout) <= 60 * 16000 * 2:
        raise ValueError
    return result.stdout


def recognizer(model):
    import mlx.core as mx
    import mlx_whisper
    from mlx_whisper.tokenizer import LANGUAGES
    import numpy as np
    if not mx.metal.is_available():
        raise SystemExit("此设备无法使用 Metal。")
    mx.set_default_device(mx.gpu)

    def transcribe(pcm, language, prompt):
        if language and language not in LANGUAGES:
            raise ValueError
        samples = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768
        return mlx_whisper.transcribe(samples, path_or_hf_repo=model, language=language,
                                      initial_prompt=prompt, temperature=0.0, verbose=None)["text"].strip()

    # Keep the model and Metal kernels warm between turns.
    transcribe(bytes(32000), "zh", None)
    return transcribe


class Handler(BaseHTTPRequestHandler):
    timeout = 5

    def log_message(self, *_):
        pass

    def reply(self, status, data):
        body = json.dumps(data, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        if self.path != "/v1/audio/transcriptions":
            return self.reply(404, {})
        if (self.headers.get_all("Host") != [f"{HOST}:{self.server.server_port}"]
                or "Origin" in self.headers or len(self.headers.get_all("Authorization", [])) != 1
                or not hmac.compare_digest(self.headers["Authorization"].encode(), self.server.auth)):
            return self.reply(401, {})
        try:
            if "Transfer-Encoding" in self.headers or len(self.headers.get_all("Content-Length", [])) != 1:
                raise ValueError
            size = int(self.headers["Content-Length"])
            if not 0 < size <= MAX_BODY:
                return self.reply(413, {})
            body = self.rfile.read(size)
            if len(body) != size:
                raise ValueError
            audio, language, prompt = parse_request(self.headers.get("Content-Type", ""), body)
            text = self.server.transcribe(decode(audio), language, prompt)
        except (ValueError, subprocess.TimeoutExpired):
            return self.reply(400, {})
        except Exception:
            return self.reply(500, {})
        self.reply(200, {"text": text})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model-dir", type=Path, help="已下载的固定版本模型目录")
    args = parser.parse_args()
    if platform.system() != "Darwin" or platform.machine() != "arm64" or not shutil.which("ffmpeg"):
        raise SystemExit("需要 Apple 芯片 Mac 和 ffmpeg。")
    if sys.stdin.isatty():
        key = getpass.getpass("请自设本机 API Key 并在 KTeam 中填写同一密钥（16 至 256 位可见 ASCII 字符）\n")
    else:
        key = sys.stdin.readline(258).rstrip("\r\n")
    if not 16 <= len(key) <= 256 or not key.isascii() or not key.isprintable() or " " in key:
        raise SystemExit("本机密钥需为 16 至 256 个不含空格的可见 ASCII 字符。")
    os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
    with HTTPServer((HOST, PORT), Handler) as server:
        server.auth = ("Bearer " + key).encode()
        server.transcribe = recognizer(local_model(args.model_dir))
        print(f"本机语音识别已就绪 http://{HOST}:{PORT}/v1 · {MODEL} · Metal", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
