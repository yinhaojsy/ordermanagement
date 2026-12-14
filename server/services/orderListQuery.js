import { db } from "../db.js";
import { getAllowedAccountIdsForUser } from "../utils/accountAccess.js";
import { convertCurrency } from "../utils/currencyConversion.js";

const COF_ACCOUNT_LABEL = "COF";
const IN_CHUNK = 400;

function appendOrderAccountSearchFilter(conditions, params, searchRaw) {
  const q = String(searchRaw || "").trim().toLowerCase();
  if (!q) return;
  params.accountSearch = `%${q}%`;

  const COF_LABEL = "cof";
  const matchCof = COF_LABEL.includes(q) || q.includes(COF_LABEL);

  const parts = [
    `EXISTS (
      SELECT 1 FROM order_receipts r
      INNER JOIN accounts a ON a.id = r.accountId
      WHERE r.orderId = o.id AND lower(a.name) LIKE @accountSearch
    )`,
    `EXISTS (
      SELECT 1 FROM order_payments p
      INNER JOIN accounts a ON a.id = p.accountId
      WHERE p.orderId = o.id AND lower(a.name) LIKE @accountSearch
    )`,
    `EXISTS (
      SELECT 1 FROM order_service_charges sc
      INNER JOIN accounts a ON a.id = sc.accountId
      WHERE sc.orderId = o.id AND lower(a.name) LIKE @accountSearch
    )`,
    `EXISTS (
      SELECT 1 FROM order_profits op
      INNER JOIN accounts a ON a.id = op.accountId
      WHERE op.orderId = o.id AND lower(a.name) LIKE @accountSearch
    )`,
    `EXISTS (
      SELECT 1 FROM accounts ba
      WHERE ba.id = o.buyAccountId AND lower(ba.name) LIKE @accountSearch
    )`,
    `EXISTS (
      SELECT 1 FROM accounts sa
      WHERE sa.id = o.sellAccountId AND lower(sa.name) LIKE @accountSearch
    )`,
  ];

  if (matchCof) {
    parts.push(
      `EXISTS (SELECT 1 FROM order_receipts r2 WHERE r2.orderId = o.id AND r2.fundedFrom = 'customer_balance')`,
      `EXISTS (SELECT 1 FROM order_payments p2 WHERE p2.orderId = o.id AND p2.fundedFrom = 'customer_balance')`,
      `EXISTS (SELECT 1 FROM order_service_charges sc2 WHERE sc2.orderId = o.id AND sc2.fundedFrom = 'customer_balance')`,
      `COALESCE(o.orderMode, 'exchange') = 'ledger_swap'`,
    );
  }

  conditions.push(`(${parts.join(" OR ")})`);
}

/** Same WHERE clause as the orders list, including account-access limits. */
export function buildOrderListFilter(query, userId) {
  const {
    dateFrom,
    dateTo,
    handlerId,
    createdById,
    customerId,
    fromCurrency,
    toCurrency,
    currencyPairs,
    accountSearch,
    status,
    orderType,
    tagId,
    tagIds,
    untagged,
  } = query || {};

  const conditions = [];
  const params = {};

  const allowedOrderAccountIds = getAllowedAccountIdsForUser(userId, "order.account");
  if (Array.isArray(allowedOrderAccountIds)) {
    if (allowedOrderAccountIds.length === 0) {
      conditions.push("1 = 0");
    } else {
      const placeholders = allowedOrderAccountIds.map((accountId, index) => {
        const key = `orderAccountAccess${index}`;
        params[key] = accountId;
        return `@${key}`;
      }).join(",");
      conditions.push(`(
        EXISTS (
          SELECT 1 FROM order_receipts r
          WHERE r.orderId = o.id AND r.accountId IN (${placeholders})
        )
        OR EXISTS (
          SELECT 1 FROM order_payments p
          WHERE p.orderId = o.id AND p.accountId IN (${placeholders})
        )
        OR EXISTS (
          SELECT 1 FROM order_service_charges sc
          WHERE sc.orderId = o.id AND sc.accountId IN (${placeholders})
        )
        OR o.serviceChargeAccountId IN (${placeholders})
      )`);
    }
  }

  if (dateFrom) {
    conditions.push("DATE(COALESCE(o.orderDate, o.createdAt)) >= DATE(@dateFrom)");
    params.dateFrom = dateFrom;
  }
  if (dateTo) {
    conditions.push("DATE(COALESCE(o.orderDate, o.createdAt)) <= DATE(@dateTo)");
    params.dateTo = dateTo;
  }
  if (handlerId) {
    conditions.push("o.handlerId = @handlerId");
    params.handlerId = parseInt(handlerId, 10);
  }
  if (createdById) {
    conditions.push("o.createdBy = @createdById");
    params.createdById = parseInt(createdById, 10);
  }
  if (customerId) {
    conditions.push("o.customerId = @customerId");
    params.customerId = parseInt(customerId, 10);
  }
  if (currencyPairs) {
    const pairList = String(currencyPairs).split(",").map((p) => p.trim()).filter(Boolean);
    if (pairList.length === 1) {
      const [from, to] = pairList[0].split("/");
      if (from) { conditions.push("o.fromCurrency = @cpFrom0"); params.cpFrom0 = from; }
      if (to) { conditions.push("o.toCurrency = @cpTo0"); params.cpTo0 = to; }
    } else if (pairList.length > 1) {
      const pairClauses = pairList.map((pair, i) => {
        const [from, to] = pair.split("/");
        const fromKey = `cpFrom${i}`;
        const toKey = `cpTo${i}`;
        params[fromKey] = from || "";
        params[toKey] = to || "";
        return `(o.fromCurrency = @${fromKey} AND o.toCurrency = @${toKey})`;
      });
      conditions.push(`(${pairClauses.join(" OR ")})`);
    }
  } else if (fromCurrency) {
    conditions.push("o.fromCurrency = @fromCurrency");
    params.fromCurrency = fromCurrency;
    if (toCurrency) {
      conditions.push("o.toCurrency = @toCurrency");
      params.toCurrency = toCurrency;
    }
  }
  if (accountSearch) {
    appendOrderAccountSearchFilter(conditions, params, accountSearch);
  }
  if (status) {
    conditions.push("o.status = @status");
    params.status = status;
  }
  if (orderType) {
    conditions.push("o.orderType = @orderType");
    params.orderType = orderType;
  }

  const parsedTagIds = [];
  if (tagIds) {
    const parts = String(tagIds).split(",").map((v) => parseInt(v, 10)).filter((v) => !isNaN(v));
    parsedTagIds.push(...parts);
  } else if (tagId) {
    const single = parseInt(tagId, 10);
    if (!isNaN(single)) parsedTagIds.push(single);
  }
  const tagMatchClauses = [];
  if (untagged === "1" || untagged === "true") {
    tagMatchClauses.push(`NOT EXISTS (
      SELECT 1 FROM order_tag_assignments ota
      WHERE ota.orderId = o.id
    )`);
  }
  if (parsedTagIds.length > 0) {
    const placeholders = parsedTagIds.map((_, i) => `@tagId${i}`).join(",");
    tagMatchClauses.push(`EXISTS (
      SELECT 1 FROM order_tag_assignments ota
      WHERE ota.orderId = o.id AND ota.tagId IN (${placeholders})
    )`);
    parsedTagIds.forEach((id, i) => {
      params[`tagId${i}`] = id;
    });
  }
  if (tagMatchClauses.length === 1) {
    conditions.push(tagMatchClauses[0]);
  } else if (tagMatchClauses.length > 1) {
    conditions.push(`(${tagMatchClauses.join(" OR ")})`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  return { whereClause, params };
}

function chunkIds(ids) {
  const chunks = [];
  for (let i = 0; i < ids.length; i += IN_CHUNK) {
    chunks.push(ids.slice(i, i + IN_CHUNK));
  }
  return chunks;
}

function queryByIds(ids, sqlForPlaceholders) {
  if (ids.length === 0) return [];
  const rows = [];
  chunkIds(ids).forEach((chunk, chunkIndex) => {
    const params = {};
    const placeholders = chunk.map((id, i) => {
      const key = `id_${chunkIndex}_${i}`;
      params[key] = id;
      return `@${key}`;
    }).join(",");
    rows.push(...db.prepare(sqlForPlaceholders(placeholders)).all(params));
  });
  return rows;
}

function groupByOrderId(rows) {
  const map = new Map();
  for (const row of rows) {
    const list = map.get(row.orderId);
    if (list) list.push(row);
    else map.set(row.orderId, [row]);
  }
  return map;
}

function assembleAccountLegs(cashRows, cofRow) {
  const entries = (cashRows || []).map((row) => ({
    accountId: row.accountId,
    accountName: row.accountName || `Account #${row.accountId}`,
    amount: row.totalAmount,
    firstCreatedAt: row.firstCreatedAt,
    isCof: false,
    displayBgColor: row.displayBgColor || null,
    displayTextColor: row.displayTextColor || null,
  }));
  if (cofRow && Number(cofRow.totalAmount) > 0) {
    entries.push({
      accountId: null,
      accountName: COF_ACCOUNT_LABEL,
      amount: cofRow.totalAmount,
      firstCreatedAt: cofRow.firstCreatedAt,
      isCof: true,
      displayBgColor: null,
      displayTextColor: null,
    });
  }
  entries.sort(
    (a, b) => new Date(a.firstCreatedAt).getTime() - new Date(b.firstCreatedAt).getTime(),
  );
  return entries.map(({ accountId, accountName, amount, isCof, displayBgColor, displayTextColor }) => ({
    accountId,
    accountName,
    amount,
    isCof,
    displayBgColor,
    displayTextColor,
  }));
}

function pickChargeEntries(confirmedRows, draftRows) {
  const rows = confirmedRows.length > 0 ? confirmedRows : draftRows;
  return [...rows]
    .sort((a, b) => String(a.firstAt || "").localeCompare(String(b.firstAt || "")))
    .map((row) => ({ amount: Number(row.total), currency: row.currencyCode }));
}

function firstAccountId(rows) {
  if (!rows || rows.length === 0) return null;
  const sorted = [...rows].sort((a, b) => {
    const statusOrder = (a.status === "confirmed" ? 0 : 1) - (b.status === "confirmed" ? 0 : 1);
    if (statusOrder !== 0) return statusOrder;
    return String(a.createdAt || "").localeCompare(String(b.createdAt || ""));
  });
  return sorted[0].accountId ?? null;
}

function loadProfitConversion() {
  const defaultProfitCalc = db
    .prepare("SELECT id, targetCurrencyCode FROM profit_calculations WHERE isDefault = 1 LIMIT 1;")
    .get();
  const profitTargetCurrency = defaultProfitCalc?.targetCurrencyCode ?? null;
  const profitRateMap = new Map();
  const allCurrenciesForProfit = defaultProfitCalc
    ? db.prepare("SELECT * FROM currencies ORDER BY code ASC;").all()
    : [];
  if (defaultProfitCalc) {
    db.prepare(
      "SELECT fromCurrencyCode, toCurrencyCode, rate FROM profit_exchange_rates WHERE profitCalculationId = ?;",
    ).all(defaultProfitCalc.id).forEach((rate) => {
      profitRateMap.set(`${rate.fromCurrencyCode}_${rate.toCurrencyCode}`, rate.rate);
    });
  }
  const calcConvertToTarget = (amount, currency) => {
    if (!profitTargetCurrency) return null;
    if (currency === profitTargetCurrency) return amount;
    const rate = profitRateMap.get(`${currency}_${profitTargetCurrency}`);
    if (!rate) return null;
    return convertCurrency(amount, rate, currency, profitTargetCurrency, allCurrenciesForProfit);
  };
  return { profitTargetCurrency, calcConvertToTarget };
}

function computeCalculatedProfit(order, serviceChargeEntries, profitTargetCurrency, calcConvertToTarget) {
  if (!profitTargetCurrency) return null;
  const received = calcConvertToTarget(Number(order.amountBuy), order.fromCurrency);
  const paid = calcConvertToTarget(Number(order.amountSell), order.toCurrency);
  if (received === null || paid === null) return null;

  let scTotal = 0;
  for (const sc of serviceChargeEntries) {
    const converted = calcConvertToTarget(sc.amount, sc.currency);
    if (converted === null) return null;
    scTotal += converted;
  }

  const result = received - paid + scTotal;
  return Number.isFinite(result) ? result : null;
}

/**
 * Profit of every completed order matching the list filters, in one pass.
 * Service charges are grouped instead of queried per order.
 */
export function sumFilteredCalculatedProfit(whereClause, params) {
  const { profitTargetCurrency, calcConvertToTarget } = loadProfitConversion();
  if (!profitTargetCurrency) {
    return { totalCalculatedProfit: null, totalCalculatedProfitCurrency: null };
  }

  const profitWhere = whereClause
    ? `${whereClause} AND o.status = 'completed'`
    : `WHERE o.status = 'completed'`;

  const orders = db.prepare(`
    SELECT o.id, o.fromCurrency, o.toCurrency, o.amountBuy, o.amountSell
    FROM orders o
    ${profitWhere}
  `).all(params);

  const confirmed = db.prepare(`
    SELECT sc.orderId AS orderId, sc.currencyCode AS currency, SUM(sc.amount) AS amount
    FROM orders o
    INNER JOIN order_service_charges sc ON sc.orderId = o.id AND sc.status = 'confirmed'
    ${profitWhere}
    GROUP BY sc.orderId, sc.currencyCode
  `).all(params);

  const draft = db.prepare(`
    SELECT sc.orderId AS orderId, sc.currencyCode AS currency, SUM(sc.amount) AS amount
    FROM orders o
    INNER JOIN order_service_charges sc ON sc.orderId = o.id AND sc.status = 'draft'
    ${profitWhere}
    AND NOT EXISTS (
      SELECT 1 FROM order_service_charges confirmed
      WHERE confirmed.orderId = sc.orderId AND confirmed.status = 'confirmed'
    )
    GROUP BY sc.orderId, sc.currencyCode
  `).all(params);

  const chargesByOrder = new Map();
  for (const row of [...confirmed, ...draft]) {
    const list = chargesByOrder.get(row.orderId) || [];
    list.push({ amount: Number(row.amount), currency: row.currency });
    chargesByOrder.set(row.orderId, list);
  }

  let profitSum = 0;
  for (const order of orders) {
    const calculated = computeCalculatedProfit(
      order,
      chargesByOrder.get(order.id) || [],
      profitTargetCurrency,
      calcConvertToTarget,
    );
    if (calculated !== null) profitSum += calculated;
  }

  return {
    totalCalculatedProfit: profitSum,
    totalCalculatedProfitCurrency: profitTargetCurrency,
  };
}

/**
 * Attach receipts, payments, tags, profit, and service charges for one page of orders.
 */
export function hydrateListedOrders(rawRows) {
  if (rawRows.length === 0) return [];

  const orders = rawRows.map((rawRow) => {
    const { pinSortOrder, ...order } = rawRow;
    return {
      order,
      pinned: pinSortOrder != null,
      pinOrder: pinSortOrder != null ? pinSortOrder : undefined,
    };
  });
  const ids = orders.map((entry) => entry.order.id);

  const beneficiaryCounts = new Map(
    queryByIds(
      ids,
      (placeholders) => `
        SELECT orderId, COUNT(*) AS count
        FROM order_beneficiaries
        WHERE orderId IN (${placeholders})
        GROUP BY orderId
      `,
    ).map((row) => [row.orderId, row.count]),
  );

  const buyCash = groupByOrderId(queryByIds(
    ids,
    (placeholders) => `
      SELECT r.orderId, r.accountId, a.name AS accountName,
             a.displayBgColor AS displayBgColor, a.displayTextColor AS displayTextColor,
             SUM(r.amount) AS totalAmount, MIN(r.createdAt) AS firstCreatedAt
      FROM order_receipts r
      LEFT JOIN accounts a ON a.id = r.accountId
      WHERE r.orderId IN (${placeholders}) AND r.accountId IS NOT NULL
      GROUP BY r.orderId, r.accountId, a.name, a.displayBgColor, a.displayTextColor
    `,
  ));
  const buyCof = new Map(queryByIds(
    ids,
    (placeholders) => `
      SELECT orderId, COALESCE(SUM(amount), 0) AS totalAmount, MIN(createdAt) AS firstCreatedAt
      FROM order_receipts
      WHERE orderId IN (${placeholders}) AND fundedFrom = 'customer_balance'
      GROUP BY orderId
    `,
  ).map((row) => [row.orderId, row]));

  const sellCash = groupByOrderId(queryByIds(
    ids,
    (placeholders) => `
      SELECT p.orderId, p.accountId, a.name AS accountName,
             a.displayBgColor AS displayBgColor, a.displayTextColor AS displayTextColor,
             SUM(p.amount) AS totalAmount, MIN(p.createdAt) AS firstCreatedAt
      FROM order_payments p
      LEFT JOIN accounts a ON a.id = p.accountId
      WHERE p.orderId IN (${placeholders}) AND p.accountId IS NOT NULL
      GROUP BY p.orderId, p.accountId, a.name, a.displayBgColor, a.displayTextColor
    `,
  ));
  const sellCof = new Map(queryByIds(
    ids,
    (placeholders) => `
      SELECT orderId, COALESCE(SUM(amount), 0) AS totalAmount, MIN(createdAt) AS firstCreatedAt
      FROM order_payments
      WHERE orderId IN (${placeholders}) AND fundedFrom = 'customer_balance'
      GROUP BY orderId
    `,
  ).map((row) => [row.orderId, row]));

  const tagsByOrder = groupByOrderId(queryByIds(
    ids,
    (placeholders) => `
      SELECT ota.orderId, t.id, t.name, t.color
      FROM tags t
      INNER JOIN order_tag_assignments ota ON ota.tagId = t.id
      WHERE ota.orderId IN (${placeholders})
      ORDER BY t.name ASC
    `,
  ));

  const confirmedProfits = groupByOrderId(queryByIds(
    ids,
    (placeholders) => `
      SELECT orderId, SUM(amount) AS total, currencyCode, MIN(createdAt) AS firstAt
      FROM order_profits
      WHERE orderId IN (${placeholders}) AND status = 'confirmed'
      GROUP BY orderId, currencyCode
    `,
  ));
  const draftProfits = groupByOrderId(queryByIds(
    ids,
    (placeholders) => `
      SELECT orderId, SUM(amount) AS total, currencyCode, MIN(createdAt) AS firstAt
      FROM order_profits
      WHERE orderId IN (${placeholders}) AND status = 'draft'
      GROUP BY orderId, currencyCode
    `,
  ));
  const profitAccounts = groupByOrderId(queryByIds(
    ids,
    (placeholders) => `
      SELECT orderId, accountId, status, createdAt
      FROM order_profits
      WHERE orderId IN (${placeholders}) AND status IN ('confirmed', 'draft')
    `,
  ));

  const confirmedCharges = groupByOrderId(queryByIds(
    ids,
    (placeholders) => `
      SELECT orderId, SUM(amount) AS total, currencyCode, MIN(createdAt) AS firstAt
      FROM order_service_charges
      WHERE orderId IN (${placeholders}) AND status = 'confirmed'
      GROUP BY orderId, currencyCode
    `,
  ));
  const draftCharges = groupByOrderId(queryByIds(
    ids,
    (placeholders) => `
      SELECT orderId, SUM(amount) AS total, currencyCode, MIN(createdAt) AS firstAt
      FROM order_service_charges
      WHERE orderId IN (${placeholders}) AND status = 'draft'
      GROUP BY orderId, currencyCode
    `,
  ));
  const chargeAccounts = groupByOrderId(queryByIds(
    ids,
    (placeholders) => `
      SELECT orderId, accountId, status, createdAt
      FROM order_service_charges
      WHERE orderId IN (${placeholders}) AND status IN ('confirmed', 'draft')
    `,
  ));

  const { profitTargetCurrency, calcConvertToTarget } = loadProfitConversion();

  return orders.map(({ order, pinned, pinOrder }) => {
    const buyAccounts = assembleAccountLegs(buyCash.get(order.id), buyCof.get(order.id));
    const sellAccounts = assembleAccountLegs(sellCash.get(order.id), sellCof.get(order.id));
    const tags = (tagsByOrder.get(order.id) || []).map(({ id, name, color }) => ({ id, name, color }));

    const profitEntries = pickChargeEntries(
      confirmedProfits.get(order.id) || [],
      draftProfits.get(order.id) || [],
    );
    const serviceChargeEntries = pickChargeEntries(
      confirmedCharges.get(order.id) || [],
      draftCharges.get(order.id) || [],
    );
    const profitAccountId = profitEntries.length > 0
      ? (order.profitAccountId ?? firstAccountId(profitAccounts.get(order.id)) ?? null)
      : (order.profitAccountId ?? null);
    const serviceChargeAccountId = serviceChargeEntries.length > 0
      ? (order.serviceChargeAccountId ?? firstAccountId(chargeAccounts.get(order.id)) ?? null)
      : (order.serviceChargeAccountId ?? null);

    const profitAndCharges = {
      profitEntries,
      serviceChargeEntries,
      profitAmount: profitEntries.length > 0
        ? profitEntries[0].amount
        : (order.profitAmount !== null && order.profitAmount !== undefined ? Number(order.profitAmount) : null),
      profitCurrency: profitEntries.length > 0 ? profitEntries[0].currency : (order.profitCurrency ?? null),
      profitAccountId,
      serviceChargeAmount: serviceChargeEntries.length > 0
        ? serviceChargeEntries[0].amount
        : (order.serviceChargeAmount !== null && order.serviceChargeAmount !== undefined ? Number(order.serviceChargeAmount) : null),
      serviceChargeCurrency: serviceChargeEntries.length > 0
        ? serviceChargeEntries[0].currency
        : (order.serviceChargeCurrency ?? null),
      serviceChargeAccountId,
    };

    let walletAddresses = null;
    let bankDetails = null;
    if (order.walletAddresses) {
      try { walletAddresses = JSON.parse(order.walletAddresses); } catch { walletAddresses = null; }
    }
    if (order.bankDetails) {
      try { bankDetails = JSON.parse(order.bankDetails); } catch { bankDetails = null; }
    }

    return {
      ...order,
      pinned,
      pinOrder,
      walletAddresses,
      bankDetails,
      hasBeneficiaries: (beneficiaryCounts.get(order.id) || 0) > 0,
      buyAccounts: buyAccounts.length > 0 ? buyAccounts : null,
      sellAccounts: sellAccounts.length > 0 ? sellAccounts : null,
      tags,
      ...profitAndCharges,
      calculatedProfit: computeCalculatedProfit(
        order,
        serviceChargeEntries,
        profitTargetCurrency,
        calcConvertToTarget,
      ),
      calculatedProfitCurrency: profitTargetCurrency,
    };
  });
}

/** Resolved profit amount/currency for each matching order, without loading the rest of the order. */
export function listResolvedProfitAmounts(whereClause, params) {
  const orders = db.prepare(`
    SELECT o.id, o.profitAmount, o.profitCurrency
    FROM orders o
    ${whereClause}
  `).all(params);
  if (orders.length === 0) return [];

  const ids = orders.map((order) => order.id);
  const confirmedProfits = groupByOrderId(queryByIds(
    ids,
    (placeholders) => `
      SELECT orderId, SUM(amount) AS total, currencyCode, MIN(createdAt) AS firstAt
      FROM order_profits
      WHERE orderId IN (${placeholders}) AND status = 'confirmed'
      GROUP BY orderId, currencyCode
    `,
  ));
  const draftProfits = groupByOrderId(queryByIds(
    ids,
    (placeholders) => `
      SELECT orderId, SUM(amount) AS total, currencyCode, MIN(createdAt) AS firstAt
      FROM order_profits
      WHERE orderId IN (${placeholders}) AND status = 'draft'
      GROUP BY orderId, currencyCode
    `,
  ));

  const profits = [];
  for (const order of orders) {
    const entries = pickChargeEntries(
      confirmedProfits.get(order.id) || [],
      draftProfits.get(order.id) || [],
    );
    const amount = entries.length > 0
      ? entries[0].amount
      : (order.profitAmount !== null && order.profitAmount !== undefined ? Number(order.profitAmount) : null);
    const currency = entries.length > 0 ? entries[0].currency : (order.profitCurrency ?? null);
    if (amount && amount > 0 && currency) {
      profits.push({ amount, currency });
    }
  }
  return profits;
}
