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
  pitch: 0.9, // camera pitch (radians), set by fitCamera
  deal: '', // the deal on the table (seed and hand number), to tell a new deal from a move in this one
  deep: 1, // how much deeper than wide the table's frame is drawn (set by fitCamera)
  narrow: false, // a tall narrow screen (set by fitCamera); the table is less wide there
  hand: [], // ids of your hand tiles in the scene, left to right
  hover: -1, // the hand tile under the pointer
  /** @type {any} */ ray: null,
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
// pond's first row, the concealed hand and the melds. The table is wider than deep: the side seats (1 and 3) sit
// further out than you and the seat across, by side(p) (less on a tall narrow screen, which is short of width).
// Half the table's widest width is TX, half its depth TZ.
const CONSOLE = 6.6,
  POND_Z = CONSOLE / 2 + 0.3,
  HAND_Z = 9.6,
  MELD_Z = 10.15,
  MELD_X = 10.9,
  TABLE = 12.2,
  NEAR = 0,
  WIDE = 0,
  TX = TABLE + WIDE,
  TZ = TABLE + NEAR;
// The seat across sits a little nearer the middle than the frame the camera is fitted to (fitCamera), so its tiles
// stand clear of the top of the picture.
const ACROSS = -1;
const side = p => (p === 2 ? NEAR + ACROSS : p % 2 ? WIDE : NEAR);
const MOVE_MS = 320;

// ===================== Switching =====================
function view3dWanted() {
  return S.view === '3d';
}
async function setView3d(on) {
  if (!on) {
    V3.on = false;
    page3d(false);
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
    page3d(false);
    updateViewButton();
    if (G) {
      log('no3d', {});
      render();
    }
    return;
  }
  if (!view3dWanted()) return; // switched back while loading
  V3.on = true;
  page3d(true);
  updateViewButton();
  V3.tiles.forEach(m => (m.pose = null)); // everything appears where it is now, without flying in
  resize3d();
  queue3d();
}
// The page around the scene: in 3D the HTML hand and melds are hidden (the hand stays for the keyboard and screen
// readers; the scene draws both), and your seat bar moves below the table, beside the action buttons.
function page3d(on) {
  $('.table').classList.toggle('v3d', on);
  if (!on) for (const p of [1, 3]) $('#opp' + p).style.left = $('#opp' + p).style.top = '';
  $('.stage').classList.toggle('v3d', on);
  const bar = $('#mebar');
  if (on) $('.me').prepend(bar);
  else $('.opp.bottom').append(bar);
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
  r.shadowMap.type = THREE.PCFShadowMap;

  V3.r = r;
  $('.table').prepend(canvas);
  bindPointer(canvas);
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
// Heights of the console and where things lie on it.
const CON_H = 0.42;
function buildScene() {
  const scene = new THREE.Scene();
  V3.scene = scene;
  V3.cam = new THREE.PerspectiveCamera(36, 1, 1, 200);
  // Cartoon lighting: an even fill from above and one lamp for the light and shadow sides; no reflections.
  scene.add(new THREE.HemisphereLight(0xffffff, 0xb8b0a0, 1.25));
  const sun = new THREE.DirectionalLight(0xffffff, 1.7);
  sun.position.set(-6, 22, 11);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -15, right: 15, top: 15, bottom: -15, near: 1, far: 60 });
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.02;
  sun.shadow.radius = 2;
  sun.shadow.blurSamples = 8;
  scene.add(sun);

  const aniso = V3.r.capabilities.getMaxAnisotropy();
  const tex = c => {
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = aniso;
    return t;
  };
  // Toon shading: three flat steps of light instead of a smooth falloff, and dark outlines around the shapes.
  const steps = canvasOf(3, 1),
    sctx = steps.getContext('2d');
  [150, 205, 255].forEach((v, i) => {
    sctx.fillStyle = `rgb(${v},${v},${v})`;
    sctx.fillRect(i, 0, 1, 1);
  });
  const grad = new THREE.CanvasTexture(steps);
  grad.minFilter = grad.magFilter = THREE.NearestFilter;
  grad.generateMipmaps = false;
  const toon = (o = {}) => new THREE.MeshToonMaterial(Object.assign({ gradientMap: grad }, o));
  const printed = {
    transparent: true,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2
  };
  const mat = {
    felt: toon(),
    rail: toon(),
    skirt: toon(),
    conBody: toon(),
    // The console's display: its canvas shown as it is, unlit.
    screen: new THREE.MeshBasicMaterial(),
    ivory: toon(),
    same: toon(),
    dim: toon(),
    handIvory: toon(),
    handFace: toon(printed),
    back: toon(),
    face: toon(printed),
    stick: toon(),
    dot: toon(),
    line: new THREE.MeshBasicMaterial({ side: THREE.BackSide }),
    glow: new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending })
  };

  // Felt with printed lines, under a soft pool of light (a canvas), set into a rounded lacquered rail.
  const feltTex = tex(canvasOf(1024, Math.round((1024 * TZ) / TX)));
  mat.felt.map = feltTex;
  const felt = new THREE.Mesh(new THREE.PlaneGeometry(TX * 2, TZ * 2), mat.felt);
  felt.rotation.x = -Math.PI / 2;
  felt.receiveShadow = true;
  scene.add(felt);
  const frame = [felt];
  const rounded = (s, w, h, r) => {
    s.moveTo(-w + r, -h);
    s.lineTo(w - r, -h);
    s.quadraticCurveTo(w, -h, w, -h + r);
    s.lineTo(w, h - r);
    s.quadraticCurveTo(w, h, w - r, h);
    s.lineTo(-w + r, h);
    s.quadraticCurveTo(-w, h, -w, h - r);
    s.lineTo(-w, -h + r);
    s.quadraticCurveTo(-w, -h, -w + r, -h);
    return s;
  };
  // A slim, low rail in a darker shade of the felt, so the frame stays in the background.
  const RAIL = 0.75;
  const ring = rounded(new THREE.Shape(), TX + RAIL, TZ + RAIL, 0.9);
  ring.holes.push(rounded(new THREE.Shape(), TX + 0.02, TZ + 0.02, 0.4));
  const railGeo = new THREE.ExtrudeGeometry(ring, {
    depth: 0.12,
    bevelEnabled: true,
    bevelThickness: 0.14,
    bevelSize: 0.16,
    bevelSegments: 4,
    curveSegments: 12
  });
  railGeo.rotateX(-Math.PI / 2);
  railGeo.translate(0, 0.05, 0);
  const rail = new THREE.Mesh(railGeo, mat.rail);
  rail.receiveShadow = true;
  scene.add(rail);
  frame.push(rail);
  // The table's body under the rail, so its edge reads as a solid table rather than a floating frame.
  const skirt = new THREE.Mesh(new THREE.BoxGeometry((TX + RAIL + 0.16) * 2, 6, (TZ + RAIL + 0.16) * 2), mat.skirt);
  skirt.position.y = -3.05;
  scene.add(skirt);
  frame.push(skirt);

  // The centre console: a rounded lacquered box with a glass display (seat winds, scores, turn light, round,
  // honba, deposits and wall count glow through it).
  const con = new THREE.Mesh(new THREE.RoundedBoxGeometry(CONSOLE, CON_H * 2, CONSOLE, 4, 0.2), mat.conBody);
  con.castShadow = con.receiveShadow = true;
  scene.add(con);
  const conLine = new THREE.Mesh(
    new THREE.RoundedBoxGeometry(CONSOLE + 0.14, CON_H * 2 + 0.14, CONSOLE + 0.14, 4, 0.26),
    mat.line
  );
  scene.add(conLine);
  const conTex = tex(canvasOf(1024, 1024));
  mat.screen.map = conTex;
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(CONSOLE - 0.5, CONSOLE - 0.5), mat.screen);
  screen.rotation.x = -Math.PI / 2;
  screen.position.y = CON_H + 0.004;
  screen.receiveShadow = true;
  scene.add(screen);
  // Riichi sticks, one per seat, lying on the console in front of that player.
  const sticks = [0, 1, 2, 3].map(p => {
    const g = new THREE.Group();
    const s = new THREE.Mesh(new THREE.RoundedBoxGeometry(3.0, 0.1, 0.26, 2, 0.045), mat.stick);
    const d = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.02, 24), mat.dot);
    d.position.y = 0.05;
    s.castShadow = true;
    g.add(s, d);
    place(g, { p, x: 0, y: CON_H + 0.06, z: CONSOLE / 2 - 0.55 });
    g.visible = false;
    scene.add(g);
    return g;
  });
  // The latest discard: a soft gold glow on the felt around it.
  const glowCanvas = canvasOf(256, 256),
    gctx = glowCanvas.getContext('2d'),
    grd = gctx.createRadialGradient(128, 128, 30, 128, 128, 128);
  grd.addColorStop(0, 'rgba(255,255,255,.9)');
  grd.addColorStop(0.45, 'rgba(255,255,255,.45)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  gctx.fillStyle = grd;
  gctx.fillRect(0, 0, 256, 256);
  mat.glow.map = tex(glowCanvas);
  const mark = new THREE.Mesh(new THREE.PlaneGeometry(TW * 2.1, TH * 1.9), mat.glow);
  mark.rotation.order = 'YXZ';
  mark.rotation.x = -Math.PI / 2;
  mark.visible = false;
  mark.renderOrder = 1;
  scene.add(mark);
  const recs = [];
  for (let i = 0; i < 14; i++) {
    const g = new THREE.Mesh(new THREE.PlaneGeometry(TW * 1.2, 0.9), mat.glow);
    g.rotation.x = -Math.PI / 2;
    g.visible = false;
    g.renderOrder = 1;
    scene.add(g);
    recs.push(g);
  }

  // Tile geometry, lying face up with its origin at the bottom centre and its top toward -z: the coloured back
  // layer underneath, the ivory body above it (two rounded blocks, with the seam between them that real tiles
  // have), the printed face on top (one plane per face in an atlas).
  const back = new THREE.RoundedBoxGeometry(TW, TB + 0.04, TH, 3, 0.09);
  back.translate(0, (TB + 0.04) / 2, 0);
  const body = new THREE.RoundedBoxGeometry(TW, TD - TB + 0.02, TH, 3, 0.09);
  body.translate(0, TB - 0.02 + (TD - TB + 0.02) / 2, 0);
  // The outline around a tile: a slightly larger block drawn inside out.
  const line = new THREE.RoundedBoxGeometry(TW + 0.07, TD + 0.07, TH + 0.07, 2, 0.12);
  line.translate(0, TD / 2, 0);
  const geo = { back, body, line, faces: [] };
  const atlas = canvasOf(ATLAS.cols * ATLAS.cw, ATLAS.rows * ATLAS.ch);
  const atlasTex = tex(atlas);
  mat.face.map = mat.handFace.map = atlasTex;
  for (let k = 0; k < ATLAS.n; k++) {
    const g = new THREE.PlaneGeometry(TW * 0.8, TW * 0.8 * (4 / 3));
    const col = k % ATLAS.cols,
      row = Math.floor(k / ATLAS.cols),
      uv = g.attributes.uv;
    for (let i = 0; i < uv.count; i++)
      uv.setXY(i, (col + uv.getX(i)) / ATLAS.cols, 1 - (row + 1 - uv.getY(i)) / ATLAS.rows);
    g.rotateX(-Math.PI / 2);
    g.translate(0, TD + 0.002, 0);
    geo.faces.push(g);
  }
  V3.parts = { mat, geo, frame, felt: feltTex, con: conTex, atlas, atlasTex, sticks, mark, recs, sun };
}

// Faces: the same SVGs as the 2D tiles (render.js face()), drawn once per theme into one atlas texture.
// 34 tile types, then the three red fives.
const ATLAS = { cols: 8, rows: 5, n: 37, cw: 192, ch: 256 };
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
  const P = V3.parts,
    { mat } = P,
    col = v => new THREE.Color(v || '#888'),
    white = new THREE.Color(0xffffff),
    black = new THREE.Color(0x000000),
    hex = c => '#' + c.getHexString(),
    feltC = col(css('--felt3d')),
    railC = col(css('--rail3d')),
    ivory = col(css('--ivory'));
  // Flat cartoon colours: each part one clear colour, the light and shadow sides done by the toon steps.
  // The rail: a deeper shade of the felt with a touch of the theme's wood, so it frames the cloth quietly.
  mat.rail.color = feltC.clone().lerp(black, 0.42).lerp(railC, 0.18);
  mat.skirt.color = feltC.clone().lerp(black, 0.62);
  mat.conBody.color = col(css('--console3d')).lerp(railC, 0.3);
  mat.ivory.color = ivory.clone();
  mat.handIvory.color = ivory.clone();
  mat.back.color = col(css('--back'));
  mat.same.color = ivory.clone().lerp(col(css('--gold')), 0.55);
  mat.dim.color = ivory.clone().lerp(black, 0.4);
  mat.stick.color = col(css('--stick'));
  mat.dot.color = col(css('--t-red'));
  mat.glow.color = col(css('--gold'));
  mat.line.color = railC.clone().lerp(black, 0.72);
  mat.felt.color = white.clone();
  // The felt: one flat colour, with a rounded square around the ponds printed in a lighter shade.
  {
    const c = P.felt.image,
      n = c.width,
      m = c.height,
      u = n / (TX * 2),
      ctx = c.getContext('2d');
    ctx.fillStyle = hex(feltC);
    ctx.fillRect(0, 0, n, m);
    ctx.strokeStyle = hex(feltC.clone().lerp(white, 0.22));
    const sq = (POND_Z + 3 * (TH + GAP) + 0.45) * u,
      r = 0.9 * u;
    ctx.globalAlpha = 0.5;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.roundRect(n / 2 - sq, m / 2 - sq / V3.deep, 2 * sq, (2 * sq) / V3.deep, r);
    ctx.stroke();
    ctx.globalAlpha = 1;
    P.felt.needsUpdate = true;
  }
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
    // Melds from the right-hand corner leftward, the called tile sideways on the side it came from.
    const hz = HAND_Z + side(p),
      mz = MELD_Z + side(p);
    let right = p % 2 ? MELD_X - 1.3 : MELD_X;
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
          put(e.id, { p, x: mx + w / 2, z: mz + TH / 2 - TW / 2, ry: Math.PI / 2 }, extra);
          if (added != null) put(added, { p, x: mx + w / 2, z: mz + TH / 2 - TW * 1.5 - GAP, ry: Math.PI / 2 }, extra);
        } else put(e.id, e.down ? { p, x: mx + w / 2, y: TD, z: mz, rz: Math.PI } : { p, x: mx + w / 2, z: mz }, extra);
        mx += w + GAP;
      }
      right -= width + 0.25;
    }
    if (p === 0) {
      ownHand(put, right);
      continue;
    }
    // Concealed hand: standing, backs toward the table, the drawn tile a little apart on the right.
    const drawn = pl.drawn != null && pl.hand.includes(pl.drawn) && pl.hand.length % 3 === 2 ? pl.drawn : null;
    const ids = pl.hand.filter(id => id !== drawn);
    const n = ids.length + (drawn != null ? 1 : 0),
      span = n * STEP + (drawn != null ? 0.3 : 0),
      end = Math.min(span / 2, right - 0.5);
    let hx = end - span;
    for (const id of ids) {
      put(id, { p, x: hx + TW / 2, y: TH / 2, z: hz, rx: Math.PI / 2 });
      hx += STEP;
    }
    if (drawn != null) put(drawn, { p, x: hx + 0.3 + TW / 2, y: TH / 2, z: hz, rx: Math.PI / 2 });
  }
  // Dora indicators on the console, small: the revealed ones face up, the rest face down.
  for (let i = 0; i < 5; i++) {
    const id = G.dead[4 + i],
      k = 0.5,
      up = i < G.doraCount;
    if (id == null) continue;
    put(
      id,
      { p: 0, x: (i - 2) * (TW + 0.08) * k, y: CON_H + 0.005 + (up ? 0 : TD * k), z: 0.2, rz: up ? 0 : Math.PI, k },
      { same: up && tt(id) === same }
    );
  }
  return out;
}

// Your hand: larger, leaning back toward the camera so the faces read, in the order and with the marks the HTML
// hand has (that hidden hand is what clicks and the keyboard act on): the drawn tile apart, the selected tile
// lifted, recommended tiles with a glow in front, tiles you may not discard darkened, the focused or hovered one
// raised a little.
// Your hand stands on the felt at your edge of the table, a little larger on a tall narrow screen.
const handSpot = () => ({ k: V3.narrow ? 1.4 : 1.15, z: HAND_Z + NEAR + 0.4, y: 0 });
function ownHand(put, right) {
  const els = $$('#hand .tile[data-id]'),
    spot = handSpot(),
    k = spot.k,
    // Standing up toward you: a little more upright than facing the camera, so a sliver of each tile's top shows,
    // as when you look down at your own tiles.
    a = Math.PI / 2 - Math.atan2(V3.cam.position.y - TH * 0.6 * k, V3.cam.position.z - spot.z) + 0.3,
    lift = (TH / 2) * Math.sin(a) * k + spot.y,
    step = STEP * k,
    gap = 0.35 * k,
    focus = /** @type {HTMLElement} */ (document.activeElement),
    fid = focus && focus.closest && focus.closest('#hand') ? +focus.dataset.id : -1;
  const span = els.length * step + (els.some(e => e.classList.contains('drawn')) ? gap : 0),
    end = Math.min(span / 2, right - 0.4);
  let x = end - span;
  V3.hand = [];
  for (const el of els) {
    const id = +el.dataset.id,
      c = el.classList;
    if (c.contains('drawn')) x += gap;
    const up = (c.contains('sel') ? 0.45 : id === fid || id === V3.hover ? 0.18 : 0) * k;
    put(
      id,
      { p: 0, x: x + step / 2, y: lift + up, z: spot.z - up * 0.3, rx: a, k },
      { dim: c.contains('dim'), rec: c.contains('rec'), focus: id === fid, own: true }
    );
    V3.hand.push(id);
    x += step;
  }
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
    fc = new THREE.Mesh(geo.faces[0], mat.face),
    outline = new THREE.Mesh(geo.line, mat.line);
  back.castShadow = body.castShadow = true;
  back.receiveShadow = body.receiveShadow = true;
  g.add(outline, back, body, fc);
  g.visible = false;
  V3.scene.add(g);
  m = { g, body, face: fc, red: null, pose: null, from: null, t0: 0 };
  V3.tiles.set(id, m);
  return m;
}
function sync3d() {
  if (!V3.on || !G || !V3.parts) return;
  applyTheme3d();
  // A new deal (or game) puts every tile straight in its place: gliding all 136 tiles from the last hand's spots
  // at once looks as if the whole table moved.
  const deal = G.seed + ':' + G.dealt,
    fresh = deal !== V3.deal;
  if (fresh) {
    V3.deal = deal;
    V3.tiles.forEach(m => (m.pose = null));
  }
  const want = layout(),
    now = performance.now(),
    anim = motion3d() && !fresh;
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
    const M = V3.parts.mat;
    m.body.material = q.same || q.focus ? M.same : q.dim ? M.dim : q.own ? M.handIvory : M.ivory;
    m.face.material = q.own ? M.handFace : M.face;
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
      P.mark.position.set(q.x, 0.012, q.z);
      P.mark.rotation.y = q.ry;
    }
  }
  // Recommended discards: a small glow on the felt in front of each.
  let r = 0;
  want.forEach(q => {
    if (!q.rec || r >= P.recs.length) return;
    const g = P.recs[r++];
    g.visible = true;
    g.position.set(q.x, 0.012, q.z + 1.2);
  });
  for (; r < P.recs.length; r++) P.recs[r].visible = false;
  paintConsole();
  placePlates(); // a plate's width changes with its content (riichi tag)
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
  if (own) return Object.assign(toWorld({ p: 0, x: 0, y: 2.2, z: TZ + 1 }), { rx: -0.5, ry: q.ry, rz: 0, k: 1 });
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
    u = n / (CONSOLE - 0.5);
  const ctx = c.getContext('2d');
  const gold = css('--gold'),
    text = '#ddd8ca',
    muted = 'rgba(221,216,202,.55)';
  ctx.fillStyle = css('--console3d') || '#111';
  ctx.fillRect(0, 0, n, n);
  ctx.strokeStyle = gold;
  ctx.globalAlpha = 0.3;
  ctx.lineWidth = 3;
  ctx.strokeRect(0.12 * u, 0.12 * u, n - 0.24 * u, n - 0.24 * u);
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
  ctx.fillText(roundName(), n / 2, n / 2 - 0.92 * u);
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
    narrow = aspect < 0.9,
    // Room taken above the scene: the seat plates on a tall narrow screen; none on a wide one, where the plates
    // float beside their seats and the table runs off the top and bottom edges.
    over = Math.max(
      0,
      ...(narrow ? ['#opp1', '#opp2', '#opp3'] : []).map(s => $(s).getBoundingClientRect().bottom - box.top)
    ),
    yHi = narrow ? 1 - (2 * (over + 4)) / V3.h : 1,
    yLo = -1 + (2 * Math.max(8, V3.h * 0.03)) / V3.h;
  cam.aspect = aspect;
  // What must show is what is on the table: every seat's hand, pond and melds, and your hand. The rail may run off
  // the picture.
  const wasNarrow = V3.narrow;
  V3.narrow = narrow; // handSpot() depends on it
  // The table's width follows the screen: its frame is built at the widest and narrowed along x.
  const wx = TABLE + side(1);
  // On a wide screen the table is also made deeper, so its near rail falls below the picture like the far one above.
  const deep = narrow ? 1 : 1.18;
  if (V3.parts)
    V3.parts.frame.forEach(m => {
      m.scale.x = (wx + 0.9) / (TX + 0.9);
      m.scale.z = deep;
    });
  if (V3.deep !== deep) {
    V3.deep = deep;
    V3.theme = ''; // repaint the felt so its printed square stays square
    queue3d();
  }
  const ex = MELD_Z + side(1) + TH / 2 + 0.25,
    ez = MELD_Z + NEAR + TH / 2 + 0.25,
    spot = handSpot(),
    hw = 7.6 * spot.k,
    pts = [];
  // The corners hold melds, which lie flat; the opponents' hands stand.
  for (const x of [-ex, ex])
    for (const z of [-ez, ez]) pts.push(new THREE.Vector3(x, 0, z), new THREE.Vector3(x, TD, z));
  for (const u of [-7.5, 7.5])
    pts.push(
      new THREE.Vector3(u, TH, -HAND_Z - NEAR - TD / 2),
      new THREE.Vector3(HAND_Z + side(1) + TD / 2, TH, u),
      new THREE.Vector3(-HAND_Z - side(3) - TD / 2, TH, u)
    );
  for (const x of [-hw, hw])
    pts.push(new THREE.Vector3(x, 1.2 * spot.k + 0.6, spot.z), new THREE.Vector3(x, 0, spot.z + 0.7));
  const tz = 0.4;
  let off = 0,
    pitch = 0;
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
      if (Math.abs(v.x) > 0.98 || v.y > yHi || v.y < yLo || v.z > 1) ok = false;
      lo = Math.min(lo, v.y);
      hi = Math.max(hi, v.y);
    }
    return { ok, lo, hi };
  };
  // The nearest distance at which everything fits, with the table centred between the plates and the bottom.
  const fit = () => {
    off = 0;
    let d = 40;
    for (let pass = 0; pass < 4; pass++) {
      let a = 6,
        b = 160;
      for (let i = 0; i < 24; i++) {
        const m = (a + b) / 2;
        if (fits(m).ok) b = m;
        else a = m;
      }
      d = b;
      const f = fits(d);
      off -= ((f.lo + f.hi) / 2 - (yHi + yLo) / 2) / 2;
    }
    return d;
  };
  // Seated at the table, looking across it: start from a low angle and only look further down while the table
  // does not yet fill the height (a wide screen is short of height, a tall one of width).
  const lowest = narrow ? 46 : 36,
    highest = narrow ? 62 : 60;
  let d = 40;
  for (let deg = lowest; deg <= highest; deg += 1) {
    pitch = (deg * Math.PI) / 180;
    d = fit();
    const f = fits(d);
    if (f.hi - f.lo >= (yHi - yLo) * 0.97) break;
  }
  // Any height left over goes above the table on a narrow screen (your edge stays at the bottom). On a wide one the
  // far tiles touch the top of the picture, so the table runs off it as when you sit at it and look across (only the
  // side rails show), and any height left over goes below your hand.
  {
    const f = fits(d);
    off += narrow ? -(f.lo - yLo) / 2 : (yHi + 0.004 - f.hi) / 2;
  }
  fits(d);
  const changed = Math.abs(pitch - V3.pitch) > 1e-6 || wasNarrow !== narrow;
  V3.pitch = pitch;
  placePlates();
  if (changed) queue3d(); // your hand leans with the camera
}
// Each plate beside its seat: the side seats' at the screen edge beside their hands, the seat across (one short line)
// in the top-right corner past the far end of the table (the seat on your right below it). Positions are worked out in the
// canvas and set relative to the plates' container.
function placePlates() {
  const scr = (x, y, z) => {
    const v = new THREE.Vector3(x, y, z).project(V3.cam);
    return { x: ((v.x + 1) / 2) * V3.w, y: ((1 - v.y) / 2) * V3.h };
  };
  const t = $('.table').getBoundingClientRect(),
    a = $('.arena').getBoundingClientRect();
  let under = 0;
  for (const p of [2, 1, 3]) {
    const el = $('#opp' + p);
    if (V3.narrow || !V3.on) {
      el.style.left = el.style.top = '';
      continue;
    }
    const hw = el.offsetWidth / 2,
      hh = el.offsetHeight / 2;
    let x, y;
    if (p === 2) {
      x = V3.w - hw - 6;
      y = hh + 4;
      under = y + hh + 10;
    } else {
      const at = scr(p === 1 ? TX + 2 : -TX - 2, 0.6, -1);
      x = Math.min(V3.w - hw - 8, Math.max(hw + 8, at.x));
      y = Math.max(p === 1 ? under + hh : hh + 8, at.y);
    }
    el.style.left = Math.round(x - (a.left - t.left)) + 'px';
    el.style.top = Math.round(y - (a.top - t.top)) + 'px';
  }
}

// ===================== Pointer =====================
// Clicking a tile of your hand in the scene clicks the same tile in the hidden HTML hand, so selecting, discarding
// and every rule about it stay in ui.js. Hovering lifts the tile under the pointer.
function handAt(e) {
  if (!V3.on || !V3.hand.length) return -1;
  const c = /** @type {HTMLCanvasElement} */ (e.currentTarget),
    r = c.getBoundingClientRect();
  if (!V3.ray) V3.ray = new THREE.Raycaster();
  V3.ray.setFromCamera(
    new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1),
    V3.cam
  );
  const meshes = V3.hand
    .map(id => V3.tiles.get(id))
    .filter(m => m && m.g.visible)
    .map(m => m.g);
  const hit = V3.ray.intersectObjects(meshes, true)[0];
  if (!hit) return -1;
  for (const id of V3.hand) {
    const m = V3.tiles.get(id);
    let o = hit.object;
    while (o && o !== m.g) o = o.parent;
    if (o) return id;
  }
  return -1;
}
function bindPointer(canvas) {
  canvas.addEventListener('pointermove', e => {
    const id = e.pointerType === 'mouse' ? handAt(e) : -1;
    canvas.style.cursor = id >= 0 && UI.mode === 'discard' ? 'pointer' : '';
    if (id !== V3.hover) {
      V3.hover = id;
      queue3d();
    }
  });
  canvas.addEventListener('pointerleave', () => {
    if (V3.hover < 0) return;
    V3.hover = -1;
    queue3d();
  });
  canvas.addEventListener('click', e => {
    const id = handAt(e);
    const el = id >= 0 ? $(`#hand .tile[data-id="${id}"]`) : null;
    if (el) el.click();
  });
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
// Keyboard focus moving through the hidden HTML hand shows on the tiles in the scene.
$('#hand').addEventListener('focusin', queue3d);
$('#hand').addEventListener('focusout', queue3d);
updateViewButton();
if (view3dWanted()) setView3d(true);
