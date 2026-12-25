// The graphics card in the hero, modelled in code. Its shroud is the logo's two ribbons for dark
// surfaces: a Porcelain one and a Cobalt one, parted by the same 45 degree cut, with the fin stack
// showing through the gap. One unit is a little under half the card's length.
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { COBALT, PORCELAIN, metal, openStudio, ribbonPaint } from "./studio";


const X = 1.64; // half the length
const Y = 0.62; // half the height
const FACE = 0.3; // where the front of the shroud sits
const FANS = [-0.94, 0.94];
const WELL = 0.535; // radius of the holes the fans sit in
const GAP = 0.05; // half the width of the 45 degree cut
const BLADES = 11;

/** The outline of one half of the shroud: chamfered outside, cut at 45 degrees on the inside. */
function ribbon(side: -1 | 1): THREE.Shape {
  const c = 0.13;
  // The cut runs from bottom left to top right through the middle, like the one between the logo's ribbons.
  const top = Y + side * GAP * Math.SQRT2;
  const bottom = -Y + side * GAP * Math.SQRT2;
  const s = new THREE.Shape();
  s.moveTo(side * (X - c), Y);
  s.lineTo(side * X, Y - c);
  s.lineTo(side * X, -Y + c);
  s.lineTo(side * (X - c), -Y);
  s.lineTo(bottom, -Y);
  s.lineTo(top, Y);
  s.closePath();
  const hole = new THREE.Path();
  hole.absarc(FANS[side < 0 ? 0 : 1]!, 0, WELL, 0, Math.PI * 2, true);
  s.holes.push(hole);
  return s;
}

/** One swept blade: a sheet bent around the hub, pitched steeply at the root and flatter at the tip. */
function blade(): THREE.BufferGeometry {
  const R = 14;
  const S = 8;
  const pos: number[] = [];
  const index: number[] = [];
  for (const face of [1, -1]) {
    const base = pos.length / 3;
    for (let i = 0; i <= R; i++) {
      const t = i / R;
      const r = 0.15 + t * 0.35;
      const sweep = 0.62 * t * t; // the tip trails the root
      const chord = 0.4 + 0.16 * Math.sin(t * Math.PI);
      const pitch = 0.13 - 0.05 * t;
      for (let j = 0; j <= S; j++) {
        const u = j / S - 0.5;
        const a = -sweep + u * chord;
        const thick = 0.006 * (1 - 4 * u * u) + 0.0015;
        pos.push(r * Math.cos(a), r * Math.sin(a), u * pitch + 0.03 * (1 - 4 * u * u) + face * thick);
      }
    }
    for (let i = 0; i < R; i++) {
      for (let j = 0; j < S; j++) {
        const a = base + i * (S + 1) + j;
        const b = a + S + 1;
        if (face > 0) index.push(a, b, a + 1, b, b + 1, a + 1);
        else index.push(a, a + 1, b, b, a + 1, b + 1);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

/** The logo mark on a hub, from the same two polygons as the SVG. */
function mark(material: { ink: THREE.Material; cobalt: THREE.Material }): THREE.Group {
  const shape = (points: Array<[number, number]>) =>
    new THREE.ShapeGeometry(new THREE.Shape(points.map(([x, y]) => new THREE.Vector2((x - 32) / 64, (32 - y) / 64))));
  const g = new THREE.Group();
  g.add(new THREE.Mesh(shape([[10, 12], [39, 12], [27, 24], [27, 22], [10, 22]]), material.ink));
  g.add(new THREE.Mesh(shape([[45, 12], [54, 12], [54, 22], [37, 22], [37, 52], [27, 52], [27, 30]]), material.cobalt));
  return g;
}

function build() {
  const card = new THREE.Group();
  const porcelain = ribbonPaint.porcelain();
  const cobalt = ribbonPaint.cobalt();
  const alu = metal(0xc6cfdf, 0.34);
  const steel = metal(0x9aa6ba, 0.28);
  const graphite = metal(0x36435f, 0.4, 0.6);
  const dark = metal(0x0d1422, 0.6, 0.4);

  const add = (geometry: THREE.BufferGeometry, material: THREE.Material, at: [number, number, number] = [0, 0, 0], to: THREE.Object3D = card) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(...at);
    mesh.castShadow = mesh.receiveShadow = true;
    to.add(mesh);
    return mesh;
  };

  // The shroud.
  const plate = { depth: 0.07, bevelEnabled: true, bevelThickness: 0.018, bevelSize: 0.018, bevelOffset: -0.018, bevelSegments: 4, curveSegments: 96 };
  add(new THREE.ExtrudeGeometry(ribbon(-1), plate), porcelain, [0, 0, FACE - 0.088]);
  add(new THREE.ExtrudeGeometry(ribbon(1), plate), cobalt, [0, 0, FACE - 0.088]);

  // The fin stack: thin aluminium plates across the card, seen from above, through the cut and behind the fans.
  const COUNT = 128;
  const fins = new THREE.InstancedMesh(new THREE.BoxGeometry(0.0065, 2 * Y - 0.1, 0.34), alu, COUNT);
  const m = new THREE.Matrix4();
  for (let i = 0; i < COUNT; i++) fins.setMatrixAt(i, m.makeTranslation(-X + 0.08 + (i * (2 * X - 0.16)) / (COUNT - 1), 0, 0));
  fins.castShadow = fins.receiveShadow = true;
  card.add(fins);
  // Heat pipes that run through them.
  for (const y of [-0.34, -0.12, 0.12, 0.34]) {
    const pipe = add(new THREE.CylinderGeometry(0.032, 0.032, 2 * X - 0.1, 20), steel, [0, y, 0.02]);
    pipe.rotation.z = Math.PI / 2;
  }

  // Board, backplate and the frame along the long edges.
  add(new THREE.BoxGeometry(2 * X - 0.12, 2 * Y - 0.04, 0.02), dark, [0, 0, -0.19]);
  add(new RoundedBoxGeometry(2 * X, 2 * Y, 0.035, 3, 0.014), porcelain, [0, 0, -0.235]);
  add(new RoundedBoxGeometry(2 * X - 0.26, 0.03, 0.06, 2, 0.01), graphite, [0, Y - 0.03, 0.17]);
  add(new RoundedBoxGeometry(2 * X - 0.26, 0.03, 0.06, 2, 0.01), graphite, [0, -Y + 0.03, 0.17]);
  // The lit strip: the price that stays put.
  const strip = new THREE.MeshBasicMaterial({ color: new THREE.Color(0x4f86ff) });
  add(new THREE.BoxGeometry(1.24, 0.014, 0.026), strip, [0.82, Y - 0.012, 0.17]);

  // Slot bracket with its display ports, and the gold edge connector.
  add(new RoundedBoxGeometry(0.03, 2 * Y + 0.2, 0.56, 2, 0.008), steel, [-X - 0.04, -0.04, 0.02]);
  for (const y of [-0.36, -0.12, 0.12, 0.36]) add(new THREE.BoxGeometry(0.012, 0.17, 0.07), dark, [-X - 0.056, y, -0.08]);
  add(new THREE.BoxGeometry(1.02, 0.12, 0.018), dark, [-0.62, -Y - 0.05, -0.19]);
  const pins = new THREE.InstancedMesh(new THREE.BoxGeometry(0.016, 0.085, 0.022), metal(0xd8b56a, 0.3), 38);
  for (let i = 0; i < 38; i++) pins.setMatrixAt(i, m.makeTranslation(-1.1 + i * 0.026 + (i > 9 ? 0.03 : 0), -Y - 0.06, -0.19));
  card.add(pins);
  // Power socket on the top edge.
  add(new RoundedBoxGeometry(0.26, 0.07, 0.12, 2, 0.01), dark, [-0.35, Y - 0.01, -0.11]);

  // Screws at the corners of each ribbon.
  const screw = new THREE.CylinderGeometry(0.026, 0.026, 0.012, 6);
  for (const [x, y] of [[-1.5, 0.43], [-1.5, -0.43], [1.5, 0.43], [1.5, -0.43], [-0.42, 0.52], [0.42, -0.52]] as const) {
    add(screw, steel, [x, y, FACE + 0.002]).rotation.x = Math.PI / 2;
  }

  // The wordmark, set in the logo's own typeface once it has loaded.
  const label = document.createElement("canvas");
  label.width = 1024;
  label.height = 192;
  const decal = new THREE.CanvasTexture(label);
  decal.colorSpace = THREE.SRGBColorSpace;
  decal.anisotropy = 8;
  document.fonts.load("700 120px Goldman").then(() => {
    const ctx = label.getContext("2d")!;
    ctx.font = "700 120px Goldman";
    ctx.letterSpacing = "8px";
    ctx.fillStyle = "#0c1220";
    ctx.fillText("TEIKA", 8, 140);
    decal.needsUpdate = true;
  });
  const word = new THREE.Mesh(
    new THREE.PlaneGeometry(0.72, 0.135),
    new THREE.MeshStandardMaterial({ map: decal, transparent: true, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -2 }),
  );
  word.position.set(0.07, 0.5, FACE + 0.002);
  card.add(word);

  // The fans. All blades of one fan are a single mesh.
  const one = blade();
  const all = mergeGeometries(
    Array.from({ length: BLADES }, (_, i) => one.clone().rotateZ((i * Math.PI * 2) / BLADES)),
  )!;
  const ink = new THREE.MeshStandardMaterial({ color: PORCELAIN, roughness: 0.5 });
  const blue = new THREE.MeshStandardMaterial({ color: COBALT, roughness: 0.4 });
  const rotors = FANS.map((x) => {
    // The well: a dark sleeve, and a machined ring around the hole.
    const sleeve = add(new THREE.CylinderGeometry(WELL, WELL, 0.12, 96, 1, true), dark, [x, 0, FACE - 0.1]);
    sleeve.rotation.x = Math.PI / 2;
    (sleeve.material as THREE.MeshStandardMaterial).side = THREE.DoubleSide;
    add(new THREE.TorusGeometry(WELL + 0.004, 0.011, 12, 128), steel, [x, 0, FACE]);

    const rotor = new THREE.Group();
    rotor.position.set(x, 0, FACE - 0.1);
    add(all, graphite, [0, 0, 0], rotor);
    add(new THREE.TorusGeometry(0.503, 0.009, 10, 128), graphite, [0, 0, 0.01], rotor); // the ring that ties the tips
    const hub = add(new THREE.CylinderGeometry(0.15, 0.165, 0.09, 64), graphite, [0, 0, 0.025], rotor);
    hub.rotation.x = Math.PI / 2;
    add(new THREE.TorusGeometry(0.15, 0.006, 10, 96), steel, [0, 0, 0.07], rotor);
    card.add(rotor);
    // The mark stays upright while the blades turn: the brand guide never rotates it.
    const badge = mark({ ink, cobalt: blue });
    badge.scale.setScalar(0.24);
    badge.position.set(x, 0, FACE - 0.028);
    card.add(badge);
    return rotor;
  });

  return { card, rotors, strip };
}

export interface CardFrame {
  /** Seconds since the page opened. */
  t: number;
  /** 0 on load, 1 once the card has flown into place. */
  enter: number;
  /** 0 at rest, 1 once the camera sits inside the fin stack. */
  dive: number;
  /** 1 while the pointer rests on the lock: both fans hold one speed. */
  hold: number;
  /** Pointer position, -1 to 1 on both axes, already smoothed. */
  px: number;
  py: number;
  /** The room the card has at rest, in CSS pixels: below `top`, and above each [until x, y] step of the text. */
  top: number;
  floor: Array<[number, number]>;
}

const POSE = new THREE.Euler(0.42, -0.6, 0.24);

/**
 * How near the camera can come, and where the card then sits, so that nothing of it that is on the
 * screen touches the text. Bisects the distance over points along the card's edges.
 */
function fit(camera: THREE.PerspectiveCamera, w: number, h: number, top: number, floor: Array<[number, number]>) {
  const edge: THREE.Vector3[] = [];
  for (let i = 0; i <= 16; i++) {
    for (const y of [-Y - 0.16, Y + 0.04]) {
      for (const z of [-0.27, FACE]) edge.push(new THREE.Vector3(-X - 0.06 + (i / 16) * (2 * X + 0.06), y, z).applyEuler(POSE));
    }
  }
  const half = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const wide = w / h > 1;
  const at = (dist: number) => {
    let x = 0;
    let y = 0;
    let clear = true;
    const px = (p: THREE.Vector3) => (w / 2) * (1 + (p.x + x) / ((dist - p.z) * half * (w / h)));
    const py = (p: THREE.Vector3) => (h / 2) * (1 - (p.y + y) / ((dist - p.z) * half));
    const unit = (2 * dist * half) / h; // units per pixel at the card's middle
    for (let k = 0; k < 4; k++) {
      const xs = edge.map(px);
      const left = Math.min(...xs);
      const right = Math.max(...xs);
      // Beside the headline it leans on the right edge; on a phone it is centred, or cropped on the right.
      x += (wide ? w * 0.975 - right : right - left < w ? (w - left - right) / 2 : -0.06 * w - left) * unit;
      const seen = edge.filter((p) => px(p) > 0 && px(p) < w);
      y -= (top - Math.min(...seen.map(py))) * unit;
      clear = seen.every((p) => py(p) < floor.find(([until]) => px(p) <= until)![1]);
    }
    return { x, y, dist, clear };
  };
  let near = 4.4;
  let far = 40;
  for (let k = 0; k < 18; k++) {
    const mid = (near + far) / 2;
    if (at(mid).clear) far = mid;
    else near = mid;
  }
  return at(far);
}

/** Mounts the card on a canvas. Returns a function that draws one frame and one that lets go of the GPU. */
export function mountCard(canvas: HTMLCanvasElement) {
  const { scene, camera, key, rim, size, render, dispose } = openStudio(canvas);
  // Close enough that its light falls off along the card.
  key.position.set(-1.6, 3.6, 4.2);

  const { card, rotors, strip } = build();
  const rig = new THREE.Group();
  rig.add(card, key, key.target, rim); // the light travels with the card, so it looks the same on every screen
  scene.add(rig);

  const lit = strip.color.clone();
  let angleA = 0;
  let angleB = 0;
  let last = 0;
  let fitted = "";
  let place = { x: 0, y: 0, dist: 6 };

  const mix = THREE.MathUtils.lerp;
  const ease = (x: number) => x * x * (3 - 2 * x);

  const draw = ({ t, enter, dive, hold, px, py, top, floor }: CardFrame) => {
    const { w, h } = size();
    // The fans wander the way the market's price does; the lock holds both at one speed.
    const dt = Math.min(0.05, Math.max(0, t - last));
    last = t;
    const loose = 1 - hold;
    angleA += dt * (4.2 + loose * 3.1 * Math.sin(0.9 * t));
    angleB += dt * (4.2 + loose * 3.4 * Math.sin(0.62 * t + 1.7));
    rotors[0]!.rotation.z = -angleA;
    rotors[1]!.rotation.z = -angleB;
    strip.color.copy(lit).multiplyScalar(mix(1, 2.2, hold));

    // At rest: a three-quarter view, as large as the free part of the screen allows (see fit).
    // Diving: the card tips forward until its open top edge faces the camera, and the camera goes in.
    const d = ease(dive);
    const e = 1 - enter;
    const rest = 1 - d;
    const room = [w, h, top, ...floor.flat()].join();
    if (room !== fitted) {
      fitted = room;
      place = fit(camera, w, h, top, floor);
    }
    card.rotation.set(
      mix(POSE.x + 0.02 * Math.sin(0.5 * t) + 0.07 * py, Math.PI / 2, d),
      rest * (POSE.y + 0.03 * Math.sin(0.37 * t) + 0.12 * px - 1.2 * e),
      rest * POSE.z,
    );
    rig.position.set(rest * place.x, rest * (place.y + 0.03 * Math.sin(0.6 * t)), 0);
    camera.position.set(0, 0, mix(place.dist + 1.5 * e, 1.15, d));
    camera.updateProjectionMatrix();
    render();
  };

  return { draw, dispose };
}
