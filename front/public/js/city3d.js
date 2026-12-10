// Ciudad EasyCab en 3D (Three.js): una pequeña ciudad de día al estilo "Los Sims".
//
// Cada celda del mapa 20x20 es un CRUCE de calles. Entre los cruces hay MANZANAS
// (casas con jardín, tiendas, bloques de pisos, parques, plazas, campos, parkings).
// Los taxis circulan por las calles: un movimiento diagonal del modelo se anima como
// una "L" por la calle, así nunca atraviesan una manzana. Las localizaciones son
// edificios emblemáticos en la esquina de su cruce, con la parada pintada en el
// asfalto. El mapa es esférico: la zona de servicio está rodeada por un cinturón verde
// y lo que sale por un borde entra por el opuesto.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

const N = 20;
const HALF = (N - 1) / 2;
const S = 2;              // distancia entre cruces
const ROAD = 0.78;        // ancho de calle
const B = S - ROAD;       // lado de manzana
const E = 0;              // sin ciudad exterior: solo la zona de servicio y su cinturón verde              // manzanas de ciudad alrededor de la zona de servicio
const STATE = { green: 0x22c55e, red: 0xef4444 };
const JOB_COLOR = { PICKUP: 0xf59e0b, DROPOFF: 0x22c55e, BASE: 0x8b5cf6, MANUAL: 0x0ea5e9 };
const WALLS = [0xffb4a2, 0xffd6a5, 0xfff1b6, 0xcaffbf, 0xa0e7ff, 0xa0c4ff, 0xcdb4ff, 0xffc6ff, 0xf8f9fa, 0xffe5d9, 0xb9fbc0, 0xfde4cf];
const ROOFS = [0xe76f51, 0xf4a261, 0x2a9d8f, 0x457b9d, 0xe9c46a, 0x9d4edd, 0xef476f, 0x06d6a0, 0x118ab2];
const AWN = [0xef4444, 0x22c55e, 0x3b82f6, 0xf59e0b, 0xec4899, 0x14b8a6];
const CAR_COLORS = [0x3b82f6, 0xf97316, 0xa855f7, 0x14b8a6, 0xf43f5e, 0xeab308, 0x64748b, 0xffffff];
const LEAF = [0x4caf50, 0x66bb6a, 0x2e7d32, 0x81c784, 0x9ccc65];

// índice (1..N, puede salirse para la ciudad exterior) -> mundo
const wx = (i) => (i - 1 - HALF) * S;
const toWorld = (x, y, h = 0) => new THREE.Vector3(wx(x), h, wx(y));
const blockKey = (i, j) => `${i},${j}`;   // manzana entre los cruces (i,j) y (i+1,j+1)

function rng(seed) {
  return () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function wrapDelta(a, b) { let d = (b - a) % N; if (d < 0) d += N; if (d > N / 2) d -= N; return d; }
function stepTowards([x, y], [tx, ty]) {
  const w = (v) => ((v - 1 + N) % N) + 1;
  return [w(x + Math.sign(wrapDelta(x, tx))), w(y + Math.sign(wrapDelta(y, ty)))];
}
const std = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.8, metalness: 0.04, ...extra });
const pick = (rnd, arr) => arr[Math.floor(rnd() * arr.length)];

// ---------------------------------------------------------------- texturas
function canvasTex(w, h, draw) {
  const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
}
function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function labelCanvas(text, bg, fg, { font = 64, pad = 22, radius = 30, border = '#ffffff' } = {}) {
  const c = document.createElement('canvas'); const ctx = c.getContext('2d');
  const f = `700 ${font}px "Fredoka", "Nunito", Inter, system-ui, sans-serif`;
  ctx.font = f;
  const w = Math.max(font + pad * 1.2, ctx.measureText(text).width + pad * 2);
  c.width = Math.ceil(w) + 12; c.height = Math.ceil(font + pad * 1.4) + 16; ctx.font = f;
  if (bg) {
    ctx.fillStyle = 'rgba(15,23,42,.22)'; roundRect(ctx, 8, 12, c.width - 14, c.height - 18, radius); ctx.fill();
    roundRect(ctx, 5, 5, c.width - 14, c.height - 18, radius); ctx.fillStyle = bg; ctx.fill();
    if (border) { ctx.lineWidth = 7; ctx.strokeStyle = border; ctx.stroke(); }
  }
  ctx.fillStyle = fg; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(text, (c.width - 9) / 2, (c.height - 13) / 2 + font * 0.05);
  return c;
}
function makeLabel(text, bg, fg, height = 0.5, opts) {
  const tex = new THREE.CanvasTexture(labelCanvas(text, bg, fg, opts)); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthWrite: false, depthTest: false, transparent: true }));
  s.userData = { text, bg, fg, height, opts };
  s.scale.set(height * tex.image.width / tex.image.height, height, 1); s.renderOrder = 20;
  return s;
}
function setLabel(s, text, bg, fg) {
  const u = s.userData; if (u.text === text && u.bg === bg && u.fg === fg) return;
  Object.assign(u, { text, bg, fg }); s.material.map.dispose();
  const tex = new THREE.CanvasTexture(labelCanvas(text, bg, fg, u.opts)); tex.colorSpace = THREE.SRGBColorSpace;
  s.material.map = tex; s.material.needsUpdate = true; s.scale.set(u.height * tex.image.width / tex.image.height, u.height, 1);
}
const windowsTex = () => canvasTex(64, 64, (ctx) => {
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, 64, 64);
  for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) {
    ctx.fillStyle = '#6b8bb0'; ctx.fillRect(6 + x * 20, 6 + y * 20, 13, 14);
    ctx.fillStyle = '#cfeaff'; ctx.fillRect(7 + x * 20, 7 + y * 20, 11, 12);
    ctx.fillStyle = 'rgba(255,255,255,.75)'; ctx.fillRect(8 + x * 20, 8 + y * 20, 3, 10);
  }
});
const skyTex = (top, mid, bottom) => canvasTex(4, 256, (ctx) => {
  const g = ctx.createLinearGradient(0, 0, 0, 256); g.addColorStop(0, top); g.addColorStop(0.55, mid); g.addColorStop(1, bottom);
  ctx.fillStyle = g; ctx.fillRect(0, 0, 4, 256);
});
const dotTex = () => canvasTex(64, 64, (ctx) => {
  ctx.fillStyle = '#ffffff'; ctx.beginPath(); ctx.arc(32, 32, 26, 0, Math.PI * 2); ctx.fill();
  ctx.lineWidth = 6; ctx.strokeStyle = 'rgba(15,23,42,.35)'; ctx.stroke();
});
const padTex = (text, color) => canvasTex(128, 128, (ctx) => {
  ctx.fillStyle = color; roundRect(ctx, 4, 4, 120, 120, 18); ctx.fill();
  ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 7; ctx.setLineDash([12, 9]); roundRect(ctx, 14, 14, 100, 100, 12); ctx.stroke();
  ctx.setLineDash([]); ctx.fillStyle = '#ffffff'; ctx.font = `700 ${text.length > 1 ? 34 : 62}px Fredoka, Inter, sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(text, 64, 68);
});
const fieldTex = () => canvasTex(128, 96, (ctx) => {
  for (let i = 0; i < 8; i++) { ctx.fillStyle = i % 2 ? '#5cb85c' : '#4ea94e'; ctx.fillRect(i * 16, 0, 16, 96); }
  ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 3; ctx.strokeRect(6, 6, 116, 84);
  ctx.beginPath(); ctx.moveTo(64, 6); ctx.lineTo(64, 90); ctx.stroke(); ctx.beginPath(); ctx.arc(64, 48, 14, 0, Math.PI * 2); ctx.stroke();
  ctx.strokeRect(6, 30, 16, 36); ctx.strokeRect(106, 30, 16, 36);
});
const parkingTex = () => canvasTex(128, 128, (ctx) => {
  ctx.fillStyle = '#8a929e'; ctx.fillRect(0, 0, 128, 128);
  ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 3;
  for (let i = 0; i <= 5; i++) { ctx.beginPath(); ctx.moveTo(8 + i * 22.4, 8); ctx.lineTo(8 + i * 22.4, 44); ctx.stroke(); ctx.beginPath(); ctx.moveTo(8 + i * 22.4, 84); ctx.lineTo(8 + i * 22.4, 120); ctx.stroke(); }
});

// ================================================================= escena
export class CityScene {
  constructor(container, { follow = null, onHover = null, onPick = null } = {}) {
    this.container = container; this.onHover = onHover; this.onPick = onPick;
    this.followId = follow; this.view = follow != null ? 'follow' : 'iso';
    this.taxis = new Map(); this.customers = new Map(); this.locs = new Map();
    this.snowOn = false; this.snowLevel = 0; this.camTween = null; this.zoneBuilt = false;
    this.dot = dotTex(); this.winTex = windowsTex();

    const r = this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    // calidad automática: sin GPU (render por software) se desactivan las sombras
    const gl = r.getContext(); const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const gpu = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : '';
    this.lowPower = /swiftshader|llvmpipe|software|basic render/i.test(gpu);
    r.setPixelRatio(this.lowPower ? 1 : Math.min(window.devicePixelRatio, 1.5));
    r.shadowMap.enabled = !this.lowPower; r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.toneMapping = THREE.ACESFilmicToneMapping; r.toneMappingExposure = 1.1;
    r.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(r.domElement);

    const s = this.scene = new THREE.Scene();
    this.skyDay = skyTex('#4fa8ff', '#9fd5ff', '#e9f7ff');
    this.skySnow = skyTex('#7b8ba3', '#b7c4d6', '#e8edf3');
    s.background = this.skyDay;
    s.fog = new THREE.Fog(0xdff2ff, 70, 190);

    this.camera = new THREE.PerspectiveCamera(38, 1, 0.2, 800);
    const ctl = this.controls = new OrbitControls(this.camera, r.domElement);
    ctl.enableDamping = true; ctl.dampingFactor = 0.08; ctl.maxPolarAngle = 1.3; ctl.minDistance = 6; ctl.maxDistance = 75;
    ctl.autoRotateSpeed = 0.45;

    this.hemi = new THREE.HemisphereLight(0xd6ecff, 0x7fae5c, 1.15); s.add(this.hemi);
    const sun = this.sun = new THREE.DirectionalLight(0xfff1d6, 2.3);
    sun.position.set(26, 48, 16); sun.castShadow = !this.lowPower; sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -23, right: 23, top: 23, bottom: -23, near: 1, far: 120 });
    sun.shadow.bias = -0.0005; sun.shadow.normalBias = 0.03; s.add(sun);

    this.grassMat = std(0x8bd46a, { roughness: 0.95 });
    this.lists = this._newLists();
    this._buildGround();
    this._buildOuterCity();
    this._buildSnow();
    this.raycaster = new THREE.Raycaster(); this.pointer = new THREE.Vector2(-9, -9);
    this._bindPointer();
    this.ro = new ResizeObserver(() => this._resize()); this.ro.observe(container); this._resize();
    this.clock = new THREE.Clock(); this._loop = this._loop.bind(this);
    this.setView(this.view, true);
    // si no llega el mapa, construir igualmente la zona sin localizaciones
    this._zoneTimer = setTimeout(() => { if (!this.zoneBuilt) this._buildZone({}); }, 2500);
    this.raf = requestAnimationFrame(this._loop);
  }

  // ======================================================= suelo y calles
  _buildGround() {
    const s = this.scene;
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(900, 900), this.grassMat);
    ground.rotation.x = -Math.PI / 2; ground.position.y = -0.02; ground.receiveShadow = true; s.add(ground);
    const ext = (N + 2 * E + 1) * S + ROAD;
    const asphalt = new THREE.Mesh(new THREE.PlaneGeometry(ext, ext), std(0x5d6573, { roughness: 1 }));
    asphalt.rotation.x = -Math.PI / 2; asphalt.position.y = 0; asphalt.receiveShadow = true; s.add(asphalt);
    // líneas discontinuas en el centro de cada tramo de calle
    const dash = [];
    const q = new THREE.Quaternion();
    for (let a = 1 - E; a <= N + E; a++) for (let b = 1 - E; b < N + E; b++) {
      dash.push(new THREE.Matrix4().compose(new THREE.Vector3(wx(a), 0.012, wx(b) + S / 2), q, new THREE.Vector3(0.06, 1, 0.55)));
      dash.push(new THREE.Matrix4().compose(new THREE.Vector3(wx(b) + S / 2, 0.012, wx(a)), q, new THREE.Vector3(0.55, 1, 0.06)));
    }
    const dm = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 0.01, 1), std(0xf8fafc), dash.length);
    dash.forEach((m, i) => dm.setMatrixAt(i, m)); dm.receiveShadow = true; s.add(dm);
    // colinas
    const rnd = rng(9); const hillMat = std(0x7cc35a, { flatShading: true, roughness: 1 });
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2 + rnd() * 0.3, d = 130 + rnd() * 60;
      const h = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 1), hillMat);
      h.scale.set(22 + rnd() * 22, 8 + rnd() * 14, 22 + rnd() * 18); h.position.set(Math.cos(a) * d, -3, Math.sin(a) * d); s.add(h);
    }
    // nubes
    this.clouds = []; const cloudMat = std(0xffffff, { flatShading: true, roughness: 1 });
    for (let k = 0; k < 16; k++) {
      const c = new THREE.Group(); const puffs = 3 + Math.floor(rnd() * 3);
      for (let p = 0; p < puffs; p++) {
        const m = new THREE.Mesh(new THREE.IcosahedronGeometry(1.6, 0), cloudMat);
        m.position.set(p * 2.1 - puffs, rnd() * 0.8, (rnd() - 0.5) * 1.4); m.scale.setScalar(0.9 + rnd() * 0.8); c.add(m);
      }
      c.position.set((rnd() - 0.5) * 200, 30 + rnd() * 12, (rnd() - 0.5) * 160); c.userData.speed = 0.7 + rnd();
      s.add(c); this.clouds.push(c);
    }
  }

  // ================================================== contenido de manzanas
  _newLists() {
    return { side: [], grass: [], walls: [], roofs: [], houses: [], hroofs: [], trunks: [], crowns: [], awnings: [],
      paving: [], fountains: [], water: [], fields: [], parkings: [], pcars: [] };
  }

  /** Rellena la manzana centrada en (cx, cz) del tipo indicado. */
  _block(cx, cz, type, rnd, hMul = 1) {
    const L = this.lists;
    const M = (x, y, z, sx, sy, sz, ry = 0) => new THREE.Matrix4().compose(new THREE.Vector3(x, y, z),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(0, ry, 0)), new THREE.Vector3(sx, sy, sz));
    const tree = (x, z, sc = 1) => {
      L.trunks.push({ m: M(x, 0.12 + 0.18 * sc, z, sc, sc, sc) });
      L.crowns.push({ m: M(x, 0.12 + 0.55 * sc, z, sc * (0.9 + rnd() * 0.3), sc * (1 + rnd() * 0.35), sc), c: pick(rnd, LEAF) });
    };
    const inner = B - 0.16;
    L.side.push({ m: M(cx, 0.06, cz, B, 0.12, B) });
    if (type === 'houses') {
      L.grass.push({ m: M(cx, 0.125, cz, inner, 0.02, inner) });
      for (const [ox, oz] of [[-0.27, -0.27], [0.27, -0.27], [-0.27, 0.27], [0.27, 0.27]]) {
        if (rnd() < 0.2) { tree(cx + ox, cz + oz, 0.8); continue; }
        const ry = pick(rnd, [0, Math.PI / 2]);
        L.houses.push({ m: M(cx + ox, 0.12 + 0.17, cz + oz, 0.38, 0.34, 0.34, ry), c: pick(rnd, WALLS) });
        L.hroofs.push({ m: M(cx + ox, 0.12 + 0.34 + 0.12, cz + oz, 0.36, 0.24, 0.36, Math.PI / 4 + ry), c: pick(rnd, ROOFS) });
      }
    } else if (type === 'shops') {
      for (const ox of [-0.27, 0.27]) {
        const h = (0.45 + rnd() * 0.5) * hMul, c = pick(rnd, WALLS);
        L.walls.push({ m: M(cx + ox, 0.12 + h / 2, cz, 0.5, h, 0.95), c });
        L.roofs.push({ m: M(cx + ox, 0.12 + h + 0.03, cz, 0.54, 0.06, 0.99), c: pick(rnd, ROOFS) });
        L.awnings.push({ m: M(cx + ox, 0.36, cz + 0.52, 0.46, 0.04, 0.16), c: pick(rnd, AWN) });
      }
    } else if (type === 'apartments') {
      const h = (0.8 + rnd() * 0.9) * hMul, w = 0.8 + rnd() * 0.15;
      L.walls.push({ m: M(cx, 0.12 + h / 2, cz, w, h, w), c: pick(rnd, WALLS) });
      L.roofs.push({ m: M(cx, 0.12 + h + 0.04, cz, w + 0.06, 0.08, w + 0.06), c: pick(rnd, ROOFS) });
      if (rnd() < 0.6) { tree(cx - 0.45, cz + 0.45, 0.6); tree(cx + 0.45, cz - 0.45, 0.6); }
    } else if (type === 'park' || type === 'belt') {
      L.grass.push({ m: M(cx, 0.125, cz, inner, 0.02, inner) });
      if (type === 'park' && rnd() < 0.55) { L.water.push({ m: M(cx + (rnd() - 0.5) * 0.3, 0.14, cz + (rnd() - 0.5) * 0.3, 0.32, 1, 0.32) }); }
      const n = type === 'belt' ? 2 + Math.floor(rnd() * 2) : 3 + Math.floor(rnd() * 3);
      for (let k = 0; k < n; k++) {
        const a = rnd() * Math.PI * 2, rr = 0.32 + rnd() * 0.18;
        tree(cx + Math.cos(a) * rr, cz + Math.sin(a) * rr, 0.6 + rnd() * 0.45);
      }
    } else if (type === 'plaza') {
      L.paving.push({ m: M(cx, 0.125, cz, inner, 0.02, inner) });
      L.fountains.push({ m: M(cx, 0.17, cz, 1, 1, 1) });
      L.water.push({ m: M(cx, 0.225, cz, 0.22, 1, 0.22) });
      for (const [ox, oz] of [[-0.4, -0.4], [0.4, 0.4], [-0.4, 0.4], [0.4, -0.4]]) tree(cx + ox, cz + oz, 0.5);
    } else if (type === 'field') {
      L.fields.push({ m: M(cx, 0.13, cz, inner, 1, inner * 0.75) });
      tree(cx - 0.45, cz + 0.48, 0.5); tree(cx + 0.45, cz + 0.48, 0.5);
    } else if (type === 'parking') {
      L.parkings.push({ m: M(cx, 0.13, cz, inner, 1, inner) });
      for (let k = 0; k < 5; k++) {
        if (rnd() < 0.45) continue;
        const x = cx - 0.42 + k * 0.21, z = cz + (rnd() < 0.5 ? -0.3 : 0.3);
        L.pcars.push({ m: M(x, 0.2, z, 0.15, 0.12, 0.26), c: pick(rnd, CAR_COLORS) });
      }
    }
  }

  _flushLists(shadows = true) {
    const L = this.lists; const s = this.scene; const col = new THREE.Color();
    const inst = (geo, mat, list, cast = true) => {
      if (!list.length) return;
      const m = new THREE.InstancedMesh(geo, mat, list.length);
      list.forEach((it, k) => { m.setMatrixAt(k, it.m); if (it.c != null) m.setColorAt(k, col.setHex(it.c)); });
      m.castShadow = cast && shadows; m.receiveShadow = shadows; s.add(m);
    };
    const flat = (w, d) => { const g = new THREE.PlaneGeometry(w, d); g.rotateX(-Math.PI / 2); return g; };
    inst(new THREE.BoxGeometry(1, 1, 1), std(0xe7e3da), L.side, false);
    inst(new THREE.BoxGeometry(1, 1, 1), this.grassMat, L.grass, false);
    inst(new THREE.BoxGeometry(1, 1, 1), std(0xf1ece2), L.paving, false);
    inst(new THREE.BoxGeometry(1, 1, 1), std(0xffffff, { map: this.winTex }), L.walls);
    inst(new THREE.BoxGeometry(1, 1, 1), std(0xffffff), L.roofs);
    inst(new THREE.BoxGeometry(1, 1, 1), std(0xffffff), L.houses);
    inst(new THREE.ConeGeometry(0.75, 1, 4), std(0xffffff, { flatShading: true }), L.hroofs);
    inst(new THREE.BoxGeometry(1, 1, 1), std(0xffffff), L.awnings);
    inst(new THREE.CylinderGeometry(0.05, 0.07, 0.36, 6), std(0x8d6e63), L.trunks);
    inst(new THREE.IcosahedronGeometry(0.26, 0), std(0xffffff, { flatShading: true }), L.crowns);
    inst(new THREE.CylinderGeometry(0.3, 0.33, 0.1, 18), std(0xd6d3d1), L.fountains);
    inst(new THREE.CircleGeometry(1, 20).rotateX(-Math.PI / 2), std(0x4fc3f7, { roughness: 0.15, metalness: 0.2 }), L.water, false);
    inst(flat(1, 1), new THREE.MeshStandardMaterial({ map: fieldTex(), roughness: 0.9 }), L.fields, false);
    inst(flat(1, 1), new THREE.MeshStandardMaterial({ map: parkingTex(), roughness: 0.9 }), L.parkings, false);
    inst(new RoundedBoxGeometry(1, 1, 1, 2, 0.2), std(0xffffff, { roughness: 0.4 }), L.pcars);
    this.lists = this._newLists();
  }

  _blockType(rnd, inside) {
    const r = rnd();
    if (inside) return r < 0.26 ? 'houses' : r < 0.46 ? 'shops' : r < 0.6 ? 'apartments' : r < 0.8 ? 'park' : r < 0.87 ? 'plaza' : r < 0.93 ? 'field' : 'parking';
    return r < 0.3 ? 'houses' : r < 0.5 ? 'shops' : r < 0.75 ? 'apartments' : r < 0.9 ? 'park' : r < 0.95 ? 'plaza' : 'parking';
  }

  _buildOuterCity() {
    // ciudad fuera de la zona de servicio + cinturón verde en el borde de la zona
    const rnd = rng(20242025);
    for (let i = -E; i <= N + E; i++) for (let j = -E; j <= N + E; j++) {
      const inside = i >= 1 && i <= N - 1 && j >= 1 && j <= N - 1;
      if (inside) continue;
      const belt = (i === 0 || i === N) && j >= 0 && j <= N || (j === 0 || j === N) && i >= 0 && i <= N;
      const cx = wx(i) + S / 2, cz = wx(j) + S / 2;
      const dist = Math.max(Math.abs(cx), Math.abs(cz)) / (S * (HALF + E));
      this._block(cx, cz, belt ? 'belt' : this._blockType(rnd, false), rnd, 0.8 + dist * 0.7);
    }
    this._flushLists(false);
    // indicador de borde esférico sobre el cinturón verde
    const fade = canvasTex(4, 64, (ctx) => { const g = ctx.createLinearGradient(0, 64, 0, 0); g.addColorStop(0, 'rgba(255,255,255,.9)'); g.addColorStop(1, 'rgba(255,255,255,0)'); ctx.fillStyle = g; ctx.fillRect(0, 0, 4, 64); });
    const pm = new THREE.MeshBasicMaterial({ color: 0x38bdf8, map: fade, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false });
    const half = wx(N) + S / 2, len = (N + 1) * S;
    [[0, -half, 0], [0, half, 0], [-half, 0, Math.PI / 2], [half, 0, Math.PI / 2]].forEach(([x, z, rot]) => {
      const p = new THREE.Mesh(new THREE.PlaneGeometry(len, 1.2), pm); p.position.set(x, 0.6, z); p.rotation.y = rot; this.scene.add(p);
    });
    // coordenadas sobre el cinturón
    for (let k = 1; k <= N; k++) {
      const a = makeLabel(String(k), 'rgba(255,255,255,.95)', '#334155', 0.5, { font: 46, border: null });
      a.position.set(wx(k), 0.5, wx(0) + S * 0.5); this.scene.add(a);
      const b = makeLabel(String(k), 'rgba(255,255,255,.95)', '#334155', 0.5, { font: 46, border: null });
      b.position.set(wx(0) + S * 0.5, 0.5, wx(k)); this.scene.add(b);
    }
    // tráfico ambiental por las calles de fuera
    this.traffic = [];
    const lanes = [];
    for (let a = 1 - E; a <= N + E; a++) {
      if (a >= 0 && a <= N + 1) continue;
      lanes.push({ axis: 'z', at: wx(a) + 0.18, dir: 1 }, { axis: 'z', at: wx(a) - 0.18, dir: -1 },
        { axis: 'x', at: wx(a) - 0.18, dir: 1 }, { axis: 'x', at: wx(a) + 0.18, dir: -1 });
    }
    const lim = wx(N + E) + 1;
    for (let k = 0; k < (lanes.length ? 26 : 0); k++) {
      const lane = pick(rnd, lanes);
      const { g, wheels } = this._carModel(pick(rnd, CAR_COLORS), 1.15);
      g.traverse((o) => { o.castShadow = false; });
      const pos = (rnd() * 2 - 1) * lim;
      if (lane.axis === 'z') { g.position.set(lane.at, 0, pos); g.rotation.y = lane.dir > 0 ? -Math.PI / 2 : Math.PI / 2; }
      else { g.position.set(pos, 0, lane.at); g.rotation.y = lane.dir > 0 ? 0 : Math.PI; }
      g.userData = { lane, wheels, speed: 2.2 + rnd() * 1.8, lim };
      this.scene.add(g); this.traffic.push(g);
    }
  }

  _buildZone(locations) {
    // manzanas de la zona de servicio: edificios emblemáticos junto a cada localización
    this.zoneBuilt = true; clearTimeout(this._zoneTimer);
    const reserved = new Map();
    reserved.set(blockKey(1, 1), { kind: 'base' });
    const entries = Object.entries(locations).sort();
    for (const [id, [x, y]] of entries) {
      const opts = [[x, y], [x - 1, y], [x, y - 1], [x - 1, y - 1]].filter(([i, j]) => i >= 1 && i <= N - 1 && j >= 1 && j <= N - 1 && !reserved.has(blockKey(i, j)));
      if (opts.length) { const [i, j] = opts[0]; reserved.set(blockKey(i, j), { kind: 'loc', id, x, y, i, j }); }
    }
    const rnd = rng(4242);
    for (let i = 1; i <= N - 1; i++) for (let j = 1; j <= N - 1; j++) {
      const type = this._blockType(rnd, true);
      if (reserved.has(blockKey(i, j))) continue;
      this._block(wx(i) + S / 2, wx(j) + S / 2, type, rnd);
    }
    this._flushLists();
    for (const v of reserved.values()) {
      if (v.kind === 'base') this._makeDepot();
      else { const g = this._makeLandmark(v); this.scene.add(g); this.locs.set(v.id, g); }
    }
    // localizaciones sin manzana libre: solo la parada
    for (const [id, [x, y]] of entries) if (!this.locs.has(id)) { const g = this._makeLandmark({ id, x, y }); this.scene.add(g); this.locs.set(id, g); }
  }

  _makeLandmark({ id, x, y, i, j }) {
    const g = new THREE.Group(); const idx = id.charCodeAt(0) - 65;
    // parada pintada en el cruce
    const pad = new THREE.Mesh(new THREE.PlaneGeometry(ROAD, ROAD).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ map: padTex(id, '#2563eb'), transparent: true }));
    pad.position.copy(toWorld(x, y, 0.02)); pad.receiveShadow = true; g.add(pad);
    let top = toWorld(x, y, 1.2);
    if (i != null) {
      const cx = wx(i) + S / 2, cz = wx(j) + S / 2;
      const side = new THREE.Mesh(new THREE.BoxGeometry(B, 0.12, B), std(0xdbeafe)); side.position.set(cx, 0.06, cz); side.receiveShadow = true; g.add(side);
      const h = 1.5 + (idx * 7 % 10) / 10 * 1.3;
      const body = new THREE.Mesh(new RoundedBoxGeometry(0.92, h, 0.92, 2, 0.05), std(WALLS[(idx * 5) % WALLS.length], { map: this.winTex }));
      body.position.set(cx, 0.12 + h / 2, cz); body.castShadow = true; body.receiveShadow = true; g.add(body);
      const roof = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.1, 1.0), std(ROOFS[idx % ROOFS.length])); roof.position.set(cx, 0.12 + h + 0.05, cz); roof.castShadow = true; g.add(roof);
      // marquesina azul hacia el cruce
      const dx = Math.sign(wx(x) - cx), dz = Math.sign(wx(y) - cz);
      const awn = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.05, 0.5), std(0x2563eb)); awn.position.set(cx + dx * 0.36, 0.5, cz + dz * 0.36); awn.castShadow = true; g.add(awn);
      top = new THREE.Vector3(cx, 0.12 + h + 0.7, cz);
      for (const m of [body, roof, awn]) m.userData.pick = g;
    }
    pad.userData.pick = g;
    const label = makeLabel(id, '#2563eb', '#ffffff', 1.1); label.position.copy(top); g.add(label);
    g.userData = { kind: 'loc', id, label, baseY: top.y, phase: Math.random() * 6 };
    return g;
  }

  _makeDepot() {
    const g = new THREE.Group(); const cx = wx(1) + S / 2, cz = wx(1) + S / 2;
    const side = new THREE.Mesh(new THREE.BoxGeometry(B, 0.12, B), std(0xede9fe)); side.position.set(cx, 0.06, cz); g.add(side);
    const body = new THREE.Mesh(new RoundedBoxGeometry(1.0, 0.6, 0.9, 2, 0.05), std(0xc4b5fd)); body.position.set(cx, 0.42, cz); body.castShadow = true; g.add(body);
    const roof = new THREE.Mesh(new THREE.BoxGeometry(1.08, 0.08, 0.98), std(0x7c3aed)); roof.position.set(cx, 0.76, cz); roof.castShadow = true; g.add(roof);
    for (const ox of [-0.25, 0.25]) { const door = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.38, 0.02), std(0xf5f3ff)); door.position.set(cx + ox, 0.32, cz - 0.46); g.add(door); }
    const pad = new THREE.Mesh(new THREE.PlaneGeometry(ROAD, ROAD).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ map: padTex('BASE', '#7c3aed'), transparent: true }));
    pad.position.copy(toWorld(1, 1, 0.02)); g.add(pad);
    const lbl = makeLabel('BASE', '#7c3aed', '#ffffff', 0.6, { font: 50 }); lbl.position.set(cx, 1.4, cz); g.add(lbl);
    this.scene.add(g);
  }

  _buildSnow() {
    const n = 5000; const pos = new Float32Array(n * 3); this.snowSpeed = new Float32Array(n);
    for (let i = 0; i < n; i++) { pos[i * 3] = (Math.random() * 2 - 1) * 34; pos[i * 3 + 1] = Math.random() * 26; pos[i * 3 + 2] = (Math.random() * 2 - 1) * 34; this.snowSpeed[i] = 1 + Math.random() * 1.6; }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.snow = new THREE.Points(g, new THREE.PointsMaterial({ color: 0xffffff, size: 0.3, map: this.dot, transparent: true, opacity: 0, depthWrite: false, alphaTest: 0.05 }));
    this.snow.visible = false; this.scene.add(this.snow);
  }

  // ============================================================ entidades
  _carModel(color, scale = 1) {
    const g = new THREE.Group();
    const body = new THREE.Mesh(new RoundedBoxGeometry(0.66, 0.2, 0.38, 2, 0.07), std(color, { roughness: 0.35, metalness: 0.15 }));
    body.position.y = 0.2; body.castShadow = true;
    const cabin = new THREE.Mesh(new RoundedBoxGeometry(0.36, 0.17, 0.32, 2, 0.06), std(0xa5d8ff, { roughness: 0.1, metalness: 0.3 }));
    cabin.position.set(-0.04, 0.36, 0); cabin.castShadow = true;
    const wg = new THREE.CylinderGeometry(0.085, 0.085, 0.07, 14); wg.rotateX(Math.PI / 2);
    const wm = std(0x1f2937, { roughness: 0.9 }); const hub = std(0xe5e7eb);
    const wheels = [];
    for (const [x, z] of [[0.2, 0.18], [0.2, -0.18], [-0.2, 0.18], [-0.2, -0.18]]) {
      const w = new THREE.Mesh(wg, wm); w.position.set(x, 0.1, z); g.add(w); wheels.push(w);
      const h = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.075, 10).rotateX(Math.PI / 2), hub); h.position.copy(w.position); g.add(h);
    }
    const lights = std(0xfff7cc, { emissive: 0xfff3b0, emissiveIntensity: 0.6 });
    for (const z of [0.11, -0.11]) { const l = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.05, 0.07), lights); l.position.set(0.335, 0.22, z); g.add(l); }
    g.add(body, cabin); g.scale.setScalar(scale);
    return { g, body, cabin, wheels };
  }

  _makeCustomer(id) {
    const g = new THREE.Group(); const person = new THREE.Group(); g.add(person);
    const shirt = std(0xfacc15), skin = std(0xffd0a8), pants = std(0x1e3a8a), hair = std([0x3f2a1d, 0x111827, 0xb45309, 0x7c2d12][id.charCodeAt(0) % 4]);
    for (const x of [-0.045, 0.045]) { const l = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.17, 0.06), pants); l.position.set(x, 0.09, 0); l.castShadow = true; person.add(l); }
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.085, 0.1, 4, 10), shirt); body.position.y = 0.28; body.castShadow = true; person.add(body);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.075, 16, 12), skin); head.position.y = 0.46; head.castShadow = true; person.add(head);
    const hairM = new THREE.Mesh(new THREE.SphereGeometry(0.079, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), hair); hairM.position.y = 0.47; person.add(hairM);
    const arm = new THREE.Group(); arm.position.set(0.1, 0.35, 0);
    const armM = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.16, 0.04), shirt); armM.position.y = -0.07; arm.add(armM); person.add(arm);
    const arm2 = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.16, 0.04), shirt); arm2.position.set(-0.1, 0.28, 0); person.add(arm2);
    const hail = new THREE.Mesh(new THREE.RingGeometry(0.22, 0.27, 40), new THREE.MeshBasicMaterial({ color: 0xf59e0b, transparent: true, side: THREE.DoubleSide, depthWrite: false }));
    hail.rotation.x = -Math.PI / 2; hail.position.y = 0.02; person.add(hail);
    const label = makeLabel(id, '#facc15', '#422006', 0.34); label.position.y = 0.8; person.add(label);
    person.position.set(0.26, 0.075, 0.26); // esquina de la acera junto al cruce
    g.userData = { kind: 'cust', id, label, hail, arm, person, phase: Math.random() * 6, target: new THREE.Vector3(), alpha: 0 };
    for (const m of [body, head]) m.userData.pick = g;
    g.scale.setScalar(0.001);
    return g;
  }

  _makeTaxi(id) {
    const g = new THREE.Group();
    const { g: car, body, cabin, wheels } = this._carModel(STATE.red);
    g.add(car);
    const sign = new THREE.Mesh(new RoundedBoxGeometry(0.2, 0.07, 0.1, 2, 0.02), std(0xfacc15, { emissive: 0xfacc15, emissiveIntensity: 0.25 }));
    sign.position.set(-0.04, 0.48, 0); car.add(sign);
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.4, 0.48, 40), new THREE.MeshBasicMaterial({ color: STATE.red, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false }));
    ring.rotation.x = -Math.PI / 2; ring.position.y = 0.02; g.add(ring);
    const label = makeLabel(String(id), '#ef4444', '#ffffff', 0.5); label.position.y = 0.85; g.add(label);
    const tRing = new THREE.Mesh(new THREE.RingGeometry(0.42, 0.56, 48), new THREE.MeshBasicMaterial({ color: STATE.green, transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthWrite: false }));
    tRing.rotation.x = -Math.PI / 2; tRing.visible = false; this.scene.add(tRing);
    const route = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial({ color: STATE.green, size: 0.3, map: this.dot, transparent: true, alphaTest: 0.1, depthWrite: false }));
    this.scene.add(route);
    g.userData = { kind: 'taxi', id, car, paint: body.material, ring, label, wheels, tRing, route, heading: 0,
      path: [], cell: null, final: new THREE.Vector3(), pop: 1, color: new THREE.Color(STATE.red), routeKey: '' };
    body.userData.pick = g; cabin.userData.pick = g;
    return g;
  }

  // =============================================================== update
  update(snap) {
    if (!snap) return;
    const locations = snap.locations || {};
    if (!this.zoneBuilt && Object.keys(locations).length) this._buildZone(locations);

    const seenC = new Set();
    for (const c of snap.customers || []) {
      if (c.onboard || c.visible === false) continue;
      seenC.add(c.id);
      let g = this.customers.get(c.id);
      const t = toWorld(c.x, c.y);
      if (!g) { g = this._makeCustomer(c.id); g.position.copy(t); this.scene.add(g); this.customers.set(c.id, g); }
      const u = g.userData;
      if (g.position.distanceTo(t) > S * 2.5) g.position.copy(t);
      u.target.copy(t); u.waiting = c.state === 'ASSIGNED'; u.data = c; u.dead = false;
    }
    for (const [id, g] of this.customers) if (!seenC.has(id)) g.userData.dead = true;

    const seenT = new Set(); const perCell = new Map();
    for (const t of snap.taxis || []) { const k = `${t.x},${t.y}`; perCell.set(k, [...(perCell.get(k) || []), t.id]); }
    const OFF = [[0, 0], [-0.2, -0.2], [0.2, 0.2], [0.2, -0.2], [-0.2, 0.2]];
    for (const t of snap.taxis || []) {
      seenT.add(t.id);
      const same = perCell.get(`${t.x},${t.y}`);
      const o = same.length > 1 ? OFF[(same.indexOf(t.id) + 1) % OFF.length] : OFF[0];
      let g = this.taxis.get(t.id);
      const fin = toWorld(t.x, t.y).add(new THREE.Vector3(o[0], 0, o[1]));
      if (!g) { g = this._makeTaxi(t.id); g.position.copy(fin); g.userData.pop = 0; g.userData.cell = [t.x, t.y]; this.scene.add(g); this.taxis.set(t.id, g); }
      const u = g.userData; u.dead = false; u.data = t;
      const [px, py] = u.cell || [t.x, t.y];
      if (px !== t.x || py !== t.y) {
        const rx = t.x - px, ry = t.y - py;
        if (Math.abs(rx) > 1 || Math.abs(ry) > 1) { u.path = []; g.position.copy(fin); u.pop = 0.15; }   // cruce del borde
        else if (rx && ry) u.path.push(toWorld(px + rx, py), fin.clone());                                // diagonal: en L por la calle
        else u.path.push(fin.clone());
        u.cell = [t.x, t.y];
      } else if (!u.path.length && !u.final.equals(fin)) u.path.push(fin.clone());
      u.final.copy(fin);
      const green = t.color === 'green';
      u.color.setHex(green ? STATE.green : STATE.red);
      setLabel(u.label, `${t.id}${t.customer || ''}`, green ? '#16a34a' : '#dc2626', '#ffffff');
      const key = `${t.x},${t.y}>${t.target}`;
      if (t.target) {
        const col = JOB_COLOR[t.job] || STATE.green;
        u.tRing.visible = true; u.tRing.position.copy(toWorld(t.target[0], t.target[1], 0.04)); u.tRing.material.color.setHex(col);
        if (key !== u.routeKey) {
          const pts = []; let p = [t.x, t.y]; let guard = 0;
          while ((p[0] !== t.target[0] || p[1] !== t.target[1]) && guard++ < 25) {
            const n = stepTowards(p, t.target);
            const dx = n[0] - p[0], dy = n[1] - p[1];
            if (dx && dy && Math.abs(dx) === 1 && Math.abs(dy) === 1) { const c = toWorld(p[0] + dx, p[1], 0.06); pts.push(c.x, c.y, c.z); }
            const v = toWorld(n[0], n[1], 0.06); pts.push(v.x, v.y, v.z); p = n;
          }
          u.route.geometry.dispose(); u.route.geometry = new THREE.BufferGeometry();
          u.route.geometry.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
        }
        u.route.visible = true; u.route.material.color.setHex(col); u.route.material.opacity = green ? 1 : 0.5;
      } else { u.tRing.visible = false; u.route.visible = false; }
      u.routeKey = key;
    }
    for (const [id, g] of this.taxis) if (!seenT.has(id)) g.userData.dead = true;
    this.snowOn = !!(snap.ctc && snap.ctc.status === 'KO');
    if (this.snowOn) this.snow.visible = true;
  }

  setFollow(id) { this.followId = id; if (id != null) this.setView('follow'); }

  setView(view, instant = false) {
    this.view = view; const ctl = this.controls;
    ctl.autoRotate = view === 'orbit'; ctl.enabled = view !== 'follow';
    const presets = { iso: [3, 35, 33], top: [0.01, 44, 1], orbit: [24, 18, 24] };
    if (presets[view]) {
      const to = new THREE.Vector3(...presets[view]);
      if (instant) { this.camera.position.copy(to); ctl.target.set(0, 0, 0); ctl.update(); }
      else this.camTween = { from: this.camera.position.clone(), to, fromT: ctl.target.clone(), toT: new THREE.Vector3(), t: 0 };
    }
  }

  // ================================================================ bucle
  _loop() {
    this.raf = requestAnimationFrame(this._loop);
    const dt = Math.min(this.clock.getDelta(), 0.1); const t = this.clock.elapsedTime;
    const k = 1 - Math.exp(-dt * 4.2);

    for (const c of this.clouds) { c.position.x += c.userData.speed * dt; if (c.position.x > 110) c.position.x = -110; }
    for (const car of this.traffic) {
      const u = car.userData; const ax = u.lane.axis;
      car.position[ax] += u.lane.dir * u.speed * dt;
      if (car.position[ax] > u.lim) car.position[ax] = -u.lim; if (car.position[ax] < -u.lim) car.position[ax] = u.lim;
      for (const w of u.wheels) w.rotation.z -= u.speed * dt * 8;
    }
    for (const g of this.locs.values()) { const u = g.userData; u.label.position.y = u.baseY + Math.sin(t * 1.8 + u.phase) * 0.08; }
    for (const [id, g] of this.customers) {
      const u = g.userData;
      g.position.lerp(u.target, k);
      u.alpha += ((u.dead ? 0 : 1) - u.alpha) * Math.min(1, dt * 6);
      g.scale.setScalar(Math.max(0.001, u.alpha * 1.6));
      if (u.dead && u.alpha < 0.02) { this.scene.remove(g); this._disposeTree(g); this.customers.delete(id); continue; }
      u.person.position.y = 0.075 + Math.abs(Math.sin(t * 3 + u.phase)) * (u.waiting ? 0.05 : 0.012);
      u.arm.rotation.z = u.waiting ? Math.PI * 0.85 + Math.sin(t * 9) * 0.35 : 0.1;
      u.hail.visible = !!u.waiting;
      if (u.waiting) { const s = 1 + ((t * 1.2 + u.phase) % 1) * 0.8; u.hail.scale.setScalar(s); u.hail.material.opacity = 1 - (s - 1) / 0.8; }
    }
    for (const [id, g] of this.taxis) {
      const u = g.userData;
      // avanzar por la ruta en calles (velocidad adaptada para no acumular retraso)
      let moving = false;
      if (u.path.length) {
        let remaining = g.position.distanceTo(u.path[0]);
        for (let p = 1; p < u.path.length; p++) remaining += u.path[p - 1].distanceTo(u.path[p]);
        let step = Math.max(2.4, remaining / 0.85) * dt;
        while (step > 0 && u.path.length) {
          const to = u.path[0]; const d = g.position.distanceTo(to);
          const dir = to.clone().sub(g.position);
          if (dir.lengthSq() > 1e-6) { u.headingTarget = Math.atan2(-dir.z, dir.x); moving = true; }
          if (d <= step) { g.position.copy(to); u.path.shift(); step -= d; } else { g.position.add(dir.normalize().multiplyScalar(step)); step = 0; }
        }
      }
      if (u.headingTarget != null) {
        let dh = u.headingTarget - u.heading; dh = Math.atan2(Math.sin(dh), Math.cos(dh));
        u.heading += dh * Math.min(1, dt * 10); u.car.rotation.y = u.heading;
      }
      if (moving) for (const w of u.wheels) w.rotation.z -= dt * 20;
      u.car.position.y = moving ? Math.abs(Math.sin(t * 18)) * 0.012 : 0;
      u.paint.color.lerp(u.color, Math.min(1, dt * 5));
      u.ring.material.color.copy(u.paint.color);
      u.ring.scale.setScalar(u.data && u.data.color === 'green' ? 1 + Math.sin(t * 6) * 0.06 : 1);
      u.pop += ((u.dead ? 0 : 1) - u.pop) * Math.min(1, dt * 7);
      g.scale.setScalar(Math.max(0.001, u.pop * 1.8));
      if (u.tRing.visible) { u.tRing.rotation.z += dt; u.tRing.scale.setScalar(1 + Math.sin(t * 4) * 0.08); }
      if (u.dead && u.pop < 0.02) {
        for (const o of [g, u.tRing, u.route]) { this.scene.remove(o); this._disposeTree(o); }
        this.taxis.delete(id);
      }
    }
    // clima: nieve, cielo gris y suelo nevado cuando el CTC da KO
    this.snowLevel += ((this.snowOn ? 1 : 0) - this.snowLevel) * Math.min(1, dt * 1.2);
    const sl = this.snowLevel;
    this.scene.background = sl > 0.5 ? this.skySnow : this.skyDay;
    this.scene.fog.color.setHex(0xdff2ff).lerp(new THREE.Color(0xe5e9ef), sl);
    this.sun.intensity = 2.3 - sl * 1.2; this.hemi.intensity = 1.15 + sl * 0.2;
    this.grassMat.color.setHex(0x8bd46a).lerp(new THREE.Color(0xf1f5f9), sl);
    if (this.snow.visible) {
      this.snow.material.opacity = sl;
      const p = this.snow.geometry.attributes.position.array;
      for (let i = 0; i < this.snowSpeed.length; i++) {
        p[i * 3 + 1] -= this.snowSpeed[i] * dt; p[i * 3] += Math.sin(t + i) * dt * 0.25;
        if (p[i * 3 + 1] < 0) p[i * 3 + 1] = 26;
      }
      this.snow.geometry.attributes.position.needsUpdate = true;
      if (!this.snowOn && sl < 0.01) this.snow.visible = false;
    }
    // cámara
    if (this.camTween) {
      const tw = this.camTween; tw.t = Math.min(1, tw.t + dt * 1.4); const e = 1 - Math.pow(1 - tw.t, 3);
      this.camera.position.lerpVectors(tw.from, tw.to, e); this.controls.target.lerpVectors(tw.fromT, tw.toT, e);
      if (tw.t >= 1) this.camTween = null;
    }
    if (this.view === 'follow') {
      const g = this.taxis.get(this.followId);
      if (g) {
        const h = g.userData.heading;
        this.camera.position.lerp(g.position.clone().add(new THREE.Vector3(-Math.cos(h) * 6, 4.6, Math.sin(h) * 6)), Math.min(1, dt * 2.5));
        this.controls.target.lerp(g.position.clone().add(new THREE.Vector3(0, 0.4, 0)), Math.min(1, dt * 4));
      } else {
        this.camera.position.lerp(new THREE.Vector3(3, 35, 33), Math.min(1, dt * 1.5)); this.controls.target.lerp(new THREE.Vector3(), Math.min(1, dt * 2));
      }
    }
    this.controls.update();
    this._hover();
    this.renderer.render(this.scene, this.camera);
  }

  // ========================================================= interacción
  _bindPointer() {
    const el = this.renderer.domElement;
    this._onMove = (e) => { const r = el.getBoundingClientRect();
      this.pointer.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1); this.pointerPx = [e.clientX - r.left, e.clientY - r.top]; };
    this._onLeave = () => { this.pointer.set(-9, -9); if (this.onHover) this.onHover(null); };
    this._onClick = () => { if (this.hovered && this.onPick) this.onPick(this.hovered.userData); };
    el.addEventListener('pointermove', this._onMove); el.addEventListener('pointerleave', this._onLeave); el.addEventListener('click', this._onClick);
  }

  _hover() {
    if (this.pointer.x < -2) return;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const objs = [];
    for (const m of [...this.taxis.values(), ...this.customers.values(), ...this.locs.values()]) m.traverse((o) => { if (o.isMesh && o.userData.pick) objs.push(o); });
    const hit = this.raycaster.intersectObjects(objs, false)[0];
    const g = hit ? hit.object.userData.pick : null;
    this.hovered = g; this.renderer.domElement.style.cursor = g ? 'pointer' : 'grab';
    if (this.onHover) this.onHover(g ? g.userData : null, this.pointerPx);
  }

  _resize() {
    const w = this.container.clientWidth, h = this.container.clientHeight; if (!w || !h) return;
    this.renderer.setSize(w, h, false); this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
  }

  _disposeTree(o) {
    o.traverse((n) => {
      if (n.geometry) n.geometry.dispose();
      if (n.material) { const m = n.material; if (m.map && m.map !== this.dot && m.map !== this.winTex) m.map.dispose(); m.dispose(); }
    });
  }

  dispose() {
    cancelAnimationFrame(this.raf); clearTimeout(this._zoneTimer); this.ro.disconnect();
    const el = this.renderer.domElement;
    el.removeEventListener('pointermove', this._onMove); el.removeEventListener('pointerleave', this._onLeave); el.removeEventListener('click', this._onClick);
    this.controls.dispose(); this._disposeTree(this.scene); this.renderer.dispose(); el.remove();
  }
}

export function webglAvailable() {
  try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')); } catch { return false; }
}
