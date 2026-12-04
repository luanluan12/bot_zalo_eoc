import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { Zalo, ThreadType, Reactions, LoginQRCallbackEventType } from "zca-js";
import "./config.js";
import { exportOrders } from "./export.js";
import { cancelOrdersFromReply, loadStore, parseOrderLines, saveStore, saveUnrecordedMessage, summarize, summarizeGroups, today, updateOrderFromReply, upsertOrder } from "./orders.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sessionPath = path.join(root, "data", "zalo-session.json");
const settingsPath = path.join(root, "data", "settings.json");
let api;
let abortLoginQR;
let targetGroupIds = new Set();
let state = { status: "disconnected", qr: null, account: null, groupIds: [], groups: [], error: null, lastEvent: null };
let stopRequested = false;
let connectPromise;
let startPromise;
let listenerRegistered = false;
let restoredSavedSession = false;
const listeners = new Set();

function update(patch) {
  state = { ...state, ...patch };
  for (const response of listeners) response.write(`data: ${JSON.stringify(state)}\n\n`);
}

export function getBotState() {
  return { ...state };
}

export function didRestoreSavedSession() {
  return restoredSavedSession;
}

try {
  const settings = JSON.parse(await fs.readFile(settingsPath, "utf8"));
  const savedGroupIds = Array.isArray(settings.groupIds) ? settings.groupIds : settings.groupId ? [settings.groupId] : [];
  targetGroupIds = new Set(savedGroupIds.map(String));
  state.groupIds = [...targetGroupIds];
} catch (error) { if (error.code !== "ENOENT") console.warn("Không đọc được cấu hình nhóm:", error.message); }

export function subscribe(response) {
  listeners.add(response);
  response.write(`data: ${JSON.stringify(state)}\n\n`);
  response.on("close", () => listeners.delete(response));
}

async function login() {
  const zalo = new Zalo({ selfListen: true });
  try {
    const saved = JSON.parse(await fs.readFile(sessionPath, "utf8"));
    if (saved.imei && saved.cookie && saved.userAgent) {
      update({ status: "connecting", qr: null, error: null, lastEvent: "Đang khôi phục phiên Zalo đã lưu…" });
      try {
        const resumed = await zalo.login(saved);
        const displayName = saved.displayName || await getAccountDisplayName(resumed);
        await persistSession(resumed, { ...saved, displayName });
        return { api: resumed, account: { displayName }, restored: true };
      } catch (error) {
        console.warn("Phiên Zalo đã lưu không còn hiệu lực, cần quét QR lại:", error.message);
      }
    }
  } catch (error) {
    if (error.code !== "ENOENT") console.warn("Không đọc được phiên Zalo đã lưu:", error.message);
  }

  let account = null;
  let displayName = "";
  const loggedIn = await zalo.loginQR({}, event => {
    if (event.actions?.abort) abortLoginQR = event.actions.abort;
    if (event.type === LoginQRCallbackEventType.QRCodeGenerated) update({ status: "qr", qr: `data:image/png;base64,${event.data.image}`, error: null, lastEvent: "Dùng ứng dụng Zalo để quét QR. Trang này tự cập nhật khi đăng nhập xong." });
    if (event.type === LoginQRCallbackEventType.QRCodeExpired) {
      update({ status: "qr", qr: null, lastEvent: "Mã QR đã hết hạn; đang tạo mã mới…" });
      event.actions.retry();
    }
    if (event.type === LoginQRCallbackEventType.QRCodeScanned) {
      displayName = event.data.display_name || "";
      update({ status: "qr", lastEvent: `Đã quét QR bằng tài khoản ${displayName || "Zalo"}; chờ xác nhận đăng nhập…` });
    }
    if (event.type === LoginQRCallbackEventType.QRCodeDeclined) update({ status: "qr", lastEvent: "Đăng nhập bị từ chối trên điện thoại; quét lại mã QR." });
    if (event.type === LoginQRCallbackEventType.GotLoginInfo) {
      account = event.data;
      update({ status: "connecting", qr: null, account: displayName || "Zalo đã đăng nhập", lastEvent: "Đăng nhập thành công; đang tải tài khoản…" });
    }
  });
  abortLoginQR = null;
  await persistSession(loggedIn, { ...account, displayName });
  return { api: loggedIn, account: { displayName }, restored: false };
}

async function getAccountDisplayName(client) {
  const uid = String(client.getContext()?.uid || "");
  if (!uid) return "Zalo đã đăng nhập";
  try {
    const response = await client.getUserInfo(uid);
    const profiles = response?.changed_profiles || {};
    const profile = profiles[uid] || profiles[`${uid}_0`] || Object.values(profiles)[0];
    return profile?.display_name || profile?.zalo_name || `Zalo (${uid})`;
  } catch {
    return `Zalo (${uid})`;
  }
}

async function persistSessionData(session) {
  await fs.mkdir(path.dirname(sessionPath), { recursive: true });
  const temporary = `${sessionPath}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(session, null, 2)}\n`, { mode: 0o600 });
  await fs.rename(temporary, sessionPath);
}

async function persistSession(client, previous) {
  const context = client.getContext();
  const save = async () => {
    try {
      const cookies = await context.cookie.serialize();
      await persistSessionData({ cookie: cookies.cookies, imei: context.imei, userAgent: context.userAgent || previous?.userAgent, language: context.language || "vi", displayName: previous?.displayName || state.account || "" });
    } catch (error) { console.warn("Không cập nhật được phiên Zalo:", error.message); }
  };
  await save();
  if (!client.__sessionSaveTimer) client.__sessionSaveTimer = setInterval(save, 60000);
}

function registerListener(client) {
  const storePromise = loadStore();
  const getSenderName = message => {
    const value = message.data?.dName || message.data?.senderName || message.data?.fromName || "";
    return typeof value === "string" && value.trim() ? value.trim() : `Thành viên ${message.data?.uidFrom || "không rõ"}`;
  };
  const send = (msg, groupId, quote) => client.sendMessage({ msg, ...(quote ? { quote } : {}) }, groupId, ThreadType.Group).catch(error => console.error("Không gửi được phản hồi Zalo:", error.message));
  const reactToMessage = (reaction, message, groupId) => client.addReaction(reaction, {
    data: { msgId: message.data.msgId, cliMsgId: message.data.cliMsgId },
    threadId: groupId,
    type: ThreadType.Group,
  });
  const logUnrecordedMessage = async (message, reason, rejectedLines = []) => {
    const data = message.data || {};
    const content = typeof data.content === "string" ? data.content : "";
    const senderId = String(data.uidFrom || data.userId || "");
    const id = String(data.msgId || data.cliMsgId || data.messageId || "");
    const fallbackId = createHash("sha256").update(`${senderId}|${data.ts || ""}|${content}`).digest("hex");
    await saveUnrecordedMessage({
      messageId: id || `unknown:${fallbackId}`,
      date: today(),
      time: new Date().toLocaleTimeString("vi-VN", { timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }),
      senderId,
      senderName: getSenderName(message),
      groupId: String(message.threadId || ""),
      groupName: state.groups.find(group => group.id === String(message.threadId || ""))?.name || `Nhóm ${message.threadId || "không rõ"}`,
      message: content,
      reason,
      rejectedLines,
    });
  };

  client.listener.on("message", async message => {
    try {
      if (message.type !== ThreadType.Group || typeof message.data?.content !== "string") return;
      const text = message.data.content.trim();
      const groupId = String(message.threadId);
      if (targetGroupIds.size === 0 && text === "!setnhom") {
        targetGroupIds.add(groupId);
        await fs.mkdir(path.dirname(settingsPath), { recursive: true });
        await fs.writeFile(settingsPath, `${JSON.stringify({ groupIds: [...targetGroupIds] }, null, 2)}\n`, "utf8");
        update({ groupIds: [...targetGroupIds], lastEvent: `Đã chọn nhóm ${groupId}; lựa chọn đã được lưu.` });
        await send(`Đã chọn nhóm nhận đơn. ID nhóm: ${groupId}`, groupId);
        return;
      }
      if (!targetGroupIds.has(groupId)) return;
      if (message.isSelf) {
        const selfOrderLines = parseOrderLines(text);
        const normalizedCommand = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("vi");
        const selfCancel = normalizedCommand === "huy" && Boolean(message.data?.quote);
        if (!selfCancel && (!selfOrderLines.length || selfOrderLines.some(entry => !entry.order))) return;
      }
      if (text === "!donhang") {
        const rows = summarize(await storePromise);
        await send(rows.length ? `Tổng hợp hôm nay:\n${rows.map(row => `• ${row.groupName} — ${row.item}: ${row.quantity}`).join("\n")}` : "Hôm nay chưa có đơn hợp lệ.", groupId);
        return;
      }
      if (text === "!chotdon") {
        const result = await exportOrders();
        await send(`Đã kết sổ ${result.count} dòng đơn, ${result.rejectedCount} tin chưa được thả tim. Excel: ${result.filename}\n${result.totals.map(row => `• ${row.item}: ${row.quantity}`).join("\n") || "Chưa có món nào."}`, groupId);
        update({ lastEvent: `Đã xuất ${result.filename}` });
        return;
      }
      const normalizedCommand = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("vi");
      if (normalizedCommand === "huy") {
        if (!message.data?.quote) {
          await send("Để hủy đơn, bạn hãy reply vào tin nhắn đặt món cần hủy rồi gửi: huy", groupId, message.data);
          return;
        }
        const cancelMessageId = `${message.data?.msgId || message.data?.cliMsgId || Date.now()}:cancel`;
        const orderQuote = {
          content: message.data.quote.msg,
          msgType: "chat.text",
          propertyExt: undefined,
          uidFrom: String(message.data.quote.ownerId || ""),
          msgId: String(message.data.quote.globalMsgId || ""),
          cliMsgId: String(message.data.quote.cliMsgId || ""),
          ts: String(message.data.quote.ts || ""),
          ttl: Number(message.data.quote.ttl || 0),
        };
        const store = await storePromise;
        if (store.seen.includes(cancelMessageId)) {
          await send("Tin hủy này đã được xử lý trước đó.", groupId, orderQuote);
          return;
        }
        const cancelled = await cancelOrdersFromReply(store, {
          replyGlobalMsgId: message.data.quote.globalMsgId,
          replyCliMsgId: message.data.quote.cliMsgId,
          senderId: String(message.data?.uidFrom || message.data?.userId || ""),
          cancelMessageId,
        });
        if (!cancelled.length) {
          await send("Mình không tìm thấy đơn của bạn trong tin nhắn được reply. Đơn có thể đã được hủy hoặc tin đó không thuộc tài khoản của bạn.", groupId, orderQuote);
          return;
        }
        const cancelledCount = cancelled.length;
        update({ lastEvent: `Đã hủy ${cancelledCount} dòng đơn khỏi MongoDB.` });
        await send("Đã hủy đơn này", groupId, orderQuote);
        return;
      }
      const messageId = String(message.data?.msgId || message.data?.cliMsgId || message.data?.messageId || "");
      const senderId = String(message.data?.uidFrom || message.data?.userId || "");
      if (!messageId || !senderId) {
        await logUnrecordedMessage(message, "Tin nhắn thiếu mã tin hoặc thông tin người gửi.", [{ line: 1, text, reason: "Không đủ thông tin để đối chiếu tin nhắn." }]);
        await send("Mình chưa thể xác nhận đơn này do thiếu thông tin tin nhắn. Bạn vui lòng gửi lại theo mẫu: Khoa - Phòng - Tên - Món - SL. Xin cảm ơn!", groupId, message.data);
        return;
      }
      const store = await storePromise;
      const entries = parseOrderLines(text);
      if (!entries.length) {
        await logUnrecordedMessage(message, "Tin nhắn trống hoặc không có dòng đặt món.", [{ line: 1, text, reason: "Không có nội dung đặt món." }]);
        try { await reactToMessage(Reactions.CRY, message, groupId); }
        catch (error) { console.warn("Không thả được reaction khóc cho tin sai mẫu:", error.message); }
        return;
      }
      let recorded = 0;
      const rejected = [];
      const originalMessageId = String(message.data?.msgId || "");
      const originalCliMsgId = String(message.data?.cliMsgId || "");
      const quoted = message.data?.quote;
      for (const [entryIndex, entry] of entries.entries()) {
        if (!entry.order) { rejected.push({ line: entry.line, text: entry.text, status: "invalid" }); continue; }
        const lineMessageId = `${messageId}:${entry.line}`;
        const order = { ...entry.order, senderName: entry.order.senderName || getSenderName(message) };
        if (quoted) {
          const result = updateOrderFromReply(store, {
            replyGlobalMsgId: quoted.globalMsgId,
            replyCliMsgId: quoted.cliMsgId,
            replyMessageId: lineMessageId,
            currentGlobalMsgId: originalMessageId,
            currentCliMsgId: originalCliMsgId,
            senderId,
            order,
            date: today(),
            replyLineIndex: entryIndex,
            replyLineCount: entries.length,
            allReplyLinesValid: entries.every(value => value.order),
          });
          if (result.status !== "updated") { rejected.push({ line: entry.line, status: result.status }); continue; }
          recorded++;
          update({ lastEvent: `Đã sửa đơn ${order.item} × ${order.quantity} của ${order.senderName}` });
          continue;
        }
        const addStatus = upsertOrder(store, { messageId: lineMessageId, sourceMessageId: originalMessageId, sourceCliMsgId: originalCliMsgId, senderId, groupId, groupName: state.groups.find(group => group.id === groupId)?.name || `Nhóm ${groupId}`, ...order, date: today() });
        if (addStatus !== true) {
          rejected.push({ line: entry.line, status: addStatus });
          continue;
        }
        recorded++;
        await saveStore(store);
        update({ lastEvent: `Nhận đơn ${order.item} × ${order.quantity} từ ${order.senderName}` });
      }
      if (quoted && recorded > 0) await saveStore(store);
      if (recorded > 0 && rejected.length === 0) {
        try {
          await reactToMessage(Reactions.HEART, message, groupId);
        } catch (error) {
          console.warn("Đã ghi nhận đơn nhưng không thả tim được:", error.message);
          await logUnrecordedMessage(message, `Đơn đã ghi nhận nhưng Zalo không thả tim được: ${error.message}`);
        }
      }
      if (rejected.length) {
        const notices = rejected.map(({ line, status }) => {
          const prefix = `Dòng ${line}:`;
          if (status === "invalid") return `${prefix} chưa đúng mẫu Khoa - Phòng - Tên - Món - SL.`;
          if (status === "duplicate-message") return `${prefix} tin nhắn này đã được xử lý trước đó.`;
          if (status === "existing-order") return `${prefix} món này đã có một dòng đơn khác hôm nay nên chưa thể đổi để tránh trùng.`;
          if (status === "ambiguous") return `${prefix} tin gốc có nhiều dòng đơn. Nếu đổi món, hãy reply gửi lại đủ các dòng theo đúng thứ tự ban đầu; nếu sửa riêng một món, giữ nguyên tên món cũ.`;
          if (status === "not-found") return `${prefix} không tìm thấy đơn trong tin gốc được reply. Hãy reply đúng tin đặt món đã được tim.`;
          return `${prefix} chưa cập nhật được.`;
        });
        const reasonFor = status => ({
          invalid: "Sai mẫu Khoa - Phòng - Tên - Món - SL.",
          "duplicate-message": "Tin nhắn đã được xử lý trước đó.",
          "existing-order": "Món đã có một dòng đơn khác hôm nay.",
          ambiguous: "Có nhiều dòng trong tin gốc nên chưa xác định được dòng cần sửa.",
          "not-found": "Không tìm thấy đơn tương ứng trong tin gốc được reply.",
        }[status] || "Chưa cập nhật được.");
        await logUnrecordedMessage(message, "Có dòng chưa được ghi nhận; tin nhắn không được thả tim.", rejected.map(({ line, text: rejectedText, status }) => ({ line, text: rejectedText || entries.find(entry => entry.line === line)?.text || "", status, reason: reasonFor(status) })));
        if (rejected.some(({ status }) => status === "invalid")) {
          try { await reactToMessage(Reactions.CRY, message, groupId); }
          catch (error) { console.warn("Không thả được reaction khóc cho tin sai mẫu:", error.message); }
          return;
        }
        await send(`${notices.join("\n")} Ví dụ: Khoa Nội - P.203 - Nguyễn Văn An - Cơm gà - 2. Bạn vui lòng kiểm tra nhé!`, groupId, message.data);
      }
    } catch (error) {
      console.error("Lỗi khi xử lý tin nhắn:", error);
      const groupId = String(message.threadId || "");
      if (groupId && targetGroupIds.has(groupId) && !message.isSelf) {
        await send("Xin lỗi, hiện mình chưa ghi nhận được đơn do gặp lỗi xử lý. Bạn vui lòng thử gửi lại sau ít phút nhé.", groupId, message.data);
      }
    }
  });
  client.listener.onError(error => {
    console.error("Lỗi listener Zalo:", error);
    update({ status: "error", error: error?.message || String(error), lastEvent: "Listener Zalo gặp lỗi. Hãy thử dừng rồi chạy lại bot." });
  });
  client.listener.start();
}

export async function connectZalo() {
  if (api) return getBotState();
  if (connectPromise) return connectPromise;
  stopRequested = false;
  connectPromise = (async () => {
    update({ status: "connecting", account: null, error: null, qr: null, lastEvent: "Đang kết nối tài khoản Zalo…" });
    try {
      const result = await login();
      api = result.api;
      restoredSavedSession = result.restored;
      if (stopRequested) {
        clearInterval(api?.__sessionSaveTimer);
        api = null;
        update({ status: "disconnected", qr: null, account: null, lastEvent: "Đã hủy kết nối Zalo." });
        return getBotState();
      }
      update({ status: "connecting", account: result.account?.displayName || "Zalo đã đăng nhập", qr: null, lastEvent: "Đã đăng nhập; đang tải danh sách nhóm…" });
      await refreshGroups();
      update({ status: "connected", qr: null, account: result.account?.displayName || state.account || "Zalo đã đăng nhập", groupIds: [...targetGroupIds], error: null, lastEvent: "Đã đăng nhập Zalo. Bấm Chạy bot để bắt đầu nhận đơn." });
      return getBotState();
    } catch (error) {
      if (stopRequested) return getBotState();
      console.error("Không thể kết nối Zalo:", error);
      update({ status: "error", qr: null, account: null, error: error?.message || String(error), lastEvent: "Không thể đăng nhập Zalo." });
      throw error;
    } finally { connectPromise = null; }
  })();
  return connectPromise;
}

export async function startBot() {
  if (state.status === "running") return getBotState();
  if (startPromise) return startPromise;
  if (!api) throw new Error("Bạn cần kết nối và đăng nhập Zalo trước khi chạy bot.");
  startPromise = (async () => {
    try {
      if (!listenerRegistered) {
        registerListener(api);
        listenerRegistered = true;
      } else api.listener.start();
      await persistSession(api, { displayName: state.account });
      await refreshGroups();
      update({ status: "running", qr: null, groupIds: [...targetGroupIds], error: null, lastEvent: "Bot đang chạy và lắng nghe các nhóm Zalo đã chọn." });
      return getBotState();
    } catch (error) {
      console.error("Không thể chạy bot:", error);
      update({ status: "connected", error: error?.message || String(error), lastEvent: "Không thể chạy bot. Tài khoản Zalo vẫn đang kết nối." });
      throw error;
    } finally { startPromise = null; }
  })();
  return startPromise;
}

export async function stopBot() {
  try { api?.listener?.stop(); } catch (error) { console.warn("Lỗi khi dừng listener:", error.message); }
  update({ status: api ? "connected" : "disconnected", qr: null, error: null, lastEvent: api ? "Đã dừng bot. Tài khoản Zalo vẫn đang kết nối." : "Bot đã dừng." });
  return getBotState();
}

export async function disconnectZalo() {
  stopRequested = true;
  try { api?.listener?.stop(); } catch (error) { console.warn("Lỗi khi dừng listener:", error.message); }
  try { abortLoginQR?.(); } catch {}
  const pendingConnection = connectPromise;
  const pendingStart = startPromise;
  if (pendingConnection) await pendingConnection.catch(() => {});
  if (pendingStart) await pendingStart.catch(() => {});
  clearInterval(api?.__sessionSaveTimer);
  api = null;
  listenerRegistered = false;
  abortLoginQR = null;
  await Promise.all([
    fs.rm(sessionPath, { force: true }),
    fs.rm(`${sessionPath}.tmp`, { force: true }),
  ]);
  update({ status: "disconnected", qr: null, account: null, groups: [], error: null, lastEvent: "Đã ngắt kết nối Zalo. Bấm Kết nối Zalo để đăng nhập tài khoản khác." });
  return getBotState();
}

export async function exportFromWeb(date) {
  return exportOrders(date || today());
}

export async function getOrders() {
  const store = await loadStore();
  const date = today();
  return { date, orders: store.orders.filter(order => order.date === date), totals: summarize(store, date), groups: summarizeGroups(store, date) };
}

export async function refreshGroups() {
  if (!api) return state.groups;
  const groupIds = Object.keys((await api.getAllGroups()).gridVerMap || {});
  const groups = [];
  for (let index = 0; index < groupIds.length; index += 50) {
    const batch = groupIds.slice(index, index + 50);
    const result = await api.getGroupInfo(batch);
    for (const [id, info] of Object.entries(result.gridInfoMap || {})) groups.push({ id, name: info.name || `Nhóm ${id}`, memberCount: info.totalMember || 0 });
  }
  groups.sort((a, b) => a.name.localeCompare(b.name, "vi"));
  update({ groups, groupIds: [...targetGroupIds] });
  return groups;
}

export async function selectGroups(groupIds) {
  if (!Array.isArray(groupIds)) throw new Error("Danh sách nhóm không hợp lệ.");
  const uniqueIds = [...new Set(groupIds.map(String))];
  const selected = uniqueIds.map(id => state.groups.find(group => group.id === id));
  if (selected.some(group => !group)) throw new Error("Không tìm thấy một số nhóm trong danh sách. Hãy tải lại danh sách nhóm.");
  targetGroupIds = new Set(uniqueIds);
  await fs.mkdir(path.dirname(settingsPath), { recursive: true });
  await fs.writeFile(settingsPath, `${JSON.stringify({ groupIds: uniqueIds }, null, 2)}\n`, "utf8");
  const message = uniqueIds.length ? `Đã lưu ${uniqueIds.length} nhóm nhận đơn.` : "Đã bỏ chọn tất cả nhóm nhận đơn.";
  update({ groupIds: uniqueIds, lastEvent: message });
  return { groupIds: uniqueIds, groups: selected };
}
