/**
 * What a stored row holds, as text to compare, without the fields a sync itself
 * writes. Two reads that differ mean the row was edited in between, which a
 * timestamp only shows if the app maintains one.
 */
export function rowContents(row: object): string {
  const { externalId, lastSyncedAt, updatedAt, ...rest } = row as Record<string, unknown>;
  return JSON.stringify(rest, (_key, value) => (typeof value === "bigint" ? String(value) : value));
}
