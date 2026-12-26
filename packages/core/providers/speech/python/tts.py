"""Qwen3-TTS generation around mlx-audio, loaded by tts_job.py (the current provider `mlx-qwen3-tts`).

tts_job.py runs in the uv environment that pins mlx-audio; this module has no command line of its own. It gives
tts_job.py `gen_one` (one clip through `python -m mlx_audio.tts.generate`, private text sent over stdin and redacted
from the logs), `runtime_source` (a clone voice's files by name) and the language names.

VOICE STORE (persistent, local-only): reusable reference voices live in ~/.local/share/tts/voices/<name>/
(ref.wav + ref.txt). Override with env TTS_VOICE_DIR. A voice is registered by putting those two files there.
ffmpeg is the pinned one the caller passes in FISHCUT_FFMPEG (the pinned build, #1114), never one on PATH. Model weights are prepared explicitly and this runtime reads the local HF cache.
"""
import argparse, importlib.util, json, os, re, subprocess, sys, tempfile
from pathlib import Path

DEFAULT_VOICE_DIR = Path(
    os.environ.get("TTS_VOICE_DIR")
    or "~/.local/share/tts/voices"
).expanduser()
LANG_KEYS = {"ko": "ko", "korean": "ko", "en": "en", "english": "en"}
MLX_LANG_CODES = {"ko": "korean", "en": "english"}

# The pinned ffmpeg/ffprobe the caller passes (the pinned build, #1114); never looked up on PATH.
FFMPEG = os.environ.get("FISHCUT_FFMPEG") or "FISHCUT_FFMPEG is not set"
MLX_GENERATE_MODULE = "mlx_audio.tts.generate"
_MLX_STDIN_WRAPPER = """\
import json, runpy, sys

payload = json.load(sys.stdin)
private_flags = {"--text", "--ref_text", "--instruct"}
secrets = sorted(
    (payload[i + 1] for i, value in enumerate(payload[:-1]) if value in private_flags),
    key=len,
    reverse=True,
)

class RedactingStream:
    def __init__(self, raw):
        self.raw = raw

    def write(self, value):
        for secret in secrets:
            value = value.replace(secret, "<redacted>")
        return self.raw.write(value)

    def flush(self):
        return self.raw.flush()

    def __getattr__(self, name):
        return getattr(self.raw, name)

sys.stdout = RedactingStream(sys.stdout)
sys.stderr = RedactingStream(sys.stderr)
sys.argv = ["mlx_audio.tts.generate", *payload]
runpy.run_module("mlx_audio.tts.generate", run_name="__main__")
"""


def run(cmd, *, display=None, **kw):
    shown = display or cmd
    print("  $", " ".join(str(c) for c in shown), file=sys.stderr)
    try:
        return subprocess.run(cmd, check=True, **kw)
    except FileNotFoundError:
        sys.exit(f"[tts] required tool not found: {cmd[0]} — install it or add it to PATH")
    except subprocess.CalledProcessError as exc:
        sys.exit(f"[tts] command failed with exit code {exc.returncode}: {shown[0]}")


def _mlx_python():
    """Python that runs mlx_audio.tts.generate: this script's own (uv) environment."""
    if importlib.util.find_spec("mlx_audio") is None:
        sys.exit(
            "[tts] mlx-audio is not installed for this Python; run "
            "`uv run packages/core/providers/speech/python/tts_job.py ...` to use the pinned environment"
        )
    return sys.executable


def _private_dir(path):
    path = Path(path)
    path.mkdir(parents=True, exist_ok=True, mode=0o700)
    try:
        path.chmod(0o700)
    except OSError as exc:
        sys.exit(f"[tts] cannot secure private directory '{path}': {exc}")
    return path


def _private_file(path):
    path = Path(path)
    try:
        path.chmod(0o600)
    except OSError as exc:
        sys.exit(f"[tts] cannot secure private file '{path}': {exc}")
    return path


def voice_store(args):
    d = (getattr(args, "voice_dir", None) or os.environ.get("TTS_VOICE_DIR")
         or str(DEFAULT_VOICE_DIR))
    return Path(d).expanduser()


def voice_path(args):
    name = str(args.voice)
    if not re.fullmatch(r"[\w][\w.-]*", name):
        sys.exit(f"[tts] invalid voice name '{name}'; use letters, numbers, '.', '_' or '-'")
    return voice_store(args) / name


def _validate_voice_paths(store, *paths):
    store = Path(store)
    if store.is_symlink():
        sys.exit(f"[tts] unsafe voice store symlink: {store}")
    root = store.resolve()
    for path in map(Path, paths):
        if path.is_symlink():
            sys.exit(f"[tts] unsafe voice symlink: {path}")
        try:
            path.resolve().relative_to(root)
        except ValueError:
            sys.exit(f"[tts] voice path escapes store '{store}': {path}")


def load_voice(args):
    store = voice_store(args)
    dest = voice_path(args)
    ref, txt = dest / "ref.wav", dest / "ref.txt"
    _validate_voice_paths(store, dest, ref, txt)
    if not ref.exists() or not txt.exists():
        sys.exit(f"[tts] voice '{args.voice}' not found in {store} "
                 f"— put ref.wav and ref.txt in {store / args.voice}")
    _private_dir(store)
    _private_dir(dest)
    _private_file(ref)
    _private_file(txt)
    return ref, _read_optional_text_file(txt, "reference text")


def _read_optional_text_file(path, label):
    try:
        return " ".join(Path(path).expanduser().read_text(encoding="utf-8").split())
    except OSError as exc:
        sys.exit(f"[tts] cannot read {label} '{path}': {exc}")


def runtime_source(args, source):
    """Find a clone voice's reference files in the voice store by name, for generation only."""
    if source.get("mode") != "clone" or not source.get("voice"):
        return source  # preset/design
    voice_args = argparse.Namespace(
        voice=source["voice"], voice_dir=getattr(args, "voice_dir", None))
    ref, _ = load_voice(voice_args)
    return {
        **source,
        "ref_audio": str(ref.resolve()),
        "ref_text_file": str((ref.parent / "ref.txt").resolve()),
    }


def source_cli_args(source):
    mode = source.get("mode")
    if mode == "clone":
        ref_audio = Path(source.get("ref_audio", "")).expanduser()
        if not ref_audio.is_file():
            sys.exit(f"[tts] reference audio not found: {ref_audio}")
        if source.get("ref_text_file"):
            ref_text = _read_optional_text_file(source["ref_text_file"], "reference text")
        else:
            ref_text = " ".join(str(source.get("ref_text", "")).split())
        if not ref_text:
            sys.exit("[tts] reference text is empty")
        return ["--ref_audio", str(ref_audio), "--ref_text", ref_text]
    if mode == "preset":
        if not source.get("preset_voice"):
            sys.exit("[tts] preset generation source has no preset_voice")
        args = ["--voice", str(source["preset_voice"])]
        if source.get("instruct"):
            args += ["--instruct", str(source["instruct"])]
        return args
    if mode == "design":
        if not source.get("instruct"):
            sys.exit("[tts] design generation source has no instruction")
        return ["--instruct", str(source["instruct"])]
    sys.exit(f"[tts] unsupported generation source mode: {mode!r}")


# mlx-audio 0.4.8's Qwen3-TTS accepts these but never reads them (#1075): its generate() documents
# `speed` as "not directly supported yet", and only other models (DramaBox, diffusion) use the rest.
# A take keeps its natural pace; voice.rate and the pipeline's tempo fit set the reading speed instead.
QWEN3_IGNORED_FLAGS = {"--speed": "--speed", "--duration_multiplier": "--duration-multiplier",
                       "--ddpm_steps": "--ddpm-steps"}
_warned_ignored = set()


def ignored_generation_flags(model, extra):
    """CLI names of tuning flags the model will not read, so the caller can say so."""
    if "qwen3-tts" not in str(model).lower():
        return []
    return [cli for flag, cli in QWEN3_IGNORED_FLAGS.items() if flag in (extra or [])]


def gen_one(model, source, text, out_dir, prefix, extra=None):
    if not text.strip():
        sys.exit("[tts] generation text is empty")
    out_dir = Path(out_dir)
    ignored = [flag for flag in ignored_generation_flags(model, extra) if flag not in _warned_ignored]
    if ignored:
        _warned_ignored.update(ignored)
        print(f"[tts] warning: Qwen3-TTS ignores {', '.join(ignored)} (mlx-audio 0.4.8); takes keep "
              "their natural pace. Set the reading speed with voice.rate.", file=sys.stderr)
    with tempfile.TemporaryDirectory(prefix=".tts-generate-", dir=out_dir) as tmp:
        tmp = Path(tmp)
        payload = ["--model", model, *source_cli_args(source),
                   "--text", text, "--output_path", str(tmp), "--file_prefix", prefix]
        if extra:
            payload += extra
        # same as `python -m mlx_audio.tts.generate`, with private args sent over stdin
        run(
            [_mlx_python(), "-c", _MLX_STDIN_WRAPPER],
            input=json.dumps(payload), text=True,
            display=[sys.executable, "-m", MLX_GENERATE_MODULE, "--model", model,
                     "<private input via stdin>"],
        )
        hits = sorted(tmp.glob(f"{prefix}*.wav"))
        if not hits:
            sys.exit(f"[tts] generation produced no wav for prefix {prefix}")
        result = out_dir / f"{prefix}_000.wav"
        if len(hits) == 1:
            os.replace(hits[0], result)
        else:
            _concat(hits, result)
        return _private_file(result)


def lang_key(value):
    """Normalize --lang (ko, en, korean, english; any case) to ko or en."""
    key = LANG_KEYS.get(str(value).strip().lower())
    if key is None:
        raise argparse.ArgumentTypeError(
            f"unsupported language '{value}'; use ko, en, korean or english")
    return key


def _concat(wavs, out):
    out = Path(out)
    listf = out.with_suffix(".concat.txt")
    listf.write_text("\n".join(f"file '{Path(w).resolve()}'" for w in wavs) + "\n",
                     encoding="utf-8")
    run([FFMPEG, "-y", "-f", "concat", "-safe", "0", "-i", str(listf),
         "-ar", "24000", "-ac", "1", "-c:a", "pcm_s16le", str(out)],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    listf.unlink(missing_ok=True)
    _private_file(out)


