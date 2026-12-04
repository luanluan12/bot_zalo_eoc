import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHmac, timingSafeEqual } from "node:crypto";
import "./config.js";
import { closeDatabase, connectDatabase } from "./database.js";
import { getBotState, subscribe, connectZalo, startBot, stopBot, disconnectZalo, didRestoreSavedSession, exportFromWeb, getOrders, refreshGroups, selectGroups } from "./bot.js";
import { deleteOrderByMessageId } from "./orders.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || "0.0.0.0";
const mime = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".ico": "image/x-icon", ".png": "image/png", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const uiRoot = path.join(root, "public");
const cookieName = "eoc_admin_session";
const sessionSecret = process.env.ADMIN_SESSION_SECRET || "";
const adminUsername = process.env.ADMIN_USERNAME || "";
const adminPassword = process.env.ADMIN_PASSWORD || "";

if (!adminUsername || adminPassword.length < 8 || sessionSecret.length < 32 || /^(CHANGE_ME|replace_with)/i.test(adminPassword) || /^(CHANGE_ME|replace_with)/i.test(sessionSecret)) {
  throw new Error("Hãy cấu hình ADMIN_USERNAME, ADMIN_PASSWORD (tối thiểu 8 ký tự) và ADMIN_SESSION_SECRET (tối thiểu 32 ký tự) trong .env.");
}
if (!process.env.MONGODB_URI || /[<>]/.test(process.env.MONGODB_URI)) throw new Error("Hãy điền MONGODB_URI thật trong file .env.");

const sign = value => createHmac("sha256", sessionSecret).update(value).digest("base64url");
function hasAdminSession(request) {
  const raw = request.headers.cookie?.split(";").map(part => part.trim()).find(part => part.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
  if (!raw) return false;
  const [payload, signature] = raw.split(".");
  if (!payload || !signature) return false;
  const expected = sign(payload);
  const suppliedBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expected);
  if (suppliedBuffer.length !== expectedBuffer.length || !timingSafeEqual(suppliedBuffer, expectedBuffer)) return false;
  try { return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")).expiresAt > Date.now(); }
  catch { return false; }
}
async function readJson(request) {
  let body = "";
  for await (const chunk of request) {
    body += chunk;
    if (body.length > 16_384) throw new Error("Dữ liệu gửi lên quá lớn.");
  }
  return JSON.parse(body || "{}");
}
function safeEquals(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  return a.length === b.length && timingSafeEqual(a, b);
}

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
  try {
    if (url.pathname === "/api/login" && request.method === "POST") {
      const credentials = await readJson(request);
      if (!safeEquals(credentials.username || "", adminUsername) || !safeEquals(credentials.password || "", adminPassword)) {
        response.writeHead(401, { "content-type": "application/json", "cache-control": "no-store" }); response.end(JSON.stringify({ error: "Tên đăng nhập hoặc mật khẩu không đúng." })); return;
      }
      const payload = Buffer.from(JSON.stringify({ expiresAt: Date.now() + 12 * 60 * 60 * 1000 })).toString("base64url");
      response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store", "set-cookie": `${cookieName}=${payload}.${sign(payload)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200` });
      response.end(JSON.stringify({ authenticated: true })); return;
    }
    if (url.pathname === "/api/auth" && request.method === "GET") {
      response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }); response.end(JSON.stringify({ authenticated: hasAdminSession(request) })); return;
    }
    if (url.pathname === "/api/logout" && request.method === "POST") {
      response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store", "set-cookie": `${cookieName}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0` }); response.end(JSON.stringify({ authenticated: false })); return;
    }
    if (url.pathname.startsWith("/api/") && !hasAdminSession(request)) {
      response.writeHead(401, { "content-type": "application/json", "cache-control": "no-store" }); response.end(JSON.stringify({ error: "Vui lòng đăng nhập bằng tài khoản admin." })); return;
    }
    if (url.pathname === "/api/status" && request.method === "GET") {
      response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store, no-cache, must-revalidate" }); response.end(JSON.stringify(getBotState())); return;
    }
    if (url.pathname === "/api/events" && request.method === "GET") {
      response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
      response.write(": connected\n\n"); subscribe(response); return;
    }
    if (url.pathname === "/api/orders" && request.method === "GET") {
      response.writeHead(200, { "content-type": "application/json" }); response.end(JSON.stringify(await getOrders())); return;
    }
    if (url.pathname === "/api/orders/delete" && request.method === "POST") {
      const { messageId } = await readJson(request);
      response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }); response.end(JSON.stringify(await deleteOrderByMessageId(messageId))); return;
    }
    if (url.pathname === "/api/groups" && request.method === "GET") {
      response.writeHead(200, { "content-type": "application/json" }); response.end(JSON.stringify({ groups: await refreshGroups() })); return;
    }
    if (url.pathname === "/api/group" && request.method === "POST") {
      let body = "";
      for await (const chunk of request) body += chunk;
      const selected = await selectGroups(JSON.parse(body).groupIds);
      response.writeHead(200, { "content-type": "application/json" }); response.end(JSON.stringify(selected)); return;
    }
    if (url.pathname === "/api/connect" && request.method === "POST") {
      const connection = connectZalo();
      response.writeHead(202, { "content-type": "application/json", "cache-control": "no-store" });
      response.end(JSON.stringify({ accepted: true, state: getBotState() }));
      void connection.catch(error => console.error("Lỗi kết nối Zalo:", error.message)); return;
    }
    if (url.pathname === "/api/start" && request.method === "POST") {
      response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      response.end(JSON.stringify(await startBot())); return;
    }
    if (url.pathname === "/api/stop" && request.method === "POST") {
      response.writeHead(200, { "content-type": "application/json" }); response.end(JSON.stringify(await stopBot())); return;
    }
    if (url.pathname === "/api/disconnect" && request.method === "POST") {
      response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }); response.end(JSON.stringify(await disconnectZalo())); return;
    }
    if (url.pathname === "/api/export" && request.method === "POST") {
      const result = await exportFromWeb(url.searchParams.get("date"));
      response.writeHead(200, {
        "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "content-disposition": `attachment; filename="${result.filename}"`,
        "content-length": result.buffer.length,
        "x-export-count": String(result.count),
        "x-export-unrecorded-count": String(result.rejectedCount),
        "cache-control": "no-store",
      });
      response.end(result.buffer); return;
    }
    const requested = url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname);
    const fullPath = path.resolve(uiRoot, `.${requested}`);
    if (!fullPath.startsWith(uiRoot + path.sep)) { response.writeHead(403); response.end("Forbidden"); return; }
    const body = await fs.readFile(fullPath);
    response.writeHead(200, { "content-type": mime[path.extname(fullPath)] || "application/octet-stream", "x-content-type-options": "nosniff", "cache-control": path.extname(fullPath) === ".html" ? "no-cache" : "public, max-age=31536000, immutable" }); response.end(body);
  } catch (error) {
    console.error("Lỗi HTTP:", error);
    if (!response.headersSent) response.writeHead(error.code === "ENOENT" ? 404 : 500, { "content-type": "application/json" });
    if (!response.writableEnded) response.end(JSON.stringify({ error: error.message }));
  }
});

await connectDatabase();
server.listen(port, host, () => console.log(`Trang quản lý bot đang lắng nghe trên ${host}:${port}`));
if (process.env.BOT_AUTO_START === "true") {
  void connectZalo().then(result => result.status === "connected" && didRestoreSavedSession() ? startBot() : undefined).catch(error => console.error("Lỗi tự khởi động bot:", error.message));
}
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, async () => { await stopBot(); await closeDatabase(); server.close(() => process.exit(0)); });
