/**
 * Retention, run by the API once an hour (only one process at a time: a session advisory lock): events older than
 * RETENTION_DAYS go, with their deliveries and attempts, unless a delivery of theirs is still pending. Deleted in
 * batches so no statement runs long.
 */
import { config } from "./config";
import { pool } from "./db/client";

export async function cleanup(days = config.retentionDays, batch = 5000): Promise<{ events: number; skipped: boolean }> {
  const c = await pool.connect();
  try {
    const got = (await c.query(`select pg_try_advisory_lock(hashtext('pg-bus:cleanup')) as ok`)).rows[0].ok;
    if (!got) return { events: 0, skipped: true };
    let total = 0;
    try {
      for (;;) {
        const r = await c.query(
          `delete from events where id in (
             select e.id from events e
              where e.created_at < now() - make_interval(days => $1)
                and not exists (select 1 from deliveries d where d.event_id = e.id and d.status = 'pending')
              limit $2)`,
          [Math.max(1, Math.trunc(days)), batch],
        );
        total += r.rowCount ?? 0;
        if ((r.rowCount ?? 0) < batch) break;
      }
    } finally {
      await c.query(`select pg_advisory_unlock(hashtext('pg-bus:cleanup'))`).catch(() => undefined);
    }
    return { events: total, skipped: false };
  } finally {
    c.release();
  }
}
