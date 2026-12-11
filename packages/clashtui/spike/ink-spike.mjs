#!/usr/bin/env node
/**
 * Ink feasibility spike — migration task 1.4.
 *
 * This script is not shipped. It exercises the terminal behaviour the real TUI
 * depends on: alternate screen, raw keyboard navigation, resize, streamed
 * output, async cancellation, and terminal restoration. `spike/pty-check.py`
 * drives it through a pseudo-terminal and asserts each behaviour.
 */

import process from 'node:process';
import React, { useEffect, useRef, useState } from 'react';
import { Box, Text, render, useApp, useInput, useStdout } from 'ink';

const ALT_SCREEN_ON = '\u001B[?1049h';
const ALT_SCREEN_OFF = '\u001B[?1049l';
const CURSOR_SHOW = '\u001B[?25h';

const PAGES = ['status', 'proxies', 'logs', 'service'];

let app;
let restored = false;

function restoreTerminal() {
  if (restored) return;
  restored = true;
  try {
    app?.cleanup();
  } catch {
    // Ignore: cleanup is best-effort during process teardown.
  }
  process.stdout.write(CURSOR_SHOW + ALT_SCREEN_OFF);
}

function enterTerminal() {
  process.stdout.write(ALT_SCREEN_ON);

  const stop = (code) => {
    restoreTerminal();
    process.exit(code);
  };
  process.on('exit', restoreTerminal);
  process.on('SIGINT', () => stop(130));
  process.on('SIGTERM', () => stop(143));
}

function App() {
  const { exit } = useApp();
  const { stdout } = useStdout();
  const [pageIndex, setPageIndex] = useState(0);
  const [cursor, setCursor] = useState(0);
  const [size, setSize] = useState({
    columns: stdout.columns ?? 80,
    rows: stdout.rows ?? 24,
  });
  const [logs, setLogs] = useState([]);
  const [task, setTask] = useState('idle');
  const abortRef = useRef(null);

  useEffect(() => {
    const onResize = () => {
      setSize({
        columns: stdout.columns ?? 80,
        rows: stdout.rows ?? 24,
      });
    };
    stdout.on('resize', onResize);
    return () => stdout.off('resize', onResize);
  }, [stdout]);

  useEffect(() => {
    let line = 0;
    const timer = setInterval(() => {
      line += 1;
      setLogs((current) => [...current.slice(-20), `LOG:line-${line}`]);
    }, 100);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (task !== 'running') return undefined;
    const controller = new AbortController();
    abortRef.current = controller;
    const timer = setTimeout(() => setTask('done'), 10000);
    const onAbort = () => {
      clearTimeout(timer);
      setTask('cancelled');
    };
    controller.signal.addEventListener('abort', onAbort, { once: true });
    return () => {
      clearTimeout(timer);
      controller.signal.removeEventListener('abort', onAbort);
      controller.abort();
    };
  }, [task]);

  const movePage = (delta) => {
    setPageIndex((current) => (current + delta + PAGES.length) % PAGES.length);
  };

  useInput((input, key) => {
    if (key.ctrl && input === 'c') {
      exit();
      return;
    }
    if (input === 'q') {
      exit();
      return;
    }
    if (/^[1-4]$/.test(input)) {
      setPageIndex(Number(input) - 1);
      return;
    }
    if (key.leftArrow || input === 'h') {
      movePage(-1);
      return;
    }
    if (key.rightArrow || input === 'l') {
      movePage(1);
      return;
    }
    if (key.downArrow || input === 'j') {
      setCursor((current) => current + 1);
      return;
    }
    if (key.upArrow || input === 'k') {
      setCursor((current) => Math.max(0, current - 1));
      return;
    }
    if (input === 'c') {
      setTask('running');
      return;
    }
    if (input === 'x') {
      abortRef.current?.abort();
    }
  });

  const page = PAGES[pageIndex] ?? PAGES[0];

  return React.createElement(
    Box,
    {
      flexDirection: 'column',
      borderStyle: 'round',
      width: size.columns,
      height: Math.max(4, size.rows - 1),
    },
    React.createElement(
      Text,
      null,
      `PAGE:${page} CURSOR:${cursor} SIZE:${size.columns}x${size.rows} TASK:${task}`,
    ),
    React.createElement(Text, { dimColor: true }, 'KEYS: 1-4/h/l page, j/k cursor, c start, x cancel, q quit'),
    ...logs.slice(-6).map((line, index) =>
      React.createElement(Text, { key: `${index}-${line}` }, line),
    ),
  );
}

enterTerminal();
app = render(React.createElement(App), { exitOnCtrlC: false });
await app.waitUntilExit();
restoreTerminal();
process.exitCode = 0;
