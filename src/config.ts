/**
 * Every setting, from the environment. Only DATABASE_URL is required at start; without ADMIN_TOKEN the admin API and
 * the UI answer 503 (services still publish and pull).
 */
const str = (k: string, d = "") => (process.env[k] ?? d).trim();
const num = (k: string, d: number) => {
  const r = process.env[k];
  const v = Number(r);
  return r?.trim() && Number.isFinite(v) ? v : d;
};

/** an IANA time zone name the runtime knows, else UTC (with a warning) */
function zone(tz: string) {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return tz;
  } catch {
    console.warn(`[config] TIMEZONE ${tz} is not a known time zone, using UTC`);
    return "UTC";
  }
}

/** the server's version (package.json) */
export const VERSION: string = (await import("../package.json", { with: { type: "json" } })).default.version;

function read() {
  return {
    /** its own database */
    databaseUrl: str("DATABASE_URL"),
    /** connections per process: the database server is shared, keep it small */
    dbPoolMax: num("DB_POOL_MAX", 6),
    port: num("PORT", 4024),
    /** the admin API and the UI: Authorization: Bearer <ADMIN_TOKEN> */
    adminToken: str("ADMIN_TOKEN"),
    /** largest payload a publisher may send, bytes of JSON */
    maxPayloadBytes: num("MAX_PAYLOAD_BYTES", 256 * 1024),
    /** events (and their deliveries and attempts) older than this are removed, unless a delivery is still pending */
    retentionDays: num("RETENTION_DAYS", 30),
    /**
     * ONE query per API process every this many ms asks which subscriptions with sockets here (and free handlers)
     * have something due that this process did not publish itself: a publish through another API process, a delayed
     * event, a retry, an expired lease. A publish through this process is sent at once.
     */
    pollCheckMs: num("POLL_CHECK_MS", 1000),
    /**
     * the safety net: a subscription that sets no maxAge of its own gets this many days; anything waiting longer is
     * expired (so a subscription nobody runs any more cannot pile up forever)
     */
    defaultMaxAgeDays: num("DEFAULT_MAX_AGE_DAYS", 7),
    /** the UI's time zone and the hours of its per-hour chart (IANA name); an unknown name falls back to UTC */
    timezone: zone(str("TIMEZONE", "UTC") || "UTC"),
  };
}

export let config = read();

/** tests change the environment and read it again */
export function reloadConfig() {
  config = read();
}
