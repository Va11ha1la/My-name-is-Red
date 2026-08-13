#!/usr/bin/env python3
"""Small localhost bridge for NVIDIA's MotionBricks/GEAR-SONIC ONNX planner."""

from __future__ import annotations

import argparse
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import numpy as np
import onnxruntime as ort
from huggingface_hub import hf_hub_download


MODEL_REPO = "nvidia/GEAR-SONIC"
MODEL_FILE = "planner_sonic.onnx"
DEFAULT_HEIGHT = 0.788740
MAX_BODY_BYTES = 2 * 1024 * 1024


def initial_context() -> np.ndarray:
    context = np.zeros((1, 4, 36), dtype=np.float32)
    context[:, :, 2] = DEFAULT_HEIGHT
    context[:, :, 3] = 1.0  # MuJoCo quaternion order: w, x, y, z
    return context


def vector(payload: dict[str, Any], key: str, default: list[float]) -> np.ndarray:
    value = np.asarray(payload.get(key, default), dtype=np.float32).reshape(1, 3)
    if not np.isfinite(value).all():
        raise ValueError(f"{key} contains non-finite values")
    norm = float(np.linalg.norm(value))
    if norm > 1e-5:
        value /= norm
    return value


class Planner:
    def __init__(self, model_path: str | None, provider: str) -> None:
        if model_path:
            resolved = Path(model_path).expanduser().resolve()
            if not resolved.is_file():
                raise FileNotFoundError(resolved)
            self.model_path = str(resolved)
        else:
            self.model_path = hf_hub_download(MODEL_REPO, MODEL_FILE)

        available = ort.get_available_providers()
        if provider == "auto":
            selected = "CUDAExecutionProvider" if "CUDAExecutionProvider" in available else "CPUExecutionProvider"
        else:
            selected = provider
            if selected not in available:
                raise RuntimeError(f"provider {selected!r} is unavailable; installed: {available}")

        started = time.perf_counter()
        self.session = ort.InferenceSession(self.model_path, providers=[selected])
        self.load_ms = (time.perf_counter() - started) * 1000
        self.provider = self.session.get_providers()[0]
        self.lock = threading.Lock()

        # The deployment stack initializes from the robot's current standing
        # state, then runs IDLE once before accepting locomotion commands. A
        # zero-joint context is only a transport-shaped placeholder: feeding it
        # directly to the web retargeter makes the first prediction spend two
        # seconds folding the G1 into its real resting pose. Settle that context
        # here and expose the resulting neutral qpos as the retarget reference.
        warm_started = time.perf_counter()
        context = initial_context()
        settled = None
        for step in range(2):
            settled = self._infer(
                context=context,
                mode=0,
                target_vel=-1.0,
                movement_direction=np.asarray([[1, 0, 0]], dtype=np.float32),
                facing_direction=np.asarray([[1, 0, 0]], dtype=np.float32),
                random_seed=9000 + step,
                height=-1.0,
            )[0]
            context = settled[-4:].reshape(1, 4, 36)
        self.default_context = context.copy()
        self.neutral_qpos = settled[-1].copy()
        self.warmup_ms = (time.perf_counter() - warm_started) * 1000

    def _infer(
        self,
        *,
        context: np.ndarray,
        mode: int,
        target_vel: float,
        movement_direction: np.ndarray,
        facing_direction: np.ndarray,
        random_seed: int,
        height: float,
    ) -> tuple[np.ndarray, int]:
        inputs = {
            "context_mujoco_qpos": context,
            "target_vel": np.asarray([target_vel], dtype=np.float32),
            "mode": np.asarray([mode], dtype=np.int64),
            "movement_direction": movement_direction,
            "facing_direction": facing_direction,
            "random_seed": np.asarray([random_seed], dtype=np.int64),
            "has_specific_target": np.zeros((1, 1), dtype=np.int64),
            "specific_target_positions": np.zeros((1, 4, 3), dtype=np.float32),
            "specific_target_headings": np.zeros((1, 4), dtype=np.float32),
            "allowed_pred_num_tokens": np.ones((1, 11), dtype=np.int64),
            "height": np.asarray([height], dtype=np.float32),
        }
        with self.lock:
            qpos, num_frames = self.session.run(None, inputs)
        count = int(np.clip(int(num_frames[0]), 4, qpos.shape[1]))
        frames = qpos[0, :count]
        if not np.isfinite(frames).all():
            raise RuntimeError("planner produced non-finite frames")
        return frames, count

    def generate(self, payload: dict[str, Any]) -> dict[str, Any]:
        mode = int(np.clip(int(payload.get("mode", 0)), 0, 26))
        target_vel = float(payload.get("targetVel", -1.0))
        random_seed = int(payload.get("randomSeed", 1234))
        height = float(payload.get("height", -1.0))

        raw_context = payload.get("context")
        context = self.default_context.copy() if raw_context is None else np.asarray(raw_context, dtype=np.float32).reshape(1, 4, 36)
        if not np.isfinite(context).all():
            raise ValueError("context contains non-finite values")
        root_norms = np.linalg.norm(context[:, :, 3:7], axis=-1, keepdims=True)
        context[:, :, 3:7] /= np.maximum(root_norms, 1e-6)

        started = time.perf_counter()
        frames, count = self._infer(
            context=context,
            mode=mode,
            target_vel=target_vel,
            movement_direction=vector(payload, "movementDirection", [1, 0, 0]),
            facing_direction=vector(payload, "facingDirection", [1, 0, 0]),
            random_seed=random_seed,
            height=height,
        )
        infer_ms = (time.perf_counter() - started) * 1000

        return {
            "frames": frames.tolist(),
            "neutralQpos": self.neutral_qpos.tolist(),
            "fps": 30,
            "mode": mode,
            "inferMs": round(infer_ms, 3),
            "provider": self.provider,
        }


class Handler(BaseHTTPRequestHandler):
    planner: Planner

    def log_message(self, fmt: str, *args: Any) -> None:
        print(f"[motionbricks] {self.address_string()} {fmt % args}")

    def send_json_headers(self, status: int = 200) -> None:
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()

    def write_json(self, value: dict[str, Any], status: int = 200) -> None:
        self.send_json_headers(status)
        self.wfile.write(json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))

    def do_OPTIONS(self) -> None:  # noqa: N802
        self.send_json_headers(204)

    def do_GET(self) -> None:  # noqa: N802
        if self.path != "/health":
            self.write_json({"error": "not found"}, 404)
            return
        self.write_json(
            {
                "ok": True,
                "provider": self.planner.provider,
                "model": MODEL_FILE,
                "loadMs": round(self.planner.load_ms, 3),
                "warmupMs": round(self.planner.warmup_ms, 3),
            }
        )

    def do_POST(self) -> None:  # noqa: N802
        if self.path != "/motion":
            self.write_json({"error": "not found"}, 404)
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length <= 0 or length > MAX_BODY_BYTES:
                raise ValueError("invalid request size")
            payload = json.loads(self.rfile.read(length))
            if not isinstance(payload, dict):
                raise ValueError("JSON body must be an object")
            self.write_json(self.planner.generate(payload))
        except (ValueError, TypeError, json.JSONDecodeError) as error:
            self.write_json({"error": str(error)}, 400)
        except Exception as error:  # Keep the local bridge alive while surfacing inference errors.
            self.write_json({"error": str(error)}, 500)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--model", default=None, help="Local planner_sonic.onnx path; defaults to the Hugging Face cache")
    parser.add_argument(
        "--provider",
        default="auto",
        choices=("auto", "CPUExecutionProvider", "CUDAExecutionProvider"),
    )
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    print("[motionbricks] loading planner; first start may download about 774 MB...")
    planner = Planner(args.model, args.provider)
    Handler.planner = planner
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print(
        f"[motionbricks] ready at http://{args.host}:{args.port} "
        f"({planner.provider}, load {planner.load_ms:.0f} ms)"
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
