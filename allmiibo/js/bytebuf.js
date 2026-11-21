// Minimal growable little-endian byte buffer (replacement for ByteBuffer.js).
export class ByteBuf {
  constructor(source) {
    if (source instanceof ArrayBuffer || ArrayBuffer.isView(source)) {
      const src = source instanceof ArrayBuffer
        ? new Uint8Array(source)
        : new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
      this.bytes = new Uint8Array(src); // copy
      this.limit = this.bytes.length;
    } else {
      this.bytes = new Uint8Array(64);
      this.limit = 0;
    }
    this.offset = 0;
  }

  remaining() {
    return this.limit - this.offset;
  }

  #need(n) {
    if (this.offset + n > this.limit) throw new RangeError('ByteBuf: read past end');
  }

  #grow(n) {
    const want = this.offset + n;
    if (want > this.bytes.length) {
      const next = new Uint8Array(Math.max(want, this.bytes.length * 2));
      next.set(this.bytes);
      this.bytes = next;
    }
    if (want > this.limit) this.limit = want;
  }

  readUint8() {
    this.#need(1);
    return this.bytes[this.offset++];
  }

  readUint16() {
    this.#need(2);
    const v = this.bytes[this.offset] | (this.bytes[this.offset + 1] << 8);
    this.offset += 2;
    return v;
  }

  readUint32() {
    this.#need(4);
    const v = new DataView(this.bytes.buffer, this.offset, 4).getUint32(0, true);
    this.offset += 4;
    return v;
  }

  readBytes(n) {
    this.#need(n);
    const out = this.bytes.slice(this.offset, this.offset + n);
    this.offset += n;
    return out;
  }

  writeUint8(v) {
    this.#grow(1);
    this.bytes[this.offset++] = v & 0xff;
    return this;
  }

  writeUint16(v) {
    this.#grow(2);
    this.bytes[this.offset++] = v & 0xff;
    this.bytes[this.offset++] = (v >> 8) & 0xff;
    return this;
  }

  writeUint32(v) {
    this.#grow(4);
    new DataView(this.bytes.buffer, this.offset, 4).setUint32(0, v >>> 0, true);
    this.offset += 4;
    return this;
  }

  writeBytes(arr) {
    this.#grow(arr.length);
    this.bytes.set(arr, this.offset);
    this.offset += arr.length;
    return this;
  }

  /** Bytes written so far, as a fresh Uint8Array. */
  toUint8Array() {
    return this.bytes.slice(0, this.limit);
  }

  static hex(u8) {
    return Array.from(u8, b => b.toString(16).padStart(2, '0')).join(' ');
  }
}
