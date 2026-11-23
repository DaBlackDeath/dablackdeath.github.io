// Skylanders figure detection for raw MIFARE Classic 1K dumps
// (e.g. Chameleon slot files). The dump may be preceded by a container
// header, so block 0 is located by its signature rather than a fixed offset.
//
// Block 0 layout (16 bytes):
//   [0..3] UID  [4] BCC = UID0^UID1^UID2^UID3  [5] SAK 0x81  [6..7] ATQA 01 0F
// Figure ID  : u16 LE at block0 + 0x10 (block 1, byte 0)
// Variant ID : u16 LE at block0 + 0x1C (block 1, byte 12)
import { SKY_FIGURES, SKY_GAMES, SKY_ELEMENTS, SKY_TYPES } from "./skylanders-data.js";

const MIFARE_1K_SIZE = 1024;

let _index = null;   // "id:variant" -> figure
let _byId = null;    // id -> base figure (used when the variant is unknown)
function getIndex() {
  if (_index) return _index;
  _index = new Map();
  _byId = new Map();
  for (const [id, variant, name, g, e, t] of SKY_FIGURES) {
    const fig = { name, game: SKY_GAMES[g], element: SKY_ELEMENTS[e], type: SKY_TYPES[t] };
    _index.set(`${id}:${variant}`, fig);
    // Base figure = first entry without a "(variant)" suffix, else the first entry seen.
    const cur = _byId.get(id);
    if (!cur || (cur.name.includes("(") && !name.includes("("))) _byId.set(id, fig);
  }
  return _index;
}

function findBlock0(bytes) {
  // Need block0 (16) + block1 (16) at least.
  for (let off = 0; off + 32 <= bytes.length; off++) {
    if (bytes[off + 5] !== 0x81 || bytes[off + 6] !== 0x01 || bytes[off + 7] !== 0x0f) continue;
    const bcc = bytes[off] ^ bytes[off + 1] ^ bytes[off + 2] ^ bytes[off + 3];
    if (bcc !== bytes[off + 4]) continue;
    // Prefer an offset where a full 1K dump fits, but accept a shorter tail.
    return off;
  }
  return -1;
}

/**
 * Detect a Skylanders figure in a file's bytes.
 * Returns null if the data is not a Skylanders dump.
 */
export function detectSkylander(bytes) {
  if (!bytes || bytes.length < 32) return null;
  const off = findBlock0(bytes);
  if (off < 0) return null;
  const id = bytes[off + 0x10] | (bytes[off + 0x11] << 8);
  const variant = bytes[off + 0x1c] | (bytes[off + 0x1d] << 8);
  const uid = Array.from(bytes.subarray(off, off + 4), b => b.toString(16).padStart(2, "0").toUpperCase()).join(":");
  const index = getIndex();
  const hit = index.get(`${id}:${variant}`)
    // Unknown variant: fall back to the base figure of that ID and say so.
    || (_byId.has(id) ? { ..._byId.get(id), variantUnknown: true } : null);
  return {
    id,
    variant,
    uid,
    offset: off,
    fullDump: bytes.length - off >= MIFARE_1K_SIZE,
    known: !!hit,
    name: hit ? hit.name : `Unknown Skylander (${id})`,
    game: hit?.game ?? "",
    element: hit?.element ?? "",
    type: hit?.type ?? "",
    variantUnknown: !!hit?.variantUnknown,
  };
}

// --- Extended list (bundled) -----------------------------------------------
// The community list from github.com/Texthead1/Skylander-IDs covers every game
// (incl. Imaginators creation crystals, test/unreleased figures). The repo has
// no license file; bundled locally with the author's permission (Nov 2026).
// Source: README.md @ 04bf6b0f64b5ac79efbc3a978a99b1fb00866c54 (2026-10-23).
// To update: download that README.md again into vendor/skylander-ids.md.
// "online" naming below is historical: it marks entries from this list.
const ONLINE_LIST_URL = new URL("./vendor/skylander-ids.md", import.meta.url).href;
let _onlinePromise = null;

function parseOnlineList(md) {
  const exact = new Map();  // "id:variant" -> { name, section }
  const byId = new Map();   // id -> first entry
  let section = "";
  for (const line of md.split(/\r?\n/)) {
    const h = line.match(/^###\s+(.+?)\s*$/);
    if (h) { section = h[1]; continue; }
    const m = line.match(/^\s*([^|]+?)\s*\|\s*(\d+)\s*\|\s*(\d+|\?)\s*$/);
    if (!m) continue;
    const entry = { name: m[1], section };
    const id = Number(m[2]);
    if (m[3] !== "?") exact.set(`${id}:${Number(m[3])}`, entry);
    if (!byId.has(id)) byId.set(id, entry);
  }
  return { exact, byId };
}

function loadOnlineList() {
  if (!_onlinePromise) {
    _onlinePromise = fetch(ONLINE_LIST_URL)
      .then(r => (r.ok ? r.text() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then(parseOnlineList)
      .catch(err => { _onlinePromise = null; throw err; }); // allow retry later
  }
  return _onlinePromise;
}

/**
 * Improve a detection result using the extended list. Resolves to an updated
 * copy, or to the original when nothing better is found / the file is missing.
 */
export async function refineSkylanderOnline(sky) {
  if (sky.known && !sky.variantUnknown) return sky;
  let list;
  try { list = await loadOnlineList(); } catch { return sky; }
  const hit = list.exact.get(`${sky.id}:${sky.variant}`);
  const base = hit ? null : list.byId.get(sky.id);
  if (!hit && (!base || sky.known)) return sky; // keep bundled base name if we have one
  const e = hit || base;
  const firstWord = e.name.split(/\s+/)[0];
  return {
    ...sky,
    known: true,
    online: true,
    // Unknown variant: drop the "(variant)" suffix of the base entry.
    name: hit ? e.name : e.name.replace(/\s*\(.*\)\s*$/, ""),
    game: e.section || sky.game,
    element: sky.element || (ELEMENT_GRADIENTS[firstWord] ? firstWord : ""),
    variantUnknown: !hit,
  };
}

// --- Local figure images (optional) -----------------------------------------
// Built by tools/scl_images.py + tools/scl_map.py for PERSONAL use; they are not
// part of the app. Folders are tried in order (relative to index.html); the
// first one with a map.json wins. If none is reachable, no images are shown.
export const SKY_IMAGE_BASES = ["skylanders-images/", "../tools/skylanders-images/"];
let _imageMapPromise = null;

function loadImageMap() {
  if (!_imageMapPromise) {
    _imageMapPromise = (async () => {
      for (const base of SKY_IMAGE_BASES) {
        try {
          const r = await fetch(`${base}map.json`, { cache: "no-cache" });
          if (r.ok) return { base, map: await r.json() };
        } catch { /* try next */ }
      }
      return null;
    })();
  }
  return _imageMapPromise;
}

/** Image URL for a detected figure (exact variant, else any image of that ID), or null. */
export async function skylanderImage(sky) {
  const found = await loadImageMap();
  if (!found) return null;
  const { base, map } = found;
  const file = map.variants?.[`${sky.id}:${sky.variant}`] || map.ids?.[String(sky.id)];
  return file ? base + file : null;
}

const ELEMENT_GRADIENTS = {
  Air:    "linear-gradient(135deg, #38bdf8, #0ea5e9)",
  Earth:  "linear-gradient(135deg, #a16207, #713f12)",
  Fire:   "linear-gradient(135deg, #f97316, #dc2626)",
  Water:  "linear-gradient(135deg, #3b82f6, #1d4ed8)",
  Magic:  "linear-gradient(135deg, #a855f7, #7e22ce)",
  Tech:   "linear-gradient(135deg, #f59e0b, #b45309)",
  Life:   "linear-gradient(135deg, #22c55e, #15803d)",
  Undead: "linear-gradient(135deg, #4b5563, #111827)",
  Dark:   "linear-gradient(135deg, #312e81, #0f172a)",
  Light:  "linear-gradient(135deg, #fde047, #f59e0b)",
};

export function skylanderGradient(element) {
  return ELEMENT_GRADIENTS[element] || "linear-gradient(135deg, #7c3aed, #1d4ed8)";
}

export function formatSkylanderId(id, variant) {
  const h = v => v.toString(16).toUpperCase().padStart(4, "0");
  return `${h(id)}:${h(variant)}`;
}
