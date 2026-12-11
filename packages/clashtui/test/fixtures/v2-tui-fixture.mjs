/** PTY fixture for the v2 Ink shell (task 10.9); fixed data, isolated endpoint. */

import React, { useEffect, useState } from 'react';
import { Text, render, useApp, useInput } from 'ink';

import {
  ActionRegistry,
  ActivityPage,
  AdaptiveShell,
  CommandPalette,
  NodesPage,
  OverviewPage,
  ProfilesPage,
  ScriptModal,
  ShellState,
} from '../../dist/index.js';

const h = React.createElement;
const ALT_ON = '\x1b[?1049h\x1b[?25l';
const ALT_OFF = '\x1b[?1049l\x1b[?25h';
process.stdout.write(ALT_ON);

const profiles = [
  {
    profileId: 'prof_a',
    name: 'alpha',
    sourceKind: 'url',
    savedGenerationId: 'gen_a',
    active: 'applied',
    overrideKind: 'script',
  },
  {
    profileId: 'prof_b',
    name: 'beta',
    sourceKind: 'file',
    savedGenerationId: 'gen_b',
    active: 'saved_pending_start',
    overrideKind: 'plain',
  },
];

const actions = new ActionRegistry([
  {
    id: 'profile.refresh',
    label: 'Refresh profile',
    shortcut: 'r',
    enabled: true,
    run: () => {},
  },
  {
    id: 'profile.remove',
    label: 'Remove profile',
    enabled: false,
    disabledReason: 'active profile',
    run: () => {},
  },
]);

function App() {
  const { exit } = useApp();
  const [state, setState] = useState(() =>
    new ShellState({
      columns: process.stdout.columns ?? 100,
      rows: process.stdout.rows ?? 30,
      view: 'profiles',
      footerRows: 1,
    }),
  );
  const [selected, setSelected] = useState(0);
  const [modal, setModal] = useState(false);
  const [draft, setDraft] = useState('');
  const [search, setSearch] = useState(null);
  const [offline, setOffline] = useState(false);
  const [shortcut, setShortcut] = useState(0);

  useEffect(() => {
    const onResize = () =>
      setState((previous) =>
        previous.resize(process.stdout.columns ?? 100, process.stdout.rows ?? 30),
      );
    process.stdout.on('resize', onResize);
    return () => process.stdout.off('resize', onResize);
  }, []);

  useEffect(() => {
    const endpoint = process.env.CLASHTUI_V2_FIXTURE_API;
    if (!endpoint) return undefined;
    let active = true;
    const timer = setInterval(async () => {
      try {
        const response = await fetch(endpoint);
        if (!response.ok) throw new Error('offline');
        if (active) setOffline(false);
      } catch {
        if (active) setOffline(true);
      }
    }, 250);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  useInput((input, key) => {
    if (key.ctrl === true && input === 'k') {
      setSearch('');
      return;
    }
    if (search !== null) {
      if (key.escape === true || key.return === true) setSearch(null);
      else if (input !== '') setSearch(search + input);
      return;
    }
    if (modal) {
      if (key.escape === true) setModal(false);
      else if (input !== '') setDraft(draft + input);
      return;
    }
    if (input === 'q') exit();
    if (input === 'j') setSelected(Math.min(profiles.length - 1, selected + 1));
    if (input === 'k') setSelected(Math.max(0, selected - 1));
    if (input === 's') {
      setModal(true);
      setDraft('script-draft');
      setState(state.setDraft('script-draft'));
    }
    if (input === 'r') {
      setShortcut(shortcut + 1);
      void actions.invokeShortcut('r');
    }
  });

  const size = `${process.stdout.columns ?? 100}x${process.stdout.rows ?? 30}`;
  const pageBody =
    state.view === 'profiles'
      ? h(ProfilesPage, { profiles, selected, draft, activeId: 'prof_a' })
      : state.view === 'nodes'
        ? h(NodesPage, {
            group: 'PROXY',
            rows: [
              { key: 'a', name: 'alpha', delayMs: 24, status: 'ok' },
              { key: 'b', name: 'beta', delayMs: null, status: 'timeout' },
            ],
            focusedKey: 'a',
            stale: offline,
          })
        : state.view === 'activity'
          ? h(ActivityPage, {
              items: [
                {
                  operationId: 'op_1',
                  kind: 'refresh',
                  state: offline ? 'failed' : 'running',
                  stage: 'validating',
                  acceptedAt: '2026-11-29T12:00:00.000Z',
                  updatedAt: '2026-11-29T12:00:01.000Z',
                  elapsedMs: 1000,
                  failure: null,
                },
              ],
              selected: 0,
              detailOpen: true,
              offline,
            })
          : h(OverviewPage, {
              activeName: 'alpha',
              mode: 'rule',
              revision: 4,
              pending: 0,
              problem: null,
            });

  // The shell owns the whole screen: the marker lives in its footer and the
  // command search replaces the page instead of being appended below it.
  return h(
    AdaptiveShell,
    {
      state,
      title: 'clashtui v2',
      status: `${offline ? 'offline' : 'online'} · ${size}`,
      footer: h(
        Text,
        null,
        `FIXTURE SIZE:${size} FOCUS:${selected} DRAFT:${draft} DAEMON:${offline ? 'offline' : 'online'} SEARCH:${search ?? '-'} SHORTCUT:${shortcut} MODAL:${modal ? 'script' : '-'}`,
      ),
    },
    search !== null
      ? h(CommandPalette, { query: search, matches: actions.search(search) })
      : pageBody,
    modal && search === null
      ? h(ScriptModal, {
          profileName: 'alpha',
          currentKind: 'script',
          draftAsset: draft,
          previewNote: 'not previewed',
          fullyValidated: false,
        })
      : null,
  );
}

const instance = render(h(App), { exitOnCtrlC: false });

function cleanup() {
  process.stdout.write(ALT_OFF);
}
process.on('SIGINT', () => {
  instance.unmount();
  cleanup();
  process.exit(130);
});
process.on('SIGTERM', () => {
  instance.unmount();
  cleanup();
  process.exit(143);
});
instance.waitUntilExit().then(() => {
  cleanup();
  process.exit(0);
});
