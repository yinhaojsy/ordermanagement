import { db } from "../db.js";

/**
 * Check if user is admin (has all permissions or admin role)
 * @param {Object} userPermissions - User's permissions object
 * @returns {boolean}
 */
export function isAdmin(userPermissions) {
  if (!userPermissions || !userPermissions.actions) {
    return false;
  }
  
  // Check if user has all sections (admin typically has all sections)
  // Or check for a specific admin flag if you have one
  // For now, we'll check if they have deleteOrder permission which only admins have
  return userPermissions.actions.deleteOrder === true;
}

/**
 * Get user's permissions from database
 * @param {number} userId - User ID
 * @returns {Object|null} - Permissions object or null
 */
export function getUserPermissions(userId) {
  if (!userId) {
    return null;
  }
  
  const user = db.prepare("SELECT role FROM users WHERE id = ?").get(userId);
  if (!user || !user.role) {
    return null;
  }
  
  const roleRow = db.prepare("SELECT permissions FROM roles WHERE name = ?").get(user.role);
  if (!roleRow || !roleRow.permissions) {
    return { sections: [], actions: {} };
  }
  
  try {
    return JSON.parse(roleRow.permissions);
  } catch (e) {
    return { sections: [], actions: {} };
  }
}

/**
 * Check if user can modify an order (any authenticated user)
 */
export function canModifyOrder(order, userId) {
  if (!order || !userId) {
    return false;
  }
  return true;
}

/**
 * Check if user has the editAnyOrder permission (allows editing completed/cancelled orders)
 * @param {Object} userPermissions - User's permissions object
 * @returns {boolean}
 */
export function canEditAnyOrder(userPermissions) {
  if (!userPermissions || !userPermissions.actions) {
    return false;
  }
  return userPermissions.actions.editAnyOrder === true;
}

/** Team-wide order pins (top of list for all users); only roles with this action may pin/unpin/reorder. */
export function canPinOrders(userPermissions) {
  if (!userPermissions || !userPermissions.actions) {
    return false;
  }
  return userPermissions.actions.pinOrders === true;
}

export const ORDER_APPROVAL_REQUIRED_MESSAGE =
  "This role can save orders, but completing or confirming them requires approval.";

/** Restriction flag: role may create/save orders but cannot post balances. */
export function orderRequiresApproval(userPermissions) {
  return Boolean(userPermissions?.actions?.requiresApproval);
}

/**
 * If the user's role has Requires Approval, send 403 and return true.
 * Callers should return immediately when this returns true.
 */
export function rejectIfOrderRequiresApproval(userId, res) {
  if (!userId) return false;
  if (!orderRequiresApproval(getUserPermissions(userId))) return false;
  res.status(403).json({ message: ORDER_APPROVAL_REQUIRED_MESSAGE });
  return true;
}
