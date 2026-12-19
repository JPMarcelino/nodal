/** Pure rolling-window rules. No room IDs, document names or payment data in counters. */
export type Kind = 'free' | 'member' | 'checks';
const windows = { free: [5, 86400000], member: [10, 60000], checks: [20, 60000] } as const;

export function admit(previous: number[], now: number, kind: Kind) {
  const [cap, window] = windows[kind];
  const stamps = previous.filter(t => t > now - window);
  const retryAt = stamps.length >= cap ? stamps[0] + window : 0;
  if (!retryAt) stamps.push(now);
  return { retryAt, stamps, cleanup: stamps[stamps.length - 1] + window };
}

/** Input is the edge-provided CF-Connecting-IP only. Group IPv6 privacy addresses. */
export function network(ip: string) {
  if (!ip.includes(':')) return ip;
  const [front, back] = ip.toLowerCase().split('::');
  const left = front ? front.split(':') : [];
  const right = back ? back.split(':') : [];
  const parts = [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return parts.slice(0, 4).map(n => parseInt(n, 16).toString(16)).join(':') + '::/64';
}

export function activeSubject(data: unknown, now: number): string | null {
  const v = data as { active?: unknown; expiresAt?: unknown; subject?: unknown } | null;
  return v?.active === true && typeof v.expiresAt === 'number' && Number.isSafeInteger(v.expiresAt) &&
    v.expiresAt * 1000 > now && typeof v.subject === 'string' && /^[a-f0-9]{32}$/.test(v.subject)
    ? v.subject : null;
}
