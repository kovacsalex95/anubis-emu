import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ICNS_TYPES,
  ICO_SIZES,
  LINUX_SIZES,
  TRAY_ICO_SIZES,
  encodeIco,
  generateIcons,
  icnsEntries,
  icoSizes,
  pngChunks,
  pngSize,
  staleFiles,
  stripPng,
} from '../../scripts/icons';

const root = join(__dirname, '..', '..');
const read = (rel: string): Buffer => readFileSync(join(root, rel));

describe('the committed icons', () => {
  it('are what pnpm icons makes from the SVG sources (run it after changing one)', async () => {
    const files = await generateIcons(root);
    expect(files.size).toBe(16);
    expect(staleFiles(root, files)).toEqual([]);
  });

  it('the macOS and Linux PNGs have the right sizes and only image chunks', () => {
    const pngs: [string, number][] = [
      ['build/icon.png', 1024],
      ...LINUX_SIZES.map((s): [string, number] => [`build/icons/${s}x${s}.png`, s]),
      ['build/tray/trayTemplate.png', 18],
      ['build/tray/trayTemplate@2x.png', 36],
      ['build/tray/tray-32.png', 32],
      ['build/tray/tray-64.png', 64],
    ];
    for (const [rel, size] of pngs) {
      const png = read(rel);
      expect(pngSize(png), rel).toEqual({ width: size, height: size });
      expect(pngChunks(png).filter((c) => c !== 'IDAT'), rel).toEqual(['IHDR', 'IEND']);
    }
  });

  it('the app ICO holds 16 to 256 px', () => {
    expect(icoSizes(read('build/icon.ico'))).toEqual([...ICO_SIZES]);
  });

  it('the tray ICO holds 16 to 32 px', () => {
    expect(icoSizes(read('build/tray/tray.ico'))).toEqual([...TRAY_ICO_SIZES]);
  });

  it('the ICNS holds 16 to 1024 px at 1× and 2×, as PNGs with no text', () => {
    const icns = read('build/icon.icns');
    const entries = icnsEntries(icns);
    expect(entries.map((e) => [e.type, e.width])).toEqual(ICNS_TYPES.map(([t, s]) => [t, s]));
    for (const e of entries) expect(e.height).toBe(e.width);
  });

  it('no generated file carries a path or a name', () => {
    const files = ['build/icon.png', 'build/icon.ico', 'build/icon.icns', 'build/tray/tray.ico', 'build/tray/trayTemplate.png'];
    for (const rel of files) {
      const text = read(rel).toString('latin1');
      for (const needle of ['/home/', 'Users', 'tEXt', 'iTXt', 'zTXt', 'eXIf', 'tIME', 'Inkscape', 'resvg']) expect(text.includes(needle), `${rel}: ${needle}`).toBe(false);
    }
  });
});

describe('the containers', () => {
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    return Buffer.concat([len, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)]);
  };
  const ihdr = (w: number): Buffer => {
    const d = Buffer.alloc(13);
    d.writeUInt32BE(w, 0);
    d.writeUInt32BE(w, 4);
    return d;
  };
  const magic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  it('stripPng drops text, time and physical-size chunks and keeps the image', () => {
    const png = Buffer.concat([magic, chunk('IHDR', ihdr(4)), chunk('tEXt', Buffer.from('Software\0x')), chunk('pHYs', Buffer.alloc(9)), chunk('IDAT', Buffer.alloc(3)), chunk('tIME', Buffer.alloc(7)), chunk('IEND', Buffer.alloc(0))]);
    expect(pngChunks(stripPng(png))).toEqual(['IHDR', 'IDAT', 'IEND']);
  });

  it('an ICO entry of 256 px is a PNG, smaller ones a 32-bit BMP of the right length', () => {
    const png = Buffer.concat([magic, chunk('IHDR', ihdr(256)), chunk('IEND', Buffer.alloc(0))]);
    const ico = encodeIco([
      { size: 16, png: Buffer.alloc(0), rgba: Buffer.alloc(16 * 16 * 4) },
      { size: 256, png, rgba: Buffer.alloc(0) },
    ]);
    expect(icoSizes(ico)).toEqual([16, 256]);
    const len16 = ico.readUInt32LE(6 + 8);
    expect(len16).toBe(40 + 16 * 16 * 4 + 4 * 16);
    const at256 = ico.readUInt32LE(6 + 16 + 12);
    expect(ico.subarray(at256, at256 + 8).equals(magic)).toBe(true);
  });
});
