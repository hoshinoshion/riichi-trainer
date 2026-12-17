// The 3D table (setting S.view = '3d'): the same game drawn as a lit WebGL scene seen from your seat, with
// three.js (vendor/three.min.js, built by tools/three.js) loaded only when the 3D table is first switched on.
// Browser only, and purely a view: it reads G and UI and never changes them, so the 2D table, saves, seeded games
// and tests are untouched. Your hand, the action buttons and the seat plates stay HTML on top of or below it.
//
// Every one of the 136 tiles is one mesh, keyed by its id, so a tile that changes place (hand → pond, pond → meld,
// a dora indicator turning over) glides there instead of popping. Tiles that are in no visible place (the wall,
// your own hand and melds, which the HTML shows) are hidden.

/** @type {any} */
let THREE = null;
const V3 = {
  on: false, // the 3D table is showing
  loading: null, // the import() of three.js while it loads
  /** @type {any} */ r: null, // WebGLRenderer, scene, camera and the scene's fixed parts
  /** @type {any} */ scene: null,
  /** @type {any} */ cam: null,
  /** @type {any} */ parts: null,
  tiles: new Map(), // id → { g: Group, body, back, face, pose, from, t0 }
  theme: '',
  consoleKey: '',
  queued: false,
  animating: false,
  w: 0,
  h: 0
};
// Tile size in table units: width, length and thickness (a real tile is about 26 × 35 × 20 mm), and the gap
// between neighbours. The back layer is the coloured part of the thickness.
const TW = 1,
  TH = 1.36,
  TD = 0.78,
  TB = 0.3,
  GAP = 0.04,
  STEP = TW + GAP;
// Layout, in a seat's own frame (x to the player's right, z toward the player, y up): the centre console, the
// pond's first row, the concealed hand and the melds. Half the table's width is TABLE.
const CONSOLE = 6.6,
  POND_Z = CONSOLE / 2 + 0.3,
  HAND_Z = 9.6,
  MELD_Z = 10.15,
  MELD_X = 10.9,
  TABLE = 12.2;
const MOVE_MS = 320;

// ===================== Switching =====================
function view3dWanted() {
  return S.view === '3d';
}
async function setView3d(on) {
  const table = $('.table');
  if (!on) {
    V3.on = false;
    table.classList.remove('v3d');
    updateViewButton();
    return;
  }
  try {
    await load3d();
  } catch (e) {
    // No WebGL (or the file could not load): stay on the 2D table and say why.
    S.view = '2d';
    saveS();
    V3.on = false;
    table.classList.remove('v3d');
    updateViewButton();
    if (G) {
      log('no3d', {});
      render();
    }
    return;
  }
  if (!view3dWanted()) return; // switched back while loading
  V3.on = true;
  table.classList.add('v3d');
  updateViewButton();
  V3.tiles.forEach(m => (m.pose = null)); // everything appears where it is now, without flying in
  resize3d();
  queue3d();
}
async function load3d() {
  if (V3.r) return;
  if (!V3.loading) {
    const url = new URL('vendor/three.min.js', document.baseURI).href;
    V3.loading = import(url);
  }
  THREE = await V3.loading;
  if (V3.r) return;
  const canvas = document.createElement('canvas');
  canvas.className = 'table3d';
  canvas.setAttribute('aria-hidden', 'true');
  const r = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
  r.outputColorSpace = THREE.SRGBColorSpace;
  r.shadowMap.enabled = true;
  r.shadowMap.type = THREE.PCFSoftShadowMap;
  V3.r = r;
  $('.table').prepend(canvas);
  buildScene();
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => V3.on && resize3d()).observe($('.table'));
}
function updateViewButton() {
  const b = $('#btnView');
  if (!b) return;
  const is3d = S.view === '3d';
  b.querySelector('span').textContent = is3d ? '3D' : '2D';
  b.setAttribute('aria-pressed', String(is3d));
  b.title = t(is3d ? 'view.to2d' : 'view.to3d');
  b.setAttribute('aria-label', b.title);
  const sel = $('#optView');
  if (sel) sel.value = S.view;
}

// ===================== Scene =====================
// A canvas of a fixed size: a texture keeps the size it was first uploaded with, so canvases are never resized.
function canvasOf(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}
const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
function buildScene() {
  const scene = new THREE.Scene();
  V3.scene = scene;
  V3.cam = new THREE.PerspectiveCamera(30, 1, 1, 200);
  const hemi = new THREE.HemisphereLight(0xffffff, 0x404040, 1.6);
  scene.add(hemi);
  // The lamp above the table, a little to your left and behind you: tiles cast short shadows toward the centre.
  const sun = new THREE.DirectionalLight(0xffffff, 1.9);
  sun.position.set(-7, 24, 12);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -15, right: 15, top: 15, bottom: -15, near: 1, far: 60 });
  sun.shadow.bias = -0.0008;
  sun.shadow.radius = 3;
  scene.add(sun);

  const mat = {
    felt: new THREE.MeshStandardMaterial({ roughness: 0.95 }),
    rail: new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0.05 }),
    consoleTop: new THREE.MeshStandardMaterial({ roughness: 0.6 }),
    ivory: new THREE.MeshStandardMaterial({ roughness: 0.38 }),
    same: new THREE.MeshStandardMaterial({ roughness: 0.38 }),
    back: new THREE.MeshStandardMaterial({ roughness: 0.42 }),
    face: new THREE.MeshStandardMaterial({ roughness: 0.4, transparent: true, polygonOffset: true }),
    stick: new THREE.MeshStandardMaterial({ roughness: 0.5 }),
    dot: new THREE.MeshStandardMaterial({ roughness: 0.5 }),
    mark: new THREE.MeshStandardMaterial({ roughness: 0.4, emissiveIntensity: 0.35 })
  };
  mat.face.polygonOffsetFactor = -2;
  mat.face.polygonOffsetUnits = -2;

  // Felt, with a soft light pool in the middle (a canvas gradient), and a raised rail around it.
  const feltTex = new THREE.CanvasTexture(canvasOf(512, 512));
  feltTex.colorSpace = THREE.SRGBColorSpace;
  mat.felt.map = feltTex;
  const felt = new THREE.Mesh(new THREE.PlaneGeometry(TABLE * 2, TABLE * 2), mat.felt);
  felt.rotation.x = -Math.PI / 2;
  felt.receiveShadow = true;
  scene.add(felt);
  for (let p = 0; p < 4; p++) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(TABLE * 2 + 1.6, 0.7, 0.8), mat.rail);
    const a = (p * Math.PI) / 2;
    rail.position.set(Math.sin(a) * (TABLE + 0.4), 0.35, Math.cos(a) * (TABLE + 0.4));
    rail.rotation.y = a;
    rail.castShadow = rail.receiveShadow = true;
    scene.add(rail);
  }
  // The centre console: seat winds, scores, the round and the wall count are painted on its top (a canvas).
  const conTex = new THREE.CanvasTexture(canvasOf(1024, 1024));
  conTex.colorSpace = THREE.SRGBColorSpace;
  conTex.anisotropy = 4;
  mat.consoleTop.map = conTex;
  const con = new THREE.Mesh(new THREE.BoxGeometry(CONSOLE, 0.34, CONSOLE), [
    mat.rail,
    mat.rail,
    mat.consoleTop,
    mat.rail,
    mat.rail,
    mat.rail
  ]);
  con.position.y = 0.17;
  con.castShadow = con.receiveShadow = true;
  scene.add(con);
  // Riichi sticks, one per seat, lying on the console in front of that player.
  const sticks = [0, 1, 2, 3].map(p => {
    const g = new THREE.Group();
    const s = new THREE.Mesh(new THREE.BoxGeometry(3.0, 0.08, 0.24), mat.stick);
    const d = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.02, 20), mat.dot);
    d.position.y = 0.045;
    s.castShadow = true;
    g.add(s, d);
    place(g, { p, x: 0, y: 0.38, z: CONSOLE / 2 - 0.5 });
    g.visible = false;
    scene.add(g);
    return g;
  });
  // The latest discard: a small pointer standing over it.
  const mark = new THREE.Mesh(new THREE.ConeGeometry(0.2, 0.42, 4), mat.mark);
  mark.rotation.x = Math.PI;
  mark.visible = false;
  scene.add(mark);

  // Tile geometry, built lying face up with its origin at the bottom centre and its top toward -z: the coloured
  // back layer underneath, the ivory body above it, the printed face on top (one plane per face in an atlas).
  const block = (depth, y0) => {
    const s = new THREE.Shape(),
      w = TW / 2 - 0.07,
      h = TH / 2 - 0.07,
      c = 0.1;
    s.moveTo(-w + c, -h);
    s.lineTo(w - c, -h);
    s.quadraticCurveTo(w, -h, w, -h + c);
    s.lineTo(w, h - c);
    s.quadraticCurveTo(w, h, w - c, h);
    s.lineTo(-w + c, h);
    s.quadraticCurveTo(-w, h, -w, h - c);
    s.lineTo(-w, -h + c);
    s.quadraticCurveTo(-w, -h, -w + c, -h);
    const g = new THREE.ExtrudeGeometry(s, {
      depth: depth - 0.14,
      bevelEnabled: true,
      bevelThickness: 0.07,
      bevelSize: 0.07,
      bevelSegments: 3,
      curveSegments: 4
    });
    g.rotateX(-Math.PI / 2);
    g.translate(0, y0 + 0.07, 0);
    return g;
  };
  const geo = { back: block(TB, 0), body: block(TD - TB, TB - 0.02), faces: [] };
  const atlas = canvasOf(ATLAS.cols * ATLAS.cw, ATLAS.rows * ATLAS.ch);
  const atlasTex = new THREE.CanvasTexture(atlas);
  atlasTex.colorSpace = THREE.SRGBColorSpace;
  atlasTex.anisotropy = 8;
  mat.face.map = atlasTex;
  for (let k = 0; k < ATLAS.n; k++) {
    const g = new THREE.PlaneGeometry(TW * 0.84, TH * 0.84);
    const col = k % ATLAS.cols,
      row = Math.floor(k / ATLAS.cols),
      uv = g.attributes.uv;
    for (let i = 0; i < uv.count; i++)
      uv.setXY(i, (col + uv.getX(i)) / ATLAS.cols, 1 - (row + 1 - uv.getY(i)) / ATLAS.rows);
    g.rotateX(-Math.PI / 2);
    g.translate(0, TD + 0.003, 0);
    geo.faces.push(g);
  }
  V3.parts = { mat, geo, felt: feltTex, con: conTex, atlas, atlasTex, sticks, mark, sun };
}

// Faces: the same SVGs as the 2D tiles (render.js face()), drawn once per theme into one atlas texture.
// 34 tile types, then the three red fives.
const ATLAS = { cols: 8, rows: 5, n: 37, cw: 150, ch: 200 };
const atlasIndex = (ty, red) => (red ? 34 + (ty - 4) / 9 : ty);
function paintAtlas() {
  const P = V3.parts,
    c = P.atlas;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, c.width, c.height);
  const ink = {
    h: css('--ivory'),
    gi: css('--t-ink'),
    gr: css('--t-red'),
    gg: css('--t-green'),
    gb: css('--t-blue')
  };
  const style = `<style>.h{fill:${ink.h}}.hs{stroke:${ink.h}}.gi{fill:${ink.gi}}.gr{fill:${ink.gr}}.gg{fill:${ink.gg}}.gb{stroke:${ink.gb}}</style>`;
  const jobs = [];
  for (let k = 0; k < ATLAS.n; k++) {
    const ty = k < 34 ? k : 4 + (k - 34) * 9,
      svg = face(ty, k >= 34)
        .replace('<svg ', `<svg xmlns="http://www.w3.org/2000/svg" width="${ATLAS.cw}" height="${ATLAS.ch}" `)
        .replace('aria-hidden="true">', `aria-hidden="true">${style}`);
    const img = new Image();
    jobs.push(
      new Promise(res => {
        img.onload = () => {
          ctx.drawImage(img, (k % ATLAS.cols) * ATLAS.cw, Math.floor(k / ATLAS.cols) * ATLAS.ch, ATLAS.cw, ATLAS.ch);
          res(null);
        };
        img.onerror = () => res(null);
      })
    );
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }
  Promise.all(jobs).then(() => {
    P.atlasTex.needsUpdate = true;
    draw3d();
  });
}
// Colours come from the theme's tokens (css/style.css: --felt3d, --rail3d, --console3d and the tile tokens).
function applyTheme3d() {
  const theme = document.documentElement.getAttribute('data-theme') || '';
  if (theme === V3.theme) return;
  V3.theme = theme;
  V3.consoleKey = '';
  const { mat } = V3.parts,
    col = v => new THREE.Color(v || '#888');
  mat.rail.color = col(css('--rail3d'));
  mat.ivory.color = col(css('--ivory'));
  mat.back.color = col(css('--back'));
  mat.same.color = col(css('--ivory')).lerp(col(css('--gold')), 0.5);
  mat.same.emissive = col(css('--gold'));
  mat.same.emissiveIntensity = 0.18;
  mat.stick.color = col(css('--stick'));
  mat.dot.color = col(css('--t-red'));
  mat.mark.color = col(css('--gold'));
  mat.mark.emissive = col(css('--gold'));
  mat.felt.color = new THREE.Color(0xffffff);
  mat.consoleTop.color = new THREE.Color(0xffffff);
  // The felt: the theme's colour, lighter under the lamp and darker toward the rail, with a fine grain.
  const c = V3.parts.felt.image,
    n = c.width;
  const ctx = c.getContext('2d'),
    base = col(css('--felt3d')),
    hi = base.clone().lerp(new THREE.Color(0xffffff), 0.12),
    lo = base.clone().lerp(new THREE.Color(0x000000), 0.35);
  const grd = ctx.createRadialGradient(n / 2, n / 2, n * 0.05, n / 2, n / 2, n * 0.72);
  grd.addColorStop(0, '#' + hi.getHexString());
  grd.addColorStop(0.55, '#' + base.getHexString());
  grd.addColorStop(1, '#' + lo.getHexString());
  ctx.fillStyle = grd;
  ctx.fillRect(0, 0, n, n);
  let x = 7;
  const img = ctx.getImageData(0, 0, n, n),
    d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    x = (x * 16807) % 2147483647; // fixed tiny generator: grain only, never the game's rand()
    const v = (x / 2147483647 - 0.5) * 14;
    d[i] += v;
    d[i + 1] += v;
    d[i + 2] += v;
  }
  ctx.putImageData(img, 0, 0);
  V3.parts.felt.needsUpdate = true;
  paintAtlas();
}

// ===================== Placing =====================
// A pose in seat p's frame: position, tilt (x: 0 lying, π/2 standing toward the player), turn on the table (yaw,
// added to the seat's), roll (π: face down) and scale. toWorld turns it into the table's frame.
function toWorld(q) {
  const a = (q.p * Math.PI) / 2,
    c = Math.cos(a),
    s = Math.sin(a);
  return {
    x: q.x * c + q.z * s,
    y: q.y || 0,
    z: -q.x * s + q.z * c,
    rx: q.rx || 0,
    ry: a + (q.ry || 0),
    rz: q.rz || 0,
    k: q.k || 1
  };
}
function place(obj, q) {
  const w = toWorld(q);
  obj.position.set(w.x, w.y, w.z);
  obj.rotation.set(w.rx, w.ry, w.rz, 'YXZ');
  obj.scale.setScalar(w.k);
}
// Where every visible tile goes now: id → world pose (and the per-tile marks).
function layout() {
  const out = new Map();
  const put = (id, q, extra = {}) => out.set(id, Object.assign(toWorld(q), extra));
  const same = UI.selected != null ? tt(UI.selected) : -1;
  for (let p = 0; p < 4; p++) {
    const pl = G.players[p];
    // Pond: rows of six, the third row running on; a riichi tile lies sideways. Tiles a call took are in the meld.
    let i = 0,
      x = 0,
      sideways = false;
    for (const r of pl.river) {
      if (r.riichi) sideways = true;
      if (r.called) continue;
      const row = Math.min(Math.floor(i / 6), 2);
      if (i === row * 6) x = -3 * STEP;
      const z0 = POND_Z + row * (TH + GAP);
      const yoko = sideways;
      sideways = false;
      const w = yoko ? TH : TW;
      put(
        r.id,
        yoko ? { p, x: x + w / 2, z: z0 + TH - TW / 2, ry: Math.PI / 2 } : { p, x: x + TW / 2, z: z0 + TH / 2 },
        { same: tt(r.id) === same }
      );
      x += w + GAP;
      i++;
    }
    if (p === 0) continue; // your hand and melds are the HTML below the table
    // Melds from the right-hand corner leftward, the called tile sideways on the side it came from.
    let right = MELD_X;
    for (const m of pl.melds) {
      const added = m.type === 'kakan' ? m.ids[3] : null;
      const others = m.ids.filter(id => id !== m.called && id !== added).sort((a, b) => a - b);
      let seq;
      if (m.type === 'ankan')
        seq = [m.ids[0], m.ids[1], m.ids[2], m.ids[3]].map((id, j) => ({ id, down: j % 3 === 0 }));
      else {
        const side = { id: m.called, yoko: true };
        const up = others.map(id => ({ id }));
        seq = m.from === 3 ? [side, ...up] : m.from === 2 ? [up[0], side, ...up.slice(1)] : [...up, side];
      }
      const width = seq.reduce((s, e) => s + (e.yoko ? TH : TW) + GAP, 0);
      let mx = right - width;
      for (const e of seq) {
        const w = e.yoko ? TH : TW,
          extra = { same: tt(e.id) === same && !e.down };
        if (e.yoko) {
          put(e.id, { p, x: mx + w / 2, z: MELD_Z + TH / 2 - TW / 2, ry: Math.PI / 2 }, extra);
          if (added != null)
            put(added, { p, x: mx + w / 2, z: MELD_Z + TH / 2 - TW * 1.5 - GAP, ry: Math.PI / 2 }, extra);
        } else
          put(
            e.id,
            e.down ? { p, x: mx + w / 2, y: TD, z: MELD_Z, rz: Math.PI } : { p, x: mx + w / 2, z: MELD_Z },
            extra
          );
        mx += w + GAP;
      }
      right -= width + 0.25;
    }
    // Concealed hand: standing, backs toward the table, the drawn tile a little apart on the right.
    const drawn = pl.drawn != null && pl.hand.includes(pl.drawn) && pl.hand.length % 3 === 2 ? pl.drawn : null;
    const ids = pl.hand.filter(id => id !== drawn);
    const n = ids.length + (drawn != null ? 1 : 0),
      span = n * STEP + (drawn != null ? 0.3 : 0),
      end = Math.min(span / 2, right - 0.5);
    let hx = end - span;
    for (const id of ids) {
      put(id, { p, x: hx + TW / 2, y: TH / 2, z: HAND_Z, rx: Math.PI / 2 });
      hx += STEP;
    }
    if (drawn != null) put(drawn, { p, x: hx + 0.3 + TW / 2, y: TH / 2, z: HAND_Z, rx: Math.PI / 2 });
  }
  // Dora indicators on the console, small: the revealed ones face up, the rest face down.
  for (let i = 0; i < 5; i++) {
    const id = G.dead[4 + i],
      k = 0.5,
      up = i < G.doraCount;
    if (id == null) continue;
    put(
      id,
      { p: 0, x: (i - 2) * (TW + 0.08) * k, y: 0.34 + (up ? 0 : TD * k), z: 0.12, rz: up ? 0 : Math.PI, k },
      { same: up && tt(id) === same }
    );
  }
  return out;
}

// ===================== Drawing =====================
// Re-render requests (render.js calls onTableDrawn after every redraw of the table) are batched into one frame.
function queue3d() {
  if (!V3.on || V3.queued) return;
  V3.queued = true;
  requestAnimationFrame(() => {
    V3.queued = false;
    sync3d();
  });
}
onTableDrawn = queue3d;
const motion3d = () => !!S.fx && !document.documentElement.classList.contains('reduce-motion');
function tileMesh(id) {
  let m = V3.tiles.get(id);
  if (m) return m;
  const { mat, geo } = V3.parts,
    g = new THREE.Group(),
    back = new THREE.Mesh(geo.back, mat.back),
    body = new THREE.Mesh(geo.body, mat.ivory),
    fc = new THREE.Mesh(geo.faces[0], mat.face);
  back.castShadow = body.castShadow = true;
  back.receiveShadow = body.receiveShadow = true;
  g.add(back, body, fc);
  g.visible = false;
  V3.scene.add(g);
  m = { g, body, face: fc, red: null, pose: null, from: null, t0: 0 };
  V3.tiles.set(id, m);
  return m;
}
function sync3d() {
  if (!V3.on || !G || !V3.parts) return;
  applyTheme3d();
  const want = layout(),
    now = performance.now(),
    anim = motion3d();
  for (let id = 0; id < 136; id++) {
    const q = want.get(id);
    let m = V3.tiles.get(id);
    if (!q) {
      if (m) {
        m.g.visible = false;
        m.pose = null;
      }
      continue;
    }
    m = m || tileMesh(id);
    const red = isAka(id);
    if (m.red !== red) {
      m.red = red;
      m.face.geometry = V3.parts.geo.faces[atlasIndex(tt(id), red)];
    }
    m.body.material = q.same ? V3.parts.mat.same : V3.parts.mat.ivory;
    if (!m.pose) {
      // Appearing: your discard rises from your hand below the table; anything else drops in from just above.
      m.from = anim ? spawnPose(id, q) : null;
      m.t0 = now;
      m.pose = q;
      m.g.visible = true;
      if (!anim) setPose(m.g, q);
    } else if (!samePose(m.pose, q)) {
      m.from = anim ? currentPose(m) : null;
      m.t0 = now;
      m.pose = q;
      if (!anim) setPose(m.g, q);
    }
  }
  // Riichi sticks and the latest-discard pointer.
  const P = V3.parts;
  G.players.forEach((pl, p) => (P.sticks[p].visible = !!pl.riichi));
  P.mark.visible = false;
  if (G.last && G.turn !== -1) {
    const rv = G.players[G.last.p].river,
      r = rv[rv.length - 1],
      q = r && !r.called && want.get(r.id);
    if (q) {
      P.mark.visible = true;
      P.mark.position.set(q.x, TD + 0.75, q.z);
    }
  }
  paintConsole();
  draw3d();
}
const samePose = (a, b) =>
  Math.abs(a.x - b.x) + Math.abs(a.y - b.y) + Math.abs(a.z - b.z) < 1e-4 &&
  Math.abs(a.rx - b.rx) + Math.abs(a.ry - b.ry) + Math.abs(a.rz - b.rz) + Math.abs(a.k - b.k) < 1e-4;
function setPose(g, q) {
  g.position.set(q.x, q.y, q.z);
  g.rotation.set(q.rx, q.ry, q.rz, 'YXZ');
  g.scale.setScalar(q.k);
}
function currentPose(m) {
  const g = m.g;
  return {
    x: g.position.x,
    y: g.position.y,
    z: g.position.z,
    rx: g.rotation.x,
    ry: g.rotation.y,
    rz: g.rotation.z,
    k: g.scale.x
  };
}
function spawnPose(id, q) {
  const own = G.players[0].river.some(r => r.id === id);
  if (own) return Object.assign(toWorld({ p: 0, x: 0, y: 2.2, z: TABLE + 1 }), { rx: -0.5, ry: q.ry, rz: 0, k: 1 });
  return Object.assign({}, q, { y: q.y + 1.4 });
}
// Advance the moves and draw one frame; keeps drawing while anything is still moving.
function draw3d() {
  if (!V3.on || !V3.r) return;
  const now = performance.now();
  let moving = false;
  V3.tiles.forEach(m => {
    if (!m.pose || !m.g.visible) return;
    if (!m.from) return setPose(m.g, m.pose);
    const k = Math.min(1, (now - m.t0) / MOVE_MS),
      e = 1 - Math.pow(1 - k, 3),
      a = m.from,
      b = m.pose,
      lerp = (u, v) => u + (v - u) * e;
    let dy = b.ry - a.ry;
    dy = Math.atan2(Math.sin(dy), Math.cos(dy)); // turn the short way round
    const far = Math.hypot(b.x - a.x, b.z - a.z);
    m.g.position.set(
      lerp(a.x, b.x),
      lerp(a.y, b.y) + Math.sin(Math.PI * e) * Math.min(1.2, far * 0.15),
      lerp(a.z, b.z)
    );
    m.g.rotation.set(lerp(a.rx, b.rx), a.ry + dy * e, lerp(a.rz, b.rz), 'YXZ');
    m.g.scale.setScalar(lerp(a.k, b.k));
    if (k < 1) moving = true;
    else m.from = null;
  });
  V3.r.render(V3.scene, V3.cam);
  if (moving && !V3.animating) {
    V3.animating = true;
    requestAnimationFrame(() => {
      V3.animating = false;
      draw3d();
    });
  }
}
// The console top: each seat's wind (red for the dealer) and score along its edge, a gold line on the edge of the
// player whose turn it is; the round, honba, riichi sticks and the wall count in the middle around the dora.
function paintConsole() {
  const key = JSON.stringify([
    V3.theme,
    LANG,
    G.turn,
    G.dealer,
    G.players.map(p => p.score),
    roundName(),
    G.honba,
    G.kyotaku,
    G.wall.length
  ]);
  if (key === V3.consoleKey) return;
  V3.consoleKey = key;
  const c = V3.parts.con.image,
    n = c.width,
    u = n / CONSOLE;
  const ctx = c.getContext('2d');
  const top = css('--console3d') || '#222',
    gold = css('--gold'),
    text = '#f4f1e8',
    muted = 'rgba(244,241,232,.62)';
  ctx.fillStyle = top;
  ctx.fillRect(0, 0, n, n);
  ctx.strokeStyle = gold;
  ctx.globalAlpha = 0.55;
  ctx.lineWidth = 4;
  ctx.strokeRect(0.25 * u, 0.25 * u, n - 0.5 * u, n - 0.5 * u);
  ctx.globalAlpha = 1;
  const head = css('--f-head') || 'sans-serif',
    tileFont = css('--f-tile') || 'serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let p = 0; p < 4; p++) {
    ctx.save();
    ctx.translate(n / 2, n / 2);
    ctx.rotate((-p * Math.PI) / 2);
    const on = G.turn === p,
      sw = seatOf(p);
    if (on) {
      ctx.fillStyle = gold;
      ctx.shadowColor = gold;
      ctx.shadowBlur = 24;
      ctx.fillRect(-1.7 * u, n / 2 - 0.16 * u, 3.4 * u, 0.08 * u);
      ctx.shadowBlur = 0;
    }
    ctx.font = `800 ${Math.round(0.62 * u)}px ${tileFont}`;
    ctx.fillStyle = sw === 0 ? css('--dealer') || '#e5484d' : on ? gold : text;
    ctx.fillText(WIND_CH[sw], -1.05 * u, 2.2 * u);
    ctx.font = `700 ${Math.round(0.5 * u)}px ${head}`;
    ctx.fillStyle = on ? gold : text;
    ctx.fillText(String(G.players[p].score), 0.35 * u, 2.24 * u);
    ctx.restore();
  }
  ctx.fillStyle = text;
  ctx.font = `800 ${Math.round(0.52 * u)}px ${head}`;
  ctx.fillText(roundName(), n / 2, n / 2 - 0.75 * u);
  // Honba and the riichi deposits (a little stick), then the wall count, under the dora.
  ctx.fillStyle = muted;
  ctx.font = `600 ${Math.round(0.3 * u)}px ${head}`;
  const line = `${t('honba', { n: G.honba })}   ·   `,
    tail = `×${G.kyotaku}`,
    sw = 0.62 * u,
    wl = ctx.measureText(line).width,
    wt = ctx.measureText(tail).width,
    x0 = n / 2 - (wl + sw + 8 + wt) / 2,
    y1 = n / 2 + 1.05 * u;
  ctx.textAlign = 'left';
  ctx.fillText(line, x0, y1);
  ctx.fillStyle = css('--stick') || '#fff';
  ctx.fillRect(x0 + wl, y1 - 0.045 * u, sw, 0.09 * u);
  ctx.fillStyle = css('--t-red') || '#c33';
  ctx.beginPath();
  ctx.arc(x0 + wl + sw / 2, y1, 0.035 * u, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = muted;
  ctx.fillText(tail, x0 + wl + sw + 8, y1);
  ctx.textAlign = 'center';
  ctx.fillText(t('wallLeft', { n: G.wall.length }), n / 2, n / 2 + 1.5 * u);
  V3.parts.con.needsUpdate = true;
}
// The camera sits behind your seat looking down at the table, steeper on a tall narrow screen, and backs off just
// far enough for the whole table (every pond, the opponents' hands and melds) to fit.
function resize3d() {
  if (!V3.r) return;
  const box = $('.table').getBoundingClientRect(),
    w = Math.max(1, Math.round(box.width)),
    h = Math.max(1, Math.round(box.height));
  V3.r.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  V3.r.setSize(w, h, false);
  V3.w = w;
  V3.h = h;
  fitCamera();
  draw3d();
}
function fitCamera() {
  const cam = V3.cam,
    aspect = V3.w / V3.h,
    box = $('.table').getBoundingClientRect(),
    // Room taken by the seat plates above the scene and your seat bar below it, in clip-space units.
    over = Math.max(0, ...['#opp1', '#opp2', '#opp3'].map(s => $(s).getBoundingClientRect().bottom - box.top)),
    under = Math.max(0, box.bottom - $('#mebar').getBoundingClientRect().top),
    yHi = 1 - (2 * (over + 4)) / V3.h,
    yLo = -1 + (2 * (under + 4)) / V3.h;
  cam.aspect = aspect;
  const pitch = ((aspect < 0.9 ? 60 : aspect < 1.3 ? 56 : 50) * Math.PI) / 180;
  // The corners that must show: the far rail, both side seats, and your pond (your hand is below the table).
  const pts = [];
  // A tall narrow screen is short of width: there the side seats' hands may run off the edges a little.
  const side = MELD_Z + TH / 2 + 0.3,
    sx = aspect < 0.9 ? HAND_Z - 0.3 : side;
  for (const x of [-sx, sx])
    for (const z of [-side, POND_Z + 3 * (TH + GAP) + 0.4])
      for (const y of [0, TH]) pts.push(new THREE.Vector3(x, y, z));
  const tz = 0.8;
  let off = 0;
  const fits = d => {
    cam.position.set(0, Math.sin(pitch) * d, Math.cos(pitch) * d + tz);
    cam.lookAt(0, 0, tz);
    cam.setViewOffset(V3.w, V3.h, 0, off * V3.h, V3.w, V3.h);
    cam.updateMatrixWorld();
    cam.updateProjectionMatrix();
    let lo = 1e9,
      hi = -1e9,
      ok = true;
    for (const p of pts) {
      const v = p.clone().project(cam);
      if (Math.abs(v.x) > 0.97 || v.y > yHi || v.y < yLo || v.z > 1) ok = false;
      lo = Math.min(lo, v.y);
      hi = Math.max(hi, v.y);
    }
    return { ok, mid: (lo + hi) / 2 };
  };
  let d = 40;
  for (let pass = 0; pass < 4; pass++) {
    let a = 8,
      b = 160;
    for (let i = 0; i < 26; i++) {
      const m = (a + b) / 2;
      if (fits(m).ok) b = m;
      else a = m;
    }
    d = b;
    off -= (fits(d).mid - (yHi + yLo) / 2) / 2; // centre the table between the rows, then fit again
  }
  fits(d);
}

// ===================== Start-up =====================
// The header button flips between the 2D and 3D table; the setting in the drawer does the same.
$('#btnView').addEventListener('click', () => {
  S.view = S.view === '3d' ? '2d' : '3d';
  saveS();
  setView3d(S.view === '3d');
});
$('#optView').addEventListener('change', e => {
  S.view = /** @type {HTMLSelectElement} */ (e.target).value === '3d' ? '3d' : '2d';
  saveS();
  setView3d(S.view === '3d');
});
// Language switches repaint the console text.
$('#optLang').addEventListener('change', () => {
  V3.consoleKey = '';
  updateViewButton();
  queue3d();
});
$('#optTheme').addEventListener('change', () => setTimeout(queue3d));
updateViewButton();
if (view3dWanted()) setView3d(true);
