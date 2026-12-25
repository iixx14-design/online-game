import { EventEmitter } from 'node:events';

const MAX_FRAME_BYTES = 64 * 1024;
const MAX_PENDING_BYTES = 1024 * 1024;
const MAX_FRAMES_PER_WINDOW = 600;
const FRAME_RATE_WINDOW_MS = 10_000;
const MAX_FRAGMENT_COUNT = 128;

function frame(opcode, payload = Buffer.alloc(0)) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  let header;
  if (body.length < 126) {
    header = Buffer.from([0x80 | opcode, body.length]);
  } else if (body.length <= 0xffff) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(body.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(body.length), 2);
  }
  return Buffer.concat([header, body]);
}

export class WebSocketPeer extends EventEmitter {
  constructor(socket, head = Buffer.alloc(0)) {
    super();
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    this.fragments = [];
    this.fragmentOpcode = 0;
    this.fragmentBytes = 0;
    this.fragmentCount = 0;
    this.frameWindowAt = Date.now();
    this.frameCount = 0;
    this.closed = false;
    socket.setNoDelay(true);
    socket.on('data', (chunk) => this.#consume(chunk));
    socket.on('close', () => this.#finish());
    socket.on('error', () => this.#finish());
    if (head.length) this.#consume(head);
  }

  send(payload) {
    if (this.closed || this.socket.destroyed) return;
    if (this.socket.writableLength > MAX_PENDING_BYTES) {
      this.close(1013, 'slow client');
      return;
    }
    this.socket.write(frame(0x1, Buffer.from(String(payload), 'utf8')));
    if (this.socket.writableLength > MAX_PENDING_BYTES) this.close(1013, 'slow client');
  }

  close(code = 1000, reason = 'closed') {
    if (this.closed) return;
    const text = Buffer.from(String(reason).slice(0, 100), 'utf8');
    const body = Buffer.alloc(2 + text.length);
    body.writeUInt16BE(code, 0);
    text.copy(body, 2);
    try { this.socket.write(frame(0x8, body)); } catch { /* socket is already closing */ }
    this.socket.end();
    this.#finish();
  }

  #consume(chunk) {
    if (this.closed) return;
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    while (this.buffer.length >= 2) {
      const first = this.buffer[0];
      const second = this.buffer[1];
      const fin = (first & 0x80) !== 0;
      const opcode = first & 0x0f;
      const masked = (second & 0x80) !== 0;
      let length = second & 0x7f;
      let offset = 2;
      if ((first & 0x70) !== 0 || !masked) return this.close(1002, 'invalid frame');
      if (length === 126) {
        if (this.buffer.length < 4) return;
        length = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (this.buffer.length < 10) return;
        const bigLength = this.buffer.readBigUInt64BE(2);
        if (bigLength > BigInt(MAX_FRAME_BYTES)) return this.close(1009, 'message too large');
        length = Number(bigLength);
        offset = 10;
      }
      if (length > MAX_FRAME_BYTES) return this.close(1009, 'message too large');
      const control = opcode >= 0x8;
      if (control && (![0x8, 0x9, 0xA].includes(opcode) || !fin || length > 125)) {
        return this.close(1002, 'invalid control frame');
      }
      const total = offset + 4 + length;
      if (this.buffer.length < total) return;
      const mask = this.buffer.subarray(offset, offset + 4);
      const payload = Buffer.from(this.buffer.subarray(offset + 4, total));
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      this.buffer = this.buffer.subarray(total);
      this.#handleFrame(opcode, fin, payload);
      if (this.closed) return;
    }
  }

  #handleFrame(opcode, fin, payload) {
    const now = Date.now();
    if (now - this.frameWindowAt >= FRAME_RATE_WINDOW_MS) {
      this.frameWindowAt = now;
      this.frameCount = 0;
    }
    this.frameCount += 1;
    if (this.frameCount > MAX_FRAMES_PER_WINDOW) return this.close(1008, 'frame rate exceeded');
    if (opcode === 0x8) { this.close(1000, 'peer closed'); return; }
    if (opcode === 0x9) {
      if (this.socket.writableLength > MAX_PENDING_BYTES) return this.close(1013, 'slow client');
      this.socket.write(frame(0xA, payload));
      return;
    }
    if (opcode === 0xA) return;
    if (opcode === 0x1) {
      if (this.fragmentOpcode) return this.close(1002, 'nested fragments');
      if (fin) return this.#emitText(payload);
      this.fragmentOpcode = opcode;
      this.fragments = [payload];
      this.fragmentBytes = payload.length;
      this.fragmentCount = 1;
      return;
    }
    if (opcode === 0x0 && this.fragmentOpcode) {
      this.fragmentCount += 1;
      this.fragmentBytes += payload.length;
      if (this.fragmentBytes > MAX_FRAME_BYTES || this.fragmentCount > MAX_FRAGMENT_COUNT) {
        return this.close(1009, 'message too large');
      }
      this.fragments.push(payload);
      if (fin) {
        const data = Buffer.concat(this.fragments);
        this.fragments = [];
        this.fragmentOpcode = 0;
        this.fragmentBytes = 0;
        this.fragmentCount = 0;
        this.#emitText(data);
      }
      return;
    }
    this.close(1003, 'text messages only');
  }

  #emitText(payload) {
    try { this.emit('message', payload.toString('utf8')); }
    catch { this.close(1007, 'invalid message'); }
  }

  #finish() {
    if (this.closed) return;
    this.closed = true;
    this.buffer = Buffer.alloc(0);
    this.fragments = [];
    this.fragmentOpcode = 0;
    this.fragmentBytes = 0;
    this.fragmentCount = 0;
    this.emit('close');
  }
}
