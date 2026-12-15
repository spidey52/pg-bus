/**
 * Topics are dot-separated words: `orders.trip.dispatched`. A word is lower-case letters, digits, `_` or `-`.
 * Patterns (subscriptions, a client's allowed topics) add two wildcards, as RabbitMQ's topic exchange:
 *   `*`  exactly one word        orders.trip.*   matches orders.trip.dispatched, not orders.trip.leg.done
 *   `#`  zero or more words      orders.#        matches orders, orders.trip, orders.trip.dispatched
 */
const WORD = /^[a-z0-9_-]+$/;
export const MAX_TOPIC_LENGTH = 200;

export function topicError(topic: unknown): string | null {
  if (typeof topic !== "string" || !topic) return "topic is required";
  if (topic.length > MAX_TOPIC_LENGTH) return `topic longer than ${MAX_TOPIC_LENGTH} characters`;
  if (!topic.split(".").every((w) => WORD.test(w))) return `topic "${topic}": dot-separated words of a-z, 0-9, _ or -`;
  return null;
}

export function patternError(pattern: unknown): string | null {
  if (typeof pattern !== "string" || !pattern) return "pattern is empty";
  if (pattern.length > MAX_TOPIC_LENGTH) return `pattern longer than ${MAX_TOPIC_LENGTH} characters`;
  if (!pattern.split(".").every((w) => w === "*" || w === "#" || WORD.test(w)))
    return `pattern "${pattern}": dot-separated words of a-z, 0-9, _ or -, or * (one word) or # (any words)`;
  return null;
}

/** does `topic` match `pattern`? */
export function matches(pattern: string, topic: string): boolean {
  const p = pattern.split(".");
  const t = topic.split(".");
  const go = (i: number, j: number): boolean => {
    if (i === p.length) return j === t.length;
    if (p[i] === "#") {
      for (let k = j; k <= t.length; k++) if (go(i + 1, k)) return true;
      return false;
    }
    if (j === t.length) return false;
    return (p[i] === "*" || p[i] === t[j]) && go(i + 1, j + 1);
  };
  return go(0, 0);
}

export const matchesAny = (patterns: string[], topic: string) => patterns.some((p) => matches(p, topic));
