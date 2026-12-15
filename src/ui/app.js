// pg-bus: the monitoring page. Plain modules, no build. Talks to /v1/admin/* with the admin token kept in this
// browser (localStorage). Times are shown in the server's TIMEZONE (GET /v1/admin/info).

import { guideHtml } from "./guide.js";

const $main = document.getElementById("main");
const $toast = document.getElementById("toast");
const $dialog = document.getElementById("dialog");
const $refresh = document.getElementById("refresh");
const $signout = document.getElementById("signout");
const TOKEN_KEY = "pg-bus-admin-token";
let timer = null;

// ------------------------------------------------------------------ helpers

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k === "html") el.innerHTML = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

// the server's TIMEZONE: set once after sign-in (setZone), UTC until then
let ZONE = "UTC";
let ZONE_LABEL = "UTC";
let TIME_FMT, HOUR_FMT;
function setZone(tz) {
  try {
    TIME_FMT = new Intl.DateTimeFormat("en-GB", { timeZone: tz, day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
    HOUR_FMT = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false });
    ZONE = tz;
    // a short name where the browser knows one (IST, CET, UTC), else the offset (GMT+5:30)
    const part = (loc) => new Intl.DateTimeFormat(loc, { timeZone: tz, timeZoneName: "short" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value;
    ZONE_LABEL = [part("en-IN"), part("en-GB"), part("en-US")].find((x) => x && !/^GMT[+-]/.test(x)) || part("en-GB") || tz;
  } catch {
    if (tz !== "UTC") setZone("UTC");
  }
}
setZone("UTC");
const fmt = (t) => (t ? TIME_FMT.format(new Date(t)) : "—");
/** minutes the zone is ahead of UTC at instant t */
function zoneOffset(t) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: ZONE, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(t).map((x) => [x.type, x.value]));
  return (Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(t.getTime() / 1000) * 1000) / 60000;
}
/** a Date ↔ the value of an <input type="datetime-local"> in the zone */
const toLocalInput = (t) => new Date(t.getTime() + zoneOffset(t) * 60000).toISOString().slice(0, 16);
const fromLocalInput = (v) => {
  const asUtc = new Date(v + ":00Z");
  return new Date(asUtc.getTime() - zoneOffset(asUtc) * 60000);
};
function ago(t) {
  if (!t) return "—";
  const s = Math.round((Date.now() - new Date(t).getTime()) / 1000);
  const fut = s < 0;
  const a = Math.abs(s);
  const txt = a < 60 ? `${a}s` : a < 3600 ? `${Math.floor(a / 60)}m` : a < 86400 ? `${Math.floor(a / 3600)}h ${Math.floor((a % 3600) / 60)}m` : `${Math.floor(a / 86400)}d`;
  return fut ? `in ${txt}` : `${txt} ago`;
}
const timeCell = (t) => h("span", { title: fmt(t) + " " + ZONE_LABEL }, ago(t));

function toast(msg, bad = false) {
  $toast.textContent = msg;
  $toast.className = "toast" + (bad ? " bad" : "");
  $toast.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => ($toast.hidden = true), bad ? 6000 : 2500);
}

async function api(path, opts = {}) {
  const res = await fetch("/v1/admin" + path, {
    method: opts.method || "GET",
    headers: { Authorization: "Bearer " + localStorage.getItem(TOKEN_KEY), ...(opts.body ? { "Content-Type": "application/json" } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (res.status === 401) {
    localStorage.removeItem(TOKEN_KEY);
    route();
    throw new Error("Signed out");
  }
  if (!res.ok || json.success === false) throw new Error(json.message || `HTTP ${res.status}`);
  return json;
}

async function act(fn, ok) {
  try {
    const r = await fn();
    if (ok) toast(typeof ok === "function" ? ok(r) : ok);
    return r;
  } catch (err) {
    toast(err.message, true);
    throw err;
  }
}

/** 90 → "1 min 30 s", 604800 → "7 days" */
function durText(sec) {
  const d = Math.floor(sec / 86400), hh = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60), x = sec % 60;
  const parts = [];
  if (d) parts.push(`${d} day${d === 1 ? "" : "s"}`);
  if (hh) parts.push(`${hh} h`);
  if (m) parts.push(`${m} min`);
  if (x && !d) parts.push(`${x} s`);
  return parts.join(" ") || "0 s";
}

function statusPill(s, attempts, claimedBy) {
  if (s === "delivered") return h("span", { class: "pill ok" }, "delivered");
  if (s === "dead") return h("span", { class: "pill bad" }, "dead");
  if (s === "expired") return h("span", { class: "pill", title: "not handled before its deadline; not sent any more" }, "expired");
  if (s === "pending" && claimedBy) return h("span", { class: "pill", title: "leased by " + claimedBy }, "handling");
  if (s === "pending" && attempts > 0) return h("span", { class: "pill warn" }, "retrying");
  return h("span", { class: "pill" }, "waiting");
}

function table(cols, rows, onClick) {
  if (!rows.length) return h("div", { class: "panel" }, h("div", { class: "empty" }, "Nothing here yet"));
  return h(
    "div",
    { class: "panel" },
    h(
      "table",
      {},
      h("thead", {}, h("tr", {}, cols.map((c) => h("th", { class: c.num ? "num" : "" }, c.label)))),
      h(
        "tbody",
        {},
        rows.map((r) =>
          h(
            "tr",
            { class: onClick ? "click" : "", onclick: onClick ? (e) => !e.target.closest("button,a") && onClick(r) : null },
            cols.map((c) => h("td", { class: [c.num ? "num" : "", c.wrap ? "wrap" : ""].join(" ") }, c.get(r))),
          ),
        ),
      ),
    ),
  );
}

function openDialog(title, body, buttons) {
  $dialog.replaceChildren(
    h("div", { class: "dhead" }, title),
    h("div", { class: "dbody" }, body),
    h("div", { class: "dfoot" }, buttons.length ? buttons : [h("button", { class: "ghost", onclick: () => $dialog.close() }, "Close")]),
  );
  $dialog.showModal();
}

function copyable(text) {
  return h(
    "div",
    { class: "secret" },
    h("code", {}, text),
    h("button", { class: "ghost small", onclick: () => navigator.clipboard.writeText(text).then(() => toast("Copied")) }, "Copy"),
  );
}

const topicsText = (list) => (list || []).map((t) => h("span", { class: "tag" }, t));

function autoRefresh(fn, ms = 5000) {
  clearInterval(timer);
  timer = setInterval(() => document.visibilityState === "visible" && !$dialog.open && fn().catch(() => {}), ms);
  $refresh.textContent = `auto-refresh ${ms / 1000}s`;
}

// ------------------------------------------------------------------ pages

function login() {
  $signout.hidden = true;
  const input = h("input", { type: "password", placeholder: "Admin token", autofocus: true });
  $main.replaceChildren(
    h(
      "div",
      { class: "login panel pad" },
      h("h1", {}, "Sign in"),
      h("p", { class: "muted" }, "The ADMIN_TOKEN of this pg-bus server. It stays in this browser."),
      h(
        "form",
        {
          onsubmit: async (e) => {
            e.preventDefault();
            localStorage.setItem(TOKEN_KEY, input.value.trim());
            try {
              await api("/stats");
              location.hash = "#/overview";
              route();
            } catch (err) {
              toast(err.message === "Signed out" ? "Wrong token" : err.message, true);
            }
          },
        },
        input,
        h("button", { type: "submit" }, "Sign in"),
      ),
    ),
  );
}

async function overview() {
  const draw = async () => {
    const [{ data }, { data: hourly }] = await Promise.all([api("/stats"), api("/stats/hourly")]);
    const t = data.totals;
    const max = Math.max(1, ...hourly.map((x) => Math.max(x.published, x.delivered + x.failed)));
    $main.replaceChildren(
      h("div", { class: "head" }, h("h1", {}, "Overview")),
      h(
        "div",
        { class: "cards" },
        card("Events, last hour", t.events_1h),
        card("Events, 24 h", t.events_24h),
        card("Waiting", t.pending, t.pending > 0 ? "warn" : ""),
        card("Dead", t.dead, t.dead > 0 ? "bad" : ""),
        card("Expired", t.expired),
        card("Failed tries, 24 h", t.failed_tries_24h, t.failed_tries_24h > 0 ? "warn" : ""),
        card("Consumers online", t.consumers_online),
      ),
      h("h2", {}, "Deliveries per hour (24 h)"),
      h(
        "div",
        { class: "panel" },
        h(
          "div",
          { class: "bars" },
          hourly.map((x) =>
            h(
              "div",
              { class: "bar", title: `${HOUR_FMT.format(new Date(x.hour))} ${ZONE_LABEL} · published ${x.published} · delivered ${x.delivered} · failed ${x.failed}` },
              h("span", { class: "d", style: `height:${(x.delivered / max) * 100}%` }),
              h("span", { class: "f", style: `height:${(x.failed / max) * 100}%` }),
            ),
          ),
        ),
        h("div", { class: "bars-axis" }, h("span", {}, HOUR_FMT.format(new Date(hourly[0].hour)), " ", ZONE_LABEL), h("span", {}, "now")),
      ),
      h("h2", {}, "Subscriptions"),
      table(
        [
          { label: "Subscription", get: (s) => h("div", {}, h("strong", {}, s.name), h("div", { class: "muted small" }, s.service, " · ", topicsText(s.topics))) },
          { label: "State", get: subState },
          { label: "Consumers", num: true, get: (s) => (s.consumers_online ? s.consumers_online : h("span", { style: "color:var(--bad);font-weight:600", title: "no process connected for this subscription in the last 90 s" }, 0)) },
          { label: "Waiting", num: true, get: (s) => s.pending - s.in_flight },
          { label: "Handling", num: true, get: (s) => s.in_flight },
          { label: "Retrying", num: true, get: (s) => s.retrying },
          { label: "Dead", num: true, get: (s) => (s.dead ? h("span", { style: "color:var(--bad);font-weight:600" }, s.dead) : 0) },
          { label: "Expired", num: true, get: (s) => s.expired },
          { label: "Delivered 24 h", num: true, get: (s) => s.delivered_24h },
          { label: "Oldest due", get: (s) => (s.oldest_due ? timeCell(s.oldest_due) : "—") },
          { label: "Last delivered", get: (s) => timeCell(s.last_delivered_at) },
          { label: "Last error", wrap: true, get: (s) => h("span", { class: "muted small" }, s.last_error || "") },
        ],
        data.subscriptions,
        (s) => (location.hash = `#/subscriptions/${s.id}`),
      ),
      h("h2", {}, "Topics, last 24 h"),
      table(
        [
          { label: "Topic", get: (r) => h("code", {}, r.topic) },
          { label: "Events", num: true, get: (r) => r.n },
          { label: "Last", get: (r) => timeCell(r.last_at) },
        ],
        data.topics,
        (r) => (location.hash = `#/events?topic=${encodeURIComponent(r.topic)}`),
      ),
    );
  };
  await draw();
  autoRefresh(draw);
}

/** a subscription nobody has run for 3 days or more is probably abandoned: say so */
const IDLE_DAYS = 3;
function subState(s) {
  if (!s.active) return h("span", { class: "pill" }, "paused");
  if (!s.consumers_online) {
    const days = s.last_seen_at ? (Date.now() - new Date(s.last_seen_at).getTime()) / 86_400_000 : null;
    if (days == null) return h("span", { class: "pill bad", title: "no process has ever connected for it" }, "never connected");
    if (days >= IDLE_DAYS) return h("span", { class: "pill bad", title: "no process connected for days: still needed? Pause or delete it" }, `no consumer for ${Math.floor(days)} days`);
    return h("span", { class: "pill bad" }, "no consumer");
  }
  if (s.dead > 0) return h("span", { class: "pill bad" }, "has dead");
  if (s.retrying > 0) return h("span", { class: "pill warn" }, "retrying");
  return h("span", { class: "pill ok" }, "healthy");
}

function card(label, value, tone = "") {
  return h("div", { class: "card " + tone }, h("div", { class: "label" }, label), h("div", { class: "value" }, value ?? 0));
}

function deliveriesSummary(d) {
  const parts = [];
  if (d.delivered) parts.push(h("span", { class: "pill ok" }, `${d.delivered} delivered`));
  if (d.pending) parts.push(h("span", { class: "pill warn" }, `${d.pending} waiting`));
  if (d.dead) parts.push(h("span", { class: "pill bad" }, `${d.dead} dead`));
  if (d.expired) parts.push(h("span", { class: "pill" }, `${d.expired} expired`));
  if (!parts.length) parts.push(h("span", { class: "muted small" }, "no subscriber"));
  return h("div", { class: "actions" }, parts);
}

async function eventsPage(params) {
  clearInterval(timer);
  $refresh.textContent = "";
  const f = { topic: params.get("topic") || "", source: params.get("source") || "", key: params.get("key") || "" };
  const inputs = {
    topic: h("input", { placeholder: "topic (orders.# allowed)", value: f.topic }),
    source: h("input", { placeholder: "publisher", value: f.source }),
    key: h("input", { placeholder: "key", value: f.key }),
  };
  const list = h("div", {});
  const more = h("button", { class: "ghost", hidden: true }, "Load more");
  let rows = [];
  let next = null;
  const cols = [
    { label: "Published", get: (e) => timeCell(e.createdAt) },
    { label: "Topic", get: (e) => h("code", {}, e.topic) },
    { label: "Key", get: (e) => (e.key ? h("code", {}, e.key) : "—") },
    { label: "Publisher", get: (e) => e.source },
    { label: "Delivery", get: (e) => h("div", {}, deliveriesSummary(e.deliveries), new Date(e.deliverAt) > new Date() ? h("div", { class: "muted small" }, "delayed until " + fmt(e.deliverAt)) : null) },
  ];
  const load = async (append) => {
    const q = new URLSearchParams({ limit: "50" });
    for (const [k, v] of Object.entries(f)) if (v) q.set(k, v);
    if (append && next) q.set("before", next);
    const r = await api("/events?" + q);
    rows = append ? rows.concat(r.data) : r.data;
    next = r.next;
    list.replaceChildren(table(cols, rows, (e) => (location.hash = `#/events/${e.id}`)));
    more.hidden = !next;
  };
  more.onclick = () => act(() => load(true));
  $main.replaceChildren(
    h("div", { class: "head" }, h("h1", {}, "Events"), h("div", { class: "grow" }), h("button", { onclick: publishDialog }, "Publish a test event")),
    h(
      "form",
      {
        class: "filters",
        onsubmit: (e) => {
          e.preventDefault();
          const q = new URLSearchParams();
          for (const k of Object.keys(inputs)) if (inputs[k].value.trim()) q.set(k, inputs[k].value.trim());
          location.hash = "#/events" + (q.size ? "?" + q : "");
        },
      },
      inputs.topic,
      inputs.source,
      inputs.key,
      h("button", { type: "submit", class: "ghost" }, "Filter"),
      h("button", { type: "button", class: "ghost", onclick: () => act(() => load(false), "Refreshed") }, "Refresh"),
    ),
    list,
    h("div", { style: "margin-top:12px" }, more),
  );
  await load(false);
}

function publishDialog() {
  const topic = h("input", { placeholder: "e.g. test.hello" });
  const key = h("input", { placeholder: "optional" });
  const delay = h("input", { type: "number", min: "0", placeholder: "0" });
  const payload = h("textarea", {}, '{\n  "hello": "world"\n}');
  openDialog(
    "Publish a test event",
    h(
      "form",
      { class: "grid", onsubmit: (e) => e.preventDefault() },
      h("label", {}, "Topic"), topic,
      h("label", {}, "Key"), key,
      h("label", {}, "Delay (seconds)"), delay,
      h("label", { class: "full" }, "Payload (JSON)"),
      h("div", { class: "full" }, payload),
      h("div", { class: "hint full muted" }, 'Published as source "admin" to every subscriber whose topics match.'),
    ),
    [
      h("button", { class: "ghost", onclick: () => $dialog.close() }, "Cancel"),
      h(
        "button",
        {
          onclick: async () => {
            let body;
            try {
              body = { topic: topic.value.trim(), payload: JSON.parse(payload.value || "{}") };
            } catch {
              return toast("Payload is not valid JSON", true);
            }
            if (key.value.trim()) body.key = key.value.trim();
            if (delay.value) body.delaySeconds = Number(delay.value);
            const r = await act(() => api("/events", { method: "POST", body }), (r) => `Published to ${r.data.deliveries} subscriber(s)`);
            $dialog.close();
            location.hash = `#/events/${r.data.id}`;
          },
        },
        "Publish",
      ),
    ],
  );
}

async function eventDetail(id) {
  clearInterval(timer);
  const draw = async () => {
    const { data } = await api(`/events/${id}`);
    const e = data.event;
    $main.replaceChildren(
      h("div", { class: "head" }, h("a", { href: "#/events" }, "← Events"), h("h1", {}, e.topic)),
      h(
        "div",
        { class: "split" },
        h(
          "div",
          { class: "panel pad" },
          h(
            "dl",
            { class: "kv" },
            h("dt", {}, "Event id"), h("dd", { class: "mono" }, e.id),
            h("dt", {}, "Topic"), h("dd", {}, h("code", {}, e.topic)),
            h("dt", {}, "Key"), h("dd", {}, e.key ? h("a", { href: `#/events?key=${encodeURIComponent(e.key)}` }, e.key) : "—"),
            h("dt", {}, "Publisher"), h("dd", {}, e.source),
            h("dt", {}, "Dedupe key"), h("dd", { class: "mono" }, e.dedupeKey || "—"),
            h("dt", {}, "Published"), h("dd", {}, fmt(e.createdAt), " ", ZONE_LABEL),
            h("dt", {}, "Deliver from"), h("dd", {}, fmt(e.deliverAt), " ", ZONE_LABEL),
            h("dt", {}, "Expires"), h("dd", {}, e.expiresAt ? [fmt(e.expiresAt), " ", ZONE_LABEL, " ", h("span", { class: "muted small" }, "(set by the publisher: useless to every subscriber after this)")] : h("span", { class: "muted" }, "no limit of its own (each subscriber's max age applies)")),
          ),
        ),
        h("div", {}, h("pre", {}, JSON.stringify(e.payload, null, 2))),
      ),
      h("h2", {}, "Deliveries"),
      h("div", {}, data.deliveries.length
        ? data.deliveries.map((d) =>
            h(
              "div",
              { class: "panel", style: "margin-bottom:12px" },
              h(
                "div",
                { class: "head", style: "padding:12px 12px 0;margin:0 0 8px" },
                h("a", { href: `#/subscriptions/${d.subscriptionId}` }, h("strong", {}, d.subscription)),
                statusPill(d.status, d.attempts, d.claimedBy),
                h("span", { class: "muted small" }, `${d.attempts} tr${d.attempts === 1 ? "y" : "ies"}`),
                d.status === "pending" && d.claimedBy ? h("span", { class: "muted small mono" }, d.claimedBy) : null,
                d.status === "pending" && !d.claimedBy ? h("span", { class: "muted small" }, "next try " + ago(d.nextAttemptAt)) : null,
                d.status === "delivered" ? h("span", { class: "muted small" }, "at " + fmt(d.deliveredAt) + " " + ZONE_LABEL) : null,
                d.status === "pending" ? h("span", { class: "muted small", title: fmt(d.expiresAt) + " " + ZONE_LABEL }, "expires " + ago(d.expiresAt)) : null,
                d.status === "expired" ? h("span", { class: "muted small" }, "deadline was " + fmt(d.expiresAt) + " " + ZONE_LABEL) : null,
                h("div", { class: "grow" }),
                deliveryButtons(d, draw),
              ),
              d.tries.length
                ? h(
                    "table",
                    {},
                    h("thead", {}, h("tr", {}, ["Time", "Consumer", "Outcome", "Took", "Error"].map((x) => h("th", {}, x)))),
                    h(
                      "tbody",
                      {},
                      d.tries.map((t) =>
                        h(
                          "tr",
                          {},
                          h("td", {}, fmt(t.at)),
                          h("td", { class: "mono" }, t.consumer),
                          h("td", {}, h("span", { class: "pill " + (t.outcome === "ack" ? "ok" : "bad") }, t.outcome === "ack" ? "done" : t.outcome === "nack" ? "failed" : t.outcome === "timeout" ? "lease ran out" : t.outcome)),
                          h("td", { class: "num" }, t.durationMs == null ? "—" : `${t.durationMs} ms`),
                          h("td", { class: "wrap small" }, t.error || ""),
                        ),
                      ),
                    ),
                  )
                : h("div", { class: "empty" }, d.claimedBy ? "Being handled now" : "Not handed out yet"),
            ),
          )
        : h("div", { class: "panel" }, h("div", { class: "empty" }, "No subscription matched this topic when it was published"))),
    );
  };
  await draw();
  autoRefresh(draw);
}

function deliveryButtons(d, after) {
  const out = [];
  if (d.status === "pending" && d.claimedBy) return h("div", {});
  if (d.status !== "delivered")
    out.push(h("button", { class: "ghost small", onclick: () => act(() => api(`/deliveries/${d.id}/retry`, { method: "POST" }), "Queued to try now").then(after) }, d.status === "dead" || d.status === "expired" ? "Send again" : "Try now"));
  if (d.status === "pending")
    out.push(h("button", { class: "danger small", onclick: () => confirm("Give up on this delivery? It becomes dead.") && act(() => api(`/deliveries/${d.id}/skip`, { method: "POST" }), "Skipped").then(after) }, "Skip"));
  return h("div", { class: "actions" }, out);
}

async function deliveriesPage(params) {
  clearInterval(timer);
  const subs = (await api("/subscriptions")).data;
  const status = h(
    "select",
    {},
    [["", "All"], ["pending", "Not done yet"], ["leased", "Being handled"], ["retrying", "Retrying"], ["dead", "Dead"], ["expired", "Expired"], ["delivered", "Delivered"]].map(([v, l]) => h("option", { value: v, selected: params.get("status") === v }, l)),
  );
  const sub = h("select", {}, h("option", { value: "" }, "All subscriptions"), subs.map((s) => h("option", { value: s.id, selected: params.get("subscription") === s.id }, s.name)));
  const go = () => {
    const q = new URLSearchParams();
    if (status.value) q.set("status", status.value);
    if (sub.value) q.set("subscription", sub.value);
    location.hash = "#/deliveries" + (q.size ? "?" + q : "");
  };
  status.onchange = go;
  sub.onchange = go;
  const list = h("div", {});
  const more = h("button", { class: "ghost", hidden: true }, "Load more");
  let rows = [];
  let next = null;
  const load = async (append) => {
    const q = new URLSearchParams({ limit: "50" });
    if (params.get("status")) q.set("status", params.get("status"));
    if (params.get("subscription")) q.set("subscription", params.get("subscription"));
    if (append && next) q.set("before", next);
    const r = await api("/deliveries?" + q);
    rows = append ? rows.concat(r.data) : r.data;
    next = r.next;
    list.replaceChildren(
      table(
        [
          { label: "Queued", get: (d) => timeCell(d.createdAt) },
          { label: "Topic", get: (d) => h("div", {}, h("code", {}, d.topic), d.key ? h("div", { class: "muted small mono" }, d.key) : null) },
          { label: "Subscription", get: (d) => d.subscription },
          { label: "Status", get: (d) => statusPill(d.status, d.attempts, d.claimedBy) },
          { label: "Tries", num: true, get: (d) => d.attempts },
          { label: "Last error", wrap: true, get: (d) => h("span", { class: "small muted" }, d.lastError || "") },
          { label: "Next / done", get: (d) => (d.status === "pending" ? (d.claimedBy ? h("span", { class: "mono small" }, d.claimedBy) : timeCell(d.nextAttemptAt)) : d.status === "delivered" ? timeCell(d.deliveredAt) : "—") },
          { label: "", get: (d) => deliveryButtons(d, () => load(false)) },
        ],
        rows,
        (d) => (location.hash = `#/events/${d.eventId}`),
      ),
    );
    more.hidden = !next;
  };
  more.onclick = () => act(() => load(true));
  $main.replaceChildren(
    h("div", { class: "head" }, h("h1", {}, "Deliveries")),
    h("div", { class: "filters" }, status, sub, h("button", { class: "ghost", onclick: () => act(() => load(false), "Refreshed") }, "Refresh")),
    list,
    h("div", { style: "margin-top:12px" }, more),
  );
  await load(false);
}

async function subscriptionsPage() {
  clearInterval(timer);
  $refresh.textContent = "";
  const { data } = await api("/subscriptions");
  $main.replaceChildren(
    h("div", { class: "head" }, h("h1", {}, "Subscriptions")),
    h("p", { class: "muted" }, "Each service declares its subscriptions in its own code (events.subscribe). Topics and rules come from there; here you can pause, replay, send dead events again, or delete."),
    table(
      [
        { label: "Name", get: (s) => h("strong", {}, s.name) },
        { label: "Service", get: (s) => s.service },
        { label: "Topics", get: (s) => topicsText(s.topics) },
        { label: "State", get: (s) => (s.active ? h("span", { class: "pill ok" }, "active") : h("span", { class: "pill" }, "paused")) },
        { label: "In order per key", get: (s) => (s.ordered ? "yes" : "—") },
        { label: "Tries", num: true, get: (s) => s.maxAttempts },
        { label: "At once", num: true, get: (s) => s.maxInFlight },
        { label: "Lease", num: true, get: (s) => s.leaseSeconds + " s" },
      ],
      data,
      (s) => (location.hash = `#/subscriptions/${s.id}`),
    ),
  );
}

async function subscriptionDetail(id) {
  clearInterval(timer);
  $refresh.textContent = "";
  const draw = async () => {
    const [{ data: s }, { data: stats }, { data: recent }] = await Promise.all([api(`/subscriptions/${id}`), api("/stats"), api(`/deliveries?subscription=${id}&limit=20`)]);
    const st = stats.subscriptions.find((x) => x.id === id) || {};
    const online = (k) => Date.now() - new Date(k.lastSeenAt).getTime() < 90_000;
    const replay = () => {
      const since = h("input", { type: "datetime-local" });
      since.value = toLocalInput(new Date(Date.now() - 3600_000));
      openDialog(
        `Replay to ${s.name}`,
        h(
          "form",
          { class: "grid", onsubmit: (e) => e.preventDefault() },
          h("label", {}, `Since (${ZONE_LABEL})`), since,
          h("div", { class: "hint" }, "Every stored event from then on that matches this subscription's topics is handed out again (already delivered ones too)."),
        ),
        [
          h("button", { class: "ghost", onclick: () => $dialog.close() }, "Cancel"),
          h(
            "button",
            {
              onclick: async () => {
                const iso = fromLocalInput(since.value).toISOString();
                await act(() => api(`/subscriptions/${id}/replay`, { method: "POST", body: { since: iso } }), (r) => `${r.data.queued} queued`);
                $dialog.close();
                draw();
              },
            },
            "Replay",
          ),
        ],
      );
    };
    $main.replaceChildren(
      h(
        "div",
        { class: "head" },
        h("a", { href: "#/subscriptions" }, "← Subscriptions"),
        h("h1", {}, s.name),
        subState({ ...st, active: s.active }),
        h("div", { class: "grow" }),
        h(
          "div",
          { class: "actions" },
          h("button", { class: "ghost", onclick: () => act(() => api(`/subscriptions/${id}`, { method: "PATCH", body: { active: !s.active } }), s.active ? "Paused" : "Resumed").then(draw) }, s.active ? "Pause" : "Resume"),
          h("button", { class: "ghost", onclick: replay }, "Replay…"),
          st.dead ? h("button", { class: "ghost", onclick: () => act(() => api(`/subscriptions/${id}/retry-dead`, { method: "POST" }), (r) => `${r.data.queued} queued`).then(draw) }, `Send ${st.dead} dead again`) : null,
          st.expired ? h("button", { class: "ghost", onclick: () => confirm(`Send ${st.expired} expired events again? They get a fresh deadline of ${durText(s.maxAgeSeconds)}.`) && act(() => api(`/subscriptions/${id}/retry-expired`, { method: "POST" }), (r) => `${r.data.queued} queued`).then(draw) }, `Send ${st.expired} expired again`) : null,
          h("button", { class: "danger", onclick: () => confirm(`Delete ${s.name} and all its deliveries? If the service still runs, its next start declares it again (empty).`) && act(() => api(`/subscriptions/${id}`, { method: "DELETE" }), "Deleted").then(() => (location.hash = "#/subscriptions")) }, "Delete"),
        ),
      ),
      h(
        "div",
        { class: "cards" },
        card("Consumers online", st.consumers_online, st.consumers_online ? "" : "bad"),
        card("Waiting", (st.pending || 0) - (st.in_flight || 0), st.due ? "warn" : ""),
        card("Being handled", st.in_flight),
        card("Retrying", st.retrying, st.retrying ? "warn" : ""),
        card("Dead", st.dead, st.dead ? "bad" : ""),
        card("Expired", st.expired),
        card("Delivered, 24 h", st.delivered_24h),
      ),
      h("h2", {}, "Consumers"),
      table(
        [
          { label: "Consumer", get: (k) => h("span", { class: "mono" }, k.consumerId) },
          { label: "Host", get: (k) => k.host || "—" },
          { label: "State", get: (k) => (online(k) ? h("span", { class: "pill ok" }, "online") : h("span", { class: "pill" }, "gone")) },
          { label: "Last seen", get: (k) => timeCell(k.lastSeenAt) },
          { label: "First seen", get: (k) => timeCell(k.firstSeenAt) },
          { label: "SDK", get: (k) => k.sdkVersion || "—" },
        ],
        s.consumers,
      ),
      h("h2", {}, "Settings ", h("span", { class: "muted small" }, "(from the service's code)")),
      h(
        "div",
        { class: "panel pad" },
        h(
          "dl",
          { class: "kv" },
          h("dt", {}, "Service"), h("dd", {}, s.service),
          h("dt", {}, "Topics"), h("dd", {}, topicsText(s.topics)),
          h("dt", {}, "Tries before dead"), h("dd", {}, s.maxAttempts, h("span", { class: "muted small" }, "  (waits 10 s, 20 s, 40 s … up to 1 h between tries)")),
          h("dt", {}, "At once (max)"), h("dd", {}, s.maxInFlight, h("span", { class: "muted small" }, "  across all consumers")),
          h("dt", {}, "Lease"), h("dd", {}, s.leaseSeconds, " s", h("span", { class: "muted small" }, "  (renewed while a handler runs; a consumer that dies loses it after this)")),
          h("dt", {}, "In order per key"), h("dd", {}, s.ordered ? "yes" : "no"),
          h("dt", {}, "Max age"), h("dd", {}, durText(s.maxAgeSeconds), h("span", { class: "muted small" }, "  (an event not handled this long after it was due is expired; an event's own expiry can be sooner)")),
          h("dt", {}, "Declared"), h("dd", {}, fmt(s.createdAt), " ", ZONE_LABEL, ", last ", fmt(s.updatedAt), " ", ZONE_LABEL),
        ),
      ),
      h("h2", {}, "Recent deliveries ", h("a", { class: "small", href: `#/deliveries?subscription=${id}` }, "all →")),
      table(
        [
          { label: "Queued", get: (d) => timeCell(d.createdAt) },
          { label: "Topic", get: (d) => h("code", {}, d.topic) },
          { label: "Key", get: (d) => d.key || "—" },
          { label: "Status", get: (d) => statusPill(d.status, d.attempts, d.claimedBy) },
          { label: "Tries", num: true, get: (d) => d.attempts },
          { label: "Last error", wrap: true, get: (d) => h("span", { class: "small muted" }, d.lastError || "") },
        ],
        recent,
        (d) => (location.hash = `#/events/${d.eventId}`),
      ),
    );
  };
  await draw();
  autoRefresh(draw);
}

function showKey(title, key) {
  openDialog(title, h("div", {}, h("p", {}, "Copy this key now: it is not shown again. Put it in the service's .env as ", h("code", {}, "PG_BUS_KEY"), "."), copyable(key)), []);
}

function clientForm(cl, onSaved) {
  const name = h("input", { value: cl?.name || "", placeholder: "orders", disabled: !!cl });
  const topics = h("input", { value: (cl?.publishTopics || []).join(" "), placeholder: "orders.#   (empty = any topic)" });
  const note = h("input", { value: cl?.note || "" });
  openDialog(
    cl ? `Edit ${cl.name}` : "New service",
    h(
      "form",
      { class: "grid", onsubmit: (e) => e.preventDefault() },
      h("label", {}, "Name"), name,
      h("div", { class: "hint" }, "The service's name, e.g. orders or billing. Shown as the publisher of its events."),
      h("label", {}, "May publish"), topics,
      h("div", { class: "hint" }, "Topic patterns, space separated. Empty = any topic."),
      h("label", {}, "Note"), note,
    ),
    [
      h("button", { class: "ghost", onclick: () => $dialog.close() }, "Cancel"),
      h(
        "button",
        {
          onclick: async () => {
            const body = { publishTopics: topics.value.trim(), note: note.value.trim() };
            if (cl) {
              await act(() => api(`/clients/${cl.id}`, { method: "PATCH", body }), "Saved");
              $dialog.close();
              onSaved();
            } else {
              const r = await act(() => api("/clients", { method: "POST", body: { ...body, name: name.value.trim() } }));
              onSaved();
              showKey(`Key for ${r.data.name}`, r.data.key);
            }
          },
        },
        "Save",
      ),
    ],
  );
}

async function clientsPage() {
  clearInterval(timer);
  $refresh.textContent = "";
  const draw = async () => {
    const { data } = await api("/clients");
    $main.replaceChildren(
      h("div", { class: "head" }, h("h1", {}, "Services"), h("div", { class: "grow" }), h("button", { onclick: () => clientForm(null, draw) }, "New service")),
      h("p", { class: "muted" }, "Each service has its own key for the SDK (PG_BUS_KEY): it publishes with it and receives its own subscriptions."),
      table(
        [
          { label: "Name", get: (c) => h("strong", {}, c.name) },
          { label: "May publish", get: (c) => (c.publishTopics.length ? topicsText(c.publishTopics) : h("span", { class: "muted" }, "any topic")) },
          { label: "Key", get: (c) => h("span", { class: "mono" }, "pgb_…" + c.keyHint) },
          { label: "State", get: (c) => (c.active ? h("span", { class: "pill ok" }, "active") : h("span", { class: "pill bad" }, "disabled")) },
          { label: "Last used", get: (c) => timeCell(c.lastUsedAt) },
          { label: "Note", get: (c) => h("span", { class: "muted" }, c.note || "") },
          {
            label: "",
            get: (c) =>
              h(
                "div",
                { class: "actions" },
                h("button", { class: "ghost small", onclick: () => clientForm(c, draw) }, "Edit"),
                h("button", { class: "ghost small", onclick: () => confirm(`New key for ${c.name}? The old one stops working at once.`) && act(() => api(`/clients/${c.id}/rotate`, { method: "POST" })).then((r) => { draw(); showKey(`New key for ${c.name}`, r.data.key); }) }, "New key"),
                h("button", { class: "ghost small", onclick: () => act(() => api(`/clients/${c.id}`, { method: "PATCH", body: { active: !c.active } }), c.active ? "Disabled" : "Enabled").then(draw) }, c.active ? "Disable" : "Enable"),
                h("button", { class: "danger small", onclick: () => confirm(`Delete ${c.name}? Its events stay.`) && act(() => api(`/clients/${c.id}`, { method: "DELETE" }), "Deleted").then(draw) }, "Delete"),
              ),
          },
        ],
        data,
      ),
    );
  };
  await draw();
}

// ------------------------------------------------------------------ routing

async function route() {
  clearInterval(timer);
  $refresh.textContent = "";
  const [path, query] = (location.hash.slice(1) || "/overview").split("?");
  const parts = path.split("/").filter(Boolean);
  for (const a of document.querySelectorAll("#nav a")) a.classList.toggle("on", a.dataset.page === parts[0]);
  // the guide is static and open without signing in
  if (parts[0] === "guide") {
    $main.replaceChildren(h("div", { html: guideHtml(location.origin) }));
    return;
  }
  if (!localStorage.getItem(TOKEN_KEY)) return login();
  $signout.hidden = false;
  if (!route.zoned) {
    try {
      setZone((await api("/info")).data.timezone);
      route.zoned = true;
    } catch (err) {
      if (err.message === "Signed out") return;
    }
  }
  const params = new URLSearchParams(query || "");
  try {
    if (parts[0] === "events" && parts[1]) await eventDetail(parts[1]);
    else if (parts[0] === "events") await eventsPage(params);
    else if (parts[0] === "deliveries") await deliveriesPage(params);
    else if (parts[0] === "subscriptions" && parts[1]) await subscriptionDetail(parts[1]);
    else if (parts[0] === "subscriptions") await subscriptionsPage();
    else if (parts[0] === "clients") await clientsPage();
    else await overview();
  } catch (err) {
    if (err.message !== "Signed out") $main.replaceChildren(h("div", { class: "panel pad" }, h("strong", {}, "Could not load: "), err.message));
  }
}

$signout.onclick = () => {
  localStorage.removeItem(TOKEN_KEY);
  route();
};
window.addEventListener("hashchange", route);
route();
