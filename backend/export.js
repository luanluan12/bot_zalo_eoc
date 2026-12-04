import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ExcelJS from "exceljs";
import { closeDatabase, connectDatabase } from "./database.js";
import { getUnrecordedMessages, loadStore, summarize, today } from "./orders.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export async function exportOrders(date = today()) {
  const store = await loadStore();
  const orders = store.orders.filter(order => order.date === date);
  const unrecordedMessages = await getUnrecordedMessages(date);
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Zalo Order Bot";
  workbook.created = new Date();

  const detail = workbook.addWorksheet("Chi tiết");
  detail.columns = [
    { header: "Ngày", key: "date", width: 14 },
    { header: "Nhóm Zalo", key: "groupName", width: 28 },
    { header: "ID nhóm", key: "groupId", width: 22 },
    { header: "Khoa", key: "department", width: 24 },
    { header: "Phòng", key: "room", width: 16 },
    { header: "Người đặt", key: "senderName", width: 24 },
    { header: "Món", key: "item", width: 32 },
    { header: "Số lượng", key: "quantity", width: 14 },
  ];
  for (const { date: day, groupId, groupName, department, room, senderName, item, quantity } of orders) detail.addRow({ date: day, groupId: groupId || "", groupName: groupName || "Chưa xác định", department, room, senderName, item, quantity });

  const totals = workbook.addWorksheet("Tổng hợp");
  totals.columns = [{ header: "Nhóm Zalo", key: "groupName", width: 28 }, { header: "ID nhóm", key: "groupId", width: 22 }, { header: "Món", key: "item", width: 32 }, { header: "Tổng số lượng", key: "quantity", width: 20 }];
  for (const row of summarize(store, date)) totals.addRow(row);

  const notHearted = workbook.addWorksheet("Chưa được thả tim");
  notHearted.columns = [
    { header: "Ngày", key: "date", width: 14 },
    { header: "Giờ", key: "time", width: 12 },
    { header: "Nhóm Zalo", key: "groupName", width: 28 },
    { header: "ID nhóm", key: "groupId", width: 22 },
    { header: "Người gửi", key: "senderName", width: 24 },
    { header: "Nội dung tin nhắn", key: "message", width: 70 },
    { header: "Dòng lỗi", key: "line", width: 12 },
    { header: "Nội dung dòng", key: "lineText", width: 50 },
    { header: "Lý do", key: "reason", width: 40 },
  ];
  for (const message of unrecordedMessages) {
    const lines = message.rejectedLines?.length ? message.rejectedLines : [{ line: "", text: "", reason: message.reason }];
    for (const rejectedLine of lines) notHearted.addRow({
      date: message.date,
      time: message.time || "",
      groupName: message.groupName || (message.groupId ? `Nhóm ${message.groupId}` : "Chưa xác định"),
      groupId: message.groupId || "",
      senderName: message.senderName || "Không rõ",
      message: message.message || "",
      line: rejectedLine.line,
      lineText: rejectedLine.text || "",
      reason: rejectedLine.reason || message.reason || "Không ghi nhận",
    });
  }
  notHearted.eachRow((row, rowNumber) => {
    if (rowNumber > 1) row.alignment = { vertical: "top", wrapText: true };
  });
  for (const sheet of workbook.worksheets) {
    sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
    sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF2563EB" } };
    sheet.views = [{ state: "frozen", ySplit: 1 }];
    sheet.autoFilter = { from: "A1", to: `${sheet.getColumn(sheet.columnCount).letter}1` };
  }

  const exportDir = path.join(root, "exports");
  await fs.mkdir(exportDir, { recursive: true });
  const filename = `don-hang-${date}.xlsx`;
  const fullPath = path.join(exportDir, filename);
  const buffer = await workbook.xlsx.writeBuffer();
  await fs.writeFile(fullPath, buffer);
  return { filename, fullPath, buffer, count: orders.length, rejectedCount: unrecordedMessages.length, totals: summarize(store, date) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await connectDatabase();
  try {
    const result = await exportOrders(process.argv[2] || today());
    console.log(`Đã xuất ${result.filename} (${result.count} dòng đơn, ${result.rejectedCount} tin chưa được thả tim).`);
  } finally { await closeDatabase(); }
}
