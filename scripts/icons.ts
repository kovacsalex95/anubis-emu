/**
 * The app's icons, drawn from the SVG sources at the repo root (`pnpm icons`; `pnpm icons --check` fails when the
 * committed files are stale). See .claude/docs/decisions.md "The app icon".
 *
 * - `icon-tile.svg`: every size above 32 px. macOS takes the whole 1024 canvas (Apple's grid); Linux and Windows a
 *   tighter crop, so the square fills their slot as their own icons do.
 * - `icon-small.svg`: 32 px and below on Linux and Windows.
 * - `tray.svg`: the tray. Black on transparent for macOS (a template image); gold with a dark rim for Linux and
 *   Windows, whose trays do not follow the theme.
 *
 * Pure Node: resvg as WebAssembly (the same pixels on every OS and CPU), and the ICO and ICNS containers written here.
 * The output carries no text: PNGs keep only IHDR, PLTE, tRNS, IDAT and IEND. Run it with Node 22.18 or later (it
 * strips the types itself); it imports nothing from the app, so it runs without a build.
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

type ResvgModule = {
  initWasm(wasm: Buffer): Promise<void>;
  Resvg: new (svg: string, opts: { fitTo: { mode: 'width'; value: number } }) => {
    render(): { width: number; height: number; pixels: Uint8Array; asPng(): Uint8Array };
  };
};

/** Linux PNGs (`build/icons/NxN.png`), for electron-builder's hicolor install. */
export const LINUX_SIZES = [16, 24, 32, 48, 64, 128, 256, 512] as const;
/** The Windows app icon: the shell's sizes at 100 %, 125 %, 150 % and 200 %, and the 256 px tile. */
export const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 256] as const;
/** The Windows tray icon: 16 px at 100 %, 125 %, 150 % and 200 %. */
export const TRAY_ICO_SIZES = [16, 20, 24, 32] as const;
/** Sizes up to this are drawn from icon-small.svg on Linux and Windows. */
export const SMALL_MAX = 32;
/** macOS menu-bar icon: 18 pt, at 1× and 2×. */
export const MAC_TRAY_PX = 18;
/** Linux tray: 32 px, and 64 px for a scaled display. */
export const LINUX_TRAY_SIZES = [32, 64] as const;

/** ICNS entry types (as `iconutil` writes them) → pixel size. */
export const ICNS_TYPES: readonly [string, number][] = [
  ['ic04', 16],
  ['ic11', 32], // 16 @2x
  ['ic05', 32],
  ['ic12', 64], // 32 @2x
  ['ic07', 128],
  ['ic13', 256], // 128 @2x
  ['ic08', 256],
  ['ic14', 512], // 256 @2x
  ['ic09', 512],
  ['ic10', 1024], // 512 @2x
];

/** The tile's square, cropped for Linux and Windows: 824 px of 896 (92 %) instead of 824 of 1024. */
const CROP_VIEWBOX = '64 64 896 896';
/** The tray glyph for Linux and Windows: one gold, with a dark rim so it holds on a light panel too. */
const TRAY_GOLD = '#f0b04a';
const TRAY_RIM = '#171a21';

const KEEP_CHUNKS = new Set(['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND']);
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** A PNG with every chunk but the image's own dropped (no text, time, gamma or physical size). */
export function stripPng(png: Buffer): Buffer {
  if (!png.subarray(0, 8).equals(PNG_MAGIC)) throw new Error('not a PNG');
  const parts: Buffer[] = [PNG_MAGIC];
  let o = 8;
  while (o < png.length) {
    const len = png.readUInt32BE(o);
    const type = png.toString('latin1', o + 4, o + 8);
    if (KEEP_CHUNKS.has(type)) parts.push(png.subarray(o, o + 12 + len));
    o += 12 + len;
  }
  return Buffer.concat(parts);
}

/** Width and height from a PNG's IHDR. */
export function pngSize(png: Buffer): { width: number; height: number } {
  if (!png.subarray(0, 8).equals(PNG_MAGIC) || png.toString('latin1', 12, 16) !== 'IHDR') throw new Error('not a PNG');
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

/** The chunk types of a PNG, in order. */
export function pngChunks(png: Buffer): string[] {
  const out: string[] = [];
  for (let o = 8; o < png.length; o += 12 + png.readUInt32BE(o)) out.push(png.toString('latin1', o + 4, o + 8));
  return out;
}

export type Raster = { size: number; png: Buffer; rgba: Buffer };

/**
 * A 32-bit BMP (DIB) for an ICO entry: bottom-up BGRA, then an all-clear AND mask. Small ICO sizes are stored this
 * way rather than as PNG, which every Windows tool reads (resource compilers and NSIS included).
 */
export function dib(r: Raster): Buffer {
  const s = r.size;
  const maskRow = Math.ceil(s / 32) * 4;
  const head = Buffer.alloc(40);
  head.writeUInt32LE(40, 0);
  head.writeInt32LE(s, 4);
  head.writeInt32LE(s * 2, 8); // the XOR image and the AND mask
  head.writeUInt16LE(1, 12);
  head.writeUInt16LE(32, 14);
  head.writeUInt32LE(s * s * 4 + maskRow * s, 20);
  const px = Buffer.alloc(s * s * 4);
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const from = (y * s + x) * 4;
      const to = ((s - 1 - y) * s + x) * 4;
      px[to] = r.rgba[from + 2]!;
      px[to + 1] = r.rgba[from + 1]!;
      px[to + 2] = r.rgba[from]!;
      px[to + 3] = r.rgba[from + 3]!;
    }
  }
  return Buffer.concat([head, px, Buffer.alloc(maskRow * s)]);
}

/** An ICO file: BMP entries below 256 px, a PNG entry at 256 px. */
export function encodeIco(images: readonly Raster[]): Buffer {
  const head = Buffer.alloc(6);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(images.length, 4);
  const dir = Buffer.alloc(16 * images.length);
  const blobs = images.map((r) => (r.size >= 256 ? r.png : dib(r)));
  let offset = 6 + dir.length;
  images.forEach((r, i) => {
    const e = i * 16;
    dir[e] = r.size >= 256 ? 0 : r.size;
    dir[e + 1] = r.size >= 256 ? 0 : r.size;
    dir.writeUInt16LE(1, e + 4); // planes
    dir.writeUInt16LE(32, e + 6); // bits per pixel
    dir.writeUInt32LE(blobs[i]!.length, e + 8);
    dir.writeUInt32LE(offset, e + 12);
    offset += blobs[i]!.length;
  });
  return Buffer.concat([head, dir, ...blobs]);
}

/** The pixel sizes an ICO file holds, from its directory. */
export function icoSizes(ico: Buffer): number[] {
  if (ico.readUInt16LE(0) !== 0 || ico.readUInt16LE(2) !== 1) throw new Error('not an ICO');
  const out: number[] = [];
  for (let i = 0; i < ico.readUInt16LE(4); i++) out.push(ico[6 + i * 16] || 256);
  return out;
}

/** An ICNS file: PNG entries. */
export function encodeIcns(entries: readonly [string, Buffer][]): Buffer {
  const parts = entries.map(([type, png]) => {
    const h = Buffer.alloc(8);
    h.write(type, 0, 'latin1');
    h.writeUInt32BE(8 + png.length, 4);
    return Buffer.concat([h, png]);
  });
  const total = 8 + parts.reduce((n, p) => n + p.length, 0);
  const head = Buffer.alloc(8);
  head.write('icns', 0, 'latin1');
  head.writeUInt32BE(total, 4);
  return Buffer.concat([head, ...parts]);
}

/** The entries of an ICNS file: type, and the PNG size inside. */
export function icnsEntries(icns: Buffer): { type: string; width: number; height: number }[] {
  if (icns.toString('latin1', 0, 4) !== 'icns' || icns.readUInt32BE(4) !== icns.length) throw new Error('not an ICNS');
  const out: { type: string; width: number; height: number }[] = [];
  for (let o = 8; o < icns.length; o += icns.readUInt32BE(o + 4)) {
    out.push({ type: icns.toString('latin1', o, o + 4), ...pngSize(icns.subarray(o + 8, o + icns.readUInt32BE(o + 4))) });
  }
  return out;
}

/** A source with another viewBox (the crop), or another tray colour. */
export function withViewBox(svg: string, viewBox: string): string {
  return svg.replace(/viewBox="[^"]*"/, `viewBox="${viewBox}"`);
}

export function trayInColour(svg: string): string {
  return svg.replace('fill="#000000"', `fill="${TRAY_GOLD}" stroke="${TRAY_RIM}" stroke-width="8" stroke-linejoin="round" paint-order="stroke"`);
}

let resvg: ResvgModule | null = null;

async function loadResvg(): Promise<ResvgModule> {
  if (resvg) return resvg;
  const req = createRequire(import.meta.url);
  const mod = req('@resvg/resvg-wasm') as ResvgModule;
  await mod.initWasm(readFileSync(req.resolve('@resvg/resvg-wasm/index_bg.wasm')));
  resvg = mod;
  return mod;
}

/** Straight (not premultiplied) RGBA from resvg's premultiplied pixels. */
function unpremultiply(px: Uint8Array): Buffer {
  const out = Buffer.from(px);
  for (let i = 0; i < out.length; i += 4) {
    const a = out[i + 3]!;
    if (a === 0 || a === 255) continue;
    for (let c = 0; c < 3; c++) out[i + c] = Math.min(255, Math.round((out[i + c]! * 255) / a));
  }
  return out;
}

/** Every generated file, relative to the repo root → its bytes. */
export async function generateIcons(root: string): Promise<Map<string, Buffer>> {
  const r = await loadResvg();
  const src = (name: string): string => readFileSync(join(root, name), 'utf8');
  const tile = src('icon-tile.svg');
  const tileCrop = withViewBox(tile, CROP_VIEWBOX);
  const small = src('icon-small.svg');
  const tray = src('tray.svg');
  const trayColour = trayInColour(tray);

  const cache = new Map<string, Raster>();
  const render = (svg: string, size: number): Raster => {
    const key = `${size}:${svg}`;
    const hit = cache.get(key);
    if (hit) return hit;
    const img = new r.Resvg(svg, { fitTo: { mode: 'width', value: size } }).render();
    if (img.width !== size || img.height !== size) throw new Error(`rendered ${img.width}×${img.height}, wanted ${size}`);
    const out = { size, png: stripPng(Buffer.from(img.asPng())), rgba: unpremultiply(img.pixels) };
    cache.set(key, out);
    return out;
  };
  const app = (size: number): Raster => render(size <= SMALL_MAX ? small : tileCrop, size);

  const files = new Map<string, Buffer>();
  files.set('build/icon.png', render(tile, 1024).png);
  files.set('build/icon.icns', encodeIcns(ICNS_TYPES.map(([type, size]) => [type, render(tile, size).png])));
  files.set('build/icon.ico', encodeIco(ICO_SIZES.map(app)));
  for (const s of LINUX_SIZES) files.set(`build/icons/${s}x${s}.png`, app(s).png);
  files.set('build/tray/trayTemplate.png', render(tray, MAC_TRAY_PX).png);
  files.set('build/tray/trayTemplate@2x.png', render(tray, MAC_TRAY_PX * 2).png);
  files.set('build/tray/tray.ico', encodeIco(TRAY_ICO_SIZES.map((s) => render(trayColour, s))));
  for (const s of LINUX_TRAY_SIZES) files.set(`build/tray/tray-${s}.png`, render(trayColour, s).png);
  return files;
}

/** The generated files that differ from the ones on disk (missing ones included). */
export function staleFiles(root: string, files: Map<string, Buffer>): string[] {
  return [...files].filter(([rel, bytes]) => !existsSync(join(root, rel)) || !readFileSync(join(root, rel)).equals(bytes)).map(([rel]) => rel);
}

async function main(): Promise<void> {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const files = await generateIcons(root);
  if (process.argv.includes('--check')) {
    const stale = staleFiles(root, files);
    if (stale.length > 0) {
      console.error(`icons: stale, run pnpm icons:\n  ${stale.join('\n  ')}`);
      process.exit(1);
    }
    console.log(`icons: ${files.size} files up to date`);
    return;
  }
  for (const [rel, bytes] of files) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), bytes);
  }
  console.log(`icons: wrote ${files.size} files`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main();
