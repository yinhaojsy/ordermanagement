import { db } from "../db.js";
import { appendAccountAccessFilter } from "../utils/accountAccess.js";
import { accountHasBalance, rejectDormantAccount } from "../utils/accountDormant.js";
import { getUserIdFromHeader } from "../utils/auth.js";
import { scheduleCacheSync } from "../services/cacheSyncBroadcast.js";

export const getAccountReferences = (req, res, next) => {
  try {
    const { id } = req.params;
    
    // Get all references for this account
    const orders = db
      .prepare("SELECT id, buyAccountId, sellAccountId, status, createdAt FROM orders WHERE buyAccountId = ? OR sellAccountId = ?")
      .all(id, id);
    
    const transfers = db
      .prepare("SELECT id, fromAccountId, toAccountId, amount, currencyCode, createdAt FROM internal_transfers WHERE fromAccountId = ? OR toAccountId = ?")
      .all(id, id);
    
    const expenses = db
      .prepare("SELECT id, accountId, amount, currencyCode, description, createdAt FROM expenses WHERE accountId = ?")
      .all(id);
    
    const orderPayments = db
      .prepare("SELECT id, orderId, accountId, amount, createdAt FROM order_payments WHERE accountId = ?")
      .all(id);
    
    const orderReceipts = db
      .prepare("SELECT id, orderId, accountId, amount, createdAt FROM order_receipts WHERE accountId = ?")
      .all(id);
    
    const profitMultipliers = db
      .prepare("SELECT id, profitCalculationId, accountId, multiplier FROM profit_account_multipliers WHERE accountId = ?")
      .all(id);
    
    const accountTransactions = db
      .prepare("SELECT id, accountId, type, amount, description, createdAt FROM account_transactions WHERE accountId = ?")
      .all(id);
    
    res.json({
      accountId: id,
      orders: {
        count: orders.length,
        records: orders
      },
      transfers: {
        count: transfers.length,
        records: transfers
      },
      expenses: {
        count: expenses.length,
        records: expenses
      },
      orderPayments: {
        count: orderPayments.length,
        records: orderPayments
      },
      orderReceipts: {
        count: orderReceipts.length,
        records: orderReceipts
      },
      profitMultipliers: {
        count: profitMultipliers.length,
        records: profitMultipliers
      },
      accountTransactions: {
        count: accountTransactions.length,
        records: accountTransactions
      }
    });
  } catch (error) {
    next(error);
  }
};

export const getAllReferences = (_req, res, next) => {
  try {
    // Get counts for all accounts
    const orderCounts = db
      .prepare(`
        SELECT 
          buyAccountId as accountId,
          COUNT(*) as count
        FROM orders 
        WHERE buyAccountId IS NOT NULL
        GROUP BY buyAccountId
        UNION ALL
        SELECT 
          sellAccountId as accountId,
          COUNT(*) as count
        FROM orders 
        WHERE sellAccountId IS NOT NULL
        GROUP BY sellAccountId
      `)
      .all();
    
    const transferCounts = db
      .prepare(`
        SELECT 
          fromAccountId as accountId,
          COUNT(*) as count
        FROM internal_transfers 
        GROUP BY fromAccountId
        UNION ALL
        SELECT 
          toAccountId as accountId,
          COUNT(*) as count
        FROM internal_transfers 
        GROUP BY toAccountId
      `)
      .all();
    
    const expenseCounts = db
      .prepare(`
        SELECT 
          accountId,
          COUNT(*) as total
        FROM expenses 
        GROUP BY accountId
      `)
      .all();
    
    const paymentCounts = db
      .prepare(`
        SELECT 
          accountId,
          COUNT(*) as count
        FROM order_payments 
        WHERE accountId IS NOT NULL
        GROUP BY accountId
      `)
      .all();
    
    const receiptCounts = db
      .prepare(`
        SELECT 
          accountId,
          COUNT(*) as count
        FROM order_receipts 
        WHERE accountId IS NOT NULL
        GROUP BY accountId
      `)
      .all();
    
    const profitCounts = db
      .prepare(`
        SELECT 
          accountId,
          COUNT(*) as count
        FROM profit_account_multipliers 
        GROUP BY accountId
      `)
      .all();
    
    // Get all orders
    const allOrders = db
      .prepare("SELECT id, buyAccountId, sellAccountId, status, createdAt FROM orders")
      .all();
    
    // Get all transfers
    const allTransfers = db
      .prepare("SELECT id, fromAccountId, toAccountId, amount, currencyCode, createdAt FROM internal_transfers")
      .all();
    
    // Get all expenses
    const allExpenses = db
      .prepare("SELECT id, accountId, amount, currencyCode, description, createdAt FROM expenses")
      .all();
    
    res.json({
      summary: {
        totalOrders: allOrders.length,
        totalTransfers: allTransfers.length,
        totalExpenses: allExpenses.length
      },
      orders: allOrders,
      transfers: allTransfers,
      expenses: allExpenses,
      accountReferences: {
        orders: orderCounts,
        transfers: transferCounts,
        expenses: expenseCounts,
        orderPayments: paymentCounts,
        orderReceipts: receiptCounts,
        profitMultipliers: profitCounts
      }
    });
  } catch (error) {
    next(error);
  }
};

export const listAccounts = (req, res) => {
  const conditions = [];
  const params = {};
  const userId = getUserIdFromHeader(req);
  const scope = req.query?.scope ? String(req.query.scope) : "account.view";

  appendAccountAccessFilter({
    userId,
    scope,
    accountColumn: "a.id",
    conditions,
    params,
    paramPrefix: "accountAccess",
  });

  const includeDormant = req.query?.includeDormant === "true" || req.query?.includeDormant === "1";
  if (!includeDormant) {
    conditions.push("COALESCE(a.dormant, 0) = 0");
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const rows = db
    .prepare(
      `SELECT a.*, c.name as currencyName FROM accounts a
       LEFT JOIN currencies c ON c.code = a.currencyCode
       ${whereClause}
       ORDER BY a.currencyCode ASC, a.name ASC;`,
    )
    .all(params);
  res.json(rows);
};

export const getAccountsSummary = (req, res) => {
  const conditions = [];
  const params = {};
  const userId = getUserIdFromHeader(req);

  appendAccountAccessFilter({
    userId,
    scope: "account.view",
    accountColumn: "a.id",
    conditions,
    params,
    paramPrefix: "accountAccess",
  });

  conditions.push("COALESCE(a.dormant, 0) = 0");

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const rows = db
    .prepare(
      `SELECT 
        currencyCode,
        c.name as currencyName,
        SUM(a.balance) as totalBalance,
        COUNT(a.id) as accountCount
       FROM accounts a
       LEFT JOIN currencies c ON c.code = a.currencyCode
       ${whereClause}
       GROUP BY currencyCode
       ORDER BY currencyCode ASC;`,
    )
    .all(params);
  res.json(rows);
};

export const getAccountsByCurrency = (req, res, next) => {
  try {
    const { currencyCode } = req.params;
    const conditions = ["a.currencyCode = @currencyCode"];
    const params = { currencyCode };
    const userId = getUserIdFromHeader(req);
    const scope = req.query?.scope ? String(req.query.scope) : "account.view";
    const includeDormant = req.query?.includeDormant === "true" || req.query?.includeDormant === "1";
    if (!includeDormant) {
      conditions.push("COALESCE(a.dormant, 0) = 0");
    }

    appendAccountAccessFilter({
      userId,
      scope,
      accountColumn: "a.id",
      conditions,
      params,
      paramPrefix: "accountAccess",
    });

    const rows = db
      .prepare(
        `SELECT a.*, c.name as currencyName FROM accounts a
         LEFT JOIN currencies c ON c.code = a.currencyCode
         WHERE ${conditions.join(" AND ")}
         ORDER BY a.name ASC;`,
      )
      .all(params);
    res.json(rows);
  } catch (error) {
    next(error);
  }
};

export const createAccount = (req, res, next) => {
  try {
    const { currencyCode, name, initialFunds } = req.body || {};
    
    if (!currencyCode || !name) {
      return res.status(400).json({ message: "Currency code and name are required" });
    }

    // Verify currency exists
    const currency = db.prepare("SELECT code FROM currencies WHERE code = ?").get(currencyCode);
    if (!currency) {
      return res.status(400).json({ message: "Currency not found" });
    }

    // Check if account with same name already exists within the same currency (case-insensitive)
    const existingAccount = db.prepare("SELECT id FROM accounts WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) AND currencyCode = ?").get(name, currencyCode);
    if (existingAccount) {
      return res.status(400).json({ message: "An account with this name already exists for this currency" });
    }

    const balance = parseFloat(initialFunds || 0);
    if (isNaN(balance)) {
      return res.status(400).json({ message: "Invalid initial funds amount" });
    }

    const stmt = db.prepare(
      `INSERT INTO accounts (currencyCode, name, balance, createdAt)
       VALUES (@currencyCode, @name, @balance, @createdAt);`,
    );
    const result = stmt.run({
      currencyCode,
      name,
      balance,
      createdAt: new Date().toISOString(),
    });

    // Create a transaction record for initial funds (positive or negative)
    if (balance !== 0) {
      db.prepare(
        `INSERT INTO account_transactions (accountId, type, amount, description, createdAt)
         VALUES (@accountId, @type, @amount, @description, @createdAt);`,
      ).run({
        accountId: result.lastInsertRowid,
        type: balance > 0 ? 'add' : 'withdraw',
        amount: Math.abs(balance),
        description: "Initial funds",
        createdAt: new Date().toISOString(),
      });
    }

    const row = db
      .prepare(
        `SELECT a.*, c.name as currencyName FROM accounts a
         LEFT JOIN currencies c ON c.code = a.currencyCode
         WHERE a.id = ?;`,
      )
      .get(result.lastInsertRowid);
    res.status(201).json(row);
    scheduleCacheSync({
      scopes: ["accounts", "profitCalculations"],
      accountIds: [Number(result.lastInsertRowid)],
    });
  } catch (error) {
    next(error);
  }
};

export const updateAccount = (req, res, next) => {
  try {
    const { id } = req.params;
    const { name, balance, displayBgColor, displayTextColor } = req.body || {};
    
    if (!name) {
      return res.status(400).json({ message: "Name is required" });
    }

    // Check if account exists and get current state
    const existing = db.prepare("SELECT id, name, balance, currencyCode FROM accounts WHERE id = ?").get(id);
    if (!existing) {
      return res.status(404).json({ message: "Account not found" });
    }
    if (rejectDormantAccount(res, id)) return;

    const nameChanged = name.trim().toLowerCase() !== existing.name.trim().toLowerCase();
    const balanceChanged = balance !== undefined && balance !== null && parseFloat(balance) !== existing.balance;

    // Name/balance changes are restricted when the account is linked to records
    if (nameChanged || balanceChanged) {
      // Check if another account with the same name already exists within the same currency (excluding current account, case-insensitive)
      const duplicateAccount = db.prepare("SELECT id FROM accounts WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) AND currencyCode = ? AND id != ?").get(name, existing.currencyCode, id);
      if (duplicateAccount) {
        return res.status(400).json({ message: "An account with this name already exists for this currency" });
      }

      // Check if account is used in any orders
      const orderCount = db
        .prepare("SELECT COUNT(*) as count FROM orders WHERE buyAccountId = ? OR sellAccountId = ?")
        .get(id, id);
      if (orderCount.count > 0) {
        return res.status(400).json({ 
          message: "Cannot edit account that is linked to existing orders" 
        });
      }

      // Check if account is used in any internal transfers
      const transferCount = db
        .prepare("SELECT COUNT(*) as count FROM internal_transfers WHERE fromAccountId = ? OR toAccountId = ?")
        .get(id, id);
      if (transferCount.count > 0) {
        return res.status(400).json({ 
          message: "Cannot edit account that is linked to existing transfers" 
        });
      }

      // Check if account is used in any expenses
      const expenseCount = db
        .prepare("SELECT COUNT(*) as count FROM expenses WHERE accountId = ?")
        .get(id);
      if (expenseCount.count > 0) {
        return res.status(400).json({ 
          message: "Cannot edit account that is linked to existing expenses" 
        });
      }
    }

    const bgColor = displayBgColor !== undefined ? (displayBgColor || null) : undefined;
    const textColor = displayTextColor !== undefined ? (displayTextColor || null) : undefined;

    // Update name and balance if provided
    if (balanceChanged) {
      const parsedBalance = parseFloat(balance);
      if (isNaN(parsedBalance)) {
        return res.status(400).json({ message: "Invalid balance value" });
      }
      
      const oldBalance = existing.balance;
      const balanceDifference = parsedBalance - oldBalance;
      
      db.prepare("UPDATE accounts SET name = @name, balance = @balance, displayBgColor = @displayBgColor, displayTextColor = @displayTextColor WHERE id = @id;").run({
        id, name, balance: parsedBalance,
        displayBgColor: bgColor !== undefined ? bgColor : existing.displayBgColor ?? null,
        displayTextColor: textColor !== undefined ? textColor : existing.displayTextColor ?? null,
      });
      
      if (balanceDifference !== 0) {
        const transactionType = balanceDifference > 0 ? 'add' : 'withdraw';
        const absoluteDifference = Math.abs(balanceDifference);
        const description = `Balance adjustment: ${oldBalance.toFixed(2)} → ${parsedBalance.toFixed(2)}`;
        
        db.prepare(
          `INSERT INTO account_transactions (accountId, type, amount, description, createdAt)
           VALUES (?, ?, ?, ?, ?);`
        ).run(
          id,
          transactionType,
          absoluteDifference,
          description,
          new Date().toISOString()
        );
      }
    } else {
      db.prepare("UPDATE accounts SET name = @name, displayBgColor = @displayBgColor, displayTextColor = @displayTextColor WHERE id = @id;").run({
        id, name,
        displayBgColor: bgColor !== undefined ? bgColor : existing.displayBgColor ?? null,
        displayTextColor: textColor !== undefined ? textColor : existing.displayTextColor ?? null,
      });
    }
    
    const row = db
      .prepare(
        `SELECT a.*, c.name as currencyName FROM accounts a
         LEFT JOIN currencies c ON c.code = a.currencyCode
         WHERE a.id = ?;`,
      )
      .get(id);
    res.json(row);
    scheduleCacheSync({
      scopes: ["accounts", "profitCalculations"],
      accountIds: [Number(id)],
    });
  } catch (error) {
    next(error);
  }
};

export const deleteAccount = (req, res, next) => {
  const { id } = req.params;
  
  try {
    // Check if account exists
    const existing = db.prepare("SELECT id FROM accounts WHERE id = ?").get(id);
    if (!existing) {
      return res.status(404).json({ message: "Account not found" });
    }

    // First, check for blocking references that we cannot automatically delete
    const orderCount = db
      .prepare("SELECT COUNT(*) as count FROM orders WHERE buyAccountId = ? OR sellAccountId = ?")
      .get(id, id);
    if (orderCount.count > 0) {
      return res.status(400).json({ 
        message: "Cannot delete account that is linked to existing orders" 
      });
    }

    const transferCount = db
      .prepare("SELECT COUNT(*) as count FROM internal_transfers WHERE fromAccountId = ? OR toAccountId = ?")
      .get(id, id);
    if (transferCount.count > 0) {
      return res.status(400).json({ 
        message: "Cannot delete account that is linked to existing transfers" 
      });
    }

    // Check for expenses
    const expenseCount = db
      .prepare("SELECT COUNT(*) as count FROM expenses WHERE accountId = ?")
      .get(id);
    if (expenseCount.count > 0) {
      return res.status(400).json({ 
        message: "Cannot delete account that is linked to existing expenses" 
      });
    }

    // Check for profit calculations - we'll delete these automatically, but log for info
    const profitCount = db
      .prepare("SELECT COUNT(*) as count FROM profit_account_multipliers WHERE accountId = ?")
      .get(id);
    if (profitCount.count > 0) {
      console.log(`Account ${id} is referenced by ${profitCount.count} profit calculation(s). Will be removed automatically.`);
    }

    // Check for any other references that might exist
    const paymentCount = db
      .prepare("SELECT COUNT(*) as count FROM order_payments WHERE accountId = ?")
      .get(id);
    const receiptCount = db
      .prepare("SELECT COUNT(*) as count FROM order_receipts WHERE accountId = ?")
      .get(id);
    
    console.log(`Deleting account ${id}. Reference counts: orders=${orderCount.count}, transfers=${transferCount.count}, expenses=${expenseCount.count}, payments=${paymentCount.count}, receipts=${receiptCount.count}, profit=${profitCount.count}`);

    // Use a transaction to ensure all operations succeed or fail together
    const deleteAccountTransaction = db.transaction((accountId) => {
      // Delete all references in the correct order
      // First, delete from tables that might have foreign key constraints
      
      // Delete all profit_account_multipliers that reference this account
      const profitDeleted = db.prepare("DELETE FROM profit_account_multipliers WHERE accountId = ?").run(accountId);
      console.log(`Deleted ${profitDeleted.changes} profit_account_multipliers for account ${accountId}`);

      // Delete all account_transactions (has CASCADE but delete explicitly)
      const transactionsDeleted = db.prepare("DELETE FROM account_transactions WHERE accountId = ?").run(accountId);
      console.log(`Deleted ${transactionsDeleted.changes} account_transactions for account ${accountId}`);

      // Delete all order_payments that reference this account
      const paymentsDeleted = db.prepare("DELETE FROM order_payments WHERE accountId = ?").run(accountId);
      console.log(`Deleted ${paymentsDeleted.changes} order_payments for account ${accountId}`);

      // Delete all order_receipts that reference this account
      const receiptsDeleted = db.prepare("DELETE FROM order_receipts WHERE accountId = ?").run(accountId);
      console.log(`Deleted ${receiptsDeleted.changes} order_receipts for account ${accountId}`);

      // Delete all expenses (including soft-deleted) that reference this account
      // This MUST happen before deleting the account due to foreign key constraints
      const expensesDeleted = db.prepare("DELETE FROM expenses WHERE accountId = ?").run(accountId);
      console.log(`Deleted ${expensesDeleted.changes} expenses for account ${accountId}`);
      
      // Also delete expense_changes that might reference this account (though they should cascade)
      try {
        const expenseChangesDeleted = db.prepare("DELETE FROM expense_changes WHERE accountId = ?").run(accountId);
        console.log(`Deleted ${expenseChangesDeleted.changes} expense_changes for account ${accountId}`);
      } catch (e) {
        // expense_changes might not have accountId as a foreign key, so this might fail
        // That's okay, we'll continue
        console.log(`Note: Could not delete expense_changes (this is expected if no FK constraint): ${e.message}`);
      }

      // Now delete the account
      const stmt = db.prepare("DELETE FROM accounts WHERE id = ?;");
      const result = stmt.run(accountId);
      if (result.changes === 0) {
        throw new Error("Account not found");
      }
      console.log(`Successfully deleted account ${accountId}`);
    });

    // Execute the transaction
    deleteAccountTransaction(id);
    res.json({ success: true });
    scheduleCacheSync({
      scopes: ["accounts", "profitCalculations", "orders"],
      accountIds: [Number(id)],
    });
  } catch (error) {
    // Handle the error
    console.error("Error deleting account:", error);
    console.error("Error details:", {
      message: error?.message,
      stack: error?.stack,
      accountId: id
    });
    
    // Ensure we have a valid error message
    const errorMessage = error?.message || String(error) || "Unknown error occurred";
    
    if (errorMessage.includes("Cannot delete account")) {
      return res.status(400).json({ message: errorMessage });
    }
    if (errorMessage.includes("not found")) {
      return res.status(404).json({ message: errorMessage });
    }
    // For foreign key constraint errors, provide a more helpful message
    if (errorMessage.includes("FOREIGN KEY") || errorMessage.includes("constraint")) {
      // Try to find what's still referencing the account
      try {
        const orderCount = db.prepare("SELECT COUNT(*) as count FROM orders WHERE buyAccountId = ? OR sellAccountId = ?").get(id, id);
        const transferCount = db.prepare("SELECT COUNT(*) as count FROM internal_transfers WHERE fromAccountId = ? OR toAccountId = ?").get(id, id);
        const expenseCount = db.prepare("SELECT COUNT(*) as count FROM expenses WHERE accountId = ?").get(id);
        const paymentCount = db.prepare("SELECT COUNT(*) as count FROM order_payments WHERE accountId = ?").get(id);
        const receiptCount = db.prepare("SELECT COUNT(*) as count FROM order_receipts WHERE accountId = ?").get(id);
        const profitCount = db.prepare("SELECT COUNT(*) as count FROM profit_account_multipliers WHERE accountId = ?").get(id);
        
        console.log("Reference counts:", { orderCount: orderCount.count, transferCount: transferCount.count, expenseCount: expenseCount.count, paymentCount: paymentCount.count, receiptCount: receiptCount.count, profitCount: profitCount.count });
      } catch (checkError) {
        console.error("Error checking reference counts:", checkError);
      }
      
      return res.status(400).json({ 
        message: "Cannot delete account because it is referenced by other records." 
      });
    }
    
    // For any other error, return a generic error message
    return res.status(500).json({ 
      message: "An error occurred while deleting the account. Please try again." 
    });
  }
};

export const setAccountDormant = (req, res, next) => {
  try {
    const { id } = req.params;
    const balanceAction = req.body?.balanceAction;
    const account = db.prepare("SELECT * FROM accounts WHERE id = ?").get(id);
    if (!account) {
      return res.status(404).json({ message: "Account not found" });
    }
    if (Number(account.dormant) === 1) {
      return res.status(400).json({ message: "Account is already dormant" });
    }

    const hasBalance = accountHasBalance(account.balance);
    if (hasBalance && balanceAction !== "keep" && balanceAction !== "destroy") {
      return res.status(400).json({ message: "Choose whether to keep or destroy the balance" });
    }

    const destroy = hasBalance && balanceAction === "destroy";
    const destroyedAmount = destroy ? Math.abs(Number(account.balance)) : 0;
    const destroyedLabel = destroyedAmount.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 8,
    });
    const apply = db.transaction(() => {
      const createdAt = new Date().toISOString();
      if (destroy) {
        const type = Number(account.balance) > 0 ? "withdraw" : "add";
        db.prepare("UPDATE accounts SET balance = 0, dormant = 1 WHERE id = ?").run(id);
        db.prepare(
          `INSERT INTO account_transactions (accountId, type, amount, description, createdAt)
           VALUES (?, ?, ?, ?, ?)`,
        ).run(
          id,
          type,
          destroyedAmount,
          `Balance cleared when account was set dormant (${destroyedLabel} ${account.currencyCode})`,
          createdAt,
        );
      } else {
        db.prepare("UPDATE accounts SET dormant = 1 WHERE id = ?").run(id);
      }
      db.prepare(
        `INSERT INTO account_transactions (accountId, type, amount, description, createdAt)
         VALUES (?, 'dormant', ?, ?, ?)`,
      ).run(
        id,
        destroyedAmount,
        destroy
          ? `Account set dormant (destroyed ${destroyedLabel} ${account.currencyCode})`
          : "Account set dormant",
        createdAt,
      );
    });
    apply();

    const updated = db
      .prepare(
        `SELECT a.*, c.name as currencyName FROM accounts a
         LEFT JOIN currencies c ON c.code = a.currencyCode
         WHERE a.id = ?;`,
      )
      .get(id);
    res.json(updated);
    scheduleCacheSync({
      scopes: ["accounts", "profitCalculations"],
      accountIds: [Number(id)],
    });
  } catch (error) {
    next(error);
  }
};

export const addFunds = (req, res, next) => {
  try {
    const { id } = req.params;
    const { amount, description } = req.body || {};
    
    if (!amount || amount <= 0) {
      return res.status(400).json({ message: "Valid amount is required" });
    }

    const account = db.prepare("SELECT * FROM accounts WHERE id = ?").get(id);
    if (!account) {
      return res.status(404).json({ message: "Account not found" });
    }
    if (rejectDormantAccount(res, id)) return;

    const newBalance = account.balance + parseFloat(amount);
    
    db.prepare("UPDATE accounts SET balance = @balance WHERE id = @id;").run({
      id,
      balance: newBalance,
    });

    db.prepare(
      `INSERT INTO account_transactions (accountId, type, amount, description, createdAt)
       VALUES (@accountId, 'add', @amount, @description, @createdAt);`,
    ).run({
      accountId: id,
      amount: parseFloat(amount),
      description: description || "Funds added",
      createdAt: new Date().toISOString(),
    });

    const updated = db
      .prepare(
        `SELECT a.*, c.name as currencyName FROM accounts a
         LEFT JOIN currencies c ON c.code = a.currencyCode
         WHERE a.id = ?;`,
      )
      .get(id);
    res.json(updated);
    scheduleCacheSync({
      scopes: ["accounts", "profitCalculations"],
      accountIds: [Number(id)],
    });
  } catch (error) {
    next(error);
  }
};

export const withdrawFunds = (req, res, next) => {
  try {
    const { id } = req.params;
    const { amount, description } = req.body || {};
    
    if (!amount || amount <= 0) {
      return res.status(400).json({ message: "Valid amount is required" });
    }

    const account = db.prepare("SELECT * FROM accounts WHERE id = ?").get(id);
    if (!account) {
      return res.status(404).json({ message: "Account not found" });
    }
    if (rejectDormantAccount(res, id)) return;

    const withdrawAmount = parseFloat(amount);
    const newBalance = account.balance - withdrawAmount;
    
    db.prepare("UPDATE accounts SET balance = @balance WHERE id = @id;").run({
      id,
      balance: newBalance,
    });

    db.prepare(
      `INSERT INTO account_transactions (accountId, type, amount, description, createdAt)
       VALUES (@accountId, 'withdraw', @amount, @description, @createdAt);`,
    ).run({
      accountId: id,
      amount: withdrawAmount,
      description: description || "Funds withdrawn",
      createdAt: new Date().toISOString(),
    });

    const updated = db
      .prepare(
        `SELECT a.*, c.name as currencyName FROM accounts a
         LEFT JOIN currencies c ON c.code = a.currencyCode
         WHERE a.id = ?;`,
      )
      .get(id);
    res.json(updated);
    scheduleCacheSync({
      scopes: ["accounts", "profitCalculations"],
      accountIds: [Number(id)],
    });
  } catch (error) {
    next(error);
  }
};

export const getAccountTransactions = (req, res, next) => {
  try {
    const { id } = req.params;
    const rows = db
      .prepare(
        `SELECT * FROM account_transactions 
         WHERE accountId = ? 
         ORDER BY createdAt DESC, id DESC;`,
      )
      .all(id);
    res.json(rows);
  } catch (error) {
    next(error);
  }
};

export const clearAllTransactionLogs = (req, res, next) => {
  try {
    // Get all accounts with their current balances before clearing logs
    const accounts = db.prepare("SELECT id, balance FROM accounts").all();
    
    // Delete all records from account_transactions table
    const result = db.prepare("DELETE FROM account_transactions").run();
    
    // For each account, log current balance as "Initial funds" (similar to account creation)
    const createdAt = new Date().toISOString();
    let initialFundsLogged = 0;
    
    accounts.forEach((account) => {
      if (account.balance !== 0) {
        db.prepare(
          `INSERT INTO account_transactions (accountId, type, amount, description, createdAt)
           VALUES (?, ?, ?, ?, ?);`
        ).run(
          account.id,
          account.balance > 0 ? 'add' : 'withdraw',
          Math.abs(account.balance),
          "Initial funds",
          createdAt
        );
        initialFundsLogged++;
      }
    });
    
    res.json({ 
      success: true, 
      deletedCount: result.changes,
      initialFundsLogged,
      message: `Successfully cleared ${result.changes} transaction log records and logged initial funds for ${initialFundsLogged} account(s)`
    });
    scheduleCacheSync({ scopes: ["accounts", "profitCalculations"] });
  } catch (error) {
    next(error);
  }
};

