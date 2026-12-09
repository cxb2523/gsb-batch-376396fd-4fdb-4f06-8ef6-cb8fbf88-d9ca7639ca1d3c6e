#!/usr/bin/env python3
"""Transcribe a media file with word timestamps. Prints JSON to stdout.

Tries, in order:
  1. a custom engine, if STUDIO_ASR_SCRIPT points at one (see custom_transcribe below)
  2. whisper.cpp (`whisper-cli` + a ggml model at WHISPER_CPP_MODEL), if both exist
  3. mlx-whisper (fastest on Apple Silicon), faster-whisper, openai-whisper - whichever is installed
Usage: transcribe.py <file> [language|auto] [model]
Settings come from the Studio server: WHISPER_CLI, WHISPER_CPP_MODEL, FFMPEG, STUDIO_ASR_SCRIPT.
"""
import json
import sys


import os
import re
import shutil
import subprocess
import tempfile

GGML = os.environ.get("WHISPER_CPP_MODEL", "")
CLI = os.environ.get("WHISPER_CLI", "whisper-cli")
FFMPEG = os.environ.get("FFMPEG", "ffmpeg")
# Optional: your own transcription script. Called as  <python> <script> <media file> <output prefix>  and expected to
# write <prefix>.json ([{s, e, text}]) and <prefix>.words.json ([{s, e, w}]) - e.g. a fine-tuned model for one language.
CUSTOM = os.environ.get("STUDIO_ASR_SCRIPT", "")


def group_words(words, gap=0.6, max_words=12):
    """words [{start,end,word}] -> segments [{start,end,text,words}] split at pauses / punctuation."""
    segs, cur = [], []
    for w in words:
        if cur and (w["start"] - cur[-1]["end"] > gap or len(cur) >= max_words):
            segs.append(cur)
            cur = []
        cur.append(w)
        if w["word"].endswith((".", "?", "!", "।")):
            segs.append(cur)
            cur = []
    if cur:
        segs.append(cur)
    return [{"start": g[0]["start"], "end": g[-1]["end"], "text": " ".join(x["word"] for x in g), "words": g} for g in segs]


def whisper_cpp():
    """(cli path, model path) when whisper.cpp is usable, else None."""
    cli = shutil.which(CLI) or (CLI if os.path.isfile(CLI) else None)
    if cli and GGML and os.path.exists(GGML):
        return cli, GGML
    return None


def detect_language(path, tmp):
    """Language code detected by whisper.cpp from the first 30 s, or None (= let the engine decide)."""
    wc = whisper_cpp()
    if not wc:
        return None
    cli, model = wc
    wav = os.path.join(tmp, "detect.wav")
    subprocess.run([FFMPEG, "-v", "error", "-y", "-ss", "0", "-t", "30", "-i", path, "-vn", "-ac", "1", "-ar", "16000", wav], check=True)
    r = subprocess.run([cli, "-m", model, "-l", "auto", "-dl", "-f", wav], capture_output=True, text=True, encoding="utf-8", errors="replace")
    m = re.search(r"auto-detected language: (\w+) \(p = ([\d.]+)\)", r.stderr + r.stdout)
    if not m:
        return None
    code, prob = m.group(1), float(m.group(2))
    sys.stderr.write(f"detected language {code} p={prob:.2f}\n")
    return code if prob >= 0.5 else None


def custom_transcribe(path, lang, tmp):
    if not (CUSTOM and os.path.exists(CUSTOM)):
        return None
    pre = os.path.join(tmp, "custom")
    r = subprocess.run([sys.executable, CUSTOM, path, pre], capture_output=True, text=True)
    if r.returncode != 0 or not os.path.exists(pre + ".json"):
        sys.stderr.write(f"custom engine failed: {r.stderr[-500:]}\n")
        return None
    chunks = json.load(open(pre + ".json", encoding="utf-8"))
    words = json.load(open(pre + ".words.json", encoding="utf-8")) if os.path.exists(pre + ".words.json") else []
    out = []
    for c in chunks:
        ws = [{"start": w["s"], "end": w["e"], "word": w["w"]} for w in words if c["s"] - 0.01 <= w["s"] < c["e"] + 0.01]
        out += group_words(ws, gap=0.35, max_words=8) if ws else [{"start": c["s"], "end": c["e"], "text": c["text"].strip(), "words": []}]
    return {"engine": f"custom ({os.path.basename(CUSTOM)})", "language": lang, "segments": out}


def local_transcribe(path, lang):
    tmp = tempfile.mkdtemp(prefix="studio-asr-")
    try:
        custom = custom_transcribe(path, lang, tmp)
        if custom is not None:
            return custom
        wc = whisper_cpp()
        if wc:
            cli, model = wc
            if not lang:
                lang = detect_language(path, tmp)
            wav = os.path.join(tmp, "a.wav")
            subprocess.run([FFMPEG, "-v", "error", "-y", "-i", path, "-vn", "-ac", "1", "-ar", "16000", wav], check=True)
            pre = os.path.join(tmp, "w")
            subprocess.run([cli, "-m", model, "-l", lang or "auto", "-ml", "1", "-sow", "-oj", "-np", "-of", pre, "-f", wav],
                           capture_output=True, text=True, encoding="utf-8", errors="replace")
            if os.path.exists(pre + ".json"):
                j = json.loads(open(pre + ".json", encoding="utf-8", errors="replace").read())
                words = [{"start": t["offsets"]["from"] / 1000, "end": t["offsets"]["to"] / 1000, "word": t["text"].strip()}
                         for t in j.get("transcription", []) if t["text"].strip()]
                return {"engine": f"whisper.cpp ({os.path.basename(model)})", "language": lang, "segments": group_words(words)}
    except Exception as e:  # fall back to the Python Whisper engines below
        sys.stderr.write(f"local engine failed: {e}\n")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    return None


def main():
    path = sys.argv[1]
    lang = sys.argv[2] if len(sys.argv) > 2 and sys.argv[2] != "auto" else None
    model = sys.argv[3] if len(sys.argv) > 3 else "large-v3"
    errors = []

    # Local engines first (a custom script, then whisper.cpp): they use models already on disk, so nothing is downloaded.
    local = local_transcribe(path, lang)
    if local is not None:
        print(json.dumps(local, ensure_ascii=False))
        return

    try:
        import mlx_whisper  # type: ignore

        repo = model if "/" in model else f"mlx-community/whisper-{model}-mlx"
        r = mlx_whisper.transcribe(path, path_or_hf_repo=repo, language=lang, word_timestamps=True)
        out = [
            {
                "start": s["start"],
                "end": s["end"],
                "text": s["text"].strip(),
                "words": [{"start": w["start"], "end": w["end"], "word": w["word"].strip()} for w in s.get("words", [])],
            }
            for s in r["segments"]
        ]
        print(json.dumps({"engine": "mlx-whisper", "segments": out}, ensure_ascii=False))
        return
    except ImportError as e:
        errors.append(f"mlx-whisper: {e}")

    try:
        from faster_whisper import WhisperModel  # type: ignore

        m = WhisperModel(model, device="auto", compute_type="auto")
        segs, _info = m.transcribe(path, language=lang, word_timestamps=True, vad_filter=True)
        out = [
            {
                "start": s.start,
                "end": s.end,
                "text": s.text.strip(),
                "words": [{"start": w.start, "end": w.end, "word": w.word.strip()} for w in (s.words or [])],
            }
            for s in segs
        ]
        print(json.dumps({"engine": "faster-whisper", "segments": out}, ensure_ascii=False))
        return
    except ImportError as e:
        errors.append(f"faster-whisper: {e}")

    try:
        import whisper  # type: ignore

        m = whisper.load_model(model)
        r = m.transcribe(path, language=lang, word_timestamps=True)
        out = [
            {
                "start": s["start"],
                "end": s["end"],
                "text": s["text"].strip(),
                "words": [{"start": w["start"], "end": w["end"], "word": w["word"].strip()} for w in s.get("words", [])],
            }
            for s in r["segments"]
        ]
        print(json.dumps({"engine": "openai-whisper", "segments": out}, ensure_ascii=False))
        return
    except ImportError as e:
        errors.append(f"openai-whisper: {e}")

    print(json.dumps({"error": "No Whisper engine is installed, so automatic captions are off. Install one "
                      "(pip install faster-whisper, or mlx-whisper on Apple Silicon) or import an SRT file instead.",
                      "details": errors}))
    sys.exit(2)


if __name__ == "__main__":
    main()
