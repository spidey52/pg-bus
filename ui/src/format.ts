// Formatting. Every time on the page is in the server's TIMEZONE (GET /v1/admin/info); setZone() is called once
// after sign-in, before any page is drawn. UTC until then.

let ZONE = 'UTC';
let LABEL = 'UTC';
let WHEN: Intl.DateTimeFormat;
let HOUR: Intl.DateTimeFormat;
let DAY: Intl.DateTimeFormat;

export function setZone(tz: string) {
  try {
    WHEN = new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
    HOUR = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false });
    DAY = new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: 'numeric', month: 'short' });
    ZONE = tz;
    // a short name where the browser knows one (IST, CET, UTC), else the offset (GMT+5:30)
    const part = (loc: string) => new Intl.DateTimeFormat(loc, { timeZone: tz, timeZoneName: 'short' }).formatToParts(new Date()).find((p) => p.type === 'timeZoneName')?.value;
    LABEL = [part('en-IN'), part('en-GB'), part('en-US')].find((x) => x && !/^GMT[+-]/.test(x)) || part('en-GB') || tz;
  } catch {
    if (tz !== 'UTC') setZone('UTC');
  }
}
setZone('UTC');

export const zone = () => ZONE;
/** IST, UTC, GMT+2 … for column headings: "Published (IST)" */
export const zoneLabel = () => LABEL;

type T = string | number | Date | null | undefined;
const ms = (t: T) => (t == null ? NaN : t instanceof Date ? t.getTime() : typeof t === 'number' ? t : Date.parse(t));

/** "16 Dec, 14:05:09" */
export const fmtWhen = (t: T) => (Number.isFinite(ms(t)) ? WHEN.format(ms(t)) : '—');
/** "14:00" */
export const fmtHour = (t: T) => (Number.isFinite(ms(t)) ? HOUR.format(ms(t)) : '—');
export const fmtDay = (t: T) => (Number.isFinite(ms(t)) ? DAY.format(ms(t)) : '—');

/** "12 s ago", "in 3 min", "2 h 5 min ago", "4 days ago" */
export function fmtAgo(t: T) {
  const m = ms(t);
  if (!Number.isFinite(m)) return '—';
  const s = Math.round((Date.now() - m) / 1000);
  const a = Math.abs(s);
  const txt =
    a < 60 ? `${a} s` : a < 3600 ? `${Math.floor(a / 60)} min` : a < 86400 ? `${Math.floor(a / 3600)} h ${Math.floor((a % 3600) / 60)} min` : `${Math.floor(a / 86400)} day${a < 172800 ? '' : 's'}`;
  return s < 0 ? `in ${txt}` : `${txt} ago`;
}

/** 90 → "1 min 30 s", 604800 → "7 days" */
export function fmtDur(sec: number) {
  const d = Math.floor(sec / 86400),
    h = Math.floor((sec % 86400) / 3600),
    m = Math.floor((sec % 3600) / 60),
    x = sec % 60;
  const parts: string[] = [];
  if (d) parts.push(`${d} day${d === 1 ? '' : 's'}`);
  if (h) parts.push(`${h} h`);
  if (m) parts.push(`${m} min`);
  if (x && !d) parts.push(`${x} s`);
  return parts.join(' ') || '0 s';
}

export const fmtInt = (n: number | null | undefined) => (n == null ? '–' : Math.round(n).toLocaleString('en-US'));

/** minutes the zone is ahead of UTC at instant t */
function offsetMin(t: Date) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: ZONE, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
      .formatToParts(t)
      .map((x) => [x.type, x.value]),
  );
  return (Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(t.getTime() / 1000) * 1000) / 60000;
}
/** a time ↔ the value of an <input type="datetime-local">, in the server's zone */
export const toInput = (t: Date) => new Date(t.getTime() + offsetMin(t) * 60000).toISOString().slice(0, 16);
export const fromInput = (v: string) => {
  const asUtc = new Date(v + ':00Z');
  return new Date(asUtc.getTime() - offsetMin(asUtc) * 60000);
};
