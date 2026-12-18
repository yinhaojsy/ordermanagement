import { db } from "../db.js";
import { extractBearerToken, verifyToken } from "../utils/tokens.js";
import { getUserPermissionsForRole } from "../utils/userAuth.js";

function resolveAccessToken(token) {
  const payload = verifyToken(token);
  if (!payload?.sub || payload.type !== "access") {
    return null;
  }
  const userId = parseInt(String(payload.sub), 10);
  if (!Number.isFinite(userId) || userId <= 0) return null;
  const tokenVersion = payload.tv === undefined || payload.tv === null ? 0 : Number(payload.tv);
  if (!Number.isInteger(tokenVersion) || tokenVersion < 0) return null;
  return { userId, tokenVersion };
}

function isAdminRole(req) {
  return req.user?.role === "admin";
}

function getPermissionsForRequest(req) {
  if (!req.user?.role) return { sections: [], actions: {} };
  return getUserPermissionsForRole(req.user.role).permissions || { sections: [], actions: {} };
}

export function authenticate(req, res, next) {
  try {
    const token = extractBearerToken(req);
    if (!token) {
      return res.status(401).json({ message: "Authentication required" });
    }

    const access = resolveAccessToken(token);
    if (!access) {
      return res.status(401).json({ message: "Invalid or expired token" });
    }

    const user = db.prepare("SELECT id, email, role, isSuspended, tokenVersion FROM users WHERE id = ?;").get(access.userId);
    if (!user) {
      return res.status(401).json({ message: "User not found" });
    }
    const currentVersion = Number.isInteger(user.tokenVersion) ? user.tokenVersion : 0;
    if (access.tokenVersion !== currentVersion) {
      return res.status(401).json({ message: "Invalid or expired token" });
    }
    if (user.isSuspended) {
      return res.status(401).json({
        message: "This account has been suspended. Please contact an administrator.",
        code: "ACCOUNT_SUSPENDED",
      });
    }

    const userId = access.userId;
    req.userId = userId;
    req.user = { id: user.id, email: user.email, role: user.role };
    next();
  } catch {
    return res.status(401).json({ message: "Invalid or expired token" });
  }
}

/** For SSE endpoints that pass token via query string. */
export function authenticateSse(req, res, next) {
  return authenticate(req, res, next);
}

export function requireAdmin(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ message: "Authentication required" });
  }
  if (req.user.role !== "admin") {
    return res.status(403).json({ message: "Admin access required" });
  }
  next();
}

export function requireSection(sectionKey) {
  return (req, res, next) => {
    if (!req.userId) {
      return res.status(401).json({ message: "Authentication required" });
    }
    if (isAdminRole(req)) {
      return next();
    }
    const permissions = getPermissionsForRequest(req);
    if (!permissions.sections?.includes(sectionKey)) {
      return res.status(403).json({ message: "You do not have access to this section" });
    }
    next();
  };
}

export function requireAnySection(...sectionKeys) {
  return (req, res, next) => {
    if (!req.userId) {
      return res.status(401).json({ message: "Authentication required" });
    }
    if (isAdminRole(req)) {
      return next();
    }
    const permissions = getPermissionsForRequest(req);
    const sections = permissions.sections || [];
    if (sectionKeys.some((key) => sections.includes(key))) {
      return next();
    }
    return res.status(403).json({ message: "You do not have access to this section" });
  };
}

export function requireAction(actionKey) {
  return (req, res, next) => {
    if (!req.userId) {
      return res.status(401).json({ message: "Authentication required" });
    }
    if (isAdminRole(req)) {
      return next();
    }
    const permissions = getPermissionsForRequest(req);
    if (!permissions.actions?.[actionKey]) {
      return res.status(403).json({ message: "You do not have permission for this action" });
    }
    next();
  };
}

export function requireAnyAction(...actionKeys) {
  return (req, res, next) => {
    if (!req.userId) {
      return res.status(401).json({ message: "Authentication required" });
    }
    if (isAdminRole(req)) {
      return next();
    }
    const permissions = getPermissionsForRequest(req);
    const actions = permissions.actions || {};
    if (actionKeys.some((key) => actions[key])) {
      return next();
    }
    return res.status(403).json({ message: "You do not have permission for this action" });
  };
}

/** Allow internal cron jobs (e.g. wallet auto-refresh) when INTERNAL_CRON_SECRET is set. */
export function authenticateOrInternalCron(req, res, next) {
  const secret = process.env.INTERNAL_CRON_SECRET;
  const provided = req.headers["x-internal-cron-secret"];
  if (secret && provided === secret) {
    req.userId = null;
    req.isInternalCron = true;
    return next();
  }
  return authenticate(req, res, next);
}
