import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { convertV4MiniflareOptions, Miniflare, Response } from 'miniflare';

const script = buildSync({
  entryPoints: ['src/index.ts'], bundle: true, write: false, format: 'esm',
  external: ['cloudflare:workers'], target: 'es2022',
}).outputFiles[0].text;
const host = 'https://relay.invalid';
const edit = 'room-editor-token-123';
const paid = 'p'.repeat(43);

function relay(t, bindings = {}) {
  const calls = [];
  const mf = new Miniflare(convertV4MiniflareOptions({ cf: false, workers: [{ name: 'relay',
    modules: true, script, compatibilityDate: '2025-09-01', bindings,
    durableObjects: {
      ROOMS: { className: 'Room', useSQLite: true },
      LIMITS: { className: 'WindowCounter', useSQLite: true },
    },
    outboundService: async req => {
      calls.push(req.url);
      assert.equal(req.url, 'https://billing.invalid/v1/access');
      assert.equal(req.method, 'POST');
      assert.equal(req.headers.get('X-Relay-Secret'), 'fixture');
      assert.equal(await req.text(), '');
      const auth = req.headers.get('Authorization');
      if (auth === 'Bearer ' + 'r'.repeat(43)) return Response.redirect('https://untrusted.invalid');
      if (auth === 'Bearer ' + 'x'.repeat(43)) return new Response(null, {status:503});
      return Response.json({active:auth === 'Bearer ' + paid, subject:'b'.repeat(32), expiresAt: Math.floor(Date.now()/1000)+3600});
    },
  }] }));

  const sockets = [];
  t.after(async () => {
    for (const ws of sockets) ws.close();
    await mf.dispose();
  });
  async function open(room, token = edit) {
    const res = await mf.dispatchFetch(host + '/room/' + room + (token ? '?w=' + token : ''), {
      headers: { Upgrade: 'websocket', 'CF-Connecting-IP': '192.0.2.1' },
    });
    assert.equal(res.status, 101);
    const ws = res.webSocket;
    sockets.push(ws);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Missing relay greeting')), 3000);
      ws.addEventListener('message', e => { clearTimeout(timer); resolve(JSON.parse(e.data)); }, { once: true });
      ws.accept();
    });
  }
  async function permit(room, key = paid) {
    const res = await mf.dispatchFetch(host + '/permit/' + room, {
      method:'POST', headers: { Authorization:'Bearer ' + key }, body: edit,
    });
    return res.status;
  }
  return { open, permit, calls };
}

test('self-hosting stays independent of metering and payment', async t => {
  const { open, permit, calls } = relay(t);
  for (let n = 0; n < 7; n++) assert.equal((await open('selfhost' + n)).edit, true);
  assert.equal(await permit('selfhost0'), 404);
  assert.deepEqual(calls, []);
});

test('five concurrent starts succeed, viewers and reconnects still work', async t => {
  const { open, calls } = relay(t, { MANAGED_LIMITS: 'on' });
  assert.equal((await open('notaroom', '')).t, 'ended');
  const results = await Promise.all(Array.from({ length: 7 }, (_,i) => open('parallel' + i)));
  assert.equal(results.filter(r => r.edit).length, 5);
  assert.equal(results.filter(r => r.t === 'limit' && !r.billing && r.retryAt > Date.now()).length, 2);
  const existing = 'parallel' + results.findIndex(r => r.edit);
  assert.equal((await open(existing, '')).edit, false);
  assert.equal((await open(existing)).edit, true);
  assert.deepEqual(calls, []);
});

test('paid reservations fail closed, never replace owners and have a separate burst limit', async t => {
  const { open, permit, calls } = relay(t, { MANAGED_LIMITS: 'on', BILLING_ORIGIN:'https://billing.invalid', BILLING_SECRET:'fixture' });
  assert.equal(await permit('reserved', 'invalid'), 400);
  assert.equal(await permit('reserved', 'r'.repeat(43)), 503);
  assert.equal(await permit('reserved', 'x'.repeat(43)), 503);
  assert.equal(await permit('reserved', 'i'.repeat(43)), 403);
  for (let i=0; i<5; i++) assert.equal((await open('freeroom' + i)).edit, true);
  assert.equal(calls.length, 3);
  assert.equal((await open('reserved')).billing, true);
  assert.equal(await permit('reserved'), 204);
  assert.equal((await open('reserved', 'another-host-token')).edit, false);
  assert.equal((await open('reserved')).edit, true);
  assert.equal(await permit('reserved'), 409);
  for (let i=0; i<8; i++) assert.equal(await permit('paidroom' + i), 204);
  assert.equal(await permit('throttle'), 429);
  assert.equal((await open('throttle')).t, 'limit');
});
