/**
 * The daily system page (`optimize-tui-daily-experience`, task 4.6).
 *
 * Priority is the operator's question order: what the core is doing, which mode
 * and TUN it is running, which ports it listens on — then maintenance and the
 * diagnostics that explain a problem. Anything the daemon does not report says
 * so; a "stopped" core and an unreported core are different sentences.
 */

import * as React from 'react';
import { Box } from 'ink';

import type { FrameLayout } from '../../layout.js';
import { DailyScreen, type DailyPageBase } from './frame.js';
import { DailyCard, FieldRow, HintRow, Plain, boundedRows } from './primitives.js';
import { ABSENT, L, bytes, clock, coreText, coreTone, modeText, tunText } from './labels.js';

const h = React.createElement;

export interface DailySystemModel {
  readonly core: {
    readonly state: 'running' | 'stopped' | 'recovering' | 'unknown';
    readonly version: string | null;
  };
  readonly network: {
    readonly mode: 'rule' | 'global' | 'direct' | 'unknown';
    readonly tun: boolean | null;
    readonly mixedPort: number | null;
    readonly exitIp: string | null;
  };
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
  readonly service: { readonly name: string; readonly state: string };
  readonly instance: { readonly backend: string; readonly instanceId: string };
  readonly doctor: readonly { readonly id: string; readonly status: string; readonly summary: string }[];
  readonly problem: string | null;
  readonly loading: boolean;
}

export interface DailySystemProps extends DailyPageBase {
  readonly model: DailySystemModel;
}

const DOCTOR: Readonly<Record<string, { text: string; tone: 'success' | 'warning' | 'danger' | 'muted' }>> = {
  ok: { text: L.doctorOk, tone: 'success' },
  warn: { text: L.doctorWarn, tone: 'warning' },
  warning: { text: L.doctorWarn, tone: 'warning' },
  fail: { text: L.doctorFail, tone: 'danger' },
  error: { text: L.doctorFail, tone: 'danger' },
};

function doctorOf(status: string): { text: string; tone: 'success' | 'warning' | 'danger' | 'muted' } {
  return DOCTOR[status.toLowerCase()] ?? { text: status === '' ? ABSENT.unknown : status, tone: 'muted' };
}

function coreSection(model: DailySystemModel, width: number, height: number): React.ReactElement {
  const mode = model.network.mode;
  const draftDiffers = model.settings.modeDraft !== mode && mode !== 'unknown';
  return h(
    DailyCard,
    { title: L.coreSection, width, height },
    h(FieldRow, {
      width,
      label: L.status,
      value: coreText(model.core.state),
      tone: coreTone(model.core.state),
    }),
    h(FieldRow, {
      width,
      label: L.version,
      value: model.core.version ?? ABSENT.notReported,
      tone: model.core.version === null ? 'muted' : 'text',
    }),
    h(FieldRow, {
      width,
      label: L.mode,
      value: `${modeText(mode)}${draftDiffers ? ` → ${modeText(model.settings.modeDraft)}（未保存）` : ''}`,
      tone: draftDiffers ? 'warning' : model.settings.modeSaved ? 'text' : 'warning',
    }),
    h(FieldRow, {
      width,
      label: L.tun,
      value:
        model.network.tun === null
          ? ABSENT.notReported
          : tunText({ enabled: model.network.tun, stack: null }),
      tone: model.network.tun === null ? 'muted' : model.network.tun ? 'success' : 'muted',
    }),
    h(FieldRow, {
      width,
      label: L.ports,
      value:
        model.network.mixedPort === null ? ABSENT.notReported : `${String(model.network.mixedPort)} (混合)`,
      tone: model.network.mixedPort === null ? 'muted' : 'text',
    }),
    h(FieldRow, {
      width,
      label: L.service,
      value: model.service.state === '' ? ABSENT.notReported : model.service.state,
      tone: model.service.state === '' ? 'muted' : 'text',
    }),
  );
}

function maintenanceSection(model: DailySystemModel, width: number, height: number): React.ReactElement {
  const settings = model.settings;
  const disk =
    settings.diskUsedBytes === null && settings.diskFreeBytes === null
      ? ABSENT.notReported
      : `${settings.diskUsedBytes === null ? ABSENT.notReported : bytes(settings.diskUsedBytes)} 已用 · ${
          settings.diskFreeBytes === null ? ABSENT.notReported : bytes(settings.diskFreeBytes)
        } 可用`;
  return h(
    DailyCard,
    { title: L.maintenanceSection, width, height },
    h(FieldRow, {
      width,
      label: L.pending,
      value: `${String(settings.pendingOperations)} 项`,
      tone: settings.pendingOperations > 0 ? 'warning' : 'text',
    }),
    h(FieldRow, {
      width,
      label: L.revision,
      value: `revision ${String(settings.revision)}${settings.pendingRestart ? ' · 待重启' : ''}`,
      tone: settings.pendingRestart ? 'warning' : 'muted',
    }),
    h(FieldRow, { width, label: L.disk, value: disk, tone: 'muted' }),
    h(FieldRow, {
      width,
      label: L.exitIp,
      value: model.network.exitIp ?? ABSENT.notReported,
      tone: model.network.exitIp === null ? 'muted' : 'text',
    }),
    h(FieldRow, { width, label: '后端', value: model.instance.backend, tone: 'muted' }),
    h(FieldRow, {
      width,
      label: L.refresh,
      value: settings.loadedAt === null ? ABSENT.never : clock(settings.loadedAt),
      tone: 'muted',
    }),
  );
}

function diagnosticsSection(model: DailySystemModel, width: number, height: number): React.ReactElement {
  const rows = Math.max(1, height - 2);
  const windowed = boundedRows(model.doctor, null, (check) => check.id, rows);
  return h(
    DailyCard,
    { title: L.diagnosticsSection, width, height },
    ...(model.doctor.length === 0
      ? [h(Plain, { key: 'none', width, tone: 'muted', text: model.loading ? L.loading : '暂无诊断结果' })]
      : windowed.items.map((check) => {
          const level = doctorOf(check.status);
          return h(Plain, {
            key: check.id,
            width,
            tone: level.tone,
            text: `${level.text}  ${check.id} · ${check.summary}`,
          });
        })),
  );
}

export function DailySystemScreen(props: DailySystemProps): React.ReactElement {
  const { layout, model } = props;
  const body = layout.regions.content;
  const half = Math.floor((layout.contentColumns - 1) / 2);
  const wide = layout.mode === 'wide';

  // The top row carries seven fields; giving it more than that only moves the
  // blank area between the sections. Diagnostics get the rest.
  // Seven fields plus the card title: eight rows. Anything more is blank space
  // between the sections.
  const topHeight = 8;
  const coreHeight = wide ? topHeight : Math.min(8, Math.max(7, Math.floor(body * 0.45)));
  const maintenanceHeight = wide ? topHeight : 8;
  const diagnosticsHeight = wide
    ? Math.max(4, body - topHeight - 1)
    : Math.max(4, body - coreHeight - maintenanceHeight - 1);

  const core = coreSection(model, wide ? half : layout.contentColumns, coreHeight);
  const maintenance = maintenanceSection(model, wide ? layout.contentColumns - half - 1 : layout.contentColumns, wide ? coreHeight : maintenanceHeight);
  const diagnostics = diagnosticsSection(model, layout.contentColumns, wide ? diagnosticsHeight : Math.max(4, diagnosticsHeight));

  return h(
    DailyScreen,
    {
      layout,
      navigation: props.navigation,
      activePage: props.activePage,
      focusedNavId: props.focusedNavId,
      ...(props.selectorOpen === undefined ? {} : { selectorOpen: props.selectorOpen }),
      brandItems: [
        { label: L.core, value: coreText(model.core.state), tone: coreTone(model.core.state) },
        { label: L.mode, value: modeText(model.network.mode) },
      ],
      title: L.pages.system,
      titleHint:
        model.problem !== null
          ? model.problem
          : model.settings.pendingRestart
            ? '有待重启的变更'
            : model.loading
              ? L.loading
              : `${String(model.doctor.length)} 项诊断`,
      titleHintTone: model.problem !== null ? 'danger' : model.settings.pendingRestart ? 'warning' : 'muted',
      actions: props.actions,
      focusedActionId: props.focusedActionId,
      ...(props.more === undefined ? {} : { more: props.more }),
      ...(props.banner === undefined ? {} : { banner: props.banner }),
      ...(props.feedback === undefined ? {} : { feedback: props.feedback }),
    },
    wide
      ? h(
          Box,
          { key: 'stack', flexDirection: 'column' },
          h(
            Box,
            { key: 'top', flexDirection: 'row' },
            h(Box, { key: 'core', flexDirection: 'column', width: half }, core),
            h(Box, { key: 'maint', flexDirection: 'column', width: layout.contentColumns - half - 1 }, maintenance),
          ),
          diagnostics,
        )
      : h(Box, { key: 'stack', flexDirection: 'column' }, core, maintenance, diagnostics),
    h(HintRow, {
      key: 'hints',
      width: layout.contentColumns,
      hints: ['m 模式', 'Enter 保存', 'R 重启内核', 'X 停止内核'],
    }),
  );
}
