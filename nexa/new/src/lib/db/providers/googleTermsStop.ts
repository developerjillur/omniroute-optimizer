import { GOOGLE_TERMS_MESSAGE } from "../../../../open-sse/services/googleTermsDenial.ts";

type Statement = { all(...bindings: string[]): unknown[] };
type Database = { prepare(sql: string): Statement };

/** One statement commits the original connection and all known rows for its Google identity. */
export function disableGoogleTermsRows(db: Database, connectionId: string, now: string): string[] {
  const rows = db
    .prepare(
      `
    WITH denied AS (
      SELECT id, NULLIF(lower(trim(email)), '') AS email FROM provider_connections
       WHERE id = ? AND provider IN ('agy', 'antigravity')
    )
    UPDATE provider_connections
       SET is_active = 0, test_status = 'banned', error_code = 403,
           last_error_type = 'account_deactivated', last_error_source = 'upstream',
           last_error = ?, last_error_at = ?, updated_at = ?, rate_limited_until = NULL,
           provider_specific_data = json_set(COALESCE(NULLIF(provider_specific_data, ''), '{}'),
             '$.googleTermsDeniedAt', ?, '$.banDisabledAt', ?)
     WHERE provider IN ('agy', 'antigravity')
       AND (id IN (SELECT id FROM denied) OR lower(trim(email)) IN (SELECT email FROM denied))
     RETURNING id
  `
    )
    .all(connectionId, GOOGLE_TERMS_MESSAGE, now, now, now, now);
  return rows.map((row) => (row as { id: string }).id);
}
