export function isDormantAccount(account: { dormant?: number | boolean | null }) {
  return account.dormant === true || account.dormant === 1;
}

/** Active accounts, plus any dormant account that is already selected. */
export function accountsForPicker<T extends { id: number; dormant?: number | boolean | null }>(
  accounts: T[],
  pinnedIds: Array<number | string | null | undefined> = [],
): T[] {
  const pinned = new Set(
    pinnedIds.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0),
  );
  return accounts.filter((account) => !isDormantAccount(account) || pinned.has(account.id));
}
