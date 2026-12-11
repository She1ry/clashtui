/**
 * IPC view model and adaptive seven-view shell (task 10.3).
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  AdaptiveShell,
  IpcViewModel,
  SHELL_VIEWS,
  ShellState,
  layoutFor,
} from '../dist/index.js';

const NOW = '2026-11-29T12:00:00.000Z';

test('layout breakpoints match the three documented sizes', () => {
  const wide = layoutFor(120, 36);
  assert.equal(wide.mode, 'wide');
  assert.equal(wide.nav, 'sidebar');
  assert.equal(wide.footerRows, 3);
  assert.equal(wide.contentRows, 31);

  const compact = layoutFor(80, 24);
  assert.equal(compact.mode, 'compact');
  assert.equal(compact.nav, 'top');
  assert.equal(compact.contentRows, 18);

  const single = layoutFor(60, 18);
  assert.equal(single.mode, 'single');
  assert.equal(single.nav, 'compact');
  assert.equal(single.contentRows, 12);
  assert.equal(layoutFor(1, 1).contentRows >= 1, true);
  // The header, navigation, status and footer are part of the row budget.
  assert.equal(wide.contentRows + wide.footerRows <= wide.rows, true);
  assert.equal(single.contentRows + single.footerRows <= single.rows, true);
  // A smaller footer budget leaves more rows for the page.
  assert.equal(layoutFor(120, 36, 1).contentRows, 33);
});

test('resize preserves the view and every draft without an action', () => {
  let state = new ShellState({ columns: 120, rows: 36 });
  state = state.navigate('profiles').setDraft('unsaved override');
  const resized = state.resize(60, 18);
  assert.equal(resized.layout.mode, 'single');
  assert.equal(resized.view, 'profiles');
  assert.equal(resized.draft(), 'unsaved override');
  const back = resized.navigate('logs').setDraft('filter text').back();
  assert.equal(back.view, 'profiles');
  assert.equal(back.draft(), 'unsaved override');
  assert.equal(back.draft('logs'), 'filter text');
  assert.equal(back.resize(80, 24).draft(), 'unsaved override');
});

test('the IPC view model reads status and profiles only, coalescing loads', async () => {
  let statusCalls = 0;
  let profileCalls = 0;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const client = {
    status: async () => {
      statusCalls += 1;
      await gate;
      return { instance: { instanceId: 'inst_x' }, state: { revision: 3 } };
    },
    request: async (method, path) => {
      assert.equal(method, 'GET');
      assert.equal(path, '/v1/app/profiles');
      profileCalls += 1;
      return [
        {
          profileId: 'prof_1',
          name: 'alpha',
          sourceKind: 'url',
          saved: { generationId: 'gen_1' },
          schedule: { enabled: true, nextDueAt: NOW },
        },
        { broken: true },
      ];
    },
  };
  const model = new IpcViewModel(client, { now: () => new Date(NOW) });
  const first = model.load();
  const second = model.load();
  release();
  const [one, two] = await Promise.all([first, second]);
  assert.equal(one, two);
  assert.equal(statusCalls, 1);
  assert.equal(profileCalls, 1);
  assert.deepEqual(one.profiles, [
    {
      profileId: 'prof_1',
      name: 'alpha',
      sourceKind: 'url',
      savedGenerationId: 'gen_1',
      scheduleEnabled: true,
      nextDueAt: NOW,
    },
  ]);
  assert.equal(one.error, null);
  assert.equal(one.loadedAt, NOW);
});

test('a failed load keeps the last data and exposes the error', async () => {
  let fail = false;
  const client = {
    status: async () => ({ revision: 2 }),
    request: async () => {
      if (fail) {
        const error = new Error('daemon unavailable');
        error.code = 'daemon_unavailable';
        throw error;
      }
      return [{ profileId: 'prof_1', name: 'alpha' }];
    },
  };
  const model = new IpcViewModel(client, { now: () => new Date(NOW) });
  await model.load();
  fail = true;
  const snapshot = await model.load();
  assert.equal(snapshot.profiles.length, 1, 'last good profile list is kept');
  assert.equal(snapshot.error.code, 'daemon_unavailable');
  assert.equal(snapshot.error.message, 'daemon unavailable');
});

test('the shell renders all seven views inside its row budget', () => {
  const wideState = new ShellState({ columns: 120, rows: 36 }).navigate('proxies');
  const wide = AdaptiveShell({
    state: wideState,
    title: 'clashtui',
    footer: 'footer line',
  });
  assert.equal(wide.props.flexDirection, 'column');
  assert.equal(wide.props.height, 36);
  assert.equal(wide.props.overflow, 'hidden');
  const row = wide.props.children[0];
  assert.equal(row.props.flexDirection, 'row');
  const nav = row.props.children[0];
  assert.equal(nav.props.flexDirection, 'column');
  assert.equal(nav.props.children.length, SHELL_VIEWS.length);
  const contentBox = row.props.children[1].props.children;
  assert.match(contentBox.props.children[0].props.children, /proxies/);
  assert.equal(contentBox.props.height, wideState.layout.contentRows + 1);
  assert.equal(contentBox.props.overflow, 'hidden');
  const wideChildren = wide.props.children.filter((child) => child !== null);
  const footer = wideChildren[wideChildren.length - 1];
  assert.equal(footer.props.height, 3);
  assert.equal(footer.props.overflow, 'hidden');

  const single = AdaptiveShell({
    state: new ShellState({ columns: 60, rows: 18 }),
    title: 'clashtui',
    status: 'offline',
  });
  assert.equal(single.props.flexDirection, 'column');
  assert.match(single.props.children[0].props.children, /clashtui · overview/);
  assert.match(single.props.children[1].props.children, /> overview/);
  assert.equal(single.props.children[3].props.children, 'offline');
  // Without a footer the shell still owns exactly the screen height.
  assert.deepEqual(
    [single.props.height, single.props.width],
    [18, 60],
  );
});
