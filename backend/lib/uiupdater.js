/**
 * 影视界面更新器（Playwright 模拟真人操作）
 *
 * 验证成功的可靠流程（headless 稳定复现）：
 * 1. 打开影视 Web → 账号密码登录（NAS 账号 / 影视账号）
 * 2. 进入「设置 - 媒体库」页面
 * 3. 读取媒体库列表（名称 + 路径）
 * 4. 点目标媒体库行的「⋯」更多按钮（button[aria-haspopup]）→ dropdown
 * 5. 点「编辑封面」→ 对话框
 * 6. 选「自定义」radio → 点自定义预览卡片 overlay → filechooser 上传封面
 * 7. 裁剪器弹窗 → 点「保存」
 * 8. 点「确定」提交 → 媒体库墙封面立即生效
 *
 * 依赖 playwright（安装时自动下载 chromium）。
 */
const fs = require("fs");
const path = require("path");

function resolveChromium() {
  // 应用自带 chromium（如有）
  const bundled = path.join(__dirname, "..", ".chromium", "chrome");
  if (fs.existsSync(bundled)) return bundled;
  return null;
}

function getPlaywright() {
  try {
    return require("playwright");
  } catch (e) {
    throw new Error("Playwright 未安装: " + e.message);
  }
}

/** 登录影视并返回会话 */
async function loginAndOpenHome({ baseUrl, username, password, headless = true }) {
  const pw = getPlaywright();
  const exe = resolveChromium();
  const browser = await pw.chromium.launch({
    headless,
    ...(exe ? { executablePath: exe } : {}),
    args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(30000);

  await page.goto(baseUrl, { waitUntil: "networkidle", timeout: 40000 });
  await page.waitForTimeout(1500);
  await page.fill('input[type="text"]', username).catch(() => {});
  await page.fill('input[type="password"]', password).catch(() => {});
  await page.click('button:has-text("登录")').catch(() => {});
  await page.waitForTimeout(3000);
  if (page.url().includes("login")) {
    await browser.close().catch(() => {});
    throw new Error("影视登录失败（请检查账号密码）");
  }
  return { browser, page };
}

/** 进入设置-媒体库页面 */
async function gotoLibrarySettings(page, baseUrl) {
  await page.goto(`${baseUrl.replace(/\/+$/, "")}/v/settings/library`, {
    waitUntil: "domcontentloaded",
    timeout: 30000,
  }).catch(() => {});
  await page.waitForTimeout(2500);
}

/**
 * 列出影视中的所有媒体库（名称 + 路径，从设置页表格读取）
 */
async function listLibraries(opts) {
  const { baseUrl, username, password, headless = true } = opts;
  const session = await loginAndOpenHome({ baseUrl, username, password, headless });
  try {
    const page = session.page;
    await gotoLibrarySettings(page, baseUrl);

    const libs = await page.evaluate(() => {
      const out = [];
      const rows = document.querySelectorAll("table tr, [role='row'], [class*='table-row']");
      for (const row of rows) {
        const cells = Array.from(row.querySelectorAll("td, [role='gridcell'], [class*='cell']"));
        if (cells.length < 2) continue;
        const texts = cells.map((c) => (c.textContent || "").trim());
        const name = texts[0] || "";
        const pathText = texts[1] || "";
        if (!name || !pathText) continue;
        let path = "";
        const volMatch = pathText.match(/\/vol\d+\/[^\s]+/);
        if (volMatch) {
          path = volMatch[0].replace(/\/$/, "");
        } else {
          const m = pathText.match(/存储空间\s*(\d+)\/[^/]*\s*的文件\/(.+)/);
          if (m) {
            path = `/vol${m[1]}/${m[2].trim()}`.replace(/\/$/, "");
          } else {
            const mm = pathText.match(/(\/[A-Za-z0-9_\-\u4e00-\u9fa5]+\/.*)$/);
            if (mm) path = mm[1].replace(/\/$/, "");
          }
        }
        if (!out.some((x) => x.name === name)) {
          out.push({ name, path });
        }
      }
      return out;
    });

    // 路径校准：影视显示「存储空间 N/用户 的文件/...」，真实路径可能含用户 UID（/vol1/1000/...）
    const { existsSync } = require("fs");
    const calibrated = libs.map((l) => {
      if (l.path && existsSync(l.path)) return l;
      const rel = (l.path || "").replace(/^\/vol\d+/, "");
      const vol = (l.path || "").match(/^\/vol\d+/);
      if (vol && rel) {
        for (let uid = 1000; uid <= 1010; uid++) {
          const p = `${vol[0]}/${uid}${rel}`;
          if (existsSync(p)) return { ...l, path: p };
        }
      }
      return l;
    });
    if (calibrated.length > 0) return calibrated;

    // 兜底：普通账号无设置页权限 → 从首页媒体库墙读名称（无路径）
    const homePage = await session.page.goto(`${opts.baseUrl.replace(/\/+$/, "")}/v`, {
      waitUntil: "domcontentloaded",
      timeout: 30000,
    }).catch(() => null);
    await session.page.waitForTimeout(2500);
    const names = await session.page.evaluate(() => {
      const out = [];
      for (const card of document.querySelectorAll('[class*="library-card-root"]')) {
        const s = card.querySelector("strong");
        if (s) {
          const t = (s.textContent || "").trim();
          if (t && !out.includes(t)) out.push(t);
        }
      }
      return out;
    });
    return names.map((n) => ({ name: n, path: "" }));
  } finally {
    await session.browser.close().catch(() => {});
  }
}

/**
 * 核心：更新单个媒体库封面（完全模拟真人操作）
 * @param {object} opts { baseUrl, username, password, libraryName, imagePath, headless, slow }
 */
async function updateLibraryCover(opts) {
  const result = await updateLibraryCoverOnce(opts);
  // 验证封面 URL 是否真正变化（含 upload_poster 且 hash 与上次不同），未变则重试一次
  if (result.applied && opts.verifyRetry !== false) {
    const ok = result.coverSrc && coverSrcChanged(result.coverSrc, opts._lastCoverSrc);
    if (!ok) {
      // 重试一次
      const retry = await updateLibraryCoverOnce({ ...opts, verifyRetry: false, _lastCoverSrc: result.coverSrc });
      if (retry.applied && coverSrcChanged(retry.coverSrc, result.coverSrc)) {
        return retry;
      }
    }
  }
  return result;
}

function coverSrcChanged(src, last) {
  if (!src) return false;
  const hash = (src.match(/upload_poster_([a-f0-9]+)\.webp/) || [])[1] || src;
  if (!last) return true;
  const lastHash = (last.match(/upload_poster_([a-f0-9]+)\.webp/) || [])[1] || last;
  return hash !== lastHash;
}

async function updateLibraryCoverOnce(opts) {
  const {
    baseUrl = "http://localhost:8005",
    username,
    password,
    libraryName,
    imagePath,
    headless = true,
    slow = 0,
  } = opts;

  if (!username || !password) throw new Error("未配置影视账号或密码");
  if (!imagePath || !fs.existsSync(imagePath)) throw new Error("封面图片不存在: " + imagePath);

  const session = await loginAndOpenHome({ baseUrl, username, password, headless, slow });
  const { browser, page } = session;
  try {
    // 1. 进设置-媒体库页
    await gotoLibrarySettings(page, baseUrl);

    // 2. 找目标媒体库行的 dropdown 按钮（第 N 行 = 第 N 个 dropdown 按钮）
    const rowIdx = await page.evaluate((name) => {
      const rows = Array.from(document.querySelectorAll("table tr, [role='row'], [class*='table-row']"));
      let idx = -1, seen = 0;
      for (const row of rows) {
        const cells = Array.from(row.querySelectorAll("td, [role='gridcell'], [class*='cell']"));
        if (cells.length < 2) continue;
        const t0 = (cells[0].textContent || "").trim();
        if (!t0) continue;
        seen++;
        if (t0 === name) { idx = seen - 1; break; }
      }
      return idx;
    }, libraryName);
    if (rowIdx < 0) {
      const names = await page.evaluate(() =>
        Array.from(document.querySelectorAll("table tr, [role='row']"))
          .map((r) => (r.querySelector("td, [role='gridcell']")?.textContent || "").trim())
          .filter((t) => t && t.length >= 2 && t.length <= 12)
      );
      throw new Error(`未找到媒体库「${libraryName}」，现有: ${names.join(", ")}`);
    }

    const dropdownBtns = page.locator("button[aria-haspopup='true']");
    const dn = await dropdownBtns.count();
    if (rowIdx >= dn) throw new Error(`dropdown 按钮数不足: ${dn} < ${rowIdx + 1}`);
    await dropdownBtns.nth(rowIdx).click();
    await page.waitForTimeout(slow || 1000);

    // 3. 点「编辑封面」
    await page.locator('text=编辑封面').first().click({ timeout: 10000 });
    await page.waitForTimeout(slow || 1200);

    // 4. 选「自定义」radio
    await page.locator('.semi-radio:has-text("自定义")').first().click().catch(() => {});
    await page.waitForTimeout(slow || 600);

    // 5. 点自定义卡片 overlay 触发 filechooser 并上传
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser", { timeout: 20000 }),
      (async () => {
        const pos = await page.evaluate(() => {
          let dlg = null;
          for (const el of document.querySelectorAll('[role="dialog"]')) {
            const r = el.getBoundingClientRect();
            if (r.width > 0 && (el.textContent || "").includes("媒体库封面")) { dlg = el; break; }
          }
          if (!dlg) return null;
          const overlays = dlg.querySelectorAll('[class*="inset-0"]');
          for (const o of overlays) {
            const r = o.getBoundingClientRect();
            if (r.width > 100 && r.height > 100) return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
          }
          const cards = dlg.querySelectorAll('[class*="library-card-root"]');
          if (cards.length >= 2) {
            const r = cards[1].getBoundingClientRect();
            return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
          }
          return null;
        });
        if (!pos) throw new Error("未定位到自定义卡片");
        await page.mouse.click(pos.x, pos.y);
      })(),
    ]);
    await chooser.setFiles(imagePath);
    await page.waitForTimeout(slow || 2500);

    // 6. 裁剪器「保存」（如有）
    const saveBtn = page.locator('button:has-text("保存")').first();
    if ((await saveBtn.count()) > 0) {
      await saveBtn.click({ timeout: 10000 });
      await page.waitForTimeout(slow || 2500);
    }

    // 7. 编辑封面对话框「确定」
    const okBtn = page.locator('button:has-text("确定")').last();
    await okBtn.click({ timeout: 10000 });
    await page.waitForTimeout(slow || 2500);

    // 8. 验证：回首页按名称找目标媒体库卡片的封面 URL（必须验证目标库，避免误判）
    await page.goto(`${baseUrl.replace(/\/+$/, "")}/v`, { waitUntil: "domcontentloaded", timeout: 30000 }).catch(() => {});
    await page.waitForTimeout(slow || 2500);
    const coverSrc = await page.evaluate((name) => {
      for (const card of document.querySelectorAll('[class*="library-card-root"]')) {
        const strong = card.querySelector("strong");
        const t = (strong && strong.textContent || "").trim();
        if (t === name) {
          const img = card.querySelector("img");
          return img ? (img.getAttribute("src") || "") : "";
        }
      }
      return "";
    }, libraryName);
    const applied = coverSrc.includes("upload_poster");
    return { ok: true, libraryName, coverSrc, applied };
  } finally {
    await browser.close().catch(() => {});
  }
}

module.exports = {
  updateLibraryCover,
  listLibraries,
  resolveChromium,
};
