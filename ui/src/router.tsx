// Routes (TanStack Router, browser history under /ui). The API answers every /ui/... path without a file with
// index.html, and this picks what to show.
//   /ui/                     Overview
//   /ui/events               Events          ?topic= ?source= ?key= ?publish=1
//   /ui/deliveries           Deliveries      ?status= ?subscription=
//   /ui/subscriptions        Subscriptions   ?service= ?q=
//   /ui/subscriptions/:id    One subscription ?view=deliveries|consumers|settings ?status= ?replay=1
//   /ui/services             Services        ?q= ?service=<id> ?new=1
//   /ui/guide                Guide (open without signing in)
// ?event=<id> on any page opens that event in the drawer.
// Old links of the plain page (#/events?topic=x, #/events/<id>, #/clients) are moved to these paths.
import { createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { Shell, NotFound } from './Shell';
import { OverviewPage } from './OverviewPage';
import { EventsPage } from './EventsPage';
import { DeliveriesPage } from './DeliveriesPage';
import { SubscriptionsPage } from './SubscriptionsPage';
import { SubscriptionPage } from './SubscriptionPage';
import { ServicesPage } from './ServicesPage';
import { GuidePage } from './GuidePage';

{
  const h = location.hash.replace(/^#\/?/, '');
  if (h) {
    const [path, query = ''] = h.split('?');
    const parts = (path ?? '').split('/').filter(Boolean);
    const q = new URLSearchParams(query);
    let to = '/ui/';
    if (parts[0] === 'events' && parts[1]) {
      to = '/ui/events';
      q.set('event', parts[1]);
    } else if (parts[0] === 'clients') to = '/ui/services';
    else if (parts[0] && parts[0] !== 'overview') to = '/ui/' + parts.join('/');
    const s = q.toString();
    history.replaceState(null, '', to + (s ? `?${s}` : ''));
  }
}

const rootRoute = createRootRoute({ component: Shell, notFoundComponent: NotFound });
const parent = () => rootRoute;
const overview = createRoute({ getParentRoute: parent, path: '/', component: OverviewPage });
const events = createRoute({ getParentRoute: parent, path: '/events', component: EventsPage });
const deliveries = createRoute({ getParentRoute: parent, path: '/deliveries', component: DeliveriesPage });
const subscriptions = createRoute({ getParentRoute: parent, path: '/subscriptions', component: SubscriptionsPage });
const subscription = createRoute({ getParentRoute: parent, path: '/subscriptions/$id', component: SubscriptionPage });
const services = createRoute({ getParentRoute: parent, path: '/services', component: ServicesPage });
const guide = createRoute({ getParentRoute: parent, path: '/guide', component: GuidePage });

export const router = createRouter({
  basepath: '/ui',
  routeTree: rootRoute.addChildren([overview, events, deliveries, subscriptions, subscription, services, guide]),
  parseSearch: (s) => Object.fromEntries(new URLSearchParams(s)),
  stringifySearch: (o) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(o)) if (v != null && v !== '') p.set(k, String(v));
    const q = p.toString();
    return q ? `?${q}` : '';
  },
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
