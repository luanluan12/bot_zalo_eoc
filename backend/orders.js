import { getOrderCollections } from "./database.js";

export const today = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Bangkok" });

export async function loadStore() {
  const { orders, processedMessages } = getOrderCollections();
  const [orderRows, seenRows] = await Promise.all([
    orders.find({}, { projection: { _id: 0 } }).toArray(),
    processedMessages.find({}, { projection: { _id: 1 } }).toArray(),
  ]);
  return { seen: seenRows.map(row => String(row._id)), orders: orderRows };
}

export async function saveStore(store) {
  const { orders, processedMessages } = getOrderCollections();
  const operations = store.orders.filter(row => row.messageId).map(row => ({
    replaceOne: { filter: { messageId: row.messageId }, replacement: row, upsert: true },
  }));
  const seenOperations = store.seen.map(id => ({
    updateOne: { filter: { _id: String(id) }, update: { $setOnInsert: { createdAt: new Date() } }, upsert: true },
  }));
  await Promise.all([
    operations.length ? orders.bulkWrite(operations, { ordered: false }) : Promise.resolve(),
    seenOperations.length ? processedMessages.bulkWrite(seenOperations, { ordered: false }) : Promise.resolve(),
  ]);
}

export async function saveUnrecordedMessage(message) {
  const { unrecordedMessages } = getOrderCollections();
  await unrecordedMessages.updateOne(
    { messageId: message.messageId },
    { $set: { ...message, message: String(message.message || "").slice(0, 20000) }, $setOnInsert: { createdAt: new Date() } },
    { upsert: true },
  );
}

export async function deleteOrderByMessageId(messageId) {
  const id = String(messageId || "").trim();
  if (!id) throw new Error("Thiếu mã dòng đơn cần xóa.");
  const { orders } = getOrderCollections();
  const result = await orders.deleteOne({ messageId: id });
  if (!result.deletedCount) throw new Error("Không tìm thấy dòng đơn này; danh sách có thể đã được cập nhật.");
  return { deleted: true, messageId: id };
}

export async function cancelOrdersFromReply(store, { replyGlobalMsgId, replyCliMsgId, senderId, cancelMessageId }) {
  const globalId = replyGlobalMsgId == null ? "" : String(replyGlobalMsgId);
  const clientId = replyCliMsgId == null ? "" : String(replyCliMsgId);
  const matches = store.orders.filter(row => {
    if (row.senderId !== senderId) return false;
    const sourceGlobalId = String(row.sourceMessageId || String(row.messageId || "").replace(/:\d+$/, ""));
    const sourceClientId = String(row.sourceCliMsgId || "");
    return (globalId && (sourceGlobalId === globalId || row.revisionMessageIds?.includes(globalId)))
      || (clientId && (sourceClientId === clientId || row.revisionCliMsgIds?.includes(clientId)));
  });
  if (!matches.length) return [];

  const { orders } = getOrderCollections();
  const messageIds = matches.map(row => row.messageId).filter(Boolean);
  await orders.deleteMany({ messageId: { $in: messageIds } });
  store.orders = store.orders.filter(row => !matches.includes(row));
  if (cancelMessageId && !store.seen.includes(cancelMessageId)) store.seen.push(cancelMessageId);
  await saveStore(store);
  return matches;
}

export async function getUnrecordedMessages(date = today()) {
  const { unrecordedMessages } = getOrderCollections();
  return unrecordedMessages.find({ date }, { projection: { _id: 0 } }).sort({ createdAt: 1 }).toArray();
}

export function parseOrder(text) {
  const fields = text.split(/\s+-\s*|\s*-\s+/).map(value => value.trim().replace(/\s+/g, " "));
  if (fields.length !== 5 || fields.some(field => !field || field.length > 80)) return null;
  const [department, room, name, item, quantityText] = fields;
  if (!/^\d{1,3}$/.test(quantityText)) return null;
  const quantity = Number(quantityText);
  if (quantity < 1 || quantity > 100) return null;
  return { department, room, senderName: name, item, quantity };
}

export function parseOrderLines(text) {
  return text.split(/\r?\n/).map((line, index) => ({ line: index + 1, text: line.trim(), order: parseOrder(line) })).filter(entry => entry.text);
}

export function upsertOrder(store, { messageId, sourceMessageId, sourceCliMsgId, senderId, groupId, groupName, department, room, senderName, item, quantity, date }) {
  if (!messageId || store.seen.includes(messageId)) return "duplicate-message";
  const normalizedGroupId = String(groupId || "");
  const index = store.orders.findIndex(row => row.date === date && String(row.groupId || "") === normalizedGroupId && row.senderId === senderId && row.item.toLocaleLowerCase("vi") === item.toLocaleLowerCase("vi"));
  if (index >= 0) return "existing-order";
  store.seen.push(messageId);
  const row = { date, senderId, groupId: String(groupId || ""), groupName: groupName || (groupId ? `Nhóm ${groupId}` : "Chưa xác định"), department, room, senderName, item, quantity, messageId, sourceMessageId, sourceCliMsgId };
  store.orders.push(row);
  return true;
}

export function updateOrderFromReply(store, { replyGlobalMsgId, replyCliMsgId, replyMessageId, currentGlobalMsgId, currentCliMsgId, senderId, order, date, replyLineIndex = 0, replyLineCount = 1, allReplyLinesValid = true }) {
  if (!replyMessageId || store.seen.includes(replyMessageId)) return { status: "duplicate" };
  store.seen.push(replyMessageId);
  const itemKey = order.item.toLocaleLowerCase("vi");
  const sourceMatches = store.orders.filter(row => {
    const originalGlobalId = String(row.sourceMessageId || String(row.messageId).split(":")[0]);
    const originalCliId = String(row.sourceCliMsgId || "");
    const quotesOriginal = (replyGlobalMsgId && originalGlobalId === String(replyGlobalMsgId)) || (replyCliMsgId && originalCliId === String(replyCliMsgId));
    return quotesOriginal && row.senderId === senderId && row.date === date;
  });
  const itemMatches = sourceMatches.filter(row => row.item.toLocaleLowerCase("vi") === itemKey);
  let target;
  if (sourceMatches.length === 1) target = sourceMatches[0];
  else if (sourceMatches.length > 1 && allReplyLinesValid && sourceMatches.length === replyLineCount) {
    const byOriginalLine = [...sourceMatches].sort((left, right) => {
      const leftLine = Number(String(left.messageId || "").match(/:(\d+)$/)?.[1] || 0);
      const rightLine = Number(String(right.messageId || "").match(/:(\d+)$/)?.[1] || 0);
      return leftLine - rightLine;
    });
    target = byOriginalLine[replyLineIndex];
    if (!target) return { status: "ambiguous" };
  }
  else if (itemMatches.length === 1) target = itemMatches[0];
  else if (itemMatches.length > 1 || sourceMatches.length > 1) return { status: "ambiguous" };
  else return { status: "not-found" };

  const duplicateItem = store.orders.some(row => row !== target && row.date === date && String(row.groupId || "") === String(target.groupId || "") && row.senderId === senderId && row.item.toLocaleLowerCase("vi") === itemKey);
  if (duplicateItem) return { status: "existing-order" };

  Object.assign(target, {
    department: order.department,
    room: order.room,
    senderName: order.senderName,
    item: order.item,
    quantity: order.quantity,
  });
  if (currentGlobalMsgId) target.revisionMessageIds = [...new Set([...(target.revisionMessageIds || []), String(currentGlobalMsgId)])];
  if (currentCliMsgId) target.revisionCliMsgIds = [...new Set([...(target.revisionCliMsgIds || []), String(currentCliMsgId)])];
  return { status: "updated", order: target };
}

export function summarize(store, date = today()) {
  const totals = new Map();
  for (const row of store.orders.filter(order => order.date === date)) {
    const groupId = String(row.groupId || "");
    const groupName = row.groupName || (groupId ? `Nhóm ${groupId}` : "Chưa xác định");
    const key = row.item.toLocaleLowerCase("vi");
    const groupedKey = `${groupId}|${key}`;
    const existing = totals.get(groupedKey) ?? { groupId, groupName, item: row.item, quantity: 0 };
    existing.quantity += row.quantity;
    totals.set(groupedKey, existing);
  }
  return [...totals.values()].sort((a, b) => a.groupName.localeCompare(b.groupName, "vi") || a.item.localeCompare(b.item, "vi"));
}

export function summarizeGroups(store, date = today()) {
  const groups = new Map();
  for (const order of store.orders.filter(row => row.date === date)) {
    const groupId = String(order.groupId || "");
    const groupName = order.groupName || (groupId ? `Nhóm ${groupId}` : "Chưa xác định");
    const current = groups.get(groupId) ?? { groupId, groupName, orderCount: 0, portionCount: 0, distinctItems: new Set() };
    current.orderCount += 1;
    current.portionCount += order.quantity;
    current.distinctItems.add(order.item.toLocaleLowerCase("vi"));
    groups.set(groupId, current);
  }
  return [...groups.values()].map(({ distinctItems, ...group }) => ({ ...group, distinctItemCount: distinctItems.size }))
    .sort((a, b) => a.groupName.localeCompare(b.groupName, "vi"));
}
