import { db } from "../db.js";

const AUDIT_VERSION = 2;
const AMOUNT_EPSILON = 1e-6;

function roundAmount(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 1e8) / 1e8;
}

function amountsEqual(a, b) {
  return Math.abs(roundAmount(a) - roundAmount(b)) < AMOUNT_EPSILON;
}

function normalizeRemarks(value) {
  if (value == null) return null;
  const text = String(value).trim();
  return text === "" ? null : text;
}

function normalizeFundedFrom(value) {
  return value === "customer_balance" ? "customer_balance" : "cash";
}

function accountIdOrNull(value) {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function accountLabel(accountId) {
  const id = accountIdOrNull(accountId);
  if (!id) return null;
  const row = db.prepare("SELECT name FROM accounts WHERE id = ?").get(id);
  return row?.name || `#${id}`;
}

function loadConfirmedLines(orderId, tableName) {
  return db
    .prepare(
      `SELECT t.amount, t.accountId, t.fundedFrom, a.name as accountName
       FROM ${tableName} t
       LEFT JOIN accounts a ON a.id = t.accountId
       WHERE t.orderId = ? AND t.status = 'confirmed'
       ORDER BY t.id ASC;`,
    )
    .all(orderId)
    .map((row) => ({
      amount: roundAmount(row.amount),
      accountId: accountIdOrNull(row.accountId),
      accountName: row.accountName || null,
      fundedFrom: normalizeFundedFrom(row.fundedFrom),
    }));
}

function loadConfirmedServiceCharges(orderId) {
  return db
    .prepare(
      `SELECT sc.amount, sc.currencyCode, sc.accountId, sc.fundedFrom, a.name as accountName
       FROM order_service_charges sc
       LEFT JOIN accounts a ON a.id = sc.accountId
       WHERE sc.orderId = ? AND sc.status = 'confirmed'
       ORDER BY sc.id ASC;`,
    )
    .all(orderId)
    .map((row) => ({
      amount: roundAmount(row.amount),
      currencyCode: row.currencyCode || "",
      accountId: accountIdOrNull(row.accountId),
      accountName: row.accountName || null,
      fundedFrom: normalizeFundedFrom(row.fundedFrom),
    }));
}

export function loadOrderAuditSnapshot(orderId) {
  const order = db
    .prepare(
      `SELECT id, amountBuy, amountSell, fromCurrency, toCurrency, remarks
       FROM orders WHERE id = ?;`,
    )
    .get(orderId);
  if (!order) return null;

  const tags = db
    .prepare(
      `SELECT t.id, t.name
       FROM tags t
       INNER JOIN order_tag_assignments ota ON ota.tagId = t.id
       WHERE ota.orderId = ?
       ORDER BY t.name COLLATE NOCASE ASC, t.id ASC;`,
    )
    .all(orderId);

  return {
    v: AUDIT_VERSION,
    amountBuy: roundAmount(order.amountBuy),
    amountSell: roundAmount(order.amountSell),
    fromCurrency: order.fromCurrency || "",
    toCurrency: order.toCurrency || "",
    remarks: normalizeRemarks(order.remarks),
    tags: tags.map((tag) => ({ id: tag.id, name: tag.name })),
    receipts: loadConfirmedLines(orderId, "order_receipts"),
    payments: loadConfirmedLines(orderId, "order_payments"),
    serviceCharges: loadConfirmedServiceCharges(orderId),
  };
}

function lineSignature(line) {
  return [
    normalizeFundedFrom(line.fundedFrom),
    line.accountId == null ? "" : String(line.accountId),
    String(roundAmount(line.amount)),
    line.currencyCode || line.currency || "",
  ].join("|");
}

function linesEqual(before, after) {
  const left = (before || []).map(lineSignature).sort();
  const right = (after || []).map(lineSignature).sort();
  if (left.length !== right.length) return false;
  return left.every((value, index) => value === right[index]);
}

function tagIds(tags) {
  return (tags || [])
    .map((tag) => Number(tag.id))
    .filter((id) => Number.isFinite(id))
    .sort((a, b) => a - b);
}

function tagsEqual(before, after) {
  const left = tagIds(before);
  const right = tagIds(after);
  if (left.length !== right.length) return false;
  return left.every((id, index) => id === right[index]);
}

function displayLines(lines) {
  return (lines || [])
    .map((line) => ({
      amount: roundAmount(line.amount),
      currency: line.currencyCode || line.currency || "",
      accountId: accountIdOrNull(line.accountId),
      accountName: line.accountName || null,
      fundedFrom: normalizeFundedFrom(line.fundedFrom),
    }))
    .sort((a, b) => lineSignature(a).localeCompare(lineSignature(b)));
}

function diffLegacySnapshots(before, after) {
  const changes = [];
  const left = before || {};
  const right = after || {};

  if (Object.prototype.hasOwnProperty.call(left, "amountBuy") || Object.prototype.hasOwnProperty.call(right, "amountBuy")) {
    if (!amountsEqual(left.amountBuy, right.amountBuy)) {
      changes.push({
        field: "amountBuy",
        currency: right.fromCurrency || left.fromCurrency || "",
        before: roundAmount(left.amountBuy),
        after: roundAmount(right.amountBuy),
      });
    }
  }
  if (Object.prototype.hasOwnProperty.call(left, "amountSell") || Object.prototype.hasOwnProperty.call(right, "amountSell")) {
    if (!amountsEqual(left.amountSell, right.amountSell)) {
      changes.push({
        field: "amountSell",
        currency: right.toCurrency || left.toCurrency || "",
        before: roundAmount(left.amountSell),
        after: roundAmount(right.amountSell),
      });
    }
  }
  if (normalizeRemarks(left.remarks) !== normalizeRemarks(right.remarks)) {
    changes.push({
      field: "remarks",
      before: normalizeRemarks(left.remarks),
      after: normalizeRemarks(right.remarks),
    });
  }
  if (accountIdOrNull(left.buyAccountId) !== accountIdOrNull(right.buyAccountId)) {
    changes.push({
      field: "buyAccount",
      before: accountLabel(left.buyAccountId),
      after: accountLabel(right.buyAccountId),
    });
  }
  if (accountIdOrNull(left.sellAccountId) !== accountIdOrNull(right.sellAccountId)) {
    changes.push({
      field: "sellAccount",
      before: accountLabel(left.sellAccountId),
      after: accountLabel(right.sellAccountId),
    });
  }
  return changes;
}

export function diffOrderAuditSnapshots(before, after) {
  if (!before || !after) return [];
  if (before.v !== AUDIT_VERSION || after.v !== AUDIT_VERSION) {
    return diffLegacySnapshots(before, after);
  }

  const changes = [];
  if (!amountsEqual(before.amountBuy, after.amountBuy)) {
    changes.push({
      field: "amountBuy",
      currency: after.fromCurrency || before.fromCurrency || "",
      before: roundAmount(before.amountBuy),
      after: roundAmount(after.amountBuy),
    });
  }
  if (!amountsEqual(before.amountSell, after.amountSell)) {
    changes.push({
      field: "amountSell",
      currency: after.toCurrency || before.toCurrency || "",
      before: roundAmount(before.amountSell),
      after: roundAmount(after.amountSell),
    });
  }
  if ((before.remarks || null) !== (after.remarks || null)) {
    changes.push({
      field: "remarks",
      before: before.remarks || null,
      after: after.remarks || null,
    });
  }
  if (!tagsEqual(before.tags, after.tags)) {
    changes.push({
      field: "tags",
      before: (before.tags || []).map((tag) => tag.name),
      after: (after.tags || []).map((tag) => tag.name),
    });
  }
  if (!linesEqual(before.receipts, after.receipts)) {
    changes.push({
      field: "receipts",
      currency: after.fromCurrency || before.fromCurrency || "",
      before: displayLines(before.receipts),
      after: displayLines(after.receipts),
    });
  }
  if (!linesEqual(before.payments, after.payments)) {
    changes.push({
      field: "payments",
      currency: after.toCurrency || before.toCurrency || "",
      before: displayLines(before.payments),
      after: displayLines(after.payments),
    });
  }
  if (!linesEqual(before.serviceCharges, after.serviceCharges)) {
    changes.push({
      field: "serviceCharges",
      before: displayLines(before.serviceCharges),
      after: displayLines(after.serviceCharges),
    });
  }
  return changes;
}

function insertOrderAuditRow(orderId, userId, before, after) {
  db.prepare(
    `INSERT INTO order_changes (orderId, changedBy, changedAt, beforeJson, afterJson)
     VALUES (?, ?, ?, ?, ?);`,
  ).run(
    orderId,
    userId || null,
    new Date().toISOString(),
    JSON.stringify(before),
    JSON.stringify(after),
  );
}

function isCompletedOrder(orderId) {
  const order = db.prepare("SELECT status FROM orders WHERE id = ?;").get(orderId);
  return order?.status === "completed";
}

/**
 * Remember the completed order's tracked fields before a mutation.
 * Returns true only when this call created the pending snapshot.
 * A later step of the same edit leaves the existing snapshot in place.
 */
export function openCompletedOrderAudit(orderId, userId) {
  const id = Number(orderId);
  if (!Number.isFinite(id) || id <= 0) return false;
  if (!isCompletedOrder(id)) return false;
  const existing = db.prepare("SELECT 1 FROM order_audit_pending WHERE orderId = ?;").get(id);
  if (existing) return false;
  const snapshot = loadOrderAuditSnapshot(id);
  if (!snapshot) return false;
  db.prepare(
    `INSERT INTO order_audit_pending (orderId, changedBy, startedAt, beforeJson)
     VALUES (?, ?, ?, ?);`,
  ).run(id, userId || null, new Date().toISOString(), JSON.stringify(snapshot));
  return true;
}

/** Write one history row when the tracked fields differ, then clear the pending snapshot. */
export function commitCompletedOrderAudit(orderId) {
  const id = Number(orderId);
  if (!Number.isFinite(id) || id <= 0) return false;
  const pending = db.prepare("SELECT * FROM order_audit_pending WHERE orderId = ?;").get(id);
  if (!pending) return false;
  let before = null;
  try {
    before = JSON.parse(pending.beforeJson);
  } catch {
    before = null;
  }
  const after = loadOrderAuditSnapshot(id);
  db.prepare("DELETE FROM order_audit_pending WHERE orderId = ?;").run(id);
  if (!before || !after) return false;
  const changes = diffOrderAuditSnapshots(before, after);
  if (changes.length === 0) return false;
  insertOrderAuditRow(id, pending.changedBy, before, after);
  return true;
}

export function commitOpenedOrderAudit(orderId, opened) {
  if (opened) commitCompletedOrderAudit(orderId);
}

/**
 * Record tag-only changes on completed orders.
 * An edit that is already in progress keeps its own pending snapshot and will include the tags.
 */
export function withCompletedOrderTagAudit(orderIds, userId, mutate) {
  const tracked = [];
  for (const rawId of orderIds || []) {
    const id = Number(rawId);
    if (!Number.isFinite(id) || id <= 0) continue;
    if (!isCompletedOrder(id)) continue;
    const pending = db.prepare("SELECT 1 FROM order_audit_pending WHERE orderId = ?;").get(id);
    if (pending) continue;
    const before = loadOrderAuditSnapshot(id);
    if (before) tracked.push({ id, before });
  }

  const result = mutate();

  for (const { id, before } of tracked) {
    const after = loadOrderAuditSnapshot(id);
    if (!after) continue;
    if (diffOrderAuditSnapshots(before, after).length === 0) continue;
    insertOrderAuditRow(id, userId, before, after);
  }
  return result;
}

export function listOrderAuditEntries(orderId) {
  const rows = db
    .prepare(
      `SELECT oc.id, oc.orderId, oc.changedBy, oc.changedAt, oc.beforeJson, oc.afterJson,
              u.name as changedByName
       FROM order_changes oc
       LEFT JOIN users u ON u.id = oc.changedBy
       WHERE oc.orderId = ?
       ORDER BY oc.changedAt DESC, oc.id DESC;`,
    )
    .all(orderId);

  const entries = [];
  for (const row of rows) {
    let before = null;
    let after = null;
    try {
      before = row.beforeJson ? JSON.parse(row.beforeJson) : null;
      after = row.afterJson ? JSON.parse(row.afterJson) : null;
    } catch {
      continue;
    }
    const changes = diffOrderAuditSnapshots(before, after);
    if (changes.length === 0) continue;
    entries.push({
      id: row.id,
      orderId: row.orderId,
      changedBy: row.changedBy,
      changedByName: row.changedByName || null,
      changedAt: row.changedAt,
      changes,
    });
  }
  return entries;
}
