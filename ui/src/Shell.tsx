// The frame: sign-in with the admin token, then a header, the sidebar with the pages, and the page itself. The
// server's time zone is read once (GET /info) before any page is drawn. The Guide opens without signing in.
// ?event=<id> on any page opens that event in the drawer.
import { useCallback, useEffect, useState } from 'react';
import {
  ActionIcon,
  Alert,
  AppShell,
  Burger,
  Button,
  Container,
  Group,
  Kbd,
  Loader,
  NavLink,
  Paper,
  PasswordInput,
  Stack,
  Text,
  Title,
  Tooltip,
  UnstyledButton,
  useComputedColorScheme,
  useMantineColorScheme,
} from '@mantine/core';
import { useDisclosure, useMediaQuery } from '@mantine/hooks';
import { IconBook, IconBroadcast, IconChecklist, IconDashboard, IconLogin, IconLogout, IconMoon, IconPlugConnected, IconSearch, IconSun, IconTruckDelivery } from '@tabler/icons-react';
import { Link, Outlet, useRouterState } from '@tanstack/react-router';
import { AuthError, checkToken, get, setToken, useToken } from './api';
import { setZone, zoneLabel } from './format';
import { CMD_KEY, CommandPalette } from './CommandPalette';
import { EventDrawer } from './EventDrawer';
import { escGoesBack, closeDialog, useParam } from './url';
import type { Info } from './types';

export function Logo({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden>
      <rect width="32" height="32" rx="7" fill="#2a78d6" />
      <circle cx="9" cy="16" r="3.2" fill="#fff" />
      <circle cx="23" cy="9" r="3.2" fill="#fff" />
      <circle cx="23" cy="23" r="3.2" fill="#fff" />
      <path d="M12 14.5 20 10.5M12 17.5l8 4" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  );
}

function TokenForm() {
  const [v, setV] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <Container size={460} py={80}>
      <Paper withBorder radius="md" p="lg">
        <Group gap={8} mb={4}>
          <Logo />
          <Title order={2} fz={18}>
            pg-bus
          </Title>
        </Group>
        <Text c="dimmed" fz={13} mb="md">
          The <code>ADMIN_TOKEN</code> of this pg-bus server. It is kept in this browser only.
        </Text>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError('');
            try {
              if (await checkToken(v)) setToken(v);
              else setError('That token is wrong.');
            } catch (err) {
              setError((err as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <Group align="flex-start">
            <PasswordInput style={{ flex: 1 }} aria-label="Admin token" placeholder="Admin token" value={v} onChange={(e) => setV(e.currentTarget.value)} autoFocus required autoComplete="off" error={error || undefined} />
            <Button type="submit" loading={busy}>
              Sign in
            </Button>
          </Group>
        </form>
        <Text fz={13} mt="md">
          <Link to="/guide">How pg-bus works →</Link>
        </Text>
      </Paper>
    </Container>
  );
}

const PAGES = [
  { to: '/', label: 'Overview', icon: IconDashboard },
  { to: '/events', label: 'Events', icon: IconBroadcast },
  { to: '/deliveries', label: 'Deliveries', icon: IconTruckDelivery },
  { to: '/subscriptions', label: 'Subscriptions', icon: IconChecklist },
  { to: '/services', label: 'Services', icon: IconPlugConnected },
  { to: '/guide', label: 'Guide', icon: IconBook },
] as const;

const isOn = (path: string, to: string) => (to === '/' ? path === '/' : path === to || path.startsWith(to + '/'));

export function Shell() {
  const token = useToken();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const [info, setInfo] = useState<Info | null>(null);
  const [infoError, setInfoError] = useState('');
  const [nav, { toggle: toggleNav, close: closeNav }] = useDisclosure(false);
  const { setColorScheme } = useMantineColorScheme();
  const scheme = useComputedColorScheme('light');
  const [cmdOpen, setCmdOpen] = useState(false);
  const [eventId] = useParam('event');
  const toggleTheme = useCallback(() => setColorScheme(scheme === 'dark' ? 'light' : 'dark'), [scheme, setColorScheme]);
  const guide = path === '/guide';

  useEffect(() => escGoesBack(), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (!token) return setInfo(null);
    let stop = false;
    get<Info>('/info')
      .then((i) => {
        if (stop) return;
        setZone(i.timezone);
        setInfo(i);
        setInfoError('');
      })
      .catch((e) => !stop && !(e instanceof AuthError) && setInfoError((e as Error).message));
    return () => {
      stop = true;
    };
  }, [token]);

  // between a phone and a wide screen the sidebar is icons only, so the page keeps its room
  const slim = useMediaQuery('(min-width: 48em) and (max-width: 74.99em)') ?? false;

  if (!token && !guide) return <TokenForm />;
  const ready = !!info || guide;
  return (
    <AppShell header={{ height: 52 }} navbar={{ width: { base: 210, sm: 64, lg: 210 }, breakpoint: 'sm', collapsed: { mobile: !nav } }} padding="md">
      <AppShell.Header>
        <Group h="100%" px="md" justify="space-between" wrap="nowrap">
          <Group gap="md" wrap="nowrap" style={{ minWidth: 0 }}>
            <Burger opened={nav} onClick={toggleNav} hiddenFrom="sm" size="sm" aria-label="Pages" />
            <Link to="/" style={{ color: 'inherit', textDecoration: 'none' }}>
              <Group gap={8} wrap="nowrap">
                <Logo />
                <Title order={4} className="nowrap">
                  pg-bus
                </Title>
              </Group>
            </Link>
            <Text c="dimmed" fz={13} truncate visibleFrom="md">
              {location.host}
            </Text>
          </Group>
          <Group gap="xs" wrap="nowrap">
            {token && (
              <UnstyledButton className="cmd-hint" onClick={() => setCmdOpen(true)} aria-label="Search" title="Go to a page, a subscription, a service or an event">
                <IconSearch size={14} />
                <Kbd size="xs">{CMD_KEY}</Kbd>
              </UnstyledButton>
            )}
            <Tooltip label={scheme === 'dark' ? 'Light mode' : 'Dark mode'}>
              <ActionIcon variant="default" aria-label="Light or dark" onClick={toggleTheme}>
                {scheme === 'dark' ? <IconSun size={16} /> : <IconMoon size={16} />}
              </ActionIcon>
            </Tooltip>
            {token ? (
              <Tooltip label="Sign out (forget the token)">
                <ActionIcon variant="default" aria-label="Sign out" onClick={() => setToken('')}>
                  <IconLogout size={16} />
                </ActionIcon>
              </Tooltip>
            ) : (
              <Button size="xs" variant="default" leftSection={<IconLogin size={14} />} component={Link} to="/">
                Sign in
              </Button>
            )}
          </Group>
        </Group>
      </AppShell.Header>

      <AppShell.Navbar p="sm">
        <AppShell.Section grow>
          {PAGES.map((p) => (
            <Tooltip key={p.to} label={p.label} position="right" disabled={!slim}>
              <NavLink
                component={Link}
                to={p.to}
                label={slim ? undefined : p.label}
                aria-label={p.label}
                leftSection={<p.icon size={18} stroke={1.6} />}
                active={isOn(path, p.to)}
                onClick={closeNav}
                style={{ borderRadius: 6 }}
              />
            </Tooltip>
          ))}
        </AppShell.Section>
        {info && !slim && (
          <AppShell.Section>
            <Stack gap={2} p="xs" style={{ borderTop: '1px solid var(--mantine-color-default-border)' }}>
              <Text fz={12} fw={500}>
                pg-bus {info.version}
              </Text>
              <Text fz={12} c="dimmed">
                Times in {zoneLabel()} ({info.timezone})
              </Text>
            </Stack>
          </AppShell.Section>
        )}
      </AppShell.Navbar>

      {token && <CommandPalette opened={cmdOpen} onClose={() => setCmdOpen(false)} onTheme={toggleTheme} />}
      <AppShell.Main className="main-fill">
        {infoError && !ready ? (
          <Alert color="red" title="The server did not answer">
            {infoError}
          </Alert>
        ) : ready ? (
          <Outlet />
        ) : (
          <Group justify="center" py="xl">
            <Loader size="sm" />
          </Group>
        )}
      </AppShell.Main>
      {token && info && eventId && <EventDrawer id={eventId} onClose={() => closeDialog({ event: null })} />}
    </AppShell>
  );
}

export function NotFound() {
  return (
    <Paper withBorder radius="md" p="lg">
      <Title order={2} fz={16} mb={4}>
        No such page
      </Title>
      <Text c="dimmed" fz={13} mb="sm">
        pg-bus has Overview, Events, Deliveries, Subscriptions, Services and the Guide.
      </Text>
      <Button component={Link} to="/" size="xs" variant="default">
        Go to the overview
      </Button>
    </Paper>
  );
}
