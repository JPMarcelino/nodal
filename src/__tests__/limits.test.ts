import { it, expect } from 'vitest';
import { SAVE_BURST, takeSave } from '../../collab-server/src/policy';
import { network, admit, activeSubject } from '../../collab-server/src/limits';

it('allows five rolling starts, excludes a refused attempt, then returns one slot', () => {
  const starts = [1,2,3,4,5];
  expect(admit(starts.slice(0,4), 5, 'free').retryAt).toBe(0);
  expect(admit(starts, 86400000, 'free')).toMatchObject({ retryAt: 86400001, stamps: starts });
  expect(admit(starts, 86400001, 'free')).toMatchObject({ retryAt: 0, stamps:[2,3,4,5,86400001] });
});

it('limits subscriber bursts separately from free sessions', () => {
  const starts = Array(10).fill(1);
  expect(admit(starts, 2, 'member').retryAt).toBe(60001);
  expect(admit(starts, 60001, 'member').retryAt).toBe(0);
});

it('does not count IPv6 privacy addresses as new networks', () => {
  expect(network('2001:0db8:0:0001::5')).toBe(network('2001:db8:0:1:a:b:c:d'));
  expect(network('2001:db8::ab')).toBe(network('2001:db8:0:0:12::4'));
  expect(network('192.0.2.1')).toBe('192.0.2.1');
});

it('accepts only current active entitlements from billing', () => {
  const subject = 'f'.repeat(32);
  const access = { active:true, subject, expiresAt:10 };
  expect(activeSubject(access, 9999)).toBe(subject);
  expect(activeSubject(access, 10000)).toBeNull();
  for(const payload of [null, {}, { ...access, active:false }, { ...access, subject: 'email' }, { ...access, expiresAt:'10' }])
    expect(activeSubject(payload, 0)).toBeNull();
});

it('bounds save bursts and allows a sustained stream of normal edits', () => {
  const b = { tokens: SAVE_BURST, at: 0 };
  for (let i = 0; i < SAVE_BURST; i++) expect(takeSave(b, 0)).toBe(true);
  expect(takeSave(b, 999)).toBe(false);
  for (let i = 1; i < 100; i++) expect(takeSave(b, i * 1500)).toBe(true);
});
