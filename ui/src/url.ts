// View state lives in the URL's query params (a filter, a view, an open dialog or drawer), so every view has a link
// and Back goes back to the one before. Same rules as the user's other dashboards (Hostlens, db-watch).
import { useCallback } from 'react';
import { useSearch } from '@tanstack/react-router';
import { router } from './router';

export type Params = Record<string, string | null | undefined>;

const clean = (p: Params) => Object.fromEntries(Object.entries(p).filter(([, v]) => v != null && v !== '')) as Record<string, string>;

/** Change some of this page's params; null or '' removes one. A push makes a step Back undo it. */
export function setParams(changes: Params, push = false, dialog = false) {
  void router.navigate({
    to: '.',
    search: (prev: Params) => clean({ ...prev, ...changes }),
    replace: !push,
    resetScroll: false,
    state: push && dialog ? { dialog: true } : undefined,
  } as never);
}

/** Open a dialog or drawer on this page (an event, a service): a step Back closes it. */
export const openDialog = (changes: Params) => setParams(changes, true, true);

/** Close it: back to the entry it was opened from, or, when the page was opened with it in the link, drop its params. */
export function closeDialog(changes: Params) {
  const st = router.state.location.state as { dialog?: boolean } | undefined;
  if (st?.dialog && router.history.canGoBack()) router.history.back();
  else setParams(changes);
}

/** Go to a page with these params (a push). */
export const go = (to: string, search: Params = {}) => void router.navigate({ to, search: clean(search) } as never);

/** One param of this page as state: [value, set(value, push?)]. The default is shown when the param is missing, and
 *  not written. */
export function useParam(key: string, def = ''): [string, (v: string | null, push?: boolean) => void] {
  const inUrl = useSearch({ strict: false, select: (s: Params) => s[key] ?? null } as never) as string | null;
  const value = inUrl ?? def;
  const set = useCallback((v: string | null, push = false) => setParams({ [key]: v === def ? null : v }, push), [key, def]);
  return [value, set];
}

/** Esc goes back to the previous view (like the browser's Back), unless a dialog, menu or list is open (Esc closes that
 *  first), the person is typing, this is the first view in this tab, or it is the home page (Overview). */
export function escGoesBack() {
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target as HTMLElement | null;
    if (t?.closest('input, textarea, select, [contenteditable="true"]')) return;
    const open = [...document.querySelectorAll('[role="dialog"], [role="menu"], [role="listbox"], .mantine-Popover-dropdown')].some((el) => el.getClientRects().length > 0);
    if (open) return;
    if (!router.history.canGoBack()) return;
    if (router.state.location.pathname === '/' && !Object.keys(router.state.location.search ?? {}).length) return;
    e.preventDefault();
    router.history.back();
  };
  window.addEventListener('keydown', onKey);
  return () => window.removeEventListener('keydown', onKey);
}
