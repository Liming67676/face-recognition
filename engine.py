# -*- coding: utf-8 -*-
"""
人脸识别引擎（本地）：YuNet 检测 + SFace 特征 + 底库管理。

被 Flask 后端 app.py 调用；也可单独 import 使用。
所有数据都放在本目录内：
    face_recognition_app/
      models/      模型与封装类
      faces_db/    底库（gallery.json + faces/ 缩略图）
      result/      每次识别的归档 resN/
"""
import json
import shutil
import sys
import time
from datetime import datetime
from pathlib import Path

import cv2 as cv
import numpy as np

APP_DIR = Path(__file__).resolve().parent
MODEL_DIR = APP_DIR / "models"
FACE_DB = APP_DIR / "faces_db"
FACE_IMG_DIR = FACE_DB / "faces"
GALLERY_FILE = FACE_DB / "gallery.json"
RESULT_DIR = APP_DIR / "result"

sys.path.insert(0, str(MODEL_DIR))
from yunet import YuNet      # noqa: E402
from sface import SFace      # noqa: E402

YUNET_MODEL = MODEL_DIR / "face_detection_yunet_2026may.onnx"
SFACE_MODEL = MODEL_DIR / "face_recognition_sface_2021dec.onnx"

LANDMARK_COLORS = [(255, 0, 0), (0, 0, 255), (0, 255, 0), (255, 0, 255), (0, 255, 255)]


# ---------------------------------------------------------------------------
def _ensure_dirs():
    FACE_IMG_DIR.mkdir(parents=True, exist_ok=True)
    RESULT_DIR.mkdir(parents=True, exist_ok=True)


def _safe(name):
    s = "".join(c for c in name if c not in r'\/:*?"<>|').strip()
    return s or "person"


def cosine_sim(a, b):
    a = np.asarray(a, dtype=np.float32).ravel()
    b = np.asarray(b, dtype=np.float32).ravel()
    return float(np.dot(a, b) / (np.linalg.norm(a) * np.linalg.norm(b) + 1e-12))


class FaceEngine:
    _instance = None

    def __new__(cls, *a, **k):
        if cls._instance is None:
            cls._instance = super().__new__(cls)
            cls._instance._init()
        return cls._instance

    def _init(self):
        self.detector = YuNet(modelPath=str(YUNET_MODEL), inputSize=[320, 320],
                              confThreshold=0.9, nmsThreshold=0.3)
        self.recognizer = SFace(modelPath=str(SFACE_MODEL))

    def detect(self, image, conf=0.9):
        h, w = image.shape[:2]
        self.detector.setInputSize([w, h])
        return self.detector.infer(image)

    def embed(self, image, det):
        return self.recognizer.infer(image, det[:-1]).ravel()


# ---------------------------------------------------------------------------
def load_gallery():
    if GALLERY_FILE.exists():
        try:
            return json.loads(GALLERY_FILE.read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001
            pass
    return {"version": 1, "people": {}}


def save_gallery(g):
    _ensure_dirs()
    GALLERY_FILE.write_text(json.dumps(g, ensure_ascii=False, indent=2), encoding="utf-8")


def list_people():
    g = load_gallery()
    out = []
    for name, info in g.get("people", {}).items():
        samples = info.get("samples", [])
        thumb = samples[-1]["file"] if samples else None
        out.append({"name": name, "samples": len(samples), "thumb": thumb})
    return out


def _remove_thumb(filename):
    if not filename:
        return
    f = FACE_IMG_DIR / filename
    if f.exists():
        try:
            f.unlink()
        except OSError:
            pass


def enroll(name, image_bgr, face_index=-1, conf=0.9):
    """录入一张人脸（同名覆盖旧样本）。返回信息 dict。失败抛 ValueError。"""
    engine = FaceEngine()
    faces = engine.detect(image_bgr, conf=conf)
    if faces.shape[0] == 0:
        raise ValueError("图片中没有检测到人脸，请换一张清晰、正面的照片。")

    if face_index is None or face_index < 0:
        areas = [d[2] * d[3] for d in faces]
        face_index = int(np.argmax(areas))
    if face_index >= faces.shape[0]:
        raise ValueError(f"指定第 {face_index} 张脸，但只检出 {faces.shape[0]} 张。")

    det = faces[face_index]
    emb = engine.embed(image_bgr, det)

    _ensure_dirs()
    g = load_gallery()
    # 同名覆盖：先删除旧样本缩略图
    old = g["people"].get(name)
    if old:
        for s in old.get("samples", []):
            _remove_thumb(s.get("file"))

    x, y, w, h = det[0:4].astype(int)
    x0, y0 = max(0, x), max(0, y)
    crop = image_bgr[y0:y0 + h, x0:x0 + w]
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S_%f")
    thumb_name = f"{_safe(name)}_{stamp}.jpg"
    if crop.size:
        ok, buf = cv.imencode(".jpg", crop)
        if ok:
            buf.tofile(str(FACE_IMG_DIR / thumb_name))

    g["people"][name] = {"samples": [{
        "file": thumb_name,
        "emb": [float(v) for v in emb],
        "added": datetime.now().isoformat(timespec="seconds"),
        "conf": float(det[-1]),
    }]}
    save_gallery(g)
    return {
        "name": name,
        "samples": 1,
        "thumb": thumb_name,
        "num_faces": int(faces.shape[0]),
        "used_index": int(face_index),
        "conf": float(det[-1]),
        "overwritten": bool(old),
    }


def remove_person(name):
    g = load_gallery()
    if name not in g.get("people", {}):
        return False
    for s in g["people"][name].get("samples", []):
        _remove_thumb(s.get("file"))
    del g["people"][name]
    save_gallery(g)
    return True


# ---------------------------------------------------------------------------
def _match_all(engine, people, image, threshold):
    """对图中每张脸做比对，返回 [(det, label, score, matched), ...]。"""
    faces = engine.detect(image)
    out = []
    for det in faces:
        emb = engine.embed(image, det)
        best_name, best_score = None, -1.0
        for name, info in people.items():
            for s in info.get("samples", []):
                sc = cosine_sim(emb, s["emb"])
                if sc > best_score:
                    best_score, best_name = sc, name
        matched = best_score >= threshold and best_name is not None
        label = best_name if matched else "Unknown"
        out.append((det, label, round(float(max(best_score, 0.0)), 4), bool(matched)))
    return out


def _draw(image, det, label, score, matched):
    x, y, w, h = det[0:4].astype(np.int32)
    color = (34, 160, 60) if matched else (34, 34, 220)   # BGR 绿/红
    cv.rectangle(image, (x - 2, y - 2), (x + w + 2, y + h + 2), color, 2)
    text = f"{label} {score:.2f}" if matched else "Unknown"
    (tw, th), base = cv.getTextSize(text, cv.FONT_HERSHEY_SIMPLEX, 0.7, 2)
    ty = max(y - 6, th + 8)
    cv.rectangle(image, (x - 2, ty - th - 6), (x - 2 + tw + 10, ty + base - 2), color, -1)
    cv.putText(image, text, (x + 3, ty - 2), cv.FONT_HERSHEY_SIMPLEX, 0.7,
               (255, 255, 255), 2, cv.LINE_AA)
    lm = det[4:14].astype(np.int32).reshape((5, 2))
    for i, pt in enumerate(lm):
        cv.circle(image, tuple(pt), 2, LANDMARK_COLORS[i], -1)


def _new_run_dir():
    _ensure_dirs()
    n = 1
    while (RESULT_DIR / f"res{n}").exists():
        n += 1
    d = RESULT_DIR / f"res{n}"
    d.mkdir(parents=True)
    return d


def _results_json(matched_list):
    return [{"label": lab, "score": sc, "matched": mt,
             "box": [int(v) for v in det[0:4]]}
            for det, lab, sc, mt in matched_list]


def recognize_frame(image_bgr, threshold=0.363):
    """仅识别、不落盘（供摄像头实时识别调用）。"""
    engine = FaceEngine()
    people = load_gallery().get("people", {})
    matched = _match_all(engine, people, image_bgr, threshold)
    return _results_json(matched)


def recognize(image_bgr, threshold=0.363):
    """识别图片并归档，返回 (results, annotated, run_dir, elapsed_ms)。"""
    engine = FaceEngine()
    people = load_gallery().get("people", {})
    t0 = time.perf_counter()
    matched = _match_all(engine, people, image_bgr, threshold)
    elapsed = (time.perf_counter() - t0) * 1000

    annotated = image_bgr.copy()
    for det, lab, sc, mt in matched:
        _draw(annotated, det, lab, sc, mt)
    results = _results_json(matched)

    run_dir = _new_run_dir()
    ok, buf = cv.imencode(".jpg", annotated)
    if ok:
        buf.tofile(str(run_dir / "output.jpg"))
    _write_image_log(run_dir, results, elapsed, threshold, "Web UI 图片识别")
    return results, annotated, run_dir, elapsed


def recognize_video(input_path, suffix, threshold=0.363):
    """识别视频并归档，返回汇总 dict。input_path 为已上传的临时文件。"""
    engine = FaceEngine()
    people = load_gallery().get("people", {})
    cap = cv.VideoCapture(str(input_path))
    if not cap.isOpened():
        raise ValueError("无法打开该视频文件。")
    w = int(cap.get(cv.CAP_PROP_FRAME_WIDTH)) or 1280
    h = int(cap.get(cv.CAP_PROP_FRAME_HEIGHT)) or 720
    fps = cap.get(cv.CAP_PROP_FPS)
    if not fps or fps <= 1 or fps > 240:
        fps = 25.0

    run_dir = _new_run_dir()
    suffix = suffix or ".mp4"
    shutil.copy2(str(input_path), str(run_dir / ("input" + suffix)))
    out_path = run_dir / "output.mp4"
    writer = cv.VideoWriter(str(out_path), cv.VideoWriter_fourcc(*"mp4v"), fps, (w, h))

    frames = 0
    total_known = 0
    name_hits = {}
    # 检测在缩略尺寸上跑（更快），框再按比例映射回原图
    max_det_side = 720
    det_scale = min(1.0, float(max_det_side) / max(w, h))
    det_w, det_h = max(1, int(w * det_scale)), max(1, int(h * det_scale))
    inv = 1.0 / det_scale
    t0 = time.perf_counter()
    while True:
        ok, frame = cap.read()
        if not ok:
            break
        if frame.shape[1] != w or frame.shape[0] != h:
            frame = cv.resize(frame, (w, h))
        small = cv.resize(frame, (det_w, det_h)) if det_scale < 0.999 else frame
        matched = _match_all(engine, people, small, threshold)
        for det, lab, sc, mt in matched:
            if mt:
                total_known += 1
                name_hits[lab] = name_hits.get(lab, 0) + 1
        for det, lab, sc, mt in matched:
            d2 = det.copy()
            d2[0:4] *= inv
            d2[4:14] *= inv
            _draw(frame, d2, lab, sc, mt)
        writer.write(frame)
        frames += 1
    dt = time.perf_counter() - t0
    cap.release()
    writer.release()

    lines = [
        f"时间: {datetime.now():%Y-%m-%d %H:%M:%S}",
        "来源: Web UI 视频识别",
        f"阈值: {threshold}",
        f"分辨率: {w}x{h} @ {fps:.1f} fps",
        f"处理帧数: {frames}",
        f"累计识别命中: {total_known}",
        f"各人命中: {name_hits}",
        f"总耗时: {dt:.2f} s",
        f"输出视频: {out_path.name}",
    ]
    (run_dir / "log.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
    (run_dir / "meta.json").write_text(json.dumps({
        "time": datetime.now().isoformat(timespec="seconds"), "mode": "video",
        "threshold": threshold, "frames": frames, "known_hits": total_known,
        "name_hits": name_hits, "elapsed_s": round(dt, 3), "output": out_path.name,
    }, ensure_ascii=False, indent=2), encoding="utf-8")

    return {
        "run": run_dir.name, "output": out_path.name, "frames": frames,
        "known_hits": total_known, "name_hits": name_hits,
        "elapsed_ms": round(dt * 1000, 1),
    }


def _write_image_log(run_dir, results, elapsed, threshold, source):
    known = sum(1 for r in results if r["matched"])
    lines = [
        f"时间: {datetime.now():%Y-%m-%d %H:%M:%S}",
        f"来源: {source}",
        f"阈值: {threshold}",
        f"检出人脸: {len(results)}，已识别: {known}",
        f"耗时: {elapsed:.1f} ms",
    ]
    for i, r in enumerate(results):
        lines.append(f"  #{i}: {r['label']} 相似度={r['score']:.4f} 框={tuple(r['box'])}")
    (run_dir / "log.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
    (run_dir / "meta.json").write_text(json.dumps({
        "time": datetime.now().isoformat(timespec="seconds"),
        "threshold": threshold, "faces": len(results), "known": known,
        "elapsed_ms": round(elapsed, 2), "results": results,
    }, ensure_ascii=False, indent=2), encoding="utf-8")
