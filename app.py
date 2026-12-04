# -*- coding: utf-8 -*-
"""人脸识别 Web 应用后端（Flask）。

启动：python app.py   然后浏览器打开 http://127.0.0.1:5000
"""
import os
import tempfile
from pathlib import Path

import cv2 as cv
import numpy as np
from flask import Flask, jsonify, render_template, request, send_from_directory

import engine

APP_DIR = Path(__file__).resolve().parent
IMAGES_DIR = APP_DIR / "images"
VIDEO_EXTS = {".mp4", ".avi", ".mov", ".mkv", ".flv", ".wmv", ".m4v", ".webm"}
IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".bmp", ".webp", ".tif", ".tiff"}

app = Flask(__name__, template_folder="templates", static_folder="static")
app.config["MAX_CONTENT_LENGTH"] = 1024 * 1024 * 1024  # 1GB，支持较长视频


@app.errorhandler(413)
def _too_large(e):
    if request.path.startswith("/api/"):
        return jsonify({"ok": False, "error": "文件太大，请压缩或剪短视频后再试（上限 1GB）。"}), 413
    return "文件太大", 413


@app.errorhandler(500)
def _server_error(e):
    if request.path.startswith("/api/"):
        return jsonify({"ok": False, "error": "服务器处理出错，请重试，或换更短/更小的视频。"}), 500
    return "服务器出错", 500


def _read_image(file_storage):
    if file_storage is None:
        return None
    data = file_storage.read()
    if not data:
        return None
    arr = np.frombuffer(data, dtype=np.uint8)
    return cv.imdecode(arr, cv.IMREAD_COLOR)


@app.route("/")
def index():
    return render_template("index.html")


@app.route("/api/gallery")
def api_gallery():
    people = engine.list_people()
    for p in people:
        p["thumb_url"] = f"/media/faces/{p['thumb']}" if p.get("thumb") else None
    return jsonify({"ok": True, "count": len(people), "people": people})


@app.route("/api/enroll", methods=["POST"])
def api_enroll():
    name = (request.form.get("name") or "").strip()
    if not name:
        return jsonify({"ok": False, "error": "请填写姓名。"}), 400
    img = _read_image(request.files.get("image"))
    if img is None:
        return jsonify({"ok": False, "error": "请上传或拍摄一张照片。"}), 400
    try:
        fi = int(request.form.get("face_index", -1))
    except ValueError:
        fi = -1
    try:
        info = engine.enroll(name, img, face_index=fi)
    except ValueError as e:
        return jsonify({"ok": False, "error": str(e)}), 400
    except Exception as e:  # noqa: BLE001
        return jsonify({"ok": False, "error": f"录入失败：{e}"}), 500
    info["thumb_url"] = f"/media/faces/{info['thumb']}"
    return jsonify({"ok": True, **info})


@app.route("/api/person/<path:name>", methods=["DELETE"])
def api_remove(name):
    ok = engine.remove_person(name)
    if not ok:
        return jsonify({"ok": False, "error": "底库中没有这个人。"}), 404
    return jsonify({"ok": True})


def _decode_path(p):
    data = np.fromfile(str(p), dtype=np.uint8)
    if data.size == 0:
        return None
    return cv.imdecode(data, cv.IMREAD_COLOR)


@app.route("/api/images")
def api_images():
    """列出服务器 images/ 目录里的图片（供批量导入「载入 images 文件夹」用）。"""
    items = []
    if IMAGES_DIR.exists():
        for p in sorted(IMAGES_DIR.iterdir()):
            if p.is_file() and p.suffix.lower() in IMAGE_EXTS:
                items.append({"file": p.name, "name": p.stem,
                              "url": f"/media/image/{p.name}"})
    return jsonify({"ok": True, "count": len(items), "images": items})


@app.route("/api/enroll_batch", methods=["POST"])
def api_enroll_batch():
    """从服务器 images/ 目录批量录入。payload: {items:[{name, file}]}"""
    payload = request.get_json(silent=True) or {}
    items = payload.get("items", [])
    results = []
    for it in items:
        name = (it.get("name") or "").strip()
        fn = it.get("file") or ""
        if not name or not fn:
            results.append({"name": name, "file": fn, "ok": False, "error": "缺少姓名或文件"})
            continue
        p = IMAGES_DIR / fn
        if not p.exists() or p.suffix.lower() not in IMAGE_EXTS:
            results.append({"name": name, "file": fn, "ok": False, "error": "文件不存在"})
            continue
        img = _decode_path(p)
        if img is None:
            results.append({"name": name, "file": fn, "ok": False, "error": "无法读取图片"})
            continue
        try:
            engine.enroll(name, img)
            results.append({"name": name, "file": fn, "ok": True})
        except ValueError as e:
            results.append({"name": name, "file": fn, "ok": False, "error": str(e)})
        except Exception as e:  # noqa: BLE001
            results.append({"name": name, "file": fn, "ok": False, "error": str(e)})
    success = sum(1 for r in results if r["ok"])
    return jsonify({"ok": True, "total": len(results), "success": success, "results": results})


@app.route("/api/recognize", methods=["POST"])
def api_recognize():
    f = request.files.get("image")
    if f is None:
        return jsonify({"ok": False, "error": "请上传图片或视频。"}), 400
    suffix = Path(f.filename or "").suffix.lower()
    try:
        threshold = float(request.form.get("threshold", 0.363))
    except ValueError:
        threshold = 0.363

    if suffix in VIDEO_EXTS:
        # 视频：流式存到临时文件后逐帧识别（不把整段读进内存）
        tmp = tempfile.NamedTemporaryFile(delete=False, suffix=suffix)
        tmp.close()
        try:
            f.save(tmp.name)
            if os.path.getsize(tmp.name) == 0:
                return jsonify({"ok": False, "error": "上传的视频为空。"}), 400
            info = engine.recognize_video(tmp.name, suffix, threshold=threshold)
        except ValueError as e:
            return jsonify({"ok": False, "error": str(e)}), 400
        except Exception as e:  # noqa: BLE001
            return jsonify({"ok": False, "error": f"视频识别失败：{e}"}), 500
        finally:
            try:
                os.unlink(tmp.name)
            except OSError:
                pass
        return jsonify({
            "ok": True, "kind": "video", "run": info["run"],
            "output_url": f"/media/result/{info['run']}/{info['output']}",
            "frames": info["frames"], "known_hits": info["known_hits"],
            "name_hits": info["name_hits"], "elapsed_ms": info["elapsed_ms"],
        })

    # 图片
    img = _read_image(f)
    if img is None:
        return jsonify({"ok": False, "error": "无法读取该图片。"}), 400
    try:
        results, _, run_dir, elapsed = engine.recognize(img, threshold=threshold)
    except Exception as e:  # noqa: BLE001
        return jsonify({"ok": False, "error": f"识别失败：{e}"}), 500
    return jsonify({
        "ok": True, "kind": "image", "run": run_dir.name, "faces": results,
        "count": len(results), "known": sum(1 for r in results if r["matched"]),
        "elapsed_ms": round(elapsed, 1),
        "output_url": f"/media/result/{run_dir.name}/output.jpg",
    })


@app.route("/api/recognize_frame", methods=["POST"])
def api_recognize_frame():
    img = _read_image(request.files.get("image"))
    if img is None:
        return jsonify({"ok": False, "error": "no image"}), 400
    try:
        threshold = float(request.form.get("threshold", 0.363))
    except ValueError:
        threshold = 0.363
    results = engine.recognize_frame(img, threshold=threshold)
    return jsonify({"ok": True, "faces": results})


@app.route("/media/faces/<path:filename>")
def media_faces(filename):
    return send_from_directory(str(engine.FACE_IMG_DIR), filename)


@app.route("/media/image/<path:filename>")
def media_image(filename):
    return send_from_directory(str(IMAGES_DIR), filename)


@app.route("/media/result/<path:filename>")
def media_result(filename):
    return send_from_directory(str(engine.RESULT_DIR), filename)


if __name__ == "__main__":
    print("人脸识别工作台已启动： http://127.0.0.1:5000")
    app.run(host="127.0.0.1", port=5000, debug=False, threaded=True)
