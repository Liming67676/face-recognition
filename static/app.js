// 人脸识别工作台 —— 前端交互
(function () {
  "use strict";
  const $ = (s) => document.querySelector(s);

  // ---------------- Toast ----------------
  let toastTimer = null;
  function toast(msg, isError) {
    const el = $("#toast");
    el.textContent = msg;
    el.classList.toggle("error", !!isError);
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 2800);
  }

  // ---------------- Tabs ----------------
  async function apiJson(res) {
    const ct = res.headers.get("content-type") || "";
    if (!res.ok || !ct.includes("application/json")) {
      let msg = "请求失败（HTTP " + res.status + "）";
      if (res.status === 413) msg = "文件太大，请压缩或剪短视频后再试。";
      else if (res.status === 500) msg = "服务器处理出错，请重试，或换更短/更小的视频。";
      throw new Error(msg);
    }
    return res.json();
  }

  function switchTab(name) {
    document.querySelectorAll(".tab").forEach((t) =>
      t.setAttribute("aria-selected", String(t.dataset.tab === name)));
    document.querySelectorAll(".panel").forEach((p) => (p.hidden = p.id !== "panel-" + name));
    if (name === "gallery") loadGallery();
    if (name !== "enroll") stopEnrollCam();
    if (name !== "recognize") stopLive();
  }
  document.querySelectorAll(".tab").forEach((t) =>
    t.addEventListener("click", () => switchTab(t.dataset.tab)));

  // ---------------- Dropzone ----------------
  function wireDrop(drop, input, onFile) {
    drop.addEventListener("click", () => input.click());
    input.addEventListener("change", () => { if (input.files[0]) onFile(input.files[0]); });
    ["dragenter", "dragover"].forEach((ev) =>
      drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("is-drag"); }));
    ["dragleave", "dragend"].forEach((ev) =>
      drop.addEventListener(ev, () => drop.classList.remove("is-drag")));
    drop.addEventListener("drop", (e) => {
      e.preventDefault(); drop.classList.remove("is-drag");
      const f = e.dataTransfer.files[0];
      if (f) onFile(f);
    });
  }

  // ================= 录入 =================
  let enrollFile = null;
  const enrollDrop = $("#enrollDrop"), enrollPreview = $("#enrollPreview");
  function setEnrollFile(file) {
    enrollFile = file;
    enrollPreview.src = URL.createObjectURL(file);
    enrollDrop.classList.add("has-image");
  }
  wireDrop(enrollDrop, $("#enrollFile"), (f) => {
    if (!f.type.startsWith("image/")) { toast("请上传图片", true); return; }
    openCrop(f);
  });

  let enrollStream = null;
  const enrollCamBox = $("#enrollCamBox"), enrollVideo = $("#enrollVideo");
  const shotBar = document.querySelector(".shot-bar");
  async function startEnrollCam() {
    try {
      enrollStream = await navigator.mediaDevices.getUserMedia({ video: { width: 1280, height: 720 }, audio: false });
      enrollVideo.srcObject = enrollStream;
      enrollDrop.style.display = "none"; shotBar.style.display = "none"; enrollCamBox.hidden = false;
    } catch (e) { toast("无法打开摄像头：" + (e.message || e.name), true); }
  }
  function stopEnrollCam() {
    if (enrollStream) { enrollStream.getTracks().forEach((t) => t.stop()); enrollStream = null; }
    enrollVideo.srcObject = null; enrollCamBox.hidden = true;
    enrollDrop.style.display = ""; shotBar.style.display = "";
  }
  $("#enrollCamBtn").addEventListener("click", startEnrollCam);
  $("#enrollCamCancel").addEventListener("click", stopEnrollCam);
  $("#enrollShoot").addEventListener("click", () => {
    if (!enrollVideo.videoWidth) { toast("画面还没就绪", true); return; }
    const c = document.createElement("canvas");
    c.width = enrollVideo.videoWidth; c.height = enrollVideo.videoHeight;
    c.getContext("2d").drawImage(enrollVideo, 0, 0);
    c.toBlob((blob) => {
      stopEnrollCam();
      openCrop(new File([blob], "capture.jpg", { type: "image/jpeg" }));
    }, "image/jpeg", 0.92);
  });

  $("#enrollBtn").addEventListener("click", async () => {
    const name = $("#enrollName").value.trim();
    if (!name) { toast("请填写姓名", true); $("#enrollName").focus(); return; }
    if (!enrollFile) { toast("请上传或拍摄一张照片", true); return; }
    const btn = $("#enrollBtn");
    btn.disabled = true; btn.textContent = "录入中…";
    try {
      const fd = new FormData();
      fd.append("name", name); fd.append("image", enrollFile);
      const res = await fetch("/api/enroll", { method: "POST", body: fd });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || "录入失败");
      $("#enrollResultThumb").src = data.thumb_url + "?t=" + Date.now();
      $("#enrollResultName").textContent = "已录入：" + data.name;
      $("#enrollResultSub").textContent = data.overwritten ? "样本已更新（同名旧样本已替换）" : "样本已保存";
      $("#enrollResult").hidden = false;
      toast("已录入「" + data.name + "」");
      $("#enrollName").value = "";
      loadGallery();
    } catch (err) { toast(err.message || "录入失败", true); }
    finally { btn.disabled = false; btn.textContent = "录入人脸"; }
  });

  // ================= 裁剪照片（上传前裁剪） =================
  const cropModal = $("#cropModal"), cropArea = $("#cropArea"), cropImg = $("#cropImg"), cropBox = $("#cropBox"), cropHandle = $("#cropHandle");
  let cropFile = null, cDispW = 0, cDispH = 0, cOffX = 0, cOffY = 0, cNatW = 0, cNatH = 0;
  let cropRect = { x: 0, y: 0, size: 0 };

  function applyCropBox() {
    cropBox.style.left = cropRect.x + "px";
    cropBox.style.top = cropRect.y + "px";
    cropBox.style.width = cropRect.size + "px";
    cropBox.style.height = cropRect.size + "px";
  }
  function layoutCrop() {
    const W = cropArea.clientWidth, H = cropArea.clientHeight;
    cNatW = cropImg.naturalWidth; cNatH = cropImg.naturalHeight;
    const scale = Math.min(W / cNatW, H / cNatH);
    cDispW = Math.round(cNatW * scale); cDispH = Math.round(cNatH * scale);
    cOffX = Math.round((W - cDispW) / 2); cOffY = Math.round((H - cDispH) / 2);
    cropImg.style.width = cDispW + "px"; cropImg.style.height = cDispH + "px";
    cropImg.style.left = cOffX + "px"; cropImg.style.top = cOffY + "px";
    const size = Math.round(Math.min(cDispW, cDispH) * 0.7);
    cropRect = { x: cOffX + Math.round((cDispW - size) / 2), y: cOffY + Math.round((cDispH - size) / 2), size };
    applyCropBox();
  }
  function openCrop(file) {
    cropFile = file;
    cropModal.hidden = false;
    cropImg.onload = () => requestAnimationFrame(layoutCrop);
    cropImg.src = URL.createObjectURL(file);
  }
  function closeCrop() { cropModal.hidden = true; cropImg.removeAttribute("src"); }
  $("#cropClose").addEventListener("click", closeCrop);
  $("#cropCancel").addEventListener("click", closeCrop);
  cropModal.addEventListener("click", (e) => { if (e.target === cropModal) closeCrop(); });

  let cropDrag = null, csX = 0, csY = 0, csBox = null;
  function cropMove(e) {
    if (!cropDrag) return;
    if (cropDrag === "move") {
      let nx = csBox.x + (e.clientX - csX), ny = csBox.y + (e.clientY - csY);
      nx = Math.max(cOffX, Math.min(nx, cOffX + cDispW - csBox.size));
      ny = Math.max(cOffY, Math.min(ny, cOffY + cDispH - csBox.size));
      cropRect = { x: nx, y: ny, size: csBox.size };
    } else {
      const d = Math.max(e.clientX - csX, e.clientY - csY);
      let size = Math.max(48, csBox.size + d);
      size = Math.min(size, cOffX + cDispW - csBox.x, cOffY + cDispH - csBox.y);
      cropRect = { x: csBox.x, y: csBox.y, size };
    }
    applyCropBox();
  }
  function cropUp() { cropDrag = null; window.removeEventListener("pointermove", cropMove); window.removeEventListener("pointerup", cropUp); }
  cropBox.addEventListener("pointerdown", (e) => {
    if (e.target === cropHandle) return;
    cropDrag = "move"; csX = e.clientX; csY = e.clientY; csBox = Object.assign({}, cropRect);
    e.preventDefault();
    window.addEventListener("pointermove", cropMove); window.addEventListener("pointerup", cropUp);
  });
  cropHandle.addEventListener("pointerdown", (e) => {
    cropDrag = "resize"; csX = e.clientX; csY = e.clientY; csBox = Object.assign({}, cropRect);
    e.preventDefault(); e.stopPropagation();
    window.addEventListener("pointermove", cropMove); window.addEventListener("pointerup", cropUp);
  });
  $("#cropConfirm").addEventListener("click", () => {
    if (!cNatW) return;
    const sx = Math.round((cropRect.x - cOffX) * cNatW / cDispW);
    const sy = Math.round((cropRect.y - cOffY) * cNatH / cDispH);
    const ss = Math.round(cropRect.size * cNatW / cDispW);
    const canvas = document.createElement("canvas"); canvas.width = 256; canvas.height = 256;
    canvas.getContext("2d").drawImage(cropImg, sx, sy, ss, ss, 0, 0, 256, 256);
    canvas.toBlob((blob) => {
      setEnrollFile(new File([blob], "crop.jpg", { type: "image/jpeg" }));
      closeCrop();
      toast("已裁剪，可继续录入");
    }, "image/jpeg", 0.92);
  });

  // ================= 批量导入 =================
  let batchItems = [];
  const batchModal = $("#batchModal"), batchList = $("#batchList"), batchCount = $("#batchCount"), batchFiles = $("#batchFiles"), batchConfirm = $("#batchConfirm");
  function openBatch() { batchItems = []; renderBatch(); batchModal.hidden = false; }
  function closeBatch() { batchModal.hidden = true; }
  function stem(name) { const i = name.lastIndexOf("."); return i > 0 ? name.slice(0, i) : name; }

  function renderBatch() {
    batchCount.textContent = batchItems.length + " 张";
    batchConfirm.disabled = batchItems.length === 0;
    batchList.innerHTML = "";
    if (!batchItems.length) {
      const d = document.createElement("div");
      d.className = "batch-empty";
      d.textContent = "还没有选择图片。点上面「选择本地图片」或用「载入 images 文件夹」。";
      batchList.appendChild(d); return;
    }
    batchItems.forEach((it, idx) => {
      const row = document.createElement("div"); row.className = "batch-row";
      const img = document.createElement("img"); img.src = it.preview; img.alt = "";
      const main = document.createElement("div"); main.className = "br-main";
      const fn = document.createElement("div"); fn.className = "br-file"; fn.textContent = it.fileLabel;
      const inp = document.createElement("input"); inp.className = "br-input"; inp.value = it.name; inp.placeholder = "姓名";
      inp.addEventListener("input", () => { it.name = inp.value; });
      main.appendChild(fn); main.appendChild(inp);
      const del = document.createElement("button"); del.className = "br-del"; del.textContent = "×"; del.title = "移除";
      del.addEventListener("click", () => { batchItems.splice(idx, 1); renderBatch(); });
      row.appendChild(img); row.appendChild(main); row.appendChild(del);
      batchList.appendChild(row);
    });
  }
  $("#batchBtn").addEventListener("click", openBatch);
  $("#batchClose").addEventListener("click", closeBatch);
  $("#batchCancel").addEventListener("click", closeBatch);
  batchModal.addEventListener("click", (e) => { if (e.target === batchModal) closeBatch(); });
  $("#batchPick").addEventListener("click", () => batchFiles.click());
  batchFiles.addEventListener("change", () => {
    Array.from(batchFiles.files || []).forEach((f) => {
      if (!f.type.startsWith("image/")) return;
      batchItems.push({ kind: "file", file: f, name: stem(f.name), fileLabel: f.name, preview: URL.createObjectURL(f) });
    });
    batchFiles.value = ""; renderBatch();
  });
  $("#batchLoadImages").addEventListener("click", async () => {
    try {
      const res = await fetch("/api/images");
      const data = await res.json();
      const existing = new Set(batchItems.filter((i) => i.kind === "server").map((i) => i.serverFile));
      (data.images || []).forEach((im) => {
        if (existing.has(im.file)) return;
        batchItems.push({ kind: "server", serverFile: im.file, name: im.name, fileLabel: im.file, preview: im.url });
      });
      renderBatch(); toast("已载入 " + (data.images || []).length + " 张");
    } catch (e) { toast("载入失败", true); }
  });
  batchConfirm.addEventListener("click", async () => {
    if (!batchItems.length) return;
    batchConfirm.disabled = true; batchConfirm.textContent = "导入中…";
    let ok = 0, fail = 0; const errors = [];
    const serverItems = batchItems.filter((i) => i.kind === "server").map((i) => ({ name: (i.name || "").trim(), file: i.serverFile }));
    if (serverItems.length) {
      try {
        const r = await fetch("/api/enroll_batch", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ items: serverItems }) });
        const d = await r.json();
        ok += d.success || 0; fail += (d.total - d.success) || 0;
        (d.results || []).forEach((x) => { if (!x.ok) errors.push(x.name + "：" + x.error); });
      } catch (e) { fail += serverItems.length; errors.push(e.message); }
    }
    for (const it of batchItems.filter((i) => i.kind === "file")) {
      if (!(it.name || "").trim()) { fail++; errors.push(it.fileLabel + "：未填姓名"); continue; }
      try {
        const fd = new FormData(); fd.append("name", it.name.trim()); fd.append("image", it.file);
        const r = await fetch("/api/enroll", { method: "POST", body: fd });
        const d = await r.json();
        if (d.ok) ok++; else { fail++; errors.push(it.name + "：" + d.error); }
      } catch (e) { fail++; errors.push(e.message); }
    }
    batchConfirm.disabled = false; batchConfirm.textContent = "确认导入";
    closeBatch(); loadGallery();
    toast("批量导入完成：成功 " + ok + " 张" + (fail ? "，失败 " + fail + " 张" : ""), fail > 0);
    if (errors.length) console.warn("批量导入失败项：", errors);
  });

  // ================= 底库 =================
  async function loadGallery() {
    try {
      const res = await fetch("/api/gallery");
      const data = await res.json();
      const people = data.people || [];
      $("#tabCount").textContent = people.length;
      $("#galleryCount").textContent = people.length + " 人";
      const grid = $("#peopleGrid"), empty = $("#galleryEmpty");
      grid.innerHTML = "";
      if (!people.length) { empty.hidden = false; return; }
      empty.hidden = true;
      people.forEach((p) => {
        const card = document.createElement("div"); card.className = "person-card";
        const img = document.createElement("img"); img.className = "avatar"; img.alt = p.name;
        img.src = p.thumb_url ? p.thumb_url + "?t=" + Date.now() : "";
        const info = document.createElement("div"); info.className = "person-info";
        const nm = document.createElement("div"); nm.className = "person-name"; nm.textContent = p.name;
        const sub = document.createElement("div"); sub.className = "person-sub"; sub.textContent = p.samples + " 个样本";
        info.appendChild(nm); info.appendChild(sub);
        const del = document.createElement("button"); del.className = "person-del"; del.title = "删除";
        del.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m2 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M10 11v6M14 11v6"/></svg>';
        del.addEventListener("click", (e) => { e.stopPropagation(); if (confirm("确定删除「" + p.name + "」？")) deletePerson(p.name); });
        card.appendChild(img); card.appendChild(info); card.appendChild(del);
        grid.appendChild(card);
      });
    } catch (e) { toast("读取底库失败", true); }
  }
  async function deletePerson(name) {
    try {
      const res = await fetch("/api/person/" + encodeURIComponent(name), { method: "DELETE" });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || "删除失败");
      toast("已删除「" + name + "」"); loadGallery();
    } catch (e) { toast(e.message || "删除失败", true); }
  }
  $("#refreshBtn").addEventListener("click", loadGallery);

  // ================= 识别（上传 + 结果合并为一个舞台，下拉切换方式） =================
  const threshold = $("#threshold");
  threshold.addEventListener("input", () => { $("#thVal").textContent = Number(threshold.value).toFixed(3); });

  const recogMode = $("#recogMode");
  const recogModeDD = $("#recogModeDD"), recogModeBtn = $("#recogModeBtn"), recogModeMenu = $("#recogModeMenu"), recogModeLabel = $("#recogModeLabel");
  const stage = $("#recogStage"), recogDzTitle = $("#recogDzTitle"), recogInput = $("#recogFile");
  const recogPreview = $("#recogPreview"), recogVideoPreview = $("#recogVideoPreview");
  const liveWrap = $("#liveWrap"), liveVideo = $("#liveVideo"), liveCanvas = $("#liveCanvas"), videoCanvas = $("#videoCanvas");
  const chipsBox = $("#recogChips"), metaBox = $("#recogMeta"), recogActionBtn = $("#recogActionBtn");
  let recogFile = null;
  let videoTimer = null, videoRunning = false, videoSending = false;

  function mode() { return recogMode.value; }
  function setStage(s) { stage.dataset.state = s; }

  function setRecogFile(file) {
    recogFile = file;
    const isVideo = file.type.startsWith("video/");
    const url = URL.createObjectURL(file);
    if (isVideo) { recogVideoPreview.src = url; recogVideoPreview.controls = true; setStage("video"); }
    else { recogPreview.src = url; setStage("image"); }
  }
  function handleRecogFile(f) {
    if (mode() === "image" && !f.type.startsWith("image/")) { toast("请上传图片", true); return; }
    if (mode() === "video" && !f.type.startsWith("video/")) { toast("请上传视频", true); return; }
    setRecogFile(f);
  }

  // 舞台即上传区：点击 / 拖拽
  stage.addEventListener("click", (e) => {
    if (mode() === "camera") return;
    if (stage.dataset.state === "live") return;
    if (e.target.closest("video")) return;
    recogInput.click();
  });
  recogInput.addEventListener("change", () => { if (recogInput.files[0]) handleRecogFile(recogInput.files[0]); });
  ["dragenter", "dragover"].forEach((ev) => stage.addEventListener(ev, (e) => {
    e.preventDefault(); if (mode() !== "camera") stage.classList.add("is-drag");
  }));
  ["dragleave", "dragend"].forEach((ev) => stage.addEventListener(ev, () => stage.classList.remove("is-drag")));
  stage.addEventListener("drop", (e) => {
    e.preventDefault(); stage.classList.remove("is-drag");
    if (mode() === "camera") return;
    const f = e.dataTransfer.files[0];
    if (f) handleRecogFile(f);
  });

  function resetRecog() {
    stopLive();
    stopVideoRecognize();
    recogFile = null;
    recogPreview.removeAttribute("src");
    try { recogVideoPreview.pause(); } catch (e) {}
    recogVideoPreview.removeAttribute("src"); recogVideoPreview.controls = false;
    setStage("empty");
    chipsBox.innerHTML = ""; metaBox.textContent = "";
  }
  function onModeChange() {
    resetRecog();
    const m = mode();
    if (m === "camera") {
      recogDzTitle.textContent = "点击下方「打开摄像头」开始";
      recogActionBtn.textContent = "打开摄像头";
    } else {
      recogInput.accept = m === "image" ? "image/*" : "video/*";
      recogDzTitle.textContent = m === "image" ? "点击或拖拽上传图片" : "点击或拖拽上传视频";
      recogActionBtn.textContent = "开始识别";
    }
  }
  // 自定义下拉
  function setDropdownOpen(open) {
    recogModeDD.classList.toggle("open", open);
    recogModeBtn.setAttribute("aria-expanded", String(open));
  }
  recogModeBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    setDropdownOpen(!recogModeDD.classList.contains("open"));
  });
  recogModeMenu.querySelectorAll(".dropdown-item").forEach((li) => {
    li.addEventListener("click", () => {
      recogMode.value = li.dataset.value;
      recogModeLabel.textContent = li.dataset.label;
      recogModeMenu.querySelectorAll(".dropdown-item").forEach((x) => {
        x.classList.toggle("is-active", x === li);
        x.setAttribute("aria-selected", String(x === li));
      });
      setDropdownOpen(false);
      onModeChange();
    });
  });
  document.addEventListener("click", (e) => { if (!recogModeDD.contains(e.target)) setDropdownOpen(false); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") setDropdownOpen(false); });

  function chip(label, sub, matched) {
    const c = document.createElement("span");
    c.className = "chip " + (matched ? "match" : "unknown");
    c.textContent = label;
    if (sub) { const s = document.createElement("span"); s.className = "sc"; s.textContent = sub; c.appendChild(s); }
    return c;
  }

  async function doRecognize() {
    if (!recogFile) { toast(mode() === "image" ? "请先上传图片" : "请先上传视频", true); return; }
    recogActionBtn.disabled = true; recogActionBtn.textContent = "识别中…";
    chipsBox.innerHTML = ""; metaBox.textContent = "";
    try {
      const fd = new FormData();
      fd.append("image", recogFile); fd.append("threshold", threshold.value);
      const res = await fetch("/api/recognize", { method: "POST", body: fd });
      const data = await apiJson(res);
      if (!data.ok) throw new Error(data.error || "识别失败");
      if (data.kind === "image") {
        recogPreview.src = data.output_url + "?t=" + Date.now();
        setStage("image");
        if (!data.faces.length) metaBox.textContent = "未检测到人脸，请换一张更清晰的照片。";
        else {
          data.faces.forEach((f) => chipsBox.appendChild(chip(f.label, f.score.toFixed(2), f.matched)));
          metaBox.textContent = "共 " + data.count + " 张脸，识别出 " + data.known + " 张 · 耗时 " + data.elapsed_ms + " ms";
        }
      } else {
        recogVideoPreview.src = data.output_url + "?t=" + Date.now();
        recogVideoPreview.controls = true;
        recogVideoPreview.play().catch(() => {});
        setStage("video");
        const names = Object.entries(data.name_hits || {});
        if (!names.length) metaBox.textContent = "共处理 " + data.frames + " 帧，未识别到已录入的人。";
        else {
          names.forEach(([n, cnt]) => chipsBox.appendChild(chip(n, "×" + cnt, true)));
          metaBox.textContent = "共处理 " + data.frames + " 帧，命中 " + data.known_hits + " 次";
        }
      }
      toast("识别完成");
    } catch (err) { toast(err.message || "识别失败", true); }
    finally { recogActionBtn.disabled = false; recogActionBtn.textContent = mode() === "camera" ? "打开摄像头" : "开始识别"; }
  }

  recogActionBtn.addEventListener("click", () => {
    const m = mode();
    if (m === "camera") { if (liveTimer) stopLive(); else startLive(); return; }
    if (m === "video") { if (videoRunning) stopVideoRecognize(); else startVideoRecognize(); return; }
    doRecognize();
  });

  // 摄像头实时识别
  let liveStream = null, liveTimer = null, liveSending = false;
  async function startLive() {
    try {
      liveStream = await navigator.mediaDevices.getUserMedia({ video: { width: 1280, height: 720 }, audio: false });
    } catch (e) { toast("无法打开摄像头：" + (e.message || e.name), true); return; }
    chipsBox.innerHTML = ""; metaBox.textContent = "正在识别…";
    liveVideo.srcObject = liveStream;
    liveVideo.addEventListener("loadedmetadata", () => {
      if (liveVideo.videoWidth) { liveCanvas.width = liveVideo.videoWidth; liveCanvas.height = liveVideo.videoHeight; }
    }, { once: true });
    setStage("live");
    liveTimer = setInterval(() => sendFrame(liveVideo, liveCanvas), 400);
    recogActionBtn.textContent = "关闭摄像头";
  }
  function stopLive() {
    if (liveTimer) { clearInterval(liveTimer); liveTimer = null; }
    if (liveStream) { liveStream.getTracks().forEach((t) => t.stop()); liveStream = null; }
    liveVideo.srcObject = null;
    if (stage.dataset.state === "live") setStage("empty");
    if (metaBox.textContent === "正在识别…") metaBox.textContent = "";
    if (mode() === "camera") recogActionBtn.textContent = "打开摄像头";
  }
  function sendFrame(v, canvas) {
    if (liveSending || v.readyState < 2 || !v.videoWidth) return;
    liveSending = true;
    const sw = Math.min(v.videoWidth, 960);
    const sh = Math.round(v.videoHeight * sw / v.videoWidth);
    const off = document.createElement("canvas"); off.width = sw; off.height = sh;
    off.getContext("2d").drawImage(v, 0, 0, sw, sh);
    off.toBlob(async (blob) => {
      try {
        const fd = new FormData();
        fd.append("image", blob, "frame.jpg"); fd.append("threshold", threshold.value);
        const res = await fetch("/api/recognize_frame", { method: "POST", body: fd });
        const data = await res.json();
        if (canvas.width !== v.videoWidth) { canvas.width = v.videoWidth; canvas.height = v.videoHeight; }
        const ctx = canvas.getContext("2d");
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        const fx = canvas.width / sw;
        (data.faces || []).forEach((f) => {
          const [x, y, w, h] = f.box;
          const X = x * fx, Y = y * fx, W = w * fx, H = h * fx;
          const color = f.matched ? "#1f9e3d" : "#dc2222";
          ctx.lineWidth = 3; ctx.strokeStyle = color; ctx.strokeRect(X, Y, W, H);
          const text = f.matched ? f.label + " " + f.score.toFixed(2) : "Unknown";
          ctx.font = "600 15px sans-serif";
          const tw = ctx.measureText(text).width;
          ctx.fillStyle = color; ctx.fillRect(X, Math.max(Y - 22, 0), tw + 12, 20);
          ctx.fillStyle = "#fff"; ctx.fillText(text, X + 6, Math.max(Y - 7, 14));
        });
        chipsBox.innerHTML = "";
        (data.faces || []).forEach((f) => chipsBox.appendChild(chip(f.label, f.score.toFixed(2), f.matched)));
        const known = (data.faces || []).filter((f) => f.matched).length;
        metaBox.textContent = "实时检测到 " + (data.faces || []).length + " 张脸，识别 " + known + " 张";
      } catch (e) { /* 忽略单帧错误 */ }
      liveSending = false;
    }, "image/jpeg", 0.7);
  }

  // ---------------- 视频：边播放边识别（可中途停止） ----------------
  function fmtTime(s) { s = Math.max(0, Math.floor(s || 0)); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); }

  function startVideoRecognize() {
    if (!recogFile || !recogFile.type.startsWith("video/")) { toast("请先上传视频", true); return; }
    if (videoRunning) return;
    setStage("video");
    stage.classList.add("video-recog");
    videoRunning = true; videoSending = false;
    recogActionBtn.textContent = "停止识别";
    chipsBox.innerHTML = ""; metaBox.textContent = "识别中…";
    const v = recogVideoPreview;
    v.controls = true;
    v.muted = true;
    try { v.currentTime = 0; } catch (e) {}
    const p = v.play(); if (p && p.catch) p.catch(() => {});
    const off = document.createElement("canvas");
    videoTimer = setInterval(() => videoTick(v, off), 350);
    v.addEventListener("ended", () => { stopVideoRecognize(true); toast("视频播放结束"); }, { once: true });
  }

  function stopVideoRecognize(ended) {
    if (videoTimer) { clearInterval(videoTimer); videoTimer = null; }
    videoRunning = false; videoSending = false;
    stage.classList.remove("video-recog");
    const v = recogVideoPreview;
    try { if (!ended) v.pause(); } catch (e) {}
    const ctx = videoCanvas.getContext("2d");
    if (ctx) ctx.clearRect(0, 0, videoCanvas.width, videoCanvas.height);
    if (mode() === "video") recogActionBtn.textContent = "开始识别";
    if (metaBox.textContent === "识别中…") metaBox.textContent = "";
  }

  function videoTick(v, off) {
    if (!videoRunning || videoSending || v.readyState < 2 || !v.videoWidth) return;
    if (v.ended) { stopVideoRecognize(true); return; }
    if (v.paused) return;
    videoSending = true;
    const sw = Math.min(v.videoWidth, 960);
    const sh = Math.round(v.videoHeight * sw / v.videoWidth);
    off.width = sw; off.height = sh;
    off.getContext("2d").drawImage(v, 0, 0, sw, sh);
    off.toBlob(async (blob) => {
      try {
        const fd = new FormData();
        fd.append("image", blob, "frame.jpg");
        fd.append("threshold", threshold.value);
        const res = await fetch("/api/recognize_frame", { method: "POST", body: fd });
        const data = await res.json();
        drawVideoOverlay(v, data.faces || [], sw, sh);
        chipsBox.innerHTML = "";
        (data.faces || []).forEach((f) => chipsBox.appendChild(chip(f.label, f.score.toFixed(2), f.matched)));
        metaBox.textContent = "识别中 · 当前 " + (data.faces || []).length + " 张脸 · " + fmtTime(v.currentTime) + " / " + fmtTime(v.duration);
      } catch (e) { /* 忽略单帧错误 */ }
      videoSending = false;
    }, "image/jpeg", 0.7);
  }

  function drawVideoOverlay(v, faces, sw, sh) {
    const rect = stage.getBoundingClientRect();
    const vw = v.videoWidth || sw, vh = v.videoHeight || sh;
    const scale = Math.min(rect.width / vw, rect.height / vh);
    const dispW = vw * scale, dispH = vh * scale;
    const offX = (rect.width - dispW) / 2, offY = (rect.height - dispH) / 2;
    if (videoCanvas.width !== Math.round(rect.width)) videoCanvas.width = Math.round(rect.width);
    if (videoCanvas.height !== Math.round(rect.height)) videoCanvas.height = Math.round(rect.height);
    const ctx = videoCanvas.getContext("2d");
    ctx.clearRect(0, 0, videoCanvas.width, videoCanvas.height);
    faces.forEach((f) => {
      const X = offX + f.box[0] * dispW / sw, Y = offY + f.box[1] * dispH / sh;
      const W = f.box[2] * dispW / sw, H = f.box[3] * dispH / sh;
      const color = f.matched ? "#1f9e3d" : "#dc2222";
      ctx.lineWidth = 3; ctx.strokeStyle = color; ctx.strokeRect(X, Y, W, H);
      const text = f.matched ? f.label + " " + f.score.toFixed(2) : "Unknown";
      ctx.font = "600 15px sans-serif";
      const tw = ctx.measureText(text).width;
      ctx.fillStyle = color; ctx.fillRect(X, Math.max(Y - 22, 0), tw + 12, 20);
      ctx.fillStyle = "#fff"; ctx.fillText(text, X + 6, Math.max(Y - 7, 14));
    });
  }

  // ---------------- 初始化 ----------------
  loadGallery();
  onModeChange();
  const initialTab = new URLSearchParams(location.search).get("tab");
  if (initialTab && document.querySelector('.tab[data-tab="' + initialTab + '"]')) switchTab(initialTab);
})();
