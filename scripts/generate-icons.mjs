import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([signature, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

function inRoundedRect(x, y, rx, ry, rw, rh, radius) {
  const cx = Math.max(rx + radius, Math.min(x, rx + rw - radius));
  const cy = Math.max(ry + radius, Math.min(y, ry + rh - radius));
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= radius * radius;
}

function inTriangle(px, py, ax, ay, bx, by, cx, cy) {
  const d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by);
  const d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy);
  const d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

function blendPixel(buf, idx, r, g, b, a) {
  const alpha = a / 255;
  const inv = 1 - alpha;
  buf[idx] = Math.round(r * alpha + buf[idx] * inv);
  buf[idx + 1] = Math.round(g * alpha + buf[idx + 1] * inv);
  buf[idx + 2] = Math.round(b * alpha + buf[idx + 2] * inv);
  buf[idx + 3] = Math.min(255, Math.round(a + buf[idx + 3] * inv));
}

function renderIcon(size, maskable) {
  const buf = Buffer.alloc(size * size * 4);
  const bgR = 0xc4, bgG = 0x45, bgB = 0x2b; // #C4452B vermilion
  const fgR = 0xf6, fgG = 0xf4, fgB = 0xef; // #F6F4EF warm archival paper

  const scale = maskable ? 0.72 : 1.0;
  const offset = (1 - scale) / 2;

  const samples = 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let rAcc = 0, gAcc = 0, bAcc = 0, aAcc = 0;
      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const ux = (x + (sx + 0.5) / samples) / size;
          const uy = (y + (sy + 0.5) / samples) / size;

          const insideBg = maskable ? true : inRoundedRect(ux, uy, 0, 0, 1, 1, 0.21);
          if (!insideBg) continue;

          // Map into emblem space (0..1)
          const ex = (ux - offset) / scale;
          const ey = (uy - offset) / scale;

          // Film frame outer & inner
          const outer = inRoundedRect(ex, ey, 0.20, 0.26, 0.60, 0.48, 0.065);
          const inner = inRoundedRect(ex, ey, 0.255, 0.315, 0.49, 0.37, 0.03);
          const onFrameBorder = outer && !inner;

          // Horizontal sprocket bars
          const onTopBar = ex >= 0.20 && ex <= 0.80 && Math.abs(ey - 0.39) < 0.019;
          const onBotBar = ex >= 0.20 && ex <= 0.80 && Math.abs(ey - 0.61) < 0.019;

          // Sprocket holes (knock out background color inside bars)
          let onHole = false;
          for (const hx of [0.30, 0.40, 0.60, 0.70]) {
            for (const hy of [0.352, 0.648]) {
              const dx = ex - hx;
              const dy = ey - hy;
              if (dx * dx + dy * dy <= 0.021 * 0.021) onHole = true;
            }
          }

          // Center play triangle
          const onPlay = inTriangle(ex, ey, 0.455, 0.44, 0.455, 0.56, 0.575, 0.50);

          const isFg = onFrameBorder || onTopBar || onBotBar || onHole || onPlay;
          const pr = isFg ? fgR : bgR;
          const pg = isFg ? fgG : bgG;
          const pb = isFg ? fgB : bgB;

          rAcc += pr;
          gAcc += pg;
          bAcc += pb;
          aAcc += 255;
        }
      }
      const n = samples * samples;
      const idx = (y * size + x) * 4;
      if (aAcc > 0) {
        buf[idx] = Math.round(rAcc / (aAcc / 255));
        buf[idx + 1] = Math.round(gAcc / (aAcc / 255));
        buf[idx + 2] = Math.round(bAcc / (aAcc / 255));
        buf[idx + 3] = Math.round(aAcc / n);
      } else {
        blendPixel(buf, idx, 0, 0, 0, 0);
      }
    }
  }
  return encodePng(size, size, buf);
}

const outDir = path.resolve('public/icons');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'icon-192.png'), renderIcon(192, false));
fs.writeFileSync(path.join(outDir, 'icon-512.png'), renderIcon(512, false));
fs.writeFileSync(path.join(outDir, 'icon-maskable-512.png'), renderIcon(512, true));
console.log('Generated PWA icons in public/icons/');
