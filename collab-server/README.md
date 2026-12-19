# Nodal collaboration relay

A Cloudflare Worker plus one Durable Object per room. It forwards end-to-end encrypted messages between the people in a live session and stores the room's latest encrypted state. It can't read anything: the key exists only in the share link's `#fragment`.

It runs on the Workers free plan (SQLite-backed Durable Objects).

```sh
cd collab-server
npm install
npm run dev       # local relay on ws://127.0.0.1:8788
npx wrangler login
npm run deploy    # live at https://nodal-collab.nodal-collab.workers.dev
```

The web app connects to the URL in `COLLAB_URL` (`src/collab/session.ts`), or to `VITE_COLLAB_URL` at build time.

End-to-end test against a local relay (from the repo root, with `npm run dev` running here):

```sh
NODAL_RELAY=1 VITE_COLLAB_URL=ws://127.0.0.1:8788 npx vitest run src/__tests__/collabLive.test.ts
```

## Hosted room limits

Run `npm ci`, `npm run typecheck` and `npm test` in this directory. The integration suite uses a disposable Workers runtime, real WebSocket connections and a synthetic access service. The main project tests also cover timing boundaries and rejected connections.

The default relay requires no billing configuration or metering. The operator can enable `MANAGED_LIMITS=on` after applying the v2 migration. It adds a SQLite-backed counter class while keeping the existing Room namespace. New rooms use the edge-provided public IPv4 address or IPv6 /64. The counter stores up to five accepted starts and expires 24 hours after the last start. Its identifier is pseudonymous. Do not trust a client-supplied forwarding header or proxy untrusted traffic through a Worker that can replace the source address.

A refused host receives a reset time. Viewers and reconnecting editors do not start a new room. Each room supports 32 connections and an encrypted snapshot up to 12 MiB. Managed rooms allow a burst of eight saves, refilling one per second. Cleanup checks are postponed while peers are connected. Ending a room removes its saved content immediately.

Optional access checks require all of the following.

- Configure an approved HTTPS `BILLING_ORIGIN` and a private `BILLING_SECRET` on the relay. Authenticate the `X-Relay-Secret` header at a dedicated gateway before forwarding only an empty POST to `/v1/access`. Keep account administration private. Disable request logs that capture URLs, headers or bodies.
- Configure `VITE_SUBSCRIPTION_URL` as the approved HTTPS address ending in `/subscribe` only on a build paired with the trusted WSS relay. Never give a production key to a different relay. No access prompt appears before a refusal.
- A user who opts in sends a key in the Authorization header and the new editor token in the request body to the relay. Only the access key goes to the private verifier. The room has no subscriber reference. The relay checks current access for each reservation. Inactive, expired, unknown and unreachable results cannot grant a reservation. The editor keeps the key in memory only, until a reload, close or failed check.
- Limit verification to 20 checks per network per minute. Allow ten reservations per subscriber per minute with no daily or monthly quota. The counter identifier uses a pseudonymous subject. Both burst counters expire after one minute of inactivity.

Before rollout, verify privacy disclosures, capacity and abuse controls. Publish clients that handle a limit before enforcing one on the relay. Earlier clients can display a connection error on refusal. Turning off managed limits preserves existing rooms. Keep the migration in place.
