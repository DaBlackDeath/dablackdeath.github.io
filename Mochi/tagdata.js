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

/**
 * Decrypt and parse the save data of a Skylanders dump.
 * `sky` is the result of detectSkylander() (for block-0 offset + type).
 * Returns { status: "ok" | "blank" | "invalid" | "unsupported" | "unavailable", ... }.
 */
export async function decodeSkylanderData(bytes, sky) {
  if (!subtle) return { status: "unavailable" };
  if (sky?.type && !SKY_DATA_TYPES.has(sky.type)) return { status: "unsupported" };
  const off = sky?.offset ?? 0;
  if (bytes.length - off < 1024) return { status: "invalid" };
  const raw = bytes.subarray(off, off + 1024);
  const dec = new Uint8Array(raw);
  const hashIn = new Uint8Array(0x56);
  hashIn.set(raw.subarray(0, 32));
  hashIn.set(SKY_HASH_CONST, 0x21);
  for (let i = 8; i < 64; i++) {
    if ((i + 1) % 4 === 0) continue;
    const blk = raw.subarray(i * 16, i * 16 + 16);
    if (blk.every(b => b === 0)) continue;
    hashIn[0x20] = i;
    dec.set(await aesEcbDecryptBlock(md5(hashIn), blk), i * 16);
  }

  const okA = skyAreaValid(dec, 0x80);
  const okB = skyAreaValid(dec, 0x240);
  if (!okA && !okB) {
    const blank = [0x80, 0x240].every(a => raw.subarray(a, a + 16).every(b => b === 0));
    return { status: blank ? "blank" : "invalid" };
  }
  let area;
  if (okA && okB) area = ((dec[0x89] + 1) & 0xff) !== dec[0x249] ? 0x80 : 0x240;
  else area = okA ? 0x80 : 0x240;

  const nick = skyNickname(new Uint8Array([...dec.subarray(area + 0x20, area + 0x30), ...dec.subarray(area + 0x40, area + 0x50)]));
  const a = area;
  return {
    status: "ok",
    nickname: nick,
    gold: u16le(dec, a + 0x03),
    xp: u24le(dec, a + 0x00),
    playtimeSec: u32le(dec, a + 0x05),
    heroLevel: u16le(dec, a + 0x5a),
    lastPlaced: makeDate(u16le(dec, a + 0x54), dec[a + 0x53], dec[a + 0x52], dec[a + 0x51], dec[a + 0x50]),
    firstSetup: makeDate(u16le(dec, a + 0x64), dec[a + 0x63], dec[a + 0x62], dec[a + 0x61], dec[a + 0x60]),
    bothAreasValid: okA && okB,
  };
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

/**
 * Decrypt the amiibo user area with key_retail.bin.
 * Returns { status: "ok" | "invalid" | "badkey" | "unavailable", ... }.
 */
export async function decodeAmiiboData(bytes, keyBytes) {
  if (!subtle) return { status: "unavailable" };
  if (!bytes || bytes.length < AMIIBO_MIN_SIZE) return { status: "invalid" };
  const intl = tagToInternal(bytes);
  const seed = new Uint8Array(64);
  seed.set(intl.subarray(0x029, 0x02b), 0);
  seed.set(intl.subarray(0x1d4, 0x1dc), 16);
  seed.set(intl.subarray(0x1d4, 0x1dc), 24);
  seed.set(intl.subarray(0x1e8, 0x208), 32);

  const dataKeys = await deriveKeys(parseMasterKey(keyBytes.subarray(0, 80)), seed);
  const tagKeys = await deriveKeys(parseMasterKey(keyBytes.subarray(80, 160)), seed);

  const plain = new Uint8Array(intl);
  const aes = await subtle.importKey("raw", dataKeys.aesKey, "AES-CTR", false, ["decrypt"]);
  const dec = new Uint8Array(await subtle.decrypt(
    { name: "AES-CTR", counter: dataKeys.aesIv, length: 128 }, aes, intl.subarray(0x02c, 0x1b4)));
  plain.set(dec, 0x02c);

  const tagHmac = await hmacSha256(tagKeys.hmacKey, plain.subarray(0x1d4, 0x208));
  const dataHmac = await hmacSha256(dataKeys.hmacKey, plain.subarray(0x029, 0x208));
  if (!bytesEqual(tagHmac, intl.subarray(0x1b4, 0x1d4)) || !bytesEqual(dataHmac, intl.subarray(0x008, 0x028))) {
    return { status: "badkey" };
  }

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
  };
}
