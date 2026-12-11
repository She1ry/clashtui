/**
 * System page (task 6.4).
 *
 * Instance, core, service, network and settings in one grouped page. Every
 * stop/restart/update/rollback asks for confirmation with Cancel focused; a
 * mode change runs immediately; settings (mode draft) submit only through Save
 * and state saved/applied/pending-restart explicitly.
 */

import * as React from 'react';
import { Box } from 'ink';

import { cardColumns, type FrameLayout } from '../../layout.js';
import type { TuiTokens } from '../tokens.js';
import {
  CardGrid,
  EmptyState,
  Line,
  SectionCard,
  StatusBadge,
  type NavigationItem,
} from '../primitives.js';
import type { ActionItem } from '../controls.js';
import { displayWidth, truncateDisplay } from '../../ui.js';
import { Chrome } from './chrome.js';
import { coreVersionText, formatBytes, shortTime, yesNo, type ScreenBanner } from './shared.js';

const h = React.createElement;

export interface DoctorCheckView {
  readonly id: string;
  readonly status: string;
  readonly summary: string;
}

export interface SystemModel {
  readonly instance: {
    readonly instanceId: string;
    readonly backend: string;
    readonly user: string | null;
    readonly controller: string | null;
    readonly mixedPort: number | null;
  };
  readonly core: { readonly state: string; readonly version: string | null };
  readonly service: { readonly name: string; readonly state: string };
  readonly network: {
    readonly mode: 'rule' | 'global' | 'direct' | 'unknown';
    readonly tun: boolean | null;
    readonly mixedPort: number | null;
    readonly exitIp: string | null;
  };
  readonly doctor: readonly DoctorCheckView[];
  readonly settings: {
    readonly modeDraft: 'rule' | 'global' | 'direct';
    readonly modeSaved: boolean;
    readonly pendingRestart: boolean;
    readonly revision: number;
    readonly pendingOperations: number;
    readonly diskUsedBytes: number | null;
    readonly diskFreeBytes: number | null;
    readonly loadedAt: string | null;
  };
  readonly problem: string | null;
  readonly loading: boolean;
}

export interface SystemProps {
  readonly layout: FrameLayout;
  readonly tokens: TuiTokens;
  readonly model: SystemModel;
  readonly navigation: readonly NavigationItem[];
  readonly focusedNavId: string | null;
  readonly banner?: ScreenBanner | null;
  readonly actions: readonly ActionItem[];
  readonly focusedActionId: string | null;
  readonly feedback?: {
    readonly tone: 'success' | 'warning' | 'danger' | 'muted';
    readonly text: string;
  } | null;
}

function fields(pairs: readonly (readonly [string, string])[]): readonly { label: string; value: string }[] {
  return pairs.map(([label, value]) => ({ label, value }));
}

function badgeTone(status: string): 'success' | 'warning' | 'danger' | 'muted' {
  if (status === 'ok' || status === 'pass') return 'success';
  if (status === 'warn' || status === 'warning') return 'warning';
  if (status === 'fail' || status === 'error') return 'danger';
  return 'muted';
}

function Section(props: {
  readonly title: string;
  readonly width: number;
  readonly values: readonly { label: string; value: string }[];
  readonly bordered: boolean;
  readonly focused?: boolean;
}): React.ReactElement {
  if (!props.bordered) {
    // Borderless: exactly one title row plus one row per field, so the parent
    // budget always matches what is painted.
    const rows = 1 + props.values.length;
    return h(
      Box,
      { flexDirection: 'column', width: props.width, height: rows, overflow: 'hidden', flexShrink: 0 },
      h(Line, { tone: 'sectionTitle', width: props.width, bold: true }, props.title),
      ...props.values.map((field) =>
        h(
          Line,
          { key: field.label, tone: 'text', width: props.width },
          `${field.label}: ${field.value}`,
        ),
      ),
    );
  }
  return h(
    SectionCard,
    {
      title: props.title,
      width: props.width,
      rows: 3 + props.values.length,
      ...(props.focused === undefined ? {} : { focused: props.focused }),
    },
    ...props.values.map((field) =>
      h(
        Line,
        { key: field.label, tone: 'text', width: Math.max(1, props.width - 4) },
        `${field.label}: ${field.value}`,
      ),
    ),
  );
}

/** Truncate to `width` display cells, marking the cut instead of lying about it. */
function clip(text: string, width: number): string {
  if (displayWidth(text) <= width) return text;
  return `${truncateDisplay(text, Math.max(1, width - 1))}…`;
}

export function SystemScreen(props: SystemProps): React.ReactElement {
  const { layout, model } = props;
  const width = layout.contentColumns;
  const content = layout.regions.content;
  // The tier policy (how many card columns) belongs to the layout module.
  const columns = cardColumns(layout.mode, 2);
  const wide = columns >= 2;
  const columnWidth = wide ? Math.max(24, Math.floor((width - 1) / columns)) : width;
  const bordered = wide;

  const instance = Section({
    title: 'Instance',
    width: columnWidth,
    bordered,
    values: fields([
      ['id', model.instance.instanceId.slice(0, 16)],
      ['backend', model.instance.backend],
      ['user', model.instance.user ?? 'unknown'],
      ['controller', model.instance.controller ?? 'unknown'],
      ['mixed port', model.instance.mixedPort === null ? 'unknown' : String(model.instance.mixedPort)],
    ]),
  });

  const core = Section({
    title: 'Core & Service',
    width: columnWidth,
    bordered,
    values: fields([
      ['core', model.loading ? 'checking…' : model.core.state],
      ['version', model.loading ? 'checking…' : coreVersionText(model.core.version)],
      ['service', model.service.name],
      ['state', model.service.state],
      ['pending ops', String(model.settings.pendingOperations)],
    ]),
  });

  const network = Section({
    title: 'Network',
    width: columnWidth,
    bordered,
    values: fields([
      ['mode', model.network.mode],
      ['tun', model.network.tun === null ? 'unknown' : yesNo(model.network.tun)],
      ['mixed port', model.network.mixedPort === null ? 'unknown' : String(model.network.mixedPort)],
      ['exit ip', model.network.exitIp ?? 'not checked'],
    ]),
  });

  const settingsRows = bordered ? 9 : 6;
  const innerWidth = Math.max(1, columnWidth - (bordered ? 4 : 0));
  const settingsLines = [
    h(
      Line,
      { key: 'draft', tone: 'text', width: innerWidth },
      `mode draft: ${model.settings.modeDraft}${model.settings.modeSaved ? ' (saved, applied)' : ' (unsaved)'}`,
    ),
    h(
      Line,
      { key: 'disk', tone: 'text', width: innerWidth },
      model.settings.diskUsedBytes === null || model.settings.diskFreeBytes === null
        ? 'disk: not reported'
        : `disk: used ${formatBytes(model.settings.diskUsedBytes)} · free ${formatBytes(model.settings.diskFreeBytes)}`,
    ),
    h(
      Line,
      { key: 'revision', tone: 'text', width: innerWidth },
      `revision: ${String(model.settings.revision)}`,
    ),
    h(
      Line,
      {
        key: 'pending',
        tone: model.settings.pendingRestart ? 'warning' : 'muted',
        width: innerWidth,
      },
      model.settings.pendingRestart
        ? 'pending restart: Save then restart the core to apply'
        : 'Enter Save commits the draft; Esc never saves',
    ),
    h(
      Line,
      { key: 'read', tone: 'muted', width: innerWidth },
      model.settings.loadedAt === null ? 'not read yet' : `read ${shortTime(model.settings.loadedAt)}`,
    ),
  ];
  const settings = bordered
    ? h(
        SectionCard,
        { title: 'Settings', width: columnWidth, rows: settingsRows },
        ...settingsLines,
      )
    : h(
        Box,
        { flexDirection: 'column', width: columnWidth, height: settingsRows, overflow: 'hidden' },
        h(Line, { tone: 'sectionTitle', width: columnWidth, bold: true }, 'Settings'),
        ...settingsLines,
      );

  // Four checks fit beside the other System cards; the rest are counted rather
  // than silently dropped. The card is sized to what it paints, so no phantom
  // blank row is left behind.
  const doctorVisible = Math.max(1, Math.min(model.doctor.length, 4));
  const doctorHidden = Math.max(0, model.doctor.length - doctorVisible);
  const doctorRows = bordered ? 6 + doctorVisible + (doctorHidden > 0 ? 1 : 0) : 1 + doctorVisible;
  const doctorLines =
    model.doctor.length === 0
      ? [
          h(
            Line,
            { key: 'none', tone: 'muted', width: innerWidth },
            model.loading ? 'doctor is running…' : 'doctor has not reported yet',
          ),
        ]
      : [
          ...model.doctor.slice(0, doctorVisible).map((check) =>
            h(
              Box,
              { key: check.id, flexDirection: 'row', width: innerWidth },
              h(StatusBadge, {
                label: check.status.toUpperCase().slice(0, 4),
                tone: badgeTone(check.status),
              }),
              h(Line, { tone: 'muted', width: 1 }, ' '),
              h(
                Line,
                { tone: 'text', width: Math.max(1, innerWidth - 6) },
                // A cut mid-word read as a truncated value; the ellipsis says
                // the text continues and the count below says where.
                clip(
                  `${check.id}: ${check.summary}`,
                  Math.max(1, innerWidth - 6),
                ),
              ),
            ),
          ),
          ...(doctorHidden > 0
            ? [
                h(
                  Line,
                  { key: 'doctor-more', tone: 'muted', width: innerWidth },
                  `+${String(doctorHidden)} more · clashtui doctor lists all`,
                ),
              ]
            : []),
        ];
  const doctor = bordered
    ? h(
        SectionCard,
        { title: 'Doctor', width: columnWidth, rows: doctorRows },
        ...doctorLines,
      )
    : h(
        Box,
        { flexDirection: 'column', width: columnWidth, height: doctorRows, overflow: 'hidden' },
        h(Line, { tone: 'sectionTitle', width: columnWidth, bold: true }, 'Doctor'),
        ...doctorLines,
      );

  const children: React.ReactElement[] = [];
  if (wide) {
    children.push(
      h(
        Box,
        { key: 'row-1', flexDirection: 'row', width, height: 8, overflow: 'hidden' },
        instance,
        h(Box, { width: 1, flexShrink: 0 }, h(Line, { tone: 'border', width: 1 }, ' ')),
        core,
      ),
      h(
        Box,
        { key: 'row-2', flexDirection: 'row', width, height: 7, overflow: 'hidden' },
        network,
        h(Box, { width: 1, flexShrink: 0 }, h(Line, { tone: 'border', width: 1 }, ' ')),
        h(Box, { flexDirection: 'column', width: columnWidth, height: 7, overflow: 'hidden' }, doctor),
      ),
      settings,
    );
  } else {
    const stackBudget = Math.max(1, content);
    const sections: readonly { readonly key: string; readonly rows: number; readonly node: React.ReactElement }[] = [
      { key: 'instance', rows: 6, node: instance },
      { key: 'core', rows: 6, node: core },
      { key: 'network', rows: 5, node: network },
      { key: 'settings', rows: settingsRows, node: settings },
      { key: 'doctor', rows: doctorRows, node: doctor },
    ];
    const shown: React.ReactElement[] = [];
    let used = 0;
    let hidden = 0;
    for (const section of sections) {
      if (used + section.rows <= stackBudget) {
        shown.push(section.node);
        used += section.rows;
      } else {
        hidden += 1;
      }
    }
    if (hidden > 0) {
      shown.push(
        h(
          Line,
          { key: 'hidden', tone: 'muted', width },
          `+${String(hidden)} section(s) hidden; resize for more`,
        ),
      );
    }
    children.push(
      h(
        Box,
        { key: 'stack', flexDirection: 'column', width, height: stackBudget, overflow: 'hidden', flexShrink: 0 },
        ...shown,
      ),
    );
  }

  return h(
    Chrome,
    {
      layout,
      tokens: props.tokens,
      navigation: props.navigation,
      activePage: 'system',
      focusedNavId: props.focusedNavId,
      banner: props.banner ?? null,
      status: [
        { label: 'daemon', value: model.problem === null ? 'online' : 'offline' },
        { label: 'core', value: model.core.state },
        { label: 'mode', value: model.network.mode },
      ],
      actions: props.actions,
      focusedActionId: props.focusedActionId,
      feedback: props.feedback ?? null,
    },
    h(
      Box,
      { flexDirection: 'column', width, height: content, overflow: 'hidden' },
      model.problem === null
        ? null
        : h(Line, { tone: 'danger', width }, model.problem),
      model.doctor.length === 0 && model.loading
        ? h(EmptyState, { title: 'loading system status', width })
        : h(Box, { flexDirection: 'column', width, height: Math.max(1, content), overflow: 'hidden' }, ...children),
    ),
  );
}
