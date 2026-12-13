import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';

/**
 * A minimal RFC 6455 WebSocket server side (text messages, ping/pong, close,
 * fragmentation), so the viewer streams over plain node:http with no npm
 * dependency. Only what a browser client needs.
 */

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_MESSAGE = 32 * 1024 * 1024;

/* eslint-disable @typescript-eslint/no-explicit-any */
export class WsConn {
  onmessage: (text: string) => void = () => {};
  onclose: () => void = () => {};
  open = true;
  private buf: any = Buffer.alloc(0);
  private parts: any[] = [];
  private partsLen = 0;

  constructor(
    private socket: any,
    head?: any,
  ) {
    socket.setNoDelay?.(true);
    socket.on('data', (d: any) => this.feed(d));
    // bytes the client sent right behind its handshake (already read off the socket by node:http)
    if (head?.length) queueMicrotask(() => this.feed(Buffer.from(head)));
    socket.on('close', () => this.closed());
    socket.on('error', () => this.closed());
  }

  private closed() {
    if (!this.open) return;
    this.open = false;
    this.onclose();
  }

  send(text: string) {
    if (!this.open) return;
    this.frame(0x1, Buffer.from(text, 'utf8'));
  }

  close(code = 1000) {
    if (!this.open) return;
    const b = Buffer.alloc(2);
    b.writeUInt16BE(code, 0);
    this.frame(0x8, b);
    this.socket.end();
    this.closed();
  }

  private frame(op: number, payload: any) {
    const n = payload.length;
    const head = n < 126 ? Buffer.alloc(2) : n < 65536 ? Buffer.alloc(4) : Buffer.alloc(10);
    head[0] = 0x80 | op;
    if (n < 126) head[1] = n;
    else if (n < 65536) {
      head[1] = 126;
      head.writeUInt16BE(n, 2);
    } else {
      head[1] = 127;
      head.writeUInt32BE(Math.floor(n / 2 ** 32), 2);
      head.writeUInt32BE(n >>> 0, 6);
    }
    try {
      this.socket.write(Buffer.concat([head, payload]));
    } catch {
      this.closed();
    }
  }

  private feed(d: any) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    for (;;) {
      const b = this.buf;
      if (b.length < 2) return;
      const fin = (b[0] & 0x80) !== 0;
      const op = b[0] & 0x0f;
      const masked = (b[1] & 0x80) !== 0;
      let len = b[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        if (b.length < 4) return;
        len = b.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (b.length < 10) return;
        len = b.readUInt32BE(2) * 2 ** 32 + b.readUInt32BE(6);
        off = 10;
      }
      if (len > MAX_MESSAGE) return this.close(1009);
      // clients must mask (RFC 6455 5.1)
      if (!masked) return this.close(1002);
      if (b.length < off + 4 + len) return;
      const mask = b.subarray(off, off + 4);
      const data = Buffer.from(b.subarray(off + 4, off + 4 + len));
      for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
      this.buf = b.subarray(off + 4 + len);
      if (op === 0x8) return this.close();
      if (op === 0x9) {
        this.frame(0xa, data);
        continue;
      }
      if (op === 0xa) continue;
      if (op === 0x1 || op === 0x2 || op === 0x0) {
        this.parts.push(data);
        this.partsLen += data.length;
        if (this.partsLen > MAX_MESSAGE) return this.close(1009);
        if (fin) {
          const msg = Buffer.concat(this.parts).toString('utf8');
          this.parts = [];
          this.partsLen = 0;
          try {
            this.onmessage(msg);
          } catch {
            /* a bad message never takes the server down */
          }
        }
      }
    }
  }
}

/** Completes the handshake of an HTTP upgrade request (`head`: the upgrade event's first bytes); null when it is not a WebSocket request. */
export function acceptUpgrade(req: any, socket: any, head?: any): WsConn | null {
  const key = req.headers['sec-websocket-key'];
  if (String(req.headers.upgrade ?? '').toLowerCase() !== 'websocket' || typeof key !== 'string') {
    socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    return null;
  }
  const accept = createHash('sha1').update(key + GUID).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  return new WsConn(socket, head);
}
