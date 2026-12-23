/**
 * 飞牛影视 API 客户端（Jellyfin 兼容 API）
 *
 * 流程（与 jellyfin-library-poster / MP 插件一致）：
 * 1. POST /Users/AuthenticateByName 登录 → AccessToken
 * 2. GET /Users/{userId}/Views 获取媒体库列表（含 MediaDB 的 Id/Name）
 * 3. POST /Items/{itemId}/Images/Primary 上传封面图（multipart）
 *
 * 飞牛影视默认在本机 8096 端口提供 Jellyfin 兼容 API。
 * 套件以 root 运行于飞牛本机，直接访问 localhost:8096。
 */
const fs = require("fs");

let API_BASE = "";

function setApiBase(url) {
  API_BASE = (url || "http://localhost:8096").replace(/\/+$/, "");
}

function getApiBase() {
  return API_BASE || "http://localhost:8096";
}

/** 构造 Jellyfin 标准认证头 */
function authHeader(clientName = "media-cover", deviceId = "mediacover") {
  return (
    `MediaBrowser Client="${clientName}", Device="fnOS", ` +
    `DeviceId="${deviceId}", Version="1.0.0"`
  );
}

/**
 * 登录：POST /Users/AuthenticateByName
 * @returns {Promise<{accessToken, user: {Id, Name}}>}
 */
async function login(username, password, clientName) {
  const res = await fetch(`${getApiBase()}/Users/AuthenticateByName`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Accept": "application/json",
      "X-Emby-Authorization": authHeader(clientName, `mc-${Date.now().toString(36)}`),
    },
    body: JSON.stringify({ Username: username, Pw: password }),
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new Error(`登录响应不是 JSON: ${text.slice(0, 200)}`);
  }
  if (!res.ok || !data.AccessToken) {
    throw new Error(data.message || data.error || data.Error || `登录失败 (HTTP ${res.status})`);
  }
  return { accessToken: data.AccessToken, user: data.User || {} };
}

/**
 * 获取媒体库列表：GET /Users/{userId}/Views
 * 返回 [{ Id, Name, Type, CollectionType, PrimaryImage }]
 */
async function listLibraries(accessToken, userId) {
  const res = await fetch(`${getApiBase()}/Users/${userId}/Views`, {
    headers: {
      "Accept": "application/json",
      "X-Emby-Token": accessToken,
    },
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new Error(`媒体库列表响应不是 JSON: ${text.slice(0, 200)}`);
  }
  if (!res.ok) throw new Error(data.message || `获取媒体库失败 (HTTP ${res.status})`);
  const items = (data.Items || []).filter((i) => i.Type === "CollectionFolder" || i.Type === "Folder" || i.CollectionType);
  return items.map((i) => ({
    id: i.Id,
    name: i.Name,
    type: i.Type,
    collectionType: i.CollectionType,
  }));
}

/**
 * 上传媒体库封面：POST /Items/{itemId}/Images/Primary（multipart）
 * @param {string} accessToken
 * @param {string} itemId 媒体库 Id
 * @param {Buffer} imageBuffer PNG/JPEG 封面
 * @param {string} mime 'image/png' | 'image/jpeg'
 */
async function uploadPrimaryImage(accessToken, itemId, imageBuffer, mime = "image/png") {
  const boundary = `----mediacover${Date.now().toString(36)}`;
  const body = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="file"; filename="cover.png"\r\n` +
        `Content-Type: ${mime}\r\n\r\n`
    ),
    imageBuffer,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const res = await fetch(`${getApiBase()}/Items/${itemId}/Images/Primary`, {
    method: "POST",
    headers: {
      "X-Emby-Token": accessToken,
      "Content-Type": `multipart/form-data; boundary=${boundary}`,
      "Accept": "application/json",
    },
    body,
  });
  if (res.status === 204 || res.ok) {
    return { ok: true, status: res.status };
  }
  const text = await res.text().catch(() => "");
  throw new Error(text.slice(0, 200) || `上传封面失败 (HTTP ${res.status})`);
}

/**
 * 一键更新媒体库封面：登录 → 匹配媒体库 → 上传
 * @param {object} opts { username, password, imageBuffer, mime, libraryName, apiBase }
 * @returns {Promise<{accessToken, library, uploaded}>}
 */
async function updateLibraryCover(opts) {
  const { username, password, imageBuffer, mime, libraryName, apiBase } = opts;
  if (!username || !password) throw new Error("未配置影视账号或密码");
  if (!imageBuffer) throw new Error("封面图片为空");
  setApiBase(apiBase);

  const { accessToken, user } = await login(username, password);
  const userId = user.Id;
  if (!userId) throw new Error("登录成功但未返回用户 Id");

  const libs = await listLibraries(accessToken, userId);
  if (libs.length === 0) throw new Error("未找到任何媒体库（Views 为空）");

  const lib = libs.find((l) => l.name === libraryName) || libs.find((l) => l.name.includes(libraryName));
  if (!lib) {
    throw new Error(`未匹配到媒体库「${libraryName}」，现有: ${libs.map((l) => l.name).join(", ")}`);
  }

  await uploadPrimaryImage(accessToken, lib.id, imageBuffer, mime || "image/png");
  return { accessToken, userId, library: lib, uploaded: true };
}

module.exports = {
  setApiBase,
  getApiBase,
  login,
  listLibraries,
  uploadPrimaryImage,
  updateLibraryCover,
};
