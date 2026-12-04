import fs from "node:fs/promises";
import path from "node:path";
import { MongoClient } from "mongodb";
import { root } from "./config.js";

let client;
let orders;
let processedMessages;
let unrecordedMessages;

export async function connectDatabase() {
  const uri = process.env.MONGODB_URI?.trim();
  if (!uri) throw new Error("MONGODB_URI belum diisi dalam file .env.");
  const clientOptions = process.env.MONGODB_TLS_INSECURE === "true" ? { tlsAllowInvalidCertificates: true } : {};
  client = new MongoClient(uri, clientOptions);
  await client.connect();
  const database = client.db(process.env.MONGODB_DB?.trim() || "eoc_order_desk");
  orders = database.collection("orders");
  processedMessages = database.collection("processed_messages");
  unrecordedMessages = database.collection("unrecorded_messages");
  await Promise.all([
    orders.createIndex({ messageId: 1 }, { unique: true, sparse: true }),
    orders.createIndex({ date: 1, item: 1 }),
    unrecordedMessages.createIndex({ messageId: 1 }, { unique: true }),
    unrecordedMessages.createIndex({ date: 1, createdAt: -1 }),
  ]);
  await migrateLegacyOrders();
}

export function getOrderCollections() {
  if (!orders || !processedMessages || !unrecordedMessages) throw new Error("MongoDB chưa được kết nối.");
  return { orders, processedMessages, unrecordedMessages };
}

async function migrateLegacyOrders() {
  const { orders: orderCollection, processedMessages: seenCollection } = getOrderCollections();
  const [orderCount, seenCount] = await Promise.all([orderCollection.estimatedDocumentCount(), seenCollection.estimatedDocumentCount()]);
  if (orderCount || seenCount) return;
  const legacyPath = path.join(root, "data", "orders.json");
  let legacy;
  try { legacy = JSON.parse(await fs.readFile(legacyPath, "utf8")); }
  catch (error) { if (error.code === "ENOENT") return; throw error; }
  if (legacy.orders?.length) {
    await orderCollection.bulkWrite(legacy.orders.map(order => ({ replaceOne: { filter: { messageId: order.messageId }, replacement: order, upsert: true } })), { ordered: false });
  }
  if (legacy.seen?.length) {
    await seenCollection.bulkWrite(legacy.seen.map(id => ({ updateOne: { filter: { _id: String(id) }, update: { $setOnInsert: { migrated: true } }, upsert: true } })), { ordered: false });
  }
  if (legacy.orders?.length || legacy.seen?.length) console.log(`Đã chuyển ${legacy.orders?.length || 0} đơn cũ từ data/orders.json sang MongoDB.`);
}

export async function closeDatabase() {
  await client?.close();
  client = undefined;
  orders = undefined;
  processedMessages = undefined;
  unrecordedMessages = undefined;
}
