// Quick, rough file sizes, worked out in this browser: nothing is uploaded and the server does no work.
// Runs as a worker, so the page stays smooth and Cancel (terminate) stops it at once.
//
// A few consecutive frames are composed like the export. Of each, strips spread evenly over the height are
// measured: real pixels (shrinking a frame would blur flat art and overshoot badly), but few of them.
// The first frame plus the average change between frames gives the size of the whole animation.
// The factors marked "fitted" come from comparing with real exports; see README, "File size estimate".
const STRIP = 16;
const MAX_PIXELS = 6e5; // measured per frame, for the first size
const MORE_PIXELS = 2.5e5; // for every further size

const packed = async (bytes) => {
  const z = new CompressionStream('deflate-raw'); const w = z.writable.getWriter(); w.write(bytes); w.close();
  return (await new Response(z.readable).arrayBuffer()).byteLength;
};

/** PNG rows with the best of four filters each, as an encoder would choose them. */
function filterRows(d, W, H, bpp) {
  const L = W * bpp; const out = new Uint8Array((L + 1) * H); const tries = [0, 1, 2, 3].map(() => new Uint8Array(L));
  for (let y = 0; y < H; y++) {
    let best = 0; let low = Infinity; const at = y * L;
    for (let f = 0; f < 4; f++) {
      const t = tries[f]; let sum = 0;
      for (let x = 0; x < L; x++) {
        const a = x >= bpp ? d[at + x - bpp] : 0; const b = y ? d[at - L + x] : 0; let guess = 0;
        if (f === 1) guess = a; else if (f === 2) guess = b; else if (f === 3) {
          const c = x >= bpp && y ? d[at - L + x - bpp] : 0; const p = a + b - c;
          const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c);
          guess = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        }
        const r = (d[at + x] - guess) & 255; t[x] = r; sum += r < 128 ? r : 256 - r;
      }
      if (sum < low) { low = sum; best = f; }
    }
    out[y * (L + 1)] = best; out.set(tries[best], y * (L + 1) + 1);
  }
  return out;
}

const binOf = (d, k) => { const a = d[k + 3] >> 5; return a ? (a << 15) | ((d[k] >> 3) << 10) | ((d[k + 1] >> 3) << 5) | (d[k + 2] >> 3) : 0; };

/** Median cut over coarse colour bins → bin → palette index. */
function makePalette(frames, colors) {
  const bins = new Map();
  for (const { data } of frames) for (let k = 0; k < data.length; k += 4) { const b = binOf(data, k); bins.set(b, (bins.get(b) || 0) + 1); }
  const part = (bin, c) => (c === 3 ? (bin >> 15) * 4 : (bin >> (10 - 5 * c)) & 31);
  const box = (list) => {
    let range = -1; let axis = 0;
    for (let c = 0; c < 4; c++) {
      let lo = 99; let hi = -1;
      for (const [b] of list) { const v = part(b, c); if (v < lo) lo = v; if (v > hi) hi = v; }
      if (hi - lo > range) { range = hi - lo; axis = c; }
    }
    return { list, axis, score: range * Math.sqrt(list.reduce((a, x) => a + x[1], 0)) };
  };
  const boxes = [box([...bins])];
  while (boxes.length < colors) {
    let i = 0; for (let k = 1; k < boxes.length; k++) if (boxes[k].score > boxes[i].score) i = k;
    const { list, axis, score } = boxes[i]; if (!(score > 0)) break;
    list.sort((p, q) => part(p[0], axis) - part(q[0], axis));
    const half = list.reduce((a, x) => a + x[1], 0) / 2; let seen = 0; let cut = 0;
    while (cut < list.length - 1) { seen += list[cut++][1]; if (seen >= half) break; }
    boxes.splice(i, 1, box(list.slice(0, cut)), box(list.slice(cut)));
  }
  const map = new Map(); boxes.forEach((b, i) => b.list.forEach(([bin]) => map.set(bin, (i + 1) & 255)));
  return map;
}

function fewColors(frames) {
  const seen = new Set();
  for (const { data } of frames) {
    const u = new Uint32Array(data.buffer); let last = -1;
    for (let k = 0; k < u.length; k++) if (u[k] !== last) { last = u[k]; seen.add(last); if (seen.size > 256) return false; }
  }
  return true;
}

/** The strips of one frame, drawn as the export draws it (fit, then scale, move and rotate). */
function compose(im, { w, h }, s, pixels) {
  const n = Math.max(4, Math.floor(pixels / w / STRIP)); const all = n * STRIP * 1.25 >= h;
  const strips = all ? [[0, h]] : Array.from({ length: n }, (_, i) => [Math.max(0, Math.floor(((i + 0.5) * h) / n) - STRIP / 2), STRIP]);
  const rows = all ? h : n * STRIP;
  const c = new OffscreenCanvas(w, rows); const x = c.getContext('2d', { willReadFrequently: true }); x.imageSmoothingQuality = 'high';
  const k = s.fit === 'cover' ? Math.max(w / im.width, h / im.height) : Math.min(w / im.width, h / im.height);
  const p = s.place; const rw = (s.fit === 'stretch' ? w : im.width * k) * p.scale; const rh = (s.fit === 'stretch' ? h : im.height * k) * p.scale;
  if (s.background) { x.fillStyle = s.background; x.fillRect(0, 0, w, rows); }
  let y = 0;
  for (const [top, high] of strips) {
    x.save(); x.beginPath(); x.rect(0, y, w, high); x.clip();
    x.translate(w / 2 + p.x * w, h / 2 + p.y * h + y - top); x.rotate((p.rotate * Math.PI) / 180);
    x.drawImage(im, -rw / 2, -rh / 2, rw, rh); x.restore(); y += high;
  }
  return { img: x.getImageData(0, 0, w, rows), share: rows / h, same: Math.abs(rw - im.width) < 0.5 && Math.abs(rh - im.height) < 0.5 && !p.rotate };
}

async function webpSize(img, quality) {
  const c = new OffscreenCanvas(img.width, img.height); c.getContext('2d').putImageData(img, 0, 0);
  const b = await c.convertToBlob({ type: 'image/webp', quality });
  return b.type === 'image/webp' ? b.size : null; // Safari cannot write WebP
}

async function measure(pics, size, s, total, pixels) {
  const parts = pics.map((im) => compose(im, size, s, pixels)); const { share, same } = parts[0];
  const frames = parts.map((p) => p.img); const { width: W, height: H } = frames[0];
  const lossless = s.quality >= 100; const exact = fewColors(frames);
  const t = Math.min(s.quality, 99) / 100;
  const pal = makePalette(frames, Math.min(s.max_colors || 256, Math.round(16 + t * t * 240)));
  const index = frames.map(({ data }) => { const r = new Uint8Array(W * H); for (let k = 0; k < r.length; k++) r[k] = pal.get(binOf(data, k * 4)); return r; });
  const idx = []; const rgba = []; const webp = [];
  for (let i = 0; i < frames.length; i++) {
    const { data } = frames[i]; let changed = null;
    if (i) { // only what changed since the frame before
      const a = new Uint32Array(data.buffer); const b = new Uint32Array(frames[i - 1].data.buffer); const r = new Uint32Array(a.length);
      for (let k = 0; k < a.length; k++) r[k] = a[k] === b[k] ? 0 : a[k];
      changed = new ImageData(new Uint8ClampedArray(r.buffer), W, H);
    }
    const tries = [index[i]]; if (i) tries.push(index[i].map((v, k) => (v === index[i - 1][k] ? 0 : v)));
    const sizes = [];
    for (const r of tries) for (const up of [0, 1]) {
      const z = new Uint8Array((W + 1) * H);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) z[y * (W + 1) + 1 + x] = r[y * W + x] - (up && y ? r[(y - 1) * W + x] : 0);
      sizes.push(await packed(z));
    }
    idx.push(Math.min(...sizes));
    if (!exact) rgba.push(await packed(filterRows((changed || frames[i]).data, W, H, 4)));
    if (!lossless) { const a = await webpSize(frames[i], s.quality / 100); const b = a != null && changed ? await webpSize(changed, s.quality / 100) : a; if (a != null) webp.push(Math.min(a, b)); }
  }
  // `fixed`: bytes every frame costs whatever its height, so they are not scaled up with the strips
  const whole = (v, fixed) => { const f = v.map((x) => Math.max(1, x - fixed)); const later = f.slice(1).reduce((a, x) => a + x, 0) / Math.max(1, f.length - 1); return (f[0] + later * (total - 1)) / share + fixed * total; };
  const soft = same ? 1 : 1.5; // fitted: resizing in the export leaves more shades than in a browser
  const indexed = whole(idx, 20) * soft;
  const plain = exact ? indexed : whole(rgba, 20) * 0.75; // fitted
  const speed = s.effort === 1 ? 1.1 : 1;
  const apng = (lossless ? plain : Math.min(plain, indexed * 0.95)) * speed;
  const best = plain * (exact ? 1 : 0.87); // fitted: lossless WebP against PNG
  const web = lossless ? best : Math.min(best, webp.length ? whole(webp, 80) : indexed * 0.8);
  const lottie = Math.min(apng, web) * 1.1;
  return { apng, webp: web, dotlottie: lottie, lottie: lottie * 1.35 }; // Lottie JSON holds the pictures as base64 text
}

if (typeof document === 'undefined') {
  self.onmessage = async ({ data: { pics, sizes, settings, total } }) => {
    try {
      const maps = await Promise.all(pics.map((p) => (p instanceof Blob ? createImageBitmap(p) : p)));
      const out = [];
      for (const size of sizes) {
        const budget = out.length ? MORE_PIXELS : MAX_PIXELS;
        const r = await measure(maps, size, settings, total, budget);
        if (size.detail > 1) { // the pictures inside a Lottie hold more pixels than the export
          const big = { w: Math.round(size.w * size.detail), h: Math.round(size.h * size.detail) };
          const { lottie, dotlottie } = await measure(maps, big, settings, total, budget); Object.assign(r, { lottie, dotlottie });
        }
        out.push(r);
      }
      self.postMessage({ out });
    } catch (e) { self.postMessage({ error: String(e?.message || e) }); }
  };
}
