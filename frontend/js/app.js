/* 影视封面套件 - 前端逻辑 */
(function () {
  const $ = (id) => document.getElementById(id);

  // 网关前缀：从当前页面路径动态提取（如 /app/media-cover）
  const BASE = (() => {
    const m = window.location.pathname.match(/^(\/app\/[^/]+)/);
    return m ? m[1] : "";
  })();

  // 风格定义（样片图打包在 images/styles/）
  const STYLES = [
    { id: "cards", name: "海报叠放", desc: "扇形叠放海报" },
    { id: "backdrop", name: "全屏海报", desc: "整幅剧照铺底" },
    { id: "grid", name: "海报墙", desc: "斜向海报网格" },
    { id: "center", name: "居中标题", desc: "纯色大字" },
    { id: "split", name: "左右分栏", desc: "色块 + 主视觉" },
    { id: "film", name: "胶片长条", desc: "胶片带横向排列" },
  ];
  // 旧风格 id → 新风格 兼容映射
  const STYLE_ALIAS = {
    collage: "cards", "poster-wall": "cards", tilted: "cards", filmstrip: "film",
    poster: "cards", featured: "cards", spotlight: "cards", cinematic: "cards",
    wide: "backdrop", minimal: "backdrop", gradient: "backdrop",
    fullscreen: "backdrop", glass: "backdrop",
  };
  function normStyle(s) {
    const v = String(s || "").toLowerCase();
    if (STYLES.some((x) => x.id === v)) return v;
    return STYLE_ALIAS[v] || STYLES[0].id;
  }

  const TRIGGER_LABEL = { manual: "手动", scheduled: "定时", "first-run": "首次", watch: "入库" };

  const els = {
    mediaWebUrl: $("mediaWebUrl"),
    mediaUser: $("mediaUser"),
    mediaPass: $("mediaPass"),
    btnTogglePass: $("btnTogglePass"),
    btnClearPass: $("btnClearPass"),
    autoWrite: $("autoWrite"),
    autoDaily: $("autoDaily"),
    dailyTime: $("dailyTime"),
    autoWatch: $("autoWatch"),
    watchInterval: $("watchInterval"),
    outputFormat: $("outputFormat"),
    outputDir: $("outputDir"),
    btnSave: $("btnSave"),
    btnRun: $("btnRun"),
    btnTestAuth: $("btnTestAuth"),
    styleGrid: $("styleGrid"),
    runningLine: $("runningLine"),
    historyMeta: $("historyMeta"),
    historyBody: $("historyBody"),
    historyEmpty: $("historyEmpty"),
    btnClearHistory: $("btnClearHistory"),
    logBox: $("logBox"),
    toast: $("toast"),
    runModal: $("runModal"),
    runTitle: $("runTitle"),
    runSub: $("runSub"),
    countNum: $("countNum"),
    ringBar: $("ringBar"),
  };

  let selectedStyle = "cards";
  let scannedDirs = [];
  let toastTimer = null;
  let hasSavedPass = false;    // 服务端已存密码（接口不再回传明文）
  let clearPassFlag = false;   // 用户点了「清除已保存密码」

  function showToast(msg, isErr) {
    if (!els.toast) return;
    els.toast.textContent = msg;
    els.toast.className = "toast show" + (isErr ? " err" : "");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { els.toast.className = "toast"; }, 2200);
  }

  function debounce(fn, ms) {
    let t = null;
    return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
  }

  async function api(path, method = "GET", body) {
    const res = await fetch(BASE + path, {
      method,
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || "请求失败");
    return data.data;
  }

  // 渲染风格样片网格
  function renderStyleGrid() {
    els.styleGrid.innerHTML = "";
    STYLES.forEach((s) => {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "style-card" + (s.id === selectedStyle ? " selected" : "");
      card.setAttribute("role", "radio");
      card.setAttribute("aria-checked", String(s.id === selectedStyle));
      card.innerHTML = `
        <div class="style-thumb"><img src="images/styles/${s.id}.png" alt="${s.name} 样片" loading="lazy" /></div>
        <div class="style-meta">
          <span class="style-name">${s.name}</span>
          <span class="style-desc">${s.desc}</span>
        </div>
        <span class="check" aria-hidden="true">✓</span>`;
      card.addEventListener("click", () => {
        selectedStyle = s.id;
        renderStyleGrid();
        saveConfig(true);           // 选中即时生效（自动保存）
        showToast(`已选择「${s.name}」`);
      });
      els.styleGrid.appendChild(card);
    });
  }

  // 密码显示/隐藏
  if (els.btnTogglePass) {
    els.btnTogglePass.addEventListener("click", () => {
      const isPass = els.mediaPass.type === "password";
      els.mediaPass.type = isPass ? "text" : "password";
      els.btnTogglePass.textContent = isPass ? "🙈" : "👁";
      els.btnTogglePass.setAttribute("aria-label", isPass ? "隐藏密码" : "显示密码");
    });
  }

  // 清除已保存的影视密码
  if (els.btnClearPass) {
    els.btnClearPass.addEventListener("click", async () => {
      clearPassFlag = true;
      els.mediaPass.value = "";
      await saveConfig(true);
      showToast("已清除保存的密码");
    });
  }

  /** cron（分 时 * * *）↔ HH:MM 互转 */
  function cronToTime(expr) {
    const m = /^\s*(\d{1,2})\s+(\d{1,2})\s+\*\s+\*\s+\*\s*$/.exec(String(expr || ""));
    if (!m) return "01:00";
    return pad2(Math.min(23, +m[2])) + ":" + pad2(Math.min(59, +m[1]));
  }
  function timeToCron(v) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(v || ""));
    const h = m ? Math.min(23, +m[1]) : 1;
    const mi = m ? Math.min(59, +m[2]) : 0;
    return `${mi} ${h} * * *`;
  }

  /** 子控件随开关置灰 */
  function syncRowStates() {
    const dailyRow = els.dailyTime && els.dailyTime.closest(".row-toggle");
    const watchRow = els.watchInterval && els.watchInterval.closest(".row-toggle");
    if (dailyRow) dailyRow.classList.toggle("off", !els.autoDaily.checked);
    if (watchRow) watchRow.classList.toggle("off", !els.autoWatch.checked);
  }

  function fillConfig(cfg) {
    els.mediaWebUrl.value = cfg.mediaWebUrl || "http://localhost:8005";
    els.mediaUser.value = cfg.mediaUser || "";
    // 密码不回显：留空 = 保持服务端已存密码
    els.mediaPass.value = "";
    hasSavedPass = !!cfg.mediaPassSet;
    clearPassFlag = false;
    syncPassState();
    els.autoWrite.checked = cfg.autoWrite !== false;
    els.autoDaily.checked = cfg.enabled !== false;
    els.dailyTime.value = cronToTime(cfg.cron || "0 1 * * *");
    els.autoWatch.checked = cfg.watchEnabled === true;
    els.watchInterval.value = String(cfg.watchIntervalMin || 3);
    if (els.outputFormat) els.outputFormat.value = cfg.outputFormat || "png";
    if (els.outputDir) els.outputDir.value = cfg.outputDir || "";
    if (cfg.style) selectedStyle = normStyle(cfg.style);
    if (cfg.mediaDirs) scannedDirs = cfg.mediaDirs;
    syncRowStates();
    renderStyleGrid();
  }

  function syncPassState() {
    els.mediaPass.placeholder = hasSavedPass ? "已保存，留空则保持不变" : "请输入密码";
    if (els.btnClearPass) els.btnClearPass.hidden = !hasSavedPass;
  }

  function collectConfig() {
    const cfg = {
      mediaDirs: scannedDirs,
      mediaWebUrl: els.mediaWebUrl.value.trim() || "http://localhost:8005",
      mediaUser: els.mediaUser.value.trim(),
      autoWrite: els.autoWrite.checked,
      style: selectedStyle,
      outputFormat: els.outputFormat ? els.outputFormat.value : "png",
      outputDir: els.outputDir ? els.outputDir.value.trim() : "",
      cron: timeToCron(els.dailyTime.value),
      enabled: els.autoDaily.checked,
      watchEnabled: els.autoWatch.checked,
      watchIntervalMin: Number(els.watchInterval.value) || 3,
      titleConfig: {},
    };
    // 只有用户输入了新密码才提交；清空输入=保持原密码；点「清除」才显式传空串
    if (els.mediaPass.value) cfg.mediaPass = els.mediaPass.value;
    else if (clearPassFlag) cfg.mediaPass = "";
    return cfg;
  }

  async function saveConfig(silent) {
    try {
      const payload = collectConfig();
      await api("/api/config", "POST", payload);
      if (payload.mediaPass) { hasSavedPass = true; clearPassFlag = false; }
      else if (clearPassFlag) { hasSavedPass = false; clearPassFlag = false; }
      syncPassState();
      if (!silent) showToast("设置已保存");
    } catch (e) {
      showToast("保存失败：" + e.message, true);
    }
  }
  const saveSoon = debounce(() => saveConfig(true), 700);

  function appendLog(line, cls) {
    const div = document.createElement("div");
    if (cls) div.className = cls;
    div.textContent = line;
    els.logBox.appendChild(div);
    els.logBox.scrollTop = els.logBox.scrollHeight;
  }

  // ---------- 历史记录 ----------
  function pad2(n) { return String(n).padStart(2, "0"); }

  function fmtTime(iso) {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return "—";
    const sameYear = d.getFullYear() === new Date().getFullYear();
    return (sameYear ? "" : d.getFullYear() + "-") + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) +
      " " + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
  }

  function fmtDuration(ms) {
    const s = Math.max(0, Math.round((ms || 0) / 1000));
    if (s < 60) return s + "s";
    const m = Math.floor(s / 60);
    return m + "m" + pad2(s % 60) + "s";
  }

  function cell(text, cls) {
    const td = document.createElement("td");
    if (cls) td.className = cls;
    td.textContent = text;
    return td;
  }

  function renderHistory(data) {
    const items = (data && data.items) || [];
    els.historyBody.innerHTML = "";
    els.historyEmpty.style.display = items.length ? "none" : "block";
    const table = els.historyBody.closest("table");
    if (table) table.style.display = items.length ? "" : "none";

    items.forEach((e) => {
      const tr = document.createElement("tr");
      if (e.errorCount > 0) tr.className = "has-err";
      tr.appendChild(cell(fmtTime(e.at)));
      tr.appendChild(cell(TRIGGER_LABEL[e.trigger] || e.trigger || "手动", "trigger"));
      tr.appendChild(cell(String(e.banners || 0), "num"));
      tr.appendChild(cell(String(e.updates || 0), "num"));
      tr.appendChild(cell(String(e.errorCount || 0), "num" + (e.errorCount ? " err" : "")));
      tr.appendChild(cell(fmtDuration(e.durationMs), "num muted"));
      const note = (e.errorSample && e.errorSample.length)
        ? e.errorSample.join("；")
        : (e.updates > 0 ? "已应用到影视媒体库" : "封面已生成");
      tr.appendChild(cell(note, "note"));
      els.historyBody.appendChild(tr);
      if (e.errorSample && e.errorSample.length) tr.title = e.errorSample.join("\n");
    });

    if (data && data.total) {
      els.historyMeta.textContent = `共 ${data.total} 次运行 · 累计更新 ${data.updated} 个媒体库` +
        (data.failed ? ` · ${data.failed} 次异常` : "");
    } else {
      els.historyMeta.textContent = "暂无更新记录";
    }
  }

  function renderStatus(data) {
    const busy = !!data.running;
    els.runningLine.textContent = busy ? "正在生成并写入封面…" : "空闲";
    els.runningLine.classList.toggle("busy", busy);
    els.btnRun.disabled = busy;
    if (data.log && Array.isArray(data.log)) {
      els.logBox.innerHTML = "";
      data.log.forEach((line) => {
        appendLog(line, line.includes("❌") ? "err" : line.includes("✅") ? "ok" : "");
      });
    }
    loadHistory();
  }

  async function loadHistory() {
    try {
      const data = await api("/api/history?limit=8");
      renderHistory(data);
    } catch (e) {}
  }

  async function refreshStatus() {
    try {
      const data = await api("/api/status");
      renderStatus(data);
    } catch (e) {}
  }

  // ---------- 更新倒计时弹窗 ----------
  const RING_LEN = 2 * Math.PI * 52;
  const COUNTDOWN_SEC = 10;
  let countTimer = null;

  function openModal() {
    if (!els.runModal) return;
    els.runModal.hidden = false;
    document.body.classList.add("modal-open");
    const card = els.runModal.querySelector(".modal-card");
    if (card) card.className = "modal-card";
    els.runTitle.textContent = "正在生成并写入封面";
    els.runSub.textContent = "请保持页面打开，稍候封面会在影视端生效…";
    els.ringBar.style.strokeDasharray = String(RING_LEN);
    els.ringBar.style.strokeDashoffset = String(RING_LEN);
    els.countNum.textContent = String(COUNTDOWN_SEC);
  }

  function closeModal() {
    if (!els.runModal) return;
    els.runModal.hidden = true;
    document.body.classList.remove("modal-open");
    if (countTimer) { clearInterval(countTimer); countTimer = null; }
  }

  /** 倒计时结束后提示并刷新数据；失败时直接展示错误 */
  function finishModal(err) {
    if (countTimer) { clearInterval(countTimer); countTimer = null; }
    const card = els.runModal.querySelector(".modal-card");
    if (err) {
      if (card) card.classList.add("fail");
      els.countNum.textContent = "!";
      els.runTitle.textContent = "更新失败";
      els.runSub.textContent = String(err).slice(0, 120);
      setTimeout(closeModal, 2600);
      return;
    }
    if (card) card.classList.add("done");
    els.ringBar.style.strokeDashoffset = "0";
    els.countNum.textContent = "✓";
    els.runTitle.textContent = "封面已生效";
    els.runSub.textContent = "已写入影视媒体库，若界面未刷新可下拉/重新打开影视查看。";
    setTimeout(() => {
      closeModal();
      refreshStatus();
      loadHistory();
    }, 1400);
  }

  function startCountdown() {
    openModal();
    let left = COUNTDOWN_SEC;
    if (countTimer) clearInterval(countTimer);
    countTimer = setInterval(() => {
      left -= 1;
      els.countNum.textContent = left > 0 ? String(left) : "0";
      // 进度环：从空到满
      els.ringBar.style.strokeDashoffset = String(RING_LEN * (1 - (COUNTDOWN_SEC - left) / COUNTDOWN_SEC));
      if (left <= 0) finishModal();
    }, 1000);
  }

  // 初始化
  (async function init() {
    renderStyleGrid();
    try {
      const data = await api("/api/config");
      fillConfig(data.cfg);
    } catch (e) {
      showToast("配置加载失败：" + e.message, true);
    }
    await loadHistory();
    await refreshStatus();
    setInterval(refreshStatus, 5000);
  })();

  // 设置项改动自动保存
  [els.mediaWebUrl, els.mediaUser, els.mediaPass, els.outputDir].forEach((el) => {
    if (el) el.addEventListener("input", saveSoon);
  });
  [els.autoWrite, els.autoDaily, els.outputFormat, els.autoWatch, els.dailyTime, els.watchInterval].forEach((el) => {
    if (el) el.addEventListener("change", () => { syncRowStates(); saveConfig(true); });
  });

  els.btnSave.addEventListener("click", () => saveConfig(false));

  if (els.btnClearHistory) {
    els.btnClearHistory.addEventListener("click", async () => {
      try {
        await api("/api/history/clear", "POST", {});
        await loadHistory();
        showToast("历史记录已清空");
      } catch (e) {
        showToast("清空失败：" + e.message, true);
      }
    });
  }

  els.btnTestAuth.addEventListener("click", async () => {
    try {
      els.btnTestAuth.disabled = true;
      els.btnTestAuth.textContent = "登录中，正在扫描媒体库…";
      const data = await api("/api/testauth", "POST", {
        mediaUser: els.mediaUser.value.trim(),
        mediaPass: els.mediaPass.value,
        apiBase: els.mediaWebUrl.value.trim(),
      });
      if (data.libraryPaths && data.libraryPaths.length > 0) {
        scannedDirs = data.libraryPaths;
        await saveConfig(true);
        showToast("已读取 " + scannedDirs.length + " 个媒体库目录");
      } else {
        showToast("未读取到媒体库路径（需管理员账号）", true);
      }
    } catch (e) {
      showToast("连接失败：" + e.message, true);
    } finally {
      els.btnTestAuth.disabled = false;
      els.btnTestAuth.textContent = "登录并自动扫描媒体库";
    }
  });

  els.btnRun.addEventListener("click", async () => {
    try {
      els.btnRun.disabled = true;
      // 先保存当前选择（含刚切换的风格/格式），确保本次更新用最新设置
      await api("/api/config", "POST", collectConfig());
      await api("/api/run", "POST", {});
      showToast("已开始生成封面…");
      startCountdown();          // 10 秒倒计时，确保封面在影视端生效
      setTimeout(refreshStatus, 1200);
    } catch (e) {
      showToast("触发失败：" + e.message, true);
      if (!els.runModal.hidden) finishModal(e.message);
      els.btnRun.disabled = false;
    } finally {
      setTimeout(() => { els.btnRun.disabled = false; }, 1200);
    }
  });
})();
