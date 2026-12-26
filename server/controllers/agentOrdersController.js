import { db } from "../db.js";
import { getUserIdFromHeader } from "../utils/auth.js";
import { getFileUrl } from "../utils/fileStorage.js";
import { getAllowedAccountIdsForUser } from "../utils/accountAccess.js";
import { OrderCommitError, runOrderCommit } from "../services/orderCommit.js";

function parseAgentPayload(req) {
  const body = req.body || {};
  if (typeof body.payload === "string") {
    try {
      return JSON.parse(body.payload);
    } catch {
      const error = new Error("Invalid order payload");
      error.status = 400;
      throw error;
    }
  }
  return body;
}

function filesByField(req) {
  const map = new Map();
  for (const file of req.files || []) {
    if (file?.fieldname) map.set(file.fieldname, file);
  }
  return map;
}

function attachLineFiles(lines, kind, files) {
  const list = Array.isArray(lines) ? lines.map((line) => ({ ...line })) : [];
  list.forEach((line, index) => {
    if (line.fileKey) return;
    const candidates = [
      `${kind}File${index}`,
      `${kind}Image${index}`,
      index === 0 ? `${kind}File` : null,
      index === 0 ? `${kind}Image` : null,
    ].filter(Boolean);
    const match = candidates.find((name) => files.has(name));
    if (match) line.fileKey = match;
  });
  return list;
}

function collectFiles(req, receipts, payments) {
  const files = filesByField(req);
  const filesByKey = new Map();
  for (const [field, file] of files.entries()) {
    if (field.startsWith("file:")) filesByKey.set(field.slice("file:".length), file);
    else filesByKey.set(field, file);
  }

  const used = new Set();
  for (const line of [...receipts, ...payments]) {
    if (!line.fileKey) continue;
    const key = String(line.fileKey);
    if (!filesByKey.has(key)) {
      const error = new Error(`Missing upload for fileKey "${key}"`);
      error.status = 400;
      throw error;
    }
    used.add(key);
  }

  for (const key of filesByKey.keys()) {
    if (!used.has(key)) {
      const error = new Error(`Upload "${key}" is not attached to a receipt or payment line`);
      error.status = 400;
      throw error;
    }
  }

  return filesByKey;
}

function orderDetails(orderId) {
  const order = db
    .prepare(
      `SELECT o.id, o.customerId, c.name as customerName, o.fromCurrency, o.toCurrency,
              o.amountBuy, o.amountSell, o.rate, o.status, o.remarks, o.orderDate, o.createdAt,
              o.createdBy, cu.name as createdByName
       FROM orders o
       LEFT JOIN customers c ON c.id = o.customerId
       LEFT JOIN users cu ON cu.id = o.createdBy
       WHERE o.id = ?;`,
    )
    .get(orderId);
  if (!order) return null;

  const receipts = db
    .prepare(
      `SELECT r.id, r.amount, r.accountId, a.name as accountName, r.status, r.fundedFrom, r.imagePath
       FROM order_receipts r
       LEFT JOIN accounts a ON a.id = r.accountId
       WHERE r.orderId = ?
       ORDER BY r.id ASC;`,
    )
    .all(orderId)
    .map((row) => ({
      ...row,
      imageUrl: row.imagePath && row.imagePath !== "OTC_NO_IMAGE" ? getFileUrl(row.imagePath) : null,
    }));

  const payments = db
    .prepare(
      `SELECT p.id, p.amount, p.accountId, a.name as accountName, p.status, p.fundedFrom, p.imagePath
       FROM order_payments p
       LEFT JOIN accounts a ON a.id = p.accountId
       WHERE p.orderId = ?
       ORDER BY p.id ASC;`,
    )
    .all(orderId)
    .map((row) => ({
      ...row,
      imageUrl: row.imagePath && row.imagePath !== "OTC_NO_IMAGE" ? getFileUrl(row.imagePath) : null,
    }));

  return { ...order, receipts, payments };
}

export const listAgentOrderLookups = (req, res, next) => {
  try {
    const userId = getUserIdFromHeader(req);
    const customers = db.prepare("SELECT id, name FROM customers ORDER BY name ASC;").all();
    const currencies = db
      .prepare("SELECT code, name FROM currencies WHERE active = 1 ORDER BY code ASC;")
      .all();

    const allowedIds = getAllowedAccountIdsForUser(userId, "order.account");
    let accounts = db
      .prepare(
        `SELECT id, name, currencyCode
         FROM accounts
         WHERE COALESCE(dormant, 0) = 0
         ORDER BY currencyCode ASC, name ASC;`,
      )
      .all();
    if (Array.isArray(allowedIds)) {
      const allowed = new Set(allowedIds.map((id) => Number(id)));
      accounts = accounts.filter((account) => allowed.has(Number(account.id)));
    }

    res.json({ customers, currencies, accounts });
  } catch (error) {
    next(error);
  }
};

export const createAgentDraftOrder = (req, res, next) => {
  try {
    const userId = getUserIdFromHeader(req);
    if (!userId) return res.status(401).json({ message: "User ID is required" });

    const incoming = parseAgentPayload(req);
    if (incoming.status && incoming.status !== "saved") {
      return res.status(403).json({
        message: "This endpoint only saves draft orders. Completing an order requires approval.",
      });
    }

    const files = filesByField(req);
    const receipts = attachLineFiles(incoming.receipts, "receipt", files);
    const payments = attachLineFiles(incoming.payments, "payment", files);
    const filesByKey = collectFiles(req, receipts, payments);

    const result = runOrderCommit({
      userId: Number(userId),
      payload: {
        customerId: incoming.customerId,
        customerName: incoming.customerName,
        fromCurrency: incoming.fromCurrency,
        toCurrency: incoming.toCurrency,
        amountBuy: incoming.amountBuy,
        amountSell: incoming.amountSell,
        rate: incoming.rate,
        handlerId: incoming.handlerId,
        remarks: incoming.remarks,
        orderDate: incoming.orderDate,
        orderMode: incoming.orderMode,
        tagIds: incoming.tagIds,
        status: "saved",
        receipts,
        payments,
        serviceCharges: Array.isArray(incoming.serviceCharges) ? incoming.serviceCharges : [],
      },
      filesByKey,
    });

    res.status(201).json(orderDetails(result.id));
  } catch (error) {
    if (error instanceof OrderCommitError) {
      return res.status(error.status || 400).json({ message: error.message });
    }
    if (error.status) {
      return res.status(error.status).json({ message: error.message });
    }
    next(error);
  }
};

export const getAgentDraftOrder = (req, res, next) => {
  try {
    const details = orderDetails(req.params.id);
    if (!details) return res.status(404).json({ message: "Order not found" });
    res.json(details);
  } catch (error) {
    next(error);
  }
};
