import { db } from "../db.js";
import {
  saveFile,
  deleteFile,
  generateOrderReceiptFilename,
  generateOrderPaymentFilename,
  normalizeStoredImagePath,
} from "../utils/fileStorage.js";
import { getUserIdFromHeader } from "../utils/auth.js";
import { suspendedHandlerBlock } from "../utils/userAuth.js";
import { createNotification } from "./notification/notificationService.js";
import {
  getUserPermissions,
  isAdmin,
  canEditAnyOrder,
  orderRequiresApproval,
  ORDER_APPROVAL_REQUIRED_MESSAGE,
} from "../utils/orderPermissions.js";
import { isAccountAllowedForUser } from "../utils/accountAccess.js";
import { scheduleCacheSync } from "./cacheSyncBroadcast.js";
import { isAccountDormant } from "../utils/accountDormant.js";
import { syncCustomerLedgerForCompletedOrder } from "./customerLedgerOrders.js";
import { assertAllocatableBalance, assertAllocatableOwed } from "./customerLedgerAccounts.js";
import {
  isCustomerBalanceFunded,
  normalizeReceiptFundedFrom,
  RECEIPT_FUNDED_CUSTOMER_BALANCE,
} from "../utils/orderReceiptFunding.js";
import { isLedgerSwapOrder, normalizeOrderMode, ORDER_MODE_LEDGER_SWAP } from "../utils/orderMode.js";
import { openCompletedOrderAudit, commitCompletedOrderAudit } from "./orderAudit.js";

const AMOUNT_TOLERANCE = 2;
const MONEY_EPSILON = 1e-6;

export class OrderCommitError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function fail(status, message) {
  throw new OrderCommitError(status, message);
}

function sameNumber(a, b) {
  const na = Number(a);
  const nb = Number(b);
  const aOk = Number.isFinite(na);
  const bOk = Number.isFinite(nb);
  if (!aOk && !bOk) return true;
  if (!aOk || !bOk) return false;
  return Math.abs(na - nb) < MONEY_EPSILON;
}

function normText(value) {
  if (value == null) return null;
  const text = String(value).trim();
  return text ? text : null;
}

function accountIdOrNull(value) {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function sameIdSet(left, right) {
  const a = [...left].map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0).sort((x, y) => x - y);
  const b = [...right].map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0).sort((x, y) => x - y);
  if (a.length !== b.length) return false;
  return a.every((id, index) => id === b[index]);
}

function sameMinute(a, b) {
  if (!a && !b) return true;
  const da = new Date(a).getTime();
  const db = new Date(b).getTime();
  if (!Number.isFinite(da) || !Number.isFinite(db)) return false;
  return Math.abs(da - db) < 60 * 1000;
}

function fundingFor(order, fundedFromRaw) {
  if (isLedgerSwapOrder(order)) return RECEIPT_FUNDED_CUSTOMER_BALANCE;
  return normalizeReceiptFundedFrom(fundedFromRaw);
}

function assertAccountAllowed(userId, scope, accountId) {
  if (!accountId) return;
  if (!isAccountAllowedForUser(userId, scope, accountId)) {
    fail(403, "You do not have access to use this account");
  }
}

function assertAccountUsable(accountId, expectedCurrency, previousAccountId) {
  const account = db.prepare("SELECT id, currencyCode, dormant FROM accounts WHERE id = ?").get(accountId);
  if (!account) fail(400, "Account not found");
  if ((account.currencyCode || "").toUpperCase() !== (expectedCurrency || "").toUpperCase()) {
    fail(400, "Account currency does not match the line currency");
  }
  if (Number(accountId) !== Number(previousAccountId) && isAccountDormant(accountId)) {
    fail(400, "This account is dormant and cannot be used");
  }
  return account;
}

function adjustAccount(accountId, delta, txType, amount, description) {
  db.prepare("UPDATE accounts SET balance = balance + ? WHERE id = ?;").run(delta, accountId);
  db.prepare(
    `INSERT INTO account_transactions (accountId, type, amount, description, createdAt)
     VALUES (?, ?, ?, ?, ?);`,
  ).run(accountId, txType, amount, description, new Date().toISOString());
}

function applyReceiptCash(accountId, amount, orderId) {
  adjustAccount(accountId, amount, "add", amount, `Order #${orderId} - Receipt from customer`);
}

function reverseReceiptCash(row, orderId) {
  const amount = Number(row.amount);
  adjustAccount(row.accountId, -amount, "subtract", amount, `Order #${orderId} - Receipt reversed (order edited)`);
}

function applyPaymentCash(accountId, amount, orderId) {
  adjustAccount(accountId, -amount, "withdraw", amount, `Order #${orderId} - Payment to customer`);
}

function reversePaymentCash(row, orderId) {
  const amount = Number(row.amount);
  adjustAccount(row.accountId, amount, "add", amount, `Order #${orderId} - Payment reversed (order edited)`);
}

function applyServiceChargeCash(row, orderId) {
  if (isCustomerBalanceFunded(row) || !row.accountId) return;
  const amount = Number(row.amount);
  if (!Number.isFinite(amount) || amount === 0) return;
  if (amount > 0) {
    adjustAccount(row.accountId, amount, "add", amount, `Order #${orderId} - Service charge`);
  } else {
    const absAmount = Math.abs(amount);
    adjustAccount(row.accountId, -absAmount, "withdraw", absAmount, `Order #${orderId} - Service charge borne by company`);
  }
}

function reverseServiceChargeCash(row, orderId) {
  if (isCustomerBalanceFunded(row) || !row.accountId) return;
  const amount = Number(row.amount);
  if (!Number.isFinite(amount) || amount === 0) return;
  if (amount > 0) {
    adjustAccount(row.accountId, -amount, "withdraw", amount, `Order #${orderId} - Reversal of service charge (edit)`);
  } else {
    const absAmount = Math.abs(amount);
    adjustAccount(row.accountId, absAmount, "add", absAmount, `Order #${orderId} - Reversal of service charge (edit)`);
  }
}

function cashApplied(row) {
  return Boolean(row && row.status === "confirmed" && !isCustomerBalanceFunded(row) && row.accountId);
}

function storeImage(file, orderId, kind) {
  if (!file) return null;
  const filename =
    kind === "payment"
      ? generateOrderPaymentFilename(orderId, file.mimetype, file.originalname)
      : generateOrderReceiptFilename(orderId, file.mimetype, file.originalname);
  return saveFile(file.buffer, filename, "order");
}

function rememberFile(path, bucket) {
  if (!path || path === "OTC_NO_IMAGE" || String(path).startsWith("data:")) return;
  bucket.push(normalizeStoredImagePath(path) || path);
}

/** Keep the file if any receipt or payment row still points at it. */
function imagePathStillUsed(filePath) {
  const relative = normalizeStoredImagePath(filePath);
  if (!relative || relative === "OTC_NO_IMAGE" || String(relative).startsWith("data:")) return true;
  const rows = db
    .prepare(
      `SELECT imagePath FROM order_receipts
       WHERE imagePath IS NOT NULL AND imagePath != '' AND imagePath != 'OTC_NO_IMAGE'
       UNION ALL
       SELECT imagePath FROM order_payments
       WHERE imagePath IS NOT NULL AND imagePath != '' AND imagePath != 'OTC_NO_IMAGE';`,
    )
    .all();
  return rows.some((row) => normalizeStoredImagePath(row.imagePath) === relative);
}

/**
 * Create or update an order, its tags, receipts, payments, and service charges in one transaction.
 * Profits are left as they are. Unchanged lines are not rewritten.
 */
export function runOrderCommit({ userId, payload, filesByKey }) {
  const createdFiles = [];
  const filesToDelete = [];
  try {
    const result = db.transaction(() =>
      commitInTransaction({ userId, payload, filesByKey, createdFiles, filesToDelete }),
    )();
    for (const path of filesToDelete) {
      try {
        if (imagePathStillUsed(path)) continue;
        deleteFile(path);
      } catch (error) {
        console.error("[orderCommit] file delete failed:", error);
      }
    }
    notifyAfterCommit(result);
    return result;
  } catch (error) {
    for (const path of createdFiles) {
      try {
        deleteFile(path);
      } catch {
        /* the database change was rolled back; leftover files are unused */
      }
    }
    throw error;
  }
}

function commitInTransaction({ userId, payload, filesByKey, createdFiles, filesToDelete }) {
  const targetStatus = payload.status === "completed" ? "completed" : payload.status === "saved" ? "saved" : null;
  if (!targetStatus) fail(400, "Status must be saved or completed");

  const permissions = getUserPermissions(userId);
  const userCanEditAny = isAdmin(permissions) || canEditAnyOrder(permissions);
  const existingId = payload.id != null && payload.id !== "" ? Number(payload.id) : null;
  if (payload.id != null && payload.id !== "" && !Number.isInteger(existingId)) {
    fail(400, "Order ID is invalid");
  }

  if (!existingId && !isAdmin(permissions) && !permissions?.actions?.createOrder) {
    fail(403, "You do not have permission to create orders");
  }

  if (targetStatus === "completed" && orderRequiresApproval(permissions)) {
    fail(403, ORDER_APPROVAL_REQUIRED_MESSAGE);
  }

  const customerId = resolveCustomerId(payload, existingId);
  const fromCurrency = String(payload.fromCurrency || "").trim();
  const toCurrency = String(payload.toCurrency || "").trim();
  if (!fromCurrency || !toCurrency) fail(400, "Currency pair is required");

  const amountBuy = Number(payload.amountBuy || 0);
  const amountSell = Number(payload.amountSell || 0);
  const rate = Number(payload.rate || 0);
  if (!Number.isFinite(amountBuy) || !Number.isFinite(amountSell) || !Number.isFinite(rate)) {
    fail(400, "Amounts and rate must be numbers");
  }

  const orderMode = normalizeOrderMode(payload.orderMode);
  const handlerId = payload.handlerId != null && payload.handlerId !== "" ? Number(payload.handlerId) : null;
  const remarks = normText(payload.remarks);
  const orderDate = payload.orderDate ? new Date(payload.orderDate).toISOString() : new Date().toISOString();
  if (!Number.isFinite(new Date(orderDate).getTime())) fail(400, "Order date is invalid");

  let order;
  let created = false;
  if (!existingId) {
    const handlerBlock = suspendedHandlerBlock(handlerId, undefined);
    if (handlerBlock) fail(handlerBlock.status, handlerBlock.message);
    const nowIso = new Date().toISOString();
    const inserted = db
      .prepare(
        `INSERT INTO orders (
           customerId, fromCurrency, toCurrency, amountBuy, amountSell, rate, status,
           handlerId, buyAccountId, sellAccountId, orderType,
           createdBy, createdAt, orderDate, orderMode
         ) VALUES (
           @customerId, @fromCurrency, @toCurrency, @amountBuy, @amountSell, @rate, 'saved',
           @handlerId, NULL, NULL, NULL,
           @createdBy, @createdAt, @orderDate, @orderMode
         );`,
      )
      .run({
        customerId,
        fromCurrency,
        toCurrency,
        amountBuy,
        amountSell,
        rate,
        handlerId,
        createdBy: userId,
        createdAt: nowIso,
        orderDate,
        orderMode,
      });
    order = db.prepare("SELECT * FROM orders WHERE id = ?").get(inserted.lastInsertRowid);
    created = true;
  } else {
    order = db.prepare("SELECT * FROM orders WHERE id = ?").get(existingId);
    if (!order) fail(404, "Order not found");
    if (order.status === "cancelled") fail(400, "Cancelled orders cannot be edited");
    if (order.status === "completed" && targetStatus === "saved") {
      fail(400, "This order is already completed. Use Complete order to save changes.");
    }
    const handlerBlock = suspendedHandlerBlock(handlerId, order.handlerId);
    if (handlerBlock) fail(handlerBlock.status, handlerBlock.message);
  }

  const editingCompleted = !created && order.status === "completed";
  if (editingCompleted) openCompletedOrderAudit(order.id, userId);

  const nextFrom = fromCurrency;
  const nextTo = toCurrency;
  const coreChanged =
    Number(order.customerId) !== Number(customerId) ||
    order.fromCurrency !== nextFrom ||
    order.toCurrency !== nextTo ||
    !sameNumber(order.amountBuy, amountBuy) ||
    !sameNumber(order.amountSell, amountSell) ||
    !sameNumber(order.rate, rate) ||
    normalizeOrderMode(order.orderMode) !== orderMode;

  if (editingCompleted && coreChanged && !userCanEditAny) {
    fail(400, "Core fields can only be edited when order status is Saved");
  }

  const header = {
    customerId,
    fromCurrency: nextFrom,
    toCurrency: nextTo,
    amountBuy,
    amountSell,
    rate,
    handlerId,
    remarks,
    orderDate,
    orderMode,
  };
  const previous = { ...order };

  const receipts = Array.isArray(payload.receipts) ? payload.receipts : [];
  const payments = Array.isArray(payload.payments) ? payload.payments : [];
  const serviceCharges = Array.isArray(payload.serviceCharges) ? payload.serviceCharges : [];

  if (targetStatus === "completed") {
    const receiptTotal = receipts.reduce((sum, line) => sum + (Number(line.amount) || 0), 0);
    const paymentTotal = payments.reduce((sum, line) => sum + (Number(line.amount) || 0), 0);
    if (Math.abs(receiptTotal - amountBuy) > AMOUNT_TOLERANCE) {
      fail(400, `Receipt total (${receiptTotal.toFixed(2)}) must match Amount Buy (${amountBuy.toFixed(2)})`);
    }
    if (Math.abs(paymentTotal - amountSell) > AMOUNT_TOLERANCE) {
      fail(400, `Payment total (${paymentTotal.toFixed(2)}) must match Amount Sell (${amountSell.toFixed(2)})`);
    }
    if (receipts.length === 0 || payments.length === 0) {
      fail(400, "A completed order needs at least one receipt line and one payment line");
    }
  }

  const affected = new Set();
  const orderView = { ...order, ...header, customerId };

  const firstReceiptAccount = syncFundingLines({
    kind: "receipt",
    table: "order_receipts",
    order: orderView,
    previousOrder: previous,
    lines: receipts,
    targetStatus,
    userId,
    filesByKey,
    createdFiles,
    filesToDelete,
    affected,
    currency: nextFrom,
  });
  const firstPaymentAccount = syncFundingLines({
    kind: "payment",
    table: "order_payments",
    order: orderView,
    previousOrder: previous,
    lines: payments,
    targetStatus,
    userId,
    filesByKey,
    createdFiles,
    filesToDelete,
    affected,
    currency: nextTo,
  });
  syncServiceCharges({
    order: orderView,
    previousOrder: previous,
    lines: serviceCharges,
    targetStatus,
    userId,
    affected,
  });

  const buyAccountId = orderMode === ORDER_MODE_LEDGER_SWAP ? null : firstReceiptAccount;
  const sellAccountId = orderMode === ORDER_MODE_LEDGER_SWAP ? null : firstPaymentAccount;

  const assignments = [];
  const params = { id: order.id };
  const setIfChanged = (column, next, same) => {
    if (same) return;
    assignments.push(`${column} = @${column}`);
    params[column] = next;
  };
  setIfChanged("customerId", customerId, Number(order.customerId) === Number(customerId));
  setIfChanged("fromCurrency", nextFrom, order.fromCurrency === nextFrom);
  setIfChanged("toCurrency", nextTo, order.toCurrency === nextTo);
  setIfChanged("amountBuy", amountBuy, sameNumber(order.amountBuy, amountBuy));
  setIfChanged("amountSell", amountSell, sameNumber(order.amountSell, amountSell));
  setIfChanged("rate", rate, sameNumber(order.rate, rate));
  setIfChanged("handlerId", handlerId, Number(order.handlerId || 0) === Number(handlerId || 0));
  setIfChanged("remarks", remarks, normText(order.remarks) === remarks);
  setIfChanged("orderDate", orderDate, sameMinute(order.orderDate || order.createdAt, orderDate));
  setIfChanged("orderMode", orderMode, normalizeOrderMode(order.orderMode) === orderMode);
  setIfChanged("buyAccountId", buyAccountId, Number(order.buyAccountId || 0) === Number(buyAccountId || 0));
  setIfChanged("sellAccountId", sellAccountId, Number(order.sellAccountId || 0) === Number(sellAccountId || 0));
  setIfChanged("status", targetStatus, order.status === targetStatus);
  if (assignments.length > 0) {
    db.prepare(`UPDATE orders SET ${assignments.join(", ")} WHERE id = @id;`).run(params);
  }

  syncTags(order.id, payload.tagIds);

  if (editingCompleted) commitCompletedOrderAudit(order.id);
  if (targetStatus === "completed") {
    syncCustomerLedgerForCompletedOrder(order.id, userId);
  }

  return {
    id: Number(order.id),
    customerId: Number(customerId),
    status: targetStatus,
    created,
    completedNow: targetStatus === "completed" && previous.status !== "completed",
    affectedAccountIds: [...affected],
    actorUserId: userId,
  };
}

function resolveCustomerId(payload, existingId) {
  let customerId = payload.customerId != null && payload.customerId !== "" ? Number(payload.customerId) : null;
  const rawName = payload.customerName != null ? String(payload.customerName).trim() : "";
  if ((!customerId || Number.isNaN(customerId)) && rawName) {
    const existingCustomer = db
      .prepare("SELECT id FROM customers WHERE LOWER(TRIM(name)) = LOWER(?) LIMIT 1")
      .get(rawName);
    if (existingCustomer) customerId = existingCustomer.id;
    else if (!existingId) {
      const inserted = db.prepare("INSERT INTO customers (name) VALUES (?)").run(rawName);
      customerId = inserted.lastInsertRowid;
    }
  }
  if (!customerId || Number.isNaN(customerId)) fail(400, "Customer name or customer ID is required");
  const row = db.prepare("SELECT id FROM customers WHERE id = ?").get(customerId);
  if (!row) fail(400, "Customer not found");
  return Number(customerId);
}

function syncTags(orderId, tagIds) {
  if (!Array.isArray(tagIds)) return;
  const current = db.prepare("SELECT tagId FROM order_tag_assignments WHERE orderId = ?").all(orderId).map((row) => row.tagId);
  if (sameIdSet(current, tagIds)) return;
  db.prepare("DELETE FROM order_tag_assignments WHERE orderId = ?").run(orderId);
  const insert = db.prepare("INSERT INTO order_tag_assignments (orderId, tagId) VALUES (?, ?)");
  for (const tagId of tagIds) {
    const id = Number(tagId);
    if (!Number.isInteger(id) || id <= 0) continue;
    const tag = db.prepare("SELECT id FROM tags WHERE id = ?").get(id);
    if (!tag) continue;
    try {
      insert.run(orderId, id);
    } catch {
      /* ignore a duplicate assignment */
    }
  }
}

function syncFundingLines({
  kind,
  table,
  order,
  previousOrder,
  lines,
  targetStatus,
  userId,
  filesByKey,
  createdFiles,
  filesToDelete,
  affected,
  currency,
}) {
  const existing = db.prepare(`SELECT * FROM ${table} WHERE orderId = ?`).all(order.id);
  const byId = new Map(existing.map((row) => [Number(row.id), row]));
  const seen = new Set();
  const willConfirm = targetStatus === "completed";
  const currencyChanged = previousOrder.fromCurrency !== order.fromCurrency || previousOrder.toCurrency !== order.toCurrency;
  let firstCashAccount = null;

  for (const line of lines) {
    const amount = Number(line.amount);
    if (!Number.isFinite(amount) || amount <= 0) fail(400, `${kind === "receipt" ? "Receipt" : "Payment"} amount must be positive`);
    const fundedFrom = fundingFor(order, line.fundedFrom);
    const isCof = fundedFrom === RECEIPT_FUNDED_CUSTOMER_BALANCE;
    const lineId = line.id != null && line.id !== "" ? Number(line.id) : null;
    const current = lineId ? byId.get(lineId) : null;
    if (lineId && (!current || Number(current.orderId) !== Number(order.id))) {
      fail(400, `${kind === "receipt" ? "Receipt" : "Payment"} does not belong to this order`);
    }
    if (lineId) seen.add(lineId);

    const accountId = isCof ? null : accountIdOrNull(line.accountId);
    if (!isCof && !accountId) {
      fail(400, `${kind === "receipt" ? "Cash receipt" : "Cash payment"} lines need a company account`);
    }
    if (accountId) {
      assertAccountUsable(accountId, currency, current?.accountId);
      if (!current || Number(current.accountId) !== accountId) {
        assertAccountAllowed(userId, "order.account", accountId);
      }
    }
    if (isCof && !order.customerId) fail(400, "Order must have a customer to use prepaid balance");

    if (willConfirm && isCof && !(kind === "payment" && isLedgerSwapOrder(order))) {
      const sameBucket =
        current &&
        current.status === "confirmed" &&
        isCustomerBalanceFunded(current) &&
        !currencyChanged;
      try {
        if (previousOrder.status === "completed" && sameBucket) {
          const extra = amount - Number(current.amount);
          if (extra > 0.01) {
            if (kind === "receipt") assertAllocatableBalance(order.customerId, currency, extra);
            else assertAllocatableOwed(order.customerId, currency, extra);
          }
        } else if (kind === "receipt") {
          assertAllocatableBalance(order.customerId, currency, amount, current?.id ?? null);
        } else {
          assertAllocatableOwed(order.customerId, currency, amount, current?.id ?? null);
        }
      } catch (error) {
        if (error.status) fail(error.status, error.message);
        throw error;
      }
    }

    const uploaded = line.fileKey ? filesByKey.get(String(line.fileKey)) : null;
    let imagePath = current?.imagePath || "OTC_NO_IMAGE";
    if (uploaded) {
      imagePath = storeImage(uploaded, order.id, kind);
      createdFiles.push(imagePath);
      if (current) rememberFile(current.imagePath, filesToDelete);
    }

    const nextStatus = willConfirm ? "confirmed" : "draft";
    if (!current) {
      db.prepare(
        `INSERT INTO ${table} (orderId, imagePath, amount, accountId, status, fundedFrom, createdAt)
         VALUES (?, ?, ?, ?, ?, ?, ?);`,
      ).run(order.id, imagePath, amount, accountId, nextStatus, fundedFrom, new Date().toISOString());
      if (willConfirm && accountId) {
        if (kind === "receipt") applyReceiptCash(accountId, amount, order.id);
        else applyPaymentCash(accountId, amount, order.id);
        affected.add(accountId);
      }
    } else {
      const finChanged =
        !sameNumber(current.amount, amount) ||
        Number(current.accountId || 0) !== Number(accountId || 0) ||
        normalizeReceiptFundedFrom(isLedgerSwapOrder(order) ? RECEIPT_FUNDED_CUSTOMER_BALANCE : current.fundedFrom) !==
          fundedFrom;
      const imageChanged = imagePath !== current.imagePath;
      const statusChanged = current.status !== nextStatus;
      if (finChanged || imageChanged || statusChanged) {
        if (cashApplied(current) && (finChanged || !willConfirm)) {
          if (kind === "receipt") reverseReceiptCash(current, order.id);
          else reversePaymentCash(current, order.id);
          affected.add(Number(current.accountId));
        }
        db.prepare(
          `UPDATE ${table}
             SET amount = ?, accountId = ?, fundedFrom = ?, imagePath = ?, status = ?
           WHERE id = ?;`,
        ).run(amount, accountId, fundedFrom, imagePath, nextStatus, current.id);
        if (willConfirm && accountId && (finChanged || current.status !== "confirmed")) {
          if (kind === "receipt") applyReceiptCash(accountId, amount, order.id);
          else applyPaymentCash(accountId, amount, order.id);
          affected.add(accountId);
        }
      }
    }

    if (accountId && firstCashAccount == null) firstCashAccount = accountId;
  }

  for (const row of existing) {
    if (seen.has(Number(row.id))) continue;
    if (cashApplied(row)) {
      if (kind === "receipt") reverseReceiptCash(row, order.id);
      else reversePaymentCash(row, order.id);
      affected.add(Number(row.accountId));
    }
    rememberFile(row.imagePath, filesToDelete);
    db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(row.id);
  }

  return firstCashAccount;
}

function syncServiceCharges({ order, previousOrder, lines, targetStatus, userId, affected }) {
  const existing = db.prepare("SELECT * FROM order_service_charges WHERE orderId = ?").all(order.id);
  const byId = new Map(existing.map((row) => [Number(row.id), row]));
  const seen = new Set();
  const willConfirm = targetStatus === "completed";

  for (const line of lines) {
    const amount = Number(line.amount);
    if (!Number.isFinite(amount) || amount === 0) fail(400, "Service charge amount must be a non-zero number");
    const currencyCode = String(line.currencyCode || "").trim();
    if (!currencyCode) fail(400, "Service charge currency is required");
    const fundedFrom = normalizeReceiptFundedFrom(line.fundedFrom);
    const isCof = fundedFrom === RECEIPT_FUNDED_CUSTOMER_BALANCE;
    const lineId = line.id != null && line.id !== "" ? Number(line.id) : null;
    const current = lineId ? byId.get(lineId) : null;
    if (lineId && (!current || Number(current.orderId) !== Number(order.id))) {
      fail(400, "Service charge does not belong to this order");
    }
    if (lineId) seen.add(lineId);

    const accountId = isCof ? null : accountIdOrNull(line.accountId);
    if (!isCof && !accountId) fail(400, "Cash service charge lines need an account");
    if (isCof && !order.customerId) fail(400, "Order must have a customer to use prepaid balance");
    if (accountId) {
      assertAccountUsable(accountId, currencyCode, current?.accountId);
      if (!current || Number(current.accountId) !== accountId) {
        assertAccountAllowed(userId, "serviceCharge.account", accountId);
      }
    }

    if (willConfirm && isCof) {
      const sameBucket =
        current &&
        current.status === "confirmed" &&
        isCustomerBalanceFunded(current) &&
        current.currencyCode === currencyCode;
      try {
        if (previousOrder.status === "completed" && sameBucket) {
          const extra = amount - Number(current.amount);
          if (extra > 0.01) assertAllocatableBalance(order.customerId, currencyCode, extra);
        } else {
          assertAllocatableBalance(order.customerId, currencyCode, amount, null, current?.id ?? null);
        }
      } catch (error) {
        if (error.status) fail(error.status, error.message);
        throw error;
      }
    }

    const nextStatus = willConfirm ? "confirmed" : "draft";
    const nextRow = { accountId, amount, fundedFrom, currencyCode, status: nextStatus };
    if (!current) {
      db.prepare(
        `INSERT INTO order_service_charges (orderId, amount, currencyCode, accountId, status, fundedFrom, createdAt)
         VALUES (?, ?, ?, ?, ?, ?, ?);`,
      ).run(order.id, amount, currencyCode, accountId, nextStatus, fundedFrom, new Date().toISOString());
      if (willConfirm) {
        applyServiceChargeCash(nextRow, order.id);
        if (accountId) affected.add(accountId);
      }
    } else {
      const finChanged =
        !sameNumber(current.amount, amount) ||
        Number(current.accountId || 0) !== Number(accountId || 0) ||
        normalizeReceiptFundedFrom(current.fundedFrom) !== fundedFrom ||
        (current.currencyCode || "") !== currencyCode;
      const statusChanged = current.status !== nextStatus;
      if (finChanged || statusChanged) {
        if (cashApplied(current) && (finChanged || !willConfirm)) {
          reverseServiceChargeCash(current, order.id);
          affected.add(Number(current.accountId));
        }
        db.prepare(
          `UPDATE order_service_charges
             SET amount = ?, currencyCode = ?, accountId = ?, fundedFrom = ?, status = ?
           WHERE id = ?;`,
        ).run(amount, currencyCode, accountId, fundedFrom, nextStatus, current.id);
        if (willConfirm && (finChanged || current.status !== "confirmed")) {
          applyServiceChargeCash(nextRow, order.id);
          if (accountId) affected.add(accountId);
        }
      }
    }
  }

  for (const row of existing) {
    if (seen.has(Number(row.id))) continue;
    if (cashApplied(row)) {
      reverseServiceChargeCash(row, order.id);
      affected.add(Number(row.accountId));
    }
    db.prepare("DELETE FROM order_service_charges WHERE id = ?").run(row.id);
  }
}

function notifyAfterCommit(result) {
  scheduleCacheSync({
    scopes: result.affectedAccountIds.length
      ? ["orders", "profitCalculations", "accounts"]
      : ["orders", "profitCalculations"],
    orderId: result.id,
    accountIds: result.affectedAccountIds.length ? result.affectedAccountIds : undefined,
  });

  if (!result.created && !result.completedNow) return;

  const actor = db.prepare("SELECT name FROM users WHERE id = ?").get(result.actorUserId);
  const customer = db.prepare("SELECT name FROM customers WHERE id = ?").get(result.customerId);
  const users = db.prepare("SELECT id FROM users").all().map((row) => row.id);
  const label = customer?.name || "Customer";
  const who = actor?.name || "User";
  const completed = result.completedNow;

  createNotification({
    userId: users,
    type: completed ? "order_completed" : "order_created",
    title: completed ? "Order Completed" : "New Order Created",
    message: completed
      ? `Order #${result.id} - ${label} has been completed by ${who}`
      : `Order #${result.id} created by ${who} - ${label}`,
    entityType: "order",
    entityId: result.id,
    actionUrl: "/orders",
  }).catch((error) => console.error("[orderCommit] notification failed:", error));
}

export const commitOrder = (req, res, next) => {
  try {
    const userId = getUserIdFromHeader(req);
    if (!userId) return res.status(401).json({ message: "User ID is required" });

    let payload = req.body || {};
    if (typeof payload.payload === "string") {
      try {
        payload = JSON.parse(payload.payload);
      } catch {
        return res.status(400).json({ message: "Invalid order payload" });
      }
    }

    const filesByKey = new Map();
    for (const file of req.files || []) {
      if (typeof file.fieldname === "string" && file.fieldname.startsWith("file:")) {
        filesByKey.set(file.fieldname.slice("file:".length), file);
      }
    }

    const result = runOrderCommit({ userId: Number(userId), payload, filesByKey });
    res.status(result.created ? 201 : 200).json(result);
  } catch (error) {
    if (error instanceof OrderCommitError) {
      return res.status(error.status || 400).json({ message: error.message });
    }
    next(error);
  }
};
