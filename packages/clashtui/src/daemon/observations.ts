/**
 * Observer-driven streams (design §3.4).
 *
 * Connections/traffic/log forwarding starts only while at least one client is
 * subscribed, and stops when the last subscriber leaves. There is no periodic
 * UI-only polling in the daemon.
 */

import type { JsonValue } from '../config/json.js';

export const OBSERVATION_TOPICS = ['connections', 'traffic', 'logs'] as const;
export type ObservationTopic = (typeof OBSERVATION_TOPICS)[number];

export function isObservationTopic(value: string): value is ObservationTopic {
  return (OBSERVATION_TOPICS as readonly string[]).includes(value);
}

export interface ObservationEvent {
  readonly topic: ObservationTopic | 'status';
  readonly at: string;
  readonly data: JsonValue;
}

/** Injected producer (production: controller log/connection streams). */
export interface ObservationSource {
  /**
   * Start producing for the union of subscribed topics. Returns a stop
   * function that must be safe to call more than once.
   */
  start(
    topics: ReadonlySet<ObservationTopic>,
    emit: (event: ObservationEvent) => void,
  ): () => void;
}

/** Bounded FIFO for one client's observation events. */
export class BoundedEventQueue {
  private readonly items: string[] = [];
  private readonly limit: number;

  constructor(limit = 256) {
    if (!Number.isSafeInteger(limit) || limit < 1) {
      throw new Error('event queue limit must be a positive integer');
    }
    this.limit = limit;
  }

  get size(): number {
    return this.items.length;
  }

  /** Enqueue one serialized event; `false` means the consumer is too slow. */
  push(item: string): boolean {
    if (this.items.length >= this.limit) return false;
    this.items.push(item);
    return true;
  }

  shift(): string | undefined {
    return this.items.shift();
  }
}

/** A source that produces nothing (used until a controller is wired). */
export class NullObservationSource implements ObservationSource {
  start(): () => void {
    return () => {};
  }
}

interface Subscriber {
  readonly topics: ReadonlySet<ObservationTopic>;
  readonly emit: (event: ObservationEvent) => void;
}

/**
 * Fan-out hub with reference-counted source lifetime.
 *
 * When the union of requested topics changes the source is restarted, so the
 * daemon never collects a topic nobody observes.
 */
export class ObservationHub {
  private readonly source: ObservationSource;
  private readonly subscribers = new Set<Subscriber>();
  private stopSource: (() => void) | undefined;
  private activeTopicSet: ReadonlySet<ObservationTopic> = new Set();

  constructor(source: ObservationSource = new NullObservationSource()) {
    this.source = source;
  }

  get subscriberCount(): number {
    return this.subscribers.size;
  }

  get activeTopics(): readonly ObservationTopic[] {
    return [...this.activeTopicSet].sort();
  }

  subscribe(
    topics: readonly ObservationTopic[],
    emit: (event: ObservationEvent) => void,
  ): () => void {
    const subscriber: Subscriber = {
      topics: new Set(topics),
      emit,
    };
    this.subscribers.add(subscriber);
    this.reconcile();
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      this.subscribers.delete(subscriber);
      this.reconcile();
    };
  }

  private unionTopics(): ReadonlySet<ObservationTopic> {
    const union = new Set<ObservationTopic>();
    for (const subscriber of this.subscribers) {
      for (const topic of subscriber.topics) union.add(topic);
    }
    return union;
  }

  private reconcile(): void {
    const next = this.unionTopics();
    const same =
      next.size === this.activeTopicSet.size &&
      [...next].every((topic) => this.activeTopicSet.has(topic));
    if (same && (this.stopSource !== undefined || next.size === 0)) return;
    if (this.stopSource !== undefined) {
      this.stopSource();
      this.stopSource = undefined;
    }
    this.activeTopicSet = next;
    if (next.size === 0) return;
    this.stopSource = this.source.start(next, (event) => {
      for (const subscriber of this.subscribers) {
        if (event.topic === 'status' || subscriber.topics.has(event.topic)) {
          subscriber.emit(event);
        }
      }
    });
  }
}
