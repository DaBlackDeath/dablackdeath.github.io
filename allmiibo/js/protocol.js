// Pixl.js BLE file protocol.
//
// Frame:   [cmd u8][status u8][chunk u16 LE][payload...]
// chunk bit 15 set => more fragments follow (device -> host only).
// Strings: [len u16][UTF-8 bytes]
import { ByteBuf } from './bytebuf.js';
import * as ble from './ble.js';

const MTU = 247;
const HEADER = 4;
export const MAX_PAYLOAD = MTU - HEADER; // 243
const WRITE_CHUNK = MAX_PAYLOAD - 1;     // minus file_id byte

export const CMD = {
  GET_VERSION: 0x01,
  ENTER_DFU: 0x02,
  DRIVE_LIST: 0x10,
  DRIVE_FORMAT: 0x11,
  OPEN_FILE: 0x12,
  CLOSE_FILE: 0x13,
  WRITE_FILE: 0x15,
  READ_DIR: 0x16,
  CREATE_DIR: 0x17,
  REMOVE: 0x18,
  RENAME: 0x19,
  UPDATE_META: 0x1a,
};

const OPEN_MODE = { r: 0x08, w: 0x16 };

const MAX_PATH_BYTES = 63;
const MAX_NAME_BYTES = 47;
const MAX_NOTES_BYTES = 90;

// ---------- encoding helpers ----------
const enc = new TextEncoder();
const dec = new TextDecoder();

const utf8 = s => enc.encode(s);

function writeString(buf, s) {
  const b = utf8(s);
  buf.writeUint16(b.length).writeBytes(b);
}

function readString(buf) {
  return dec.decode(buf.readBytes(buf.readUint16()));
}

export function checkPath(path) {
  if (utf8(path).length > MAX_PATH_BYTES) {
    throw new Error(`Pfad darf maximal ${MAX_PATH_BYTES} Bytes lang sein`);
  }
  const name = path.substring(path.lastIndexOf('/') + 1);
  if (path.length > 3 && utf8(name).length > MAX_NAME_BYTES) {
    throw new Error(`Dateiname darf maximal ${MAX_NAME_BYTES} Bytes lang sein`);
  }
}

function readMeta(buf) {
  const meta = { notes: '', flags: { hide: false } };
  const len = buf.readUint8();
  if (len === 0) return meta;
  const m = new ByteBuf(buf.readBytes(len));
  while (m.remaining() > 0) {
    const tag = m.readUint8();
    if (tag === 1) {
      const n = m.readUint8();
      if (n > 0) meta.notes = dec.decode(m.readBytes(n));
    } else if (tag === 2) {
      meta.flags.hide = (m.readUint8() & 1) === 1;
    } else {
      break; // unknown tag, length unknown -> stop
    }
  }
  return meta;
}

function writeMeta(buf, meta) {
  const notes = utf8(meta.notes || '');
  if (notes.length > MAX_NOTES_BYTES) {
    throw new Error(`Notiz darf maximal ${MAX_NOTES_BYTES} Bytes lang sein (aktuell ${notes.length})`);
  }
  const m = new ByteBuf();
  if (notes.length > 0) m.writeUint8(1).writeUint8(notes.length).writeBytes(notes);
  m.writeUint8(2).writeUint8(meta.flags?.hide ? 1 : 0);
  const body = m.toUint8Array();
  buf.writeUint8(body.length).writeBytes(body);
}

// ---------- request queue / response reassembly ----------
let queue = [];
let busy = false;
let pendingResolve = null;
let rxBuf = null; // accumulating fragmented response

function onRx(e) {
  const data = new Uint8Array(e.detail);
  const chunk = data[2] | (data[3] << 8);
  const more = (chunk & 0x8000) !== 0;

  if (rxBuf === null) {
    rxBuf = new ByteBuf();
    rxBuf.writeBytes(data);              // keep first header
  } else {
    rxBuf.writeBytes(data.subarray(HEADER)); // payload only
  }

  if (!more) {
    const full = rxBuf.toUint8Array();
    rxBuf = null;
    const r = pendingResolve;
    pendingResolve = null;
    if (r) r(full);
  }
}

function onDisconnect() {
  rxBuf = null;
  const err = new Error('disconnected');
  if (pendingResolve) pendingResolve(err);
  pendingResolve = null;
  for (const job of queue) job.reject(err);
  queue = [];
  busy = false;
  for (const job of uploadQueue) job.reject(err);
  uploadQueue = [];
  uploading = false;
}

export function init() {
  ble.bus.addEventListener('rx', onRx);
  ble.bus.addEventListener('disconnected', onDisconnect);
}

function request(cmd, writePayload, readPayload) {
  return new Promise((resolve, reject) => {
    queue.push({ cmd, writePayload, readPayload, resolve, reject });
    pump();
  });
}

function pump() {
  if (busy || queue.length === 0) return;
  const job = queue.shift();
  busy = true;

  const done = () => { busy = false; pump(); };

  new Promise(r => { pendingResolve = r; }).then(raw => {
    if (raw instanceof Error) { job.reject(raw); done(); return; }
    try {
      const buf = new ByteBuf(raw);
      const res = { cmd: buf.readUint8(), status: buf.readUint8(), chunk: buf.readUint16() };
      res.data = res.status === 0 ? job.readPayload(buf) : undefined;
      job.resolve(res);
    } catch (err) {
      job.reject(err);
    }
    done();
  });

  try {
    const payload = new ByteBuf();
    job.writePayload(payload);
    const frame = new ByteBuf();
    frame.writeUint8(job.cmd).writeUint8(0).writeUint16(0).writeBytes(payload.toUint8Array());
    ble.send(frame.toUint8Array()).catch(err => {
      pendingResolve = null;
      job.reject(err);
      done();
    });
  } catch (err) {
    pendingResolve = null;
    job.reject(err);
    done();
  }
}

const none = () => {};

// ---------- commands ----------
export const getVersion = () =>
  request(CMD.GET_VERSION, none, b => ({
    ver: readString(b),
    bleAddr: b.remaining() ? readString(b) : '',
  }));

export const enterDfu = () => request(CMD.ENTER_DFU, none, none);

export const driveList = () =>
  request(CMD.DRIVE_LIST, none, b => {
    const count = b.readUint8();
    const drives = [];
    for (let i = 0; i < count && b.remaining() > 0; i++) {
      drives.push({
        status: b.readUint8(),
        label: String.fromCharCode(b.readUint8()),
        name: readString(b),
        total: b.readUint32(),
        used: b.readUint32(),
      });
    }
    return drives;
  });

export const driveFormat = label =>
  request(CMD.DRIVE_FORMAT, b => b.writeUint8(label.charCodeAt(0)), none);

export const readDir = path =>
  request(CMD.READ_DIR, b => writeString(b, path), b => {
    const entries = [];
    while (b.remaining() > 0) {
      entries.push({
        name: readString(b),
        size: b.readUint32(),
        type: b.readUint8(), // 0 = file, 1 = dir
        meta: readMeta(b),
      });
    }
    return entries;
  });

export const createDir = path =>
  request(CMD.CREATE_DIR, b => { checkPath(path); writeString(b, path); }, none);

export const remove = path =>
  request(CMD.REMOVE, b => writeString(b, path), none);

export const rename = (from, to) =>
  request(CMD.RENAME, b => { checkPath(from); checkPath(to); writeString(b, from); writeString(b, to); }, none);

export const updateMeta = (path, meta) =>
  request(CMD.UPDATE_META, b => { writeString(b, path); writeMeta(b, meta); }, none);

export const openFile = (path, mode) =>
  request(CMD.OPEN_FILE, b => { checkPath(path); writeString(b, path); b.writeUint8(OPEN_MODE[mode]); },
    b => ({ fileId: b.readUint8() }));

export const closeFile = id => request(CMD.CLOSE_FILE, b => b.writeUint8(id), none);

export const writeFile = (id, bytes) =>
  request(CMD.WRITE_FILE, b => { b.writeUint8(id); b.writeBytes(bytes); }, none);

// ---------- serialized file upload ----------
let uploadQueue = [];
let uploading = false;

/** Upload a File to `path`. onProgress(written, total). Returns a promise. */
export function uploadFile(path, file, onProgress) {
  return new Promise((resolve, reject) => {
    uploadQueue.push({ path, file, onProgress, resolve, reject });
    pumpUpload();
  });
}

async function pumpUpload() {
  if (uploading || uploadQueue.length === 0) return;
  uploading = true;
  const job = uploadQueue.shift();
  try {
    await doUpload(job);
    job.resolve();
  } catch (err) {
    job.reject(err);
  } finally {
    uploading = false;
    pumpUpload();
  }
}

async function doUpload({ path, file, onProgress }) {
  const data = new Uint8Array(await file.arrayBuffer());
  const open = await openFile(path, 'w');
  if (open.status !== 0) throw new Error(`Datei konnte nicht angelegt werden [${open.status}]`);
  const id = open.data.fileId;
  try {
    let off = 0;
    while (off < data.length) {
      const n = Math.min(WRITE_CHUNK, data.length - off);
      const res = await writeFile(id, data.subarray(off, off + n));
      if (res.status !== 0) throw new Error(`Schreibfehler [${res.status}]`);
      off += n;
      onProgress?.(off, data.length);
    }
  } finally {
    await closeFile(id).catch(() => {});
  }
}
