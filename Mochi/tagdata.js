// Game-data decoding for NFC figure dumps (Skylanders + amiibo).
//
// Skylanders: blocks 8+ are AES-128-ECB encrypted with a per-block key
//   MD5(block0 || block1 || blockIndex || " Copyright (C) 2010 Activision. All Rights Reserved. ").
//   Two data areas (0x80 / 0x240) hold the save; the one with the newer sequence
//   counter wins. Each area's first block carries a CRC16 used to validate it.
//   Layout follows Dolphin's SkylanderFigure.cpp.
//
// amiibo: the user area is AES-128-CTR encrypted with keys derived (amiitool
//   scheme) from Nintendo's key_retail.bin, which is NOT bundled. The user loads
//   their own copy; it is kept in this browser only. Both HMACs are verified so
//   wrong keys / corrupt dumps never produce garbage output.

const subtle = globalThis.crypto?.subtle;

// --- small helpers ---------------------------------------------------------

const u16le = (b, o) => b[o] | (b[o + 1] << 8);
const u16be = (b, o) => (b[o] << 8) | b[o + 1];
const u24le = (b, o) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16);
const u32le = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const u32be = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const hex = (b) => Array.from(b, x => x.toString(16).padStart(2, "0")).join("").toUpperCase();

function bytesEqual(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

function makeDate(year, month, day, hour = 0, minute = 0) {
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  if (hour > 23 || minute > 59) return null;
  return new Date(year, month - 1, day, hour, minute);
}

// --- MD5 (needed for Skylanders keys; WebCrypto has no MD5) ------------------

const MD5_S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
const MD5_K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0);

function md5(data) {
  const len = data.length;
  const padLen = ((len + 8) >> 6) * 64 + 64;
  const buf = new Uint8Array(padLen);
  buf.set(data);
  buf[len] = 0x80;
  const bitLen = len * 8;
  buf[padLen - 8] = bitLen & 0xff;
  buf[padLen - 7] = (bitLen >>> 8) & 0xff;
  buf[padLen - 6] = (bitLen >>> 16) & 0xff;
  buf[padLen - 5] = (bitLen >>> 24) & 0xff;
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  const M = new Uint32Array(16);
  for (let off = 0; off < padLen; off += 64) {
    for (let j = 0; j < 16; j++) M[j] = u32le(buf, off + j * 4);
    let A = a0, B = b0, C = c0, D = d0;
    for (let i = 0; i < 64; i++) {
      let F, g;
      if (i < 16) { F = (B & C) | (~B & D); g = i; }
      else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) & 15; }
      else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) & 15; }
      else { F = C ^ (B | ~D); g = (7 * i) & 15; }
      F = (F + A + MD5_K[i] + M[g]) >>> 0;
      A = D; D = C; C = B;
      const s = MD5_S[(i >> 4) * 4 + (i & 3)];
      B = (B + ((F << s) | (F >>> (32 - s)))) >>> 0;
    }
    a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
  }
  const out = new Uint8Array(16);
  [a0, b0, c0, d0].forEach((v, i) => {
    out[i * 4] = v & 0xff; out[i * 4 + 1] = (v >>> 8) & 0xff;
    out[i * 4 + 2] = (v >>> 16) & 0xff; out[i * 4 + 3] = (v >>> 24) & 0xff;
  });
  return out;
}

// AES-128-ECB decrypt of one block via WebCrypto's AES-CBC (zero IV):
// append E(pad ^ C) so the second block decrypts to valid PKCS#7 padding.
async function aesEcbDecryptBlock(keyBytes, block) {
  const key = await subtle.importKey("raw", keyBytes, "AES-CBC", false, ["encrypt", "decrypt"]);
  const iv = new Uint8Array(16);
  const padXor = block.map(b => b ^ 0x10);
  const encPad = new Uint8Array(await subtle.encrypt({ name: "AES-CBC", iv }, key, padXor)).subarray(0, 16);
  const both = new Uint8Array(32);
  both.set(block); both.set(encPad, 16);
  return new Uint8Array(await subtle.decrypt({ name: "AES-CBC", iv }, key, both));
}

// AES-128-ECB encrypt of one block: AES-CBC with a zero IV, first output block.
async function aesEcbEncryptBlock(keyBytes, block) {
  const key = await subtle.importKey("raw", keyBytes, "AES-CBC", false, ["encrypt"]);
  const out = await subtle.encrypt({ name: "AES-CBC", iv: new Uint8Array(16) }, key, block);
  return new Uint8Array(out).slice(0, 16);
}

// --- Skylanders --------------------------------------------------------------

const SKY_HASH_CONST = new TextEncoder().encode(" Copyright (C) 2010 Activision. All Rights Reserved. ");
// Figure types whose save areas use the regular Skylander layout.
const SKY_DATA_TYPES = new Set(["", "Skylander", "Giant", "Swap Force", "Trap Master", "Mini", "Sensei"]);

function crc16ccitt(data) {
  let crc = 0xffff;
  for (const byte of data) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}

function skyAreaValid(dec, area) {
  const head = new Uint8Array(16);
  head.set(dec.subarray(area, area + 14));
  head[14] = 0x05; head[15] = 0x00;
  const blank = dec.subarray(area, area + 16).every(b => b === 0);
  return !blank && crc16ccitt(head) === u16le(dec, area + 14);
}

function skyNickname(bytes) {
  // Games store UTF-16LE; some tools write plain ASCII. Detect which.
  const nonZero = bytes.some(b => b !== 0);
  if (!nonZero) return "";
  const utf16 = Array.from({ length: bytes.length / 2 }, (_, i) => u16le(bytes, i * 2));
  const asciiLike = bytes.some((b, i) => i % 2 === 1 && b !== 0);
  let s;
  if (asciiLike) {
    const end = bytes.indexOf(0);
    s = String.fromCharCode(...bytes.subarray(0, end < 0 ? bytes.length : end));
  } else {
    const end = utf16.indexOf(0);
    s = String.fromCharCode(...utf16.slice(0, end < 0 ? utf16.length : end));
  }
  return s.replace(/[\u0000-\u001f]/g, "").trim();
}

const skyIsTrailer = (i) => (i + 1) % 4 === 0;

function skyBlockKey(raw, i) {
  const hashIn = new Uint8Array(0x56);
  hashIn.set(raw.subarray(0, 32));
  hashIn[0x20] = i;
  hashIn.set(SKY_HASH_CONST, 0x21);
  return md5(hashIn);
}

// Further checksums inside a save area (layout per Dolphin's SkylanderFigure.cpp).
// Type 2 (area+0x0C): area blocks 1, 2, 4 — the trailer at +0x30 is skipped.
function skyCrcType2(dec, a) {
  const b = new Uint8Array(0x30);
  b.set(dec.subarray(a + 0x10, a + 0x30), 0);
  b.set(dec.subarray(a + 0x40, a + 0x50), 0x20);
  return crc16ccitt(b);
}
// Type 3 (area+0x0A) exists in two layouts:
//  classic  — area blocks 5, 6, 8, zero-padded to 0x110 bytes (Dolphin, early games)
//  extended — 16 consecutive data blocks from +0x50, trailers skipped (0x100 bytes);
//             confirmed against a real dump of a later-generation figure.
function skyCrcType3Classic(dec, a) {
  const b = new Uint8Array(0x110);
  b.set(dec.subarray(a + 0x50, a + 0x70), 0);
  b.set(dec.subarray(a + 0x80, a + 0x90), 0x20);
  return crc16ccitt(b);
}
function skyCrcType3Extended(dec, a) {
  const b = new Uint8Array(0x100);
  for (let r = 0x50, n = 0; n < 16; r += 0x10) {
    if (skyIsTrailer((a + r) >> 4)) continue;
    b.set(dec.subarray(a + r, a + r + 16), n * 16);
    n++;
  }
  return crc16ccitt(b);
}
const SKY_TYPE3 = { classic: skyCrcType3Classic, extended: skyCrcType3Extended };
// Type 1 (area+0x0E): first 14 bytes of the area header + 05 00.
function skyCrcType1(dec, a) {
  const head = new Uint8Array(16);
  head.set(dec.subarray(a, a + 14));
  head[14] = 0x05;
  return crc16ccitt(head);
}
const putU16le = (b, o, v) => { b[o] = v & 0xff; b[o + 1] = (v >> 8) & 0xff; };
const putU24le = (b, o, v) => { b[o] = v & 0xff; b[o + 1] = (v >> 8) & 0xff; b[o + 2] = (v >> 16) & 0xff; };

async function skyDecrypt(bytes, sky) {
  const off = sky?.offset ?? 0;
  if (bytes.length - off < 1024) return null;
  const raw = bytes.subarray(off, off + 1024);
  const dec = new Uint8Array(raw);
  for (let i = 8; i < 64; i++) {
    if (skyIsTrailer(i)) continue;
    const blk = raw.subarray(i * 16, i * 16 + 16);
    if (blk.every(b => b === 0)) continue;   // all-zero blocks are stored unencrypted
    dec.set(await aesEcbDecryptBlock(skyBlockKey(raw, i), blk), i * 16);
  }
  return { off, raw, dec };
}

function skyActiveArea(dec) {
  const okA = skyAreaValid(dec, 0x80);
  const okB = skyAreaValid(dec, 0x240);
  if (!okA && !okB) return { area: -1, okA, okB };
  let area;
  if (okA && okB) area = ((dec[0x89] + 1) & 0xff) !== dec[0x249] ? 0x80 : 0x240;
  else area = okA ? 0x80 : 0x240;
  return { area, okA, okB };
}

// Editing is only offered when our type-2/3 checksums reproduce the stored ones,
// i.e. the layout of this very dump is confirmed to match what we write.
// Returns "classic" | "extended" | null.
function skyChecksumLayout(dec, a) {
  if (skyCrcType2(dec, a) !== u16le(dec, a + 0x0c)) return null;
  const stored = u16le(dec, a + 0x0a);
  for (const [name, fn] of Object.entries(SKY_TYPE3)) if (fn(dec, a) === stored) return name;
  return null;
}

// Nickname bytes (32, split over two blocks): keep the encoding the file already uses.
function skyNicknameIsAscii(dec, a, layout) {
  const b = new Uint8Array([...dec.subarray(a + 0x20, a + 0x30), ...dec.subarray(a + 0x40, a + 0x50)]);
  if (b.every(x => x === 0)) return layout === "extended";   // empty: follow what newer figures do
  return b.some((x, i) => i % 2 === 1 && x !== 0);
}

function skyFields(dec, a) {
  return {
    nickname: skyNickname(new Uint8Array([...dec.subarray(a + 0x20, a + 0x30), ...dec.subarray(a + 0x40, a + 0x50)])),
    gold: u16le(dec, a + 0x03),
    xp: u24le(dec, a + 0x00),
    playtimeSec: u32le(dec, a + 0x05),
    heroLevel: u16le(dec, a + 0x5a),
    lastPlaced: makeDate(u16le(dec, a + 0x54), dec[a + 0x53], dec[a + 0x52], dec[a + 0x51], dec[a + 0x50]),
    firstSetup: makeDate(u16le(dec, a + 0x64), dec[a + 0x63], dec[a + 0x62], dec[a + 0x61], dec[a + 0x60]),
  };
}

/**
 * Decrypt and parse the save data of a Skylanders dump.
 * `sky` is the result of detectSkylander() (for block-0 offset + type).
 * Returns { status: "ok" | "blank" | "invalid" | "unsupported" | "unavailable", ... }.
 */
export async function decodeSkylanderData(bytes, sky) {
  if (!subtle) return { status: "unavailable" };
  if (sky?.type && !SKY_DATA_TYPES.has(sky.type)) return { status: "unsupported" };
  const d = await skyDecrypt(bytes, sky);
  if (!d) return { status: "invalid" };
  const { area, okA, okB } = skyActiveArea(d.dec);
  if (area < 0) {
    const blank = [0x80, 0x240].every(a => d.raw.subarray(a, a + 16).every(b => b === 0));
    return { status: blank ? "blank" : "invalid" };
  }
  return {
    status: "ok",
    ...skyFields(d.dec, area),
    bothAreasValid: okA && okB,
    layout: skyChecksumLayout(d.dec, area),
    editable: skyChecksumLayout(d.dec, area) !== null,
  };
}

export const SKY_LIMITS = { nickname: 15, gold: 65000, xp: 33000, heroLevel: 100 };

/**
 * Write new values into the active save area of a Skylanders dump.
 * `changes` may hold { nickname, gold, xp, heroLevel }. Returns a new byte array
 * (same length as `bytes`) with checksums recomputed and blocks re-encrypted.
 * Throws if the dump is not safely editable.
 */
export async function encodeSkylanderData(bytes, sky, changes) {
  if (!subtle) throw new Error("Needs a secure (https) connection");
  if (sky?.type && !SKY_DATA_TYPES.has(sky.type)) throw new Error("Not supported for this figure type");
  const d = await skyDecrypt(bytes, sky);
  if (!d) throw new Error("Dump is shorter than 1 KB");
  const { area: a } = skyActiveArea(d.dec);
  if (a < 0) throw new Error("No valid save data to edit");
  const layout = skyChecksumLayout(d.dec, a);
  if (!layout) throw new Error("Unknown checksum layout — editing blocked to protect the figure");

  const dec = new Uint8Array(d.dec);
  const int = (v, max, name) => {
    if (!Number.isInteger(v) || v < 0 || v > max) throw new Error(`${name} must be a whole number from 0 to ${max}`);
    return v;
  };
  if (changes.gold != null) putU16le(dec, a + 0x03, int(changes.gold, SKY_LIMITS.gold, "Gold"));
  if (changes.xp != null) putU24le(dec, a + 0x00, int(changes.xp, SKY_LIMITS.xp, "XP"));
  if (changes.heroLevel != null) {
    // Only proven for the classic (Spyro's Adventure era) layout.
    if (layout !== "classic") throw new Error("Hero level can't be edited on this figure");
    putU16le(dec, a + 0x5a, int(changes.heroLevel, SKY_LIMITS.heroLevel, "Hero level"));
  }
  if (changes.nickname != null) {
    const name = String(changes.nickname);
    if (name.length > SKY_LIMITS.nickname) throw new Error(`Nickname may have at most ${SKY_LIMITS.nickname} characters`);
    if (/[^ -~ -ÿ]/.test(name)) throw new Error("Nickname may only use Latin letters, digits and punctuation");
    const buf = new Uint8Array(32);                 // zero-filled, ASCII or UTF-16LE like the original
    if (skyNicknameIsAscii(d.dec, a, layout)) {
      if (/[^ -~]/.test(name)) throw new Error("This figure stores plain ASCII names (A–Z, digits, punctuation)");
      for (let i = 0; i < name.length; i++) buf[i] = name.charCodeAt(i);
    } else {
      for (let i = 0; i < name.length; i++) putU16le(buf, i * 2, name.charCodeAt(i));
    }
    dec.set(buf.subarray(0, 16), a + 0x20);
    dec.set(buf.subarray(16, 32), a + 0x40);
  }

  // Checksums: type 3 and 2 first — they live in the header that type 1 covers.
  putU16le(dec, a + 0x0a, SKY_TYPE3[layout](dec, a));
  putU16le(dec, a + 0x0c, skyCrcType2(dec, a));
  putU16le(dec, a + 0x0e, skyCrcType1(dec, a));

  // Re-encrypt only the blocks that changed.
  const raw = new Uint8Array(d.raw);
  for (let i = 8; i < 64; i++) {
    if (skyIsTrailer(i)) continue;
    const o = i * 16;
    const plain = dec.subarray(o, o + 16);
    if (bytesEqual(plain, d.dec.subarray(o, o + 16))) continue;
    raw.set(plain.every(b => b === 0) ? new Uint8Array(16) : await aesEcbEncryptBlock(skyBlockKey(d.raw, i), plain), o);
  }
  const out = new Uint8Array(bytes);
  out.set(raw, d.off);

  // Read back what we wrote; refuse to return anything that doesn't decode exactly.
  const check = await decodeSkylanderData(out, sky);
  const want = { ...skyFields(d.dec, a), ...Object.fromEntries(Object.entries(changes).filter(([, v]) => v != null)) };
  if (check.status !== "ok" || !check.editable
    || check.gold !== want.gold || check.xp !== want.xp || check.heroLevel !== want.heroLevel
    || check.nickname !== String(want.nickname).trim()) {
    throw new Error("Verification after writing failed — nothing was saved");
  }
  return out;
}

// --- amiibo ------------------------------------------------------------------

const AMIIBO_KEY_STORAGE = "mochi.amiiboKeyRetail";
const AMIIBO_MIN_SIZE = 0x208;

function parseMasterKey(b) {
  return {
    hmacKey: b.subarray(0, 16),
    typeString: b.subarray(16, 30),
    magicSize: b[31],
    magic: b.subarray(32, 48),
    xorPad: b.subarray(48, 80),
  };
}

/** Validate a key_retail.bin; returns the bytes or throws with a readable message. */
export function validateAmiiboKey(bytes) {
  if (!bytes || bytes.length !== 160) throw new Error("key_retail.bin must be exactly 160 bytes");
  const dec = new TextDecoder();
  const t1 = dec.decode(bytes.subarray(16, 29));
  const t2 = dec.decode(bytes.subarray(96, 109));
  if (t1 !== "unfixed infos" || t2 !== "locked secret") throw new Error("Not a valid key_retail.bin");
  return bytes;
}

export function loadStoredAmiiboKey() {
  try {
    const s = localStorage.getItem(AMIIBO_KEY_STORAGE);
    if (!s) return null;
    return validateAmiiboKey(Uint8Array.from(atob(s), c => c.charCodeAt(0)));
  } catch { return null; }
}

export function storeAmiiboKey(bytes) {
  validateAmiiboKey(bytes);
  try { localStorage.setItem(AMIIBO_KEY_STORAGE, btoa(String.fromCharCode(...bytes))); } catch { /* storage blocked */ }
}

export function forgetAmiiboKey() {
  try { localStorage.removeItem(AMIIBO_KEY_STORAGE); } catch { /* ignore */ }
}

async function hmacSha256(keyBytes, data) {
  const key = await subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await subtle.sign("HMAC", key, data));
}

async function deriveKeys(master, seed) {
  const typeEnd = master.typeString.indexOf(0);
  const typeLen = typeEnd < 0 ? 14 : typeEnd + 1;
  const lead = 16 - master.magicSize;
  const parts = [
    master.typeString.subarray(0, typeLen),
    seed.subarray(0, lead),
    master.magic.subarray(0, master.magicSize),
    seed.subarray(16, 32),
    seed.subarray(32, 64).map((b, i) => b ^ master.xorPad[i]),
  ];
  const total = parts.reduce((n, p) => n + p.length, 0);
  const prepared = new Uint8Array(2 + total);
  let o = 2;
  for (const p of parts) { prepared.set(p, o); o += p.length; }
  const out = new Uint8Array(64);
  for (let i = 0; i < 2; i++) {
    prepared[0] = i >> 8; prepared[1] = i & 0xff;
    out.set(await hmacSha256(master.hmacKey, prepared), i * 32);
  }
  return { aesKey: out.subarray(0, 16), aesIv: out.subarray(16, 32), hmacKey: out.subarray(32, 48) };
}

function tagToInternal(tag) {
  const intl = new Uint8Array(0x208);
  intl.set(tag.subarray(0x008, 0x010), 0x000);
  intl.set(tag.subarray(0x080, 0x0a0), 0x008);
  intl.set(tag.subarray(0x010, 0x034), 0x028);
  intl.set(tag.subarray(0x0a0, 0x208), 0x04c);
  intl.set(tag.subarray(0x034, 0x054), 0x1b4);
  intl.set(tag.subarray(0x000, 0x008), 0x1d4);
  intl.set(tag.subarray(0x054, 0x080), 0x1dc);
  return intl;
}

function amiiboDate(v) {
  return makeDate(((v >> 9) & 0x7f) + 2000, (v >> 5) & 0x0f, v & 0x1f);
}

function utf16String(bytes, littleEndian) {
  const chars = [];
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const c = littleEndian ? u16le(bytes, i) : u16be(bytes, i);
    if (c === 0) break;
    chars.push(c);
  }
  return String.fromCharCode(...chars).replace(/[\u0000-\u001f]/g, "").trim();
}

function platformForTitle(titleHex) {
  if (titleHex.startsWith("0005")) return "Wii U";
  if (titleHex.startsWith("0004")) return "3DS";
  if (titleHex.startsWith("01")) return "Switch";
  return "";
}

/** Plain (unencrypted) amiibo fields — available without keys. */
export function amiiboPlainInfo(bytes) {
  if (!bytes || bytes.length < AMIIBO_MIN_SIZE) return null;
  const uid = bytes.subarray(0, 3).every(b => b === 0) ? "" :
    [...bytes.subarray(0, 3), ...bytes.subarray(4, 8)].map(b => b.toString(16).padStart(2, "0").toUpperCase()).join(":");
  return { uid, writeCount: u16be(bytes, 0x11), blank: bytes.subarray(0x80, 0xa0).every(b => b === 0) };
}

// Inverse of tagToInternal (amiitool's nfc3d_amiibo_internal_to_tag).
function internalToTag(intl) {
  const tag = new Uint8Array(0x208);
  tag.set(intl.subarray(0x000, 0x008), 0x008);
  tag.set(intl.subarray(0x008, 0x028), 0x080);
  tag.set(intl.subarray(0x028, 0x04c), 0x010);
  tag.set(intl.subarray(0x04c, 0x1b4), 0x0a0);
  tag.set(intl.subarray(0x1b4, 0x1d4), 0x034);
  tag.set(intl.subarray(0x1d4, 0x1dc), 0x000);
  tag.set(intl.subarray(0x1dc, 0x208), 0x054);
  return tag;
}

async function amiiboCtr(keys, data) {
  const aes = await subtle.importKey("raw", keys.aesKey, "AES-CTR", false, ["encrypt", "decrypt"]);
  return new Uint8Array(await subtle.encrypt({ name: "AES-CTR", counter: keys.aesIv, length: 128 }, aes, data));
}

// Decrypt + verify both HMACs. Returns { status, intl, plain, dataKeys, tagKeys }.
async function amiiboUnpack(bytes, keyBytes) {
  const intl = tagToInternal(bytes);
  const seed = new Uint8Array(64);
  seed.set(intl.subarray(0x029, 0x02b), 0);
  seed.set(intl.subarray(0x1d4, 0x1dc), 16);
  seed.set(intl.subarray(0x1d4, 0x1dc), 24);
  seed.set(intl.subarray(0x1e8, 0x208), 32);

  const dataKeys = await deriveKeys(parseMasterKey(keyBytes.subarray(0, 80)), seed);
  const tagKeys = await deriveKeys(parseMasterKey(keyBytes.subarray(80, 160)), seed);

  const plain = new Uint8Array(intl);
  plain.set(await amiiboCtr(dataKeys, intl.subarray(0x02c, 0x1b4)), 0x02c);   // CTR: encrypt == decrypt

  const tagHmac = await hmacSha256(tagKeys.hmacKey, plain.subarray(0x1d4, 0x208));
  const dataHmac = await hmacSha256(dataKeys.hmacKey, plain.subarray(0x029, 0x208));
  const ok = bytesEqual(tagHmac, intl.subarray(0x1b4, 0x1d4)) && bytesEqual(dataHmac, intl.subarray(0x008, 0x028));
  return { status: ok ? "ok" : "badkey", intl, plain, dataKeys, tagKeys };
}

/**
 * Decrypt the amiibo user area with key_retail.bin.
 * Returns { status: "ok" | "invalid" | "badkey" | "unavailable", ... }.
 */
export async function decodeAmiiboData(bytes, keyBytes) {
  if (!subtle) return { status: "unavailable" };
  if (!bytes || bytes.length < AMIIBO_MIN_SIZE) return { status: "invalid" };
  const u = await amiiboUnpack(bytes, keyBytes);
  if (u.status !== "ok") return { status: u.status };
  const plain = u.plain;

  const flags = plain[0x02c];
  const registered = (flags & 0x10) !== 0;
  const hasAppData = (flags & 0x20) !== 0;
  const titleId = hex(plain.subarray(0x0ac, 0x0b4));
  return {
    status: "ok",
    registered,
    hasAppData,
    nickname: registered ? utf16String(plain.subarray(0x038, 0x04c), false) : "",
    owner: registered ? utf16String(plain.subarray(0x04c + 0x1a, 0x04c + 0x2e), true) : "",
    setupDate: registered ? amiiboDate(u16be(plain, 0x030)) : null,
    lastWriteDate: registered ? amiiboDate(u16be(plain, 0x032)) : null,
    countryCode: plain[0x02d],
    titleId: hasAppData ? titleId : "",
    platform: hasAppData ? platformForTitle(titleId) : "",
    appId: hasAppData ? hex(plain.subarray(0x0b6, 0x0ba)) : "",
    appWriteCount: hasAppData ? u16be(plain, 0x0b4) : 0,
    editable: registered,
  };
}

export const AMIIBO_LIMITS = { nickname: 10 };

/**
 * Change the nickname of a registered amiibo dump and re-sign it.
 * Returns a new byte array (same length as `bytes`). Throws when not possible.
 */
export async function encodeAmiiboData(bytes, keyBytes, changes) {
  if (!subtle) throw new Error("Needs a secure (https) connection");
  if (!bytes || bytes.length < AMIIBO_MIN_SIZE) throw new Error("Not an amiibo dump");
  if (!keyBytes) throw new Error("Needs key_retail.bin");
  // The tag<->internal mapping must reproduce this file exactly before we trust it.
  if (!bytesEqual(internalToTag(tagToInternal(bytes)), bytes.subarray(0, 0x208))) throw new Error("Unexpected file layout");
  const u = await amiiboUnpack(bytes, keyBytes);
  if (u.status !== "ok") throw new Error("Key doesn't match or file is damaged");
  const plain = u.plain;
  if (!(plain[0x02c] & 0x10)) throw new Error("Amiibo is not registered on a console yet");

  if (changes.nickname != null) {
    const name = String(changes.nickname);
    if (name.length > AMIIBO_LIMITS.nickname) throw new Error(`Nickname may have at most ${AMIIBO_LIMITS.nickname} characters`);
    if (/[\u0000-\u001f\ud800-\udfff]/.test(name)) throw new Error("Nickname contains unsupported characters");
    const buf = new Uint8Array(20);                 // UTF-16BE, zero-filled
    for (let i = 0; i < name.length; i++) {
      const c = name.charCodeAt(i);
      buf[i * 2] = c >> 8; buf[i * 2 + 1] = c & 0xff;
    }
    plain.set(buf, 0x038);
  }

  // Sign (amiitool order: tag HMAC, then data HMAC over 0x029..0x208 incl. the tag HMAC), then encrypt.
  plain.set(await hmacSha256(u.tagKeys.hmacKey, plain.subarray(0x1d4, 0x208)), 0x1b4);
  const dataHmac = await hmacSha256(u.dataKeys.hmacKey, plain.subarray(0x029, 0x208));
  const cipher = new Uint8Array(plain);
  cipher.set(await amiiboCtr(u.dataKeys, plain.subarray(0x02c, 0x1b4)), 0x02c);
  cipher.set(dataHmac, 0x008);

  const out = new Uint8Array(bytes);
  out.set(internalToTag(cipher), 0);

  const check = await decodeAmiiboData(out, keyBytes);
  if (check.status !== "ok" || (changes.nickname != null && check.nickname !== String(changes.nickname).trim())) {
    throw new Error("Verification after writing failed — nothing was saved");
  }
  return out;
}
