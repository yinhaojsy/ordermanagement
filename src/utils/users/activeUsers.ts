type SuspendableUser = {
  id: number;
  role?: string;
  isSuspended?: boolean | number | null;
};

export function isUserSuspended(user: { isSuspended?: boolean | number | null } | null | undefined): boolean {
  return user?.isSuspended === true || user?.isSuspended === 1;
}

/** Handlers available for a new assignment. A suspended user stays only when they are already the current handler. */
export function selectableHandlers<T extends SuspendableUser>(
  users: T[],
  currentHandlerId?: string | number | null,
): T[] {
  return users.filter((user) => {
    if (user.role === "admin") return false;
    if (!isUserSuspended(user)) return true;
    if (currentHandlerId == null || currentHandlerId === "") return false;
    return String(user.id) === String(currentHandlerId);
  });
}
