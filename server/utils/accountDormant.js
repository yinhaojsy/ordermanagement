import { db } from "../db.js";

export const DORMANT_ACCOUNT_MESSAGE = "This account is dormant and cannot be used";

const BALANCE_EPSILON = 0.0000001;

export function isDormantFlag(value) {
  return value === true || value === 1 || value === "1";
}

export function accountHasBalance(balance) {
  return Math.abs(Number(balance) || 0) >= BALANCE_EPSILON;
}

export function isImportRequest(req) {
  const flag = req?.body?.isImported;
  return flag === true || flag === "true" || flag === 1 || flag === "1";
}

export function isAccountDormant(accountId) {
  const id = Number(accountId);
  if (!id) return false;
  const row = db.prepare("SELECT dormant FROM accounts WHERE id = ?").get(id);
  return isDormantFlag(row?.dormant);
}

/** Sends 400 and returns true when the account is dormant. */
export function rejectDormantAccount(res, accountId, message = DORMANT_ACCOUNT_MESSAGE) {
  if (!isAccountDormant(accountId)) return false;
  res.status(400).json({ message });
  return true;
}

/** Allows the account when it is already the one stored on the record. */
export function rejectDormantAccountChange(res, nextAccountId, currentAccountId, message = DORMANT_ACCOUNT_MESSAGE) {
  if (!nextAccountId) return false;
  if (Number(nextAccountId) === Number(currentAccountId)) return false;
  return rejectDormantAccount(res, nextAccountId, message);
}

/** Sends 400 and returns true when any id is a dormant account. */
export function rejectDormantAccounts(res, accountIds, message = DORMANT_ACCOUNT_MESSAGE) {
  const seen = new Set();
  for (const raw of accountIds) {
    const id = Number(raw);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    if (rejectDormantAccount(res, id, message)) return true;
  }
  return false;
}
