"""TrOCR-small-handwritten on ONNX Runtime (no PyTorch, no transformers) for the AL-425 spike.

Reads single text-line images. Encoder: ViT/DeiT, 384x384 input. Decoder: greedy search with a
key/value cache (decoder_model for the first step, decoder_with_past_model afterwards), batched.
Confidence = mean of the per-token max softmax probability (0..100), like an engine confidence.
"""
from __future__ import annotations

import json
import os
from pathlib import Path

import numpy as np
from PIL import Image

MODEL_DIR = Path(os.getenv("TROCR_DIR", "/models/trocr-small"))
THREADS = int(os.getenv("SPIKE_THREADS", "4"))
MAX_NEW_TOKENS = int(os.getenv("TROCR_MAX_TOKENS", "64"))
BATCH = int(os.getenv("TROCR_BATCH", "8"))


class TrOCR:
    def __init__(self, model_dir: Path = MODEL_DIR, threads: int = THREADS) -> None:
        import onnxruntime as ort
        from tokenizers import Tokenizer

        opts = ort.SessionOptions()
        opts.intra_op_num_threads = threads
        opts.inter_op_num_threads = 1
        opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        onnx = model_dir / "onnx"
        self.encoder = ort.InferenceSession(str(onnx / "encoder_model_quantized.onnx"), opts, providers=["CPUExecutionProvider"])
        self.decoder = ort.InferenceSession(str(onnx / "decoder_model_quantized.onnx"), opts, providers=["CPUExecutionProvider"])
        self.decoder_past = ort.InferenceSession(str(onnx / "decoder_with_past_model_quantized.onnx"), opts, providers=["CPUExecutionProvider"])
        self.tokenizer = Tokenizer.from_file(str(model_dir / "tokenizer.json"))
        gen = json.loads((model_dir / "generation_config.json").read_text())
        self.start_id = int(gen["decoder_start_token_id"])
        self.eos_id = int(gen["eos_token_id"])
        self.pad_id = int(gen.get("pad_token_id", 1))
        self._dec_inputs = {i.name for i in self.decoder.get_inputs()}
        self._past_inputs = [i.name for i in self.decoder_past.get_inputs()]
        self._dec_outputs = [o.name for o in self.decoder.get_outputs()]
        self._past_outputs = [o.name for o in self.decoder_past.get_outputs()]

    @staticmethod
    def preprocess(img: Image.Image) -> np.ndarray:
        arr = np.asarray(img.convert("RGB").resize((384, 384), Image.BICUBIC), dtype=np.float32) / 255.0
        arr = (arr - 0.5) / 0.5
        return arr.transpose(2, 0, 1)

    def _encode(self, batch: np.ndarray) -> np.ndarray:
        return self.encoder.run(None, {self.encoder.get_inputs()[0].name: batch})[0]

    @staticmethod
    def _softmax_max(logits: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        z = logits - logits.max(axis=-1, keepdims=True)
        p = np.exp(z)
        p /= p.sum(axis=-1, keepdims=True)
        return p.argmax(axis=-1), p.max(axis=-1)

    def _decode(self, enc: np.ndarray) -> list[tuple[str, float]]:
        n = enc.shape[0]
        ids = np.full((n, 1), self.start_id, dtype=np.int64)
        feed = {"input_ids": ids, "encoder_hidden_states": enc}
        feed = {k: v for k, v in feed.items() if k in self._dec_inputs}
        outs = dict(zip(self._dec_outputs, self.decoder.run(None, feed)))
        tokens: list[list[int]] = [[] for _ in range(n)]
        probs: list[list[float]] = [[] for _ in range(n)]
        done = np.zeros(n, dtype=bool)
        past = {k.replace("present", "past_key_values"): v for k, v in outs.items() if k.startswith("present")}
        logits = outs["logits"][:, -1, :]
        for _ in range(MAX_NEW_TOKENS):
            nxt, conf = self._softmax_max(logits)
            for i in range(n):
                if done[i]:
                    continue
                if nxt[i] == self.eos_id:
                    done[i] = True
                else:
                    tokens[i].append(int(nxt[i]))
                    probs[i].append(float(conf[i]))
            if done.all():
                break
            step = np.where(done, self.pad_id, nxt).astype(np.int64).reshape(n, 1)
            feed = {"input_ids": step, "encoder_hidden_states": enc}
            for name in self._past_inputs:
                if name.startswith("past_key_values"):
                    feed[name] = past[name]
            feed = {k: v for k, v in feed.items() if k in self._past_inputs}
            outs = dict(zip(self._past_outputs, self.decoder_past.run(None, feed)))
            # with-past decoders return only the self-attention (decoder.*) cache; cross-attention stays
            past.update({k.replace("present", "past_key_values"): v for k, v in outs.items() if k.startswith("present")})
            logits = outs["logits"][:, -1, :]
        results = []
        for t, p in zip(tokens, probs):
            text = self.tokenizer.decode(t, skip_special_tokens=True).strip()
            results.append((text, 100.0 * (sum(p) / len(p)) if p else 0.0))
        return results

    def read_lines(self, images: list[Image.Image]) -> list[tuple[str, float]]:
        out: list[tuple[str, float]] = []
        for start in range(0, len(images), BATCH):
            chunk = images[start:start + BATCH]
            batch = np.stack([self.preprocess(im) for im in chunk]).astype(np.float32)
            out.extend(self._decode(self._encode(batch)))
        return out
