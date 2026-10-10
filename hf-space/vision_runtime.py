"""Private image attachments and an on-demand local multimodal model.

The image never enters a text prompt, tool log, or browser-readable model output.
Only a bounded visual description is shared with the responding agent.
"""
from __future__ import annotations

import asyncio
import base64
import binascii
import gc
import io
import os
import time
import uuid

from fastapi import HTTPException
from PIL import Image, UnidentifiedImageError

MODEL_REPO = os.getenv("VISION_MODEL_REPO", "HuggingFaceTB/SmolVLM2-500M-Video-Instruct")
MAX_BYTES = 900_000
MAX_PIXELS = 4_000_000


def ensure_schema(conn) -> None:
    conn.execute("""CREATE TABLE IF NOT EXISTS image_attachments (
        id TEXT PRIMARY KEY, job_id TEXT NOT NULL UNIQUE, conversation_id TEXT NOT NULL,
        mime TEXT NOT NULL, image BLOB NOT NULL, created_at REAL NOT NULL
    )""")


def decode_image(payload: str) -> tuple[str, bytes]:
    if not isinstance(payload, str) or len(payload) > MAX_BYTES * 2:
        raise HTTPException(413, "Imagem muito grande. Envie uma imagem de até 900 KB.")
    try:
        raw = base64.b64decode(payload, validate=True)
    except (ValueError, binascii.Error):
        raise HTTPException(422, "Imagem inválida.") from None
    if not raw or len(raw) > MAX_BYTES:
        raise HTTPException(413, "Imagem muito grande. Envie uma imagem de até 900 KB.")
    try:
        with Image.open(io.BytesIO(raw)) as im:
            if im.format not in {"JPEG", "PNG", "WEBP"} or im.width * im.height > MAX_PIXELS:
                raise HTTPException(422, "Use JPG, PNG ou WebP com até 4 megapixels.")
            im.verify()
            mime = {"JPEG": "image/jpeg", "PNG": "image/png", "WEBP": "image/webp"}[im.format]
    except (UnidentifiedImageError, OSError, ValueError):
        raise HTTPException(422, "Não consegui ler esta imagem.") from None
    return mime, raw


def save(conn, job_id: str, conversation_id: str, image: tuple[str, bytes]) -> str:
    ensure_schema(conn)
    attachment_id = str(uuid.uuid4())
    conn.execute(
        "INSERT INTO image_attachments(id,job_id,conversation_id,mime,image,created_at) VALUES(?,?,?,?,?,?)",
        (attachment_id, job_id, conversation_id, image[0], image[1], time.time()),
    )
    return attachment_id


def read(conn, job_id: str) -> bytes | None:
    ensure_schema(conn)
    row = conn.execute("SELECT image FROM image_attachments WHERE job_id=?", (job_id,)).fetchone()
    return bytes(row["image"]) if row else None


def _inspect_sync(raw: bytes, prompt: str) -> str:
    from transformers import AutoModelForImageTextToText, AutoProcessor

    model = processor = None
    try:
        processor = AutoProcessor.from_pretrained(MODEL_REPO)
        model = AutoModelForImageTextToText.from_pretrained(
            MODEL_REPO, torch_dtype="auto", device_map="auto", low_cpu_mem_usage=True,
        )
        model.eval()
        with Image.open(io.BytesIO(raw)) as original:
            visual = original.convert("RGB")
            visual.thumbnail((1280, 1280))
            messages = [{"role": "user", "content": [
                {"type": "image", "image": visual},
                {"type": "text", "text": (
                    "Describe this screenshot accurately. Transcribe visible error messages verbatim, "
                    "identify the affected UI element and its position. Do not guess hidden data. "
                    f"User's request: {prompt[:800]}"
                )},
            ]}]
            inputs = processor.apply_chat_template(
                messages, add_generation_prompt=True, tokenize=True,
                return_dict=True, return_tensors="pt",
            ).to(model.device)
            result = model.generate(**inputs, do_sample=False, max_new_tokens=240)
            answer = processor.decode(result[0][inputs["input_ids"].shape[-1]:], skip_special_tokens=True)
        return answer.strip()[:2500]
    finally:
        del model, processor
        gc.collect()
        try:
            import torch
            if torch.cuda.is_available():
                torch.cuda.empty_cache()
        except Exception:
            pass


async def inspect(pool, raw: bytes, prompt: str) -> str:
    # The regular text-model pool and vision model cannot occupy the small Space at once.
    async with pool._lock:
        await asyncio.to_thread(pool._unload_sync)
        return await asyncio.to_thread(_inspect_sync, raw, prompt)
