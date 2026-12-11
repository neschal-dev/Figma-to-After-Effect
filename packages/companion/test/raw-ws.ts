// Minimal raw WebSocket client for tests that need control over WHEN bytes are sent (the `ws` client library
// cannot send a frame slowly). Only what these tests need: handshake, masked client frames, unmasked server frames.
import net from "node:net";
import { randomBytes } from "node:crypto";

export interface Frame {
  opcode: number;
  payload: Buffer;
}

export interface RawWs {
  socket: net.Socket;
  errors: Error[];
  closed: Promise<void>;
  sendText(text: string): void;
  /** Send a frame header declaring `declaredLength` bytes, followed by the first `firstBytes` of payload. */
  startFrame(opcode: number, declaredLength: number, firstBytes: number): { sendMore(n: number): Promise<void>; remaining(): number };
  sendClose(status: number): void;
  nextFrame(pred: (f: Frame) => boolean, ms?: number): Promise<Frame>;
}

function frameHeader(opcode: number, length: number, mask: Buffer): Buffer {
  let head: Buffer;
  if (length < 126) head = Buffer.from([0x80 | opcode, 0x80 | length]);
  else if (length < 65536) {
    head = Buffer.alloc(4);
    head[0] = 0x80 | opcode;
    head[1] = 0x80 | 126;
    head.writeUInt16BE(length, 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = 0x80 | opcode;
    head[1] = 0x80 | 127;
    head.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([head, mask]);
}

function maskBytes(data: Buffer, mask: Buffer, offset: number): Buffer {
  const out = Buffer.alloc(data.length);
  for (let i = 0; i < data.length; i++) out[i] = data[i]! ^ mask[(offset + i) % 4]!;
  return out;
}

export function rawWsConnect(port: number, path = "/v1/panel"): Promise<RawWs> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, "127.0.0.1");
    const errors: Error[] = [];
    let buf: Buffer = Buffer.alloc(0);
    let upgraded = false;
    const frames: Frame[] = [];
    const waiters: Array<() => void> = [];
    const closed = new Promise<void>((r) => socket.on("close", () => r()));
    socket.on("error", (e) => {
      errors.push(e);
      if (!upgraded) reject(e);
    });

    function parse(): void {
      for (;;) {
        if (buf.length < 2) return;
        let len = buf[1]! & 0x7f;
        let off = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          off = 4;
        } else if (len === 127) {
          if (buf.length < 10) return;
          len = Number(buf.readBigUInt64BE(2));
          off = 10;
        }
        if (buf.length < off + len) return;
        frames.push({ opcode: buf[0]! & 0x0f, payload: buf.subarray(off, off + len) });
        buf = buf.subarray(off + len);
      }
    }

    socket.on("data", (d) => {
      buf = Buffer.concat([buf, d as Buffer]);
      if (!upgraded) {
        const end = buf.indexOf("\r\n\r\n");
        if (end < 0) return;
        const head = buf.subarray(0, end).toString();
        if (!/^HTTP\/1\.1 101/.test(head)) return reject(new Error(`upgrade refused: ${head.split("\r\n")[0]}`));
        upgraded = true;
        buf = buf.subarray(end + 4);
        resolve(api);
      }
      parse();
      for (const w of waiters.splice(0)) w();
    });

    socket.on("connect", () => {
      socket.write(
        `GET ${path} HTTP/1.1\r\nHost: localhost:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${randomBytes(16).toString("base64")}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
      );
    });

    const api: RawWs = {
      socket,
      errors,
      closed,
      sendText(text) {
        const payload = Buffer.from(text);
        const mask = randomBytes(4);
        socket.write(Buffer.concat([frameHeader(1, payload.length, mask), maskBytes(payload, mask, 0)]));
      },
      startFrame(opcode, declaredLength, firstBytes) {
        const mask = randomBytes(4);
        let sent = 0;
        socket.write(frameHeader(opcode, declaredLength, mask));
        const write = (n: number): Promise<void> =>
          new Promise((res) => {
            const chunk = maskBytes(Buffer.alloc(n, 0x78), mask, sent);
            sent += n;
            socket.write(chunk, () => res());
          });
        void write(firstBytes);
        return {
          sendMore: (n) => write(Math.min(n, declaredLength - sent)),
          remaining: () => declaredLength - sent,
        };
      },
      sendClose(status) {
        const payload = Buffer.alloc(2);
        payload.writeUInt16BE(status);
        const mask = randomBytes(4);
        socket.write(Buffer.concat([frameHeader(8, 2, mask), maskBytes(payload, mask, 0)]));
      },
      nextFrame(pred, ms = 3000) {
        return new Promise((res, rej) => {
          const t = setTimeout(() => rej(new Error("timed out waiting for a frame")), ms);
          const check = (): void => {
            const i = frames.findIndex(pred);
            if (i >= 0) {
              clearTimeout(t);
              res(frames.splice(i, 1)[0]!);
            } else waiters.push(check);
          };
          check();
        });
      },
    };
  });
}
