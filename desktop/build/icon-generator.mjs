// Trivio — cross-platform app icon generator (no external image deps).
//
// The artwork is desktop/build/icon.svg: the sidebar mark (ledger rules and a
// clock, components/trivio-mark.tsx) in sage on a dark squircle. Its 1024px
// render is committed, so the build needs no SVG renderer. After editing the SVG, re-render it with:
//
//    rsvg-convert -w 1024 -h 1024 desktop/build/icon.svg -o desktop/build/icon-1024.png
//
// From that PNG this script derives:
//
//    desktop/build/icon.ico        Windows multi-resolution icon (pure JS, cross-OS)
//    desktop/build/icon.icns       macOS iconset (macOS only, via sips/iconutil)

import { readFileSync, writeFileSync, mkdtempSync, rmSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync, inflateSync } from "node:zlib";
import { execFileSync } from "node:child_process";

const buildDir = join(dirname(fileURLToPath(import.meta.url)));
const outIcns = join(buildDir, "icon.icns");
const outIco = join(buildDir, "icon.ico");
const masterPath = join(buildDir, "icon-1024.png");
const MASTER = 1024;

// ── PNG encoder ──────────────────────────────────────────────────────────────

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

// rgba: Uint8Array, width*height*4, row-major (RGBA). Filter-0 PNG scanlines.
function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    const src = Buffer.from(rgba.buffer, y * stride, stride);
    src.copy(raw, y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// Decodes the committed master: 8-bit RGBA, non-interlaced (what rsvg writes).
function decodePng(file) {
  const idat = [];
  for (let o = 8; o < file.length; o += file.readUInt32BE(o) + 12) {
    const type = file.toString("ascii", o + 4, o + 8);
    const data = file.subarray(o + 8, o + 8 + file.readUInt32BE(o));
    if (type === "IHDR") {
      const ok =
        data.readUInt32BE(0) === MASTER && data.readUInt32BE(4) === MASTER &&
        data[8] === 8 && data[9] === 6 && data[12] === 0;
      if (!ok) throw new Error(`${masterPath} must be ${MASTER}px 8-bit RGBA, non-interlaced`);
    }
    if (type === "IDAT") idat.push(data);
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = MASTER * 4;
  const out = new Uint8Array(stride * MASTER);
  for (let y = 0; y < MASTER; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const i = y * stride + x;
      const a = x >= 4 ? out[i - 4] : 0;
      const b = y ? out[i - stride] : 0;
      const c = x >= 4 && y ? out[i - stride - 4] : 0;
      const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
      const paeth = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      out[i] = raw[y * (stride + 1) + 1 + x] + [0, a, b, (a + b) >> 1, paeth][filter];
    }
  }
  return out;
}

// ── Downscaling (pure-JS area-average) ───────────────────────────────────────

// Box-filter downscale of a square RGBA image. srcSize x srcSize -> dstSize x
// dstSize. Accumulates source pixels per destination pixel and averages RGBA so
// edges stay crisp.
function downscale(master, srcSize, dstSize) {
  const out = new Uint8Array(dstSize * dstSize * 4);
  const stride = 4;
  for (let dy = 0; dy < dstSize; dy++) {
    const y0 = Math.floor((dy * srcSize) / dstSize);
    const y1 = Math.max(y0 + 1, Math.ceil(((dy + 1) * srcSize) / dstSize));
    for (let dx = 0; dx < dstSize; dx++) {
      const x0 = Math.floor((dx * srcSize) / dstSize);
      const x1 = Math.max(x0 + 1, Math.ceil(((dx + 1) * srcSize) / dstSize));
      let r = 0,
        g = 0,
        b = 0,
        a = 0,
        n = 0;
      for (let y = y0; y < y1; y++) {
        const row = y * srcSize * stride;
        for (let x = x0; x < x1; x++) {
          const i = row + x * stride;
          const alpha = master[i + 3];
          r += master[i] * alpha;
          g += master[i + 1] * alpha;
          b += master[i + 2] * alpha;
          a += alpha;
          n++;
        }
      }
      const o = (dy * dstSize + dx) * stride;
      if (n > 0) {
        out[o] = a ? Math.round(r / a) : 0;
        out[o + 1] = a ? Math.round(g / a) : 0;
        out[o + 2] = a ? Math.round(b / a) : 0;
        out[o + 3] = Math.round(a / n);
      }
    }
  }
  return out;
}

// ── Windows .ico encoder ─────────────────────────────────────────────────────

// Build a multi-resolution .ico from the 1024 master. Every frame is PNG-in-ICO
// (Windows Vista+).
function encodeIco(master) {
  const frames = [];
  for (const s of [16, 32, 48, 64, 128, 256]) {
    frames.push({ size: s, data: encodePng(s, s, downscale(master, MASTER, s)) });
  }

  const count = frames.length;
  // Layout (per the .ico spec): a 6-byte ICONDIR, then N contiguous 16-byte
  // ICONDIRENTRY records, THEN all image payloads. Each entry's offset points
  // into the payload region, so the directory must be fully contiguous first.
  const header = Buffer.alloc(6); // ICONDIR only; entries go in the array below
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = icon
  header.writeUInt16LE(count, 4); // count

  const entries = [];
  const payloads = [];
  let offset = 6 + 16 * count;
  for (const f of frames) {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(f.size === 256 ? 0 : f.size, 0); // 0 encodes 256
    entry.writeUInt8(f.size === 256 ? 0 : f.size, 1);
    entry.writeUInt8(0, 2); // color count (0 = 32bpp)
    entry.writeUInt8(0, 3); // reserved
    entry.writeUInt16LE(1, 4); // planes
    entry.writeUInt16LE(32, 6); // bpp
    entry.writeUInt32LE(f.data.length, 8); // size
    entry.writeUInt32LE(offset, 12); // offset into the payload region
    entries.push(entry);
    payloads.push(f.data);
    offset += f.data.length;
  }
  return Buffer.concat([header, ...entries, ...payloads]);
}

// ── Build ────────────────────────────────────────────────────────────────────

function main() {
  // 1. Read the committed render of icon.svg.
  const png = readFileSync(masterPath);
  const master = decodePng(png);

  // 2. Windows .ico — pure JS, so it works on mac/Windows/Linux CI.
  writeFileSync(outIco, encodeIco(master));
  console.log(`✓ wrote ${outIco} (16/32/48/64/128/256)`);

  // 3. macOS .icns — only when the sips/iconutil tools exist (a macOS host).
  if (process.platform === "darwin") {
    const tmp = mkdtempSync(join(tmpdir(), "trivio-icon-"));
    const masterPng = join(tmp, "icon-1024.png");
    const iconset = join(tmp, "Icon.iconset");
    try {
      writeFileSync(masterPng, png);
      mkdirSync(iconset, { recursive: true });

      for (const [name, px] of [
        ["icon_16x16.png", 16],
        ["icon_16x16@2x.png", 32],
        ["icon_32x32.png", 32],
        ["icon_32x32@2x.png", 64],
        ["icon_128x128.png", 128],
        ["icon_128x128@2x.png", 256],
        ["icon_256x256.png", 256],
        ["icon_256x256@2x.png", 512],
        ["icon_512x512.png", 512],
        ["icon_512x512@2x.png", 1024],
      ]) {
        execFileSync("sips", [
          "-z",
          String(px),
          String(px),
          masterPng,
          "--out",
          join(iconset, name),
        ]);
      }

      execFileSync("iconutil", ["-c", "icns", iconset, "-o", outIcns]);
      console.log(`✓ wrote ${outIcns}`);
    } catch (err) {
      // iconutil can be unavailable/blocked on some hosts (VMs/sandboxes/TCC).
      // A committed build/icon.icns (when present) stays valid, so keep it and
      // avoid failing the whole gen:icon step (which would break the mac build).
      const kept = existsSync(outIcns);
      console.warn(
        "    iconutil could not (re)build icon.icns: " +
          (err && err.message ? err.message : String(err))
      );
      console.warn(
        kept
          ? "    keeping existing build/icon.icns (iconutil unavailable on this host)."
          : "    no build/icon.icns to keep; build it on a real macOS host (sips/iconutil)."
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  } else {
    console.log(
      `    (skipping .icns — not macOS; run on a macOS host for icon.icns${
        existsSync(outIcns) ? " (stale .icns left in place)" : ""
      })`
    );
  }
}

main();
