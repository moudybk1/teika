// The dollar in "How it works": one machined slab, cut in two at the logo's 45 degrees. The Porcelain
// piece is the UP coupon and the Cobalt one is DOWN, and each piece's area is the share it pays.
import * as THREE from "three";
import { CARBON, DOWN, UP, openStudio, ribbonPaint } from "./studio";

type Point = [number, number];

const W = 3.4;
const H = 1.3;
const D = 0.3;
const C = 0.17; // corner chamfer
const [X, Y] = [W / 2, H / 2];
const OUTLINE: Point[] = [[-X + C, -Y], [X - C, -Y], [X, -Y + C], [X, Y - C], [X - C, Y], [-X + C, Y], [-X, Y - C], [-X, -Y + C]];

/** What the line x - y = c leaves of the slab: -1 keeps the upper left (UP), 1 the lower right (DOWN). */
export function piece(c: number, side: -1 | 1): Point[] {
  const over = ([x, y]: Point) => side * (x - y - c);
  return OUTLINE.flatMap((a, i) => {
    const b = OUTLINE[(i + 1) % OUTLINE.length]!;
    const [fa, fb] = [over(a), over(b)];
    const kept: Point[] = fa >= 0 ? [a] : [];
    if (fa * fb < 0) kept.push([a[0] + ((b[0] - a[0]) * fa) / (fa - fb), a[1] + ((b[1] - a[1]) * fa) / (fa - fb)]);
    return kept;
  });
}

export const area = (p: Point[]) =>
  p.reduce((sum, [x, y], i) => sum + x * p[(i + 1) % p.length]![1] - p[(i + 1) % p.length]![0] * y, 0) / 2;

/** Where the 45 degree line has to run for UP to get `share` of the slab. */
export function cutFor(share: number): number {
  let [low, high] = [-X - Y, X + Y];
  for (let i = 0; i < 30; i++) {
    const mid = (low + high) / 2;
    if (area(piece(mid, -1)) < share * area(OUTLINE)) low = mid;
    else high = mid;
  }
  return (low + high) / 2;
}

const PX = 2560;
const PY = Math.round((PX * H) / W);

/** A picture that covers the front of the whole slab; each piece shows its own part of it. */
function print(paint: (ctx: CanvasRenderingContext2D) => void, color: boolean) {
  const canvas = document.createElement("canvas");
  canvas.width = PX;
  canvas.height = PY;
  const texture = new THREE.CanvasTexture(canvas);
  if (color) texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  // ExtrudeGeometry hands the front face its own x and y as texture coordinates.
  texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.repeat.set(1 / W, 1 / H);
  texture.offset.set(0.5, 0.5);
  const draw = () => {
    paint(canvas.getContext("2d")!);
    texture.needsUpdate = true;
  };
  draw();
  document.fonts.load("700 100px Goldman").then(draw);
  return texture;
}

const digits = (ctx: CanvasRenderingContext2D) => {
  ctx.font = "700 100px Goldman";
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  const size = (100 * PX * 0.83) / ctx.measureText("$1.00").width;
  ctx.font = `700 ${size}px Goldman`;
  ctx.fillText("$1.00", PX / 2, PY / 2 + size * 0.36);
};

/** Along the chamfered edge, a little way in. */
const groove = (ctx: CanvasRenderingContext2D, inset: number) => {
  const px = (v: number) => (v * PX) / W;
  const k = 1 - inset / Y;
  ctx.beginPath();
  for (const [x, y] of OUTLINE) ctx.lineTo(px(Math.sign(x) * (Math.abs(x) - inset) + X), px(y * k + Y));
  ctx.closePath();
  ctx.stroke();
};

/** The two coupons at one moment of the story. Distances are in slab units, angles in radians. */
interface Pose {
  turn: Point; // about x and y, the whole slab
  lean: number;
  gap: number; // how far the cut has opened
  up: [number, number, number, number]; // where the UP piece has gone, and its own turn about y
  down: [number, number, number, number];
  near: number;
}

const HOME: Pose["up"] = [0, 0, 0, 0];
/** At rest, minted, traded, priced, settled, redeemed. */
const POSES: Pose[] = [
  { turn: [0.46, -0.6], lean: 0.13, gap: 0, up: HOME, down: HOME, near: 1 },
  { turn: [0.36, -0.5], lean: 0.1, gap: 0.13, up: HOME, down: HOME, near: 0.94 },
  { turn: [0.26, -0.34], lean: 0.05, gap: 0.12, up: [-0.06, 0.3, 0.3, 0.3], down: [0.34, -0.36, -0.5, -0.55], near: 0.88 },
  { turn: [0.2, -0.3], lean: 0.02, gap: 0.07, up: HOME, down: HOME, near: 1 },
  { turn: [0.1, -0.12], lean: 0, gap: 0.07, up: HOME, down: HOME, near: 1 },
  { turn: [0.34, -0.66], lean: 0.15, gap: 0, up: HOME, down: HOME, near: 1 },
];

export interface DollarFrame {
  t: number;
  px: number;
  py: number;
  /** Which pose, counted from 0; fractions are on the way to the next. */
  step: number;
  /** The part of the dollar that goes to UP, 0 to 1. */
  share: number;
  /** The part of the canvas the slab may use, in CSS pixels. */
  room: { x: number; y: number; w: number; h: number };
}

export function mountDollar(canvas: HTMLCanvasElement) {
  const { scene, camera, key, rim, size, render, dispose } = openStudio(canvas);
  key.position.set(-1.8, 3.4, 4.6);
  key.angle = 0.7;
  key.intensity = 80;
  // The slab leans down and to the left; without this its white side goes grey at some angles.
  scene.add(new THREE.AmbientLight(0xffffff, 1.1));

  const cut = print((ctx) => {
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, PX, PY);
    ctx.filter = "blur(2px)";
    ctx.fillStyle = ctx.strokeStyle = "#000";
    ctx.lineWidth = 7;
    groove(ctx, 0.075);
    digits(ctx);
    ctx.filter = "none";
  }, false);

  const coupon = (side: -1 | 1) => {
    const paint = side < 0 ? ribbonPaint.porcelain() : ribbonPaint.cobalt();
    const face = paint.clone();
    face.map = print((ctx) => {
      ctx.fillStyle = side < 0 ? "#f7f9fc" : "#2563eb";
      ctx.fillRect(0, 0, PX, PY);
      ctx.fillStyle = side < 0 ? "#0c1220" : "#f7f9fc";
      digits(ctx);
    }, true);
    face.color.set(0xffffff);
    face.bumpMap = cut;
    face.bumpScale = 6;
    const body = new THREE.Mesh(new THREE.BufferGeometry(), [face, paint]);
    body.castShadow = body.receiveShadow = true;
    // The cut face wears the side's own colour, and lights what is next to it.
    const glow = new THREE.MeshBasicMaterial({ color: side < 0 ? UP : DOWN, side: THREE.DoubleSide, toneMapped: false });
    const edge = new THREE.Mesh(new THREE.BufferGeometry(), glow);
    const lamp = new THREE.PointLight(side < 0 ? UP : DOWN, 0, 2.4, 1.6);
    const group = new THREE.Group();
    group.add(body, edge, lamp);
    return { side, group, body, edge, lamp, glow };
  };
  const pair = [coupon(-1), coupon(1)];
  const slab = new THREE.Group();
  slab.add(...pair.map((c) => c.group));
  const rig = new THREE.Group();
  rig.add(slab, key, key.target, rim);
  scene.add(rig);

  let shaped = -1;
  const shape = (share: number) => {
    if (Math.abs(share - shaped) < 0.0004) return;
    shaped = share;
    const c = cutFor(share);
    for (const { side, group, body, edge, lamp } of pair) {
      const points = piece(c, side);
      // Under half a cent nothing of a piece is left to see, and its bevel would turn inside out.
      group.visible = area(points) > 0.005 * area(OUTLINE);
      if (!group.visible) continue;
      body.geometry.dispose();
      body.geometry = new THREE.ExtrudeGeometry(new THREE.Shape(points.map(([x, y]) => new THREE.Vector2(x, y))), {
        depth: D - 0.05,
        bevelThickness: 0.025,
        bevelSize: 0.025,
        bevelOffset: -0.025,
        bevelSegments: 3,
      }).translate(0, 0, -D / 2 + 0.025);
      const [a, b] = points.filter(([x, y]) => Math.abs(x - y - c) < 1e-6) as [Point, Point];
      const n = 0.003 * -side; // just proud of the cut face
      const z = D / 2 - 0.05;
      const at = ([x, y]: Point, to: Point, depth: number) => {
        const f = 0.05; // stay inside the bevel
        return [x + (to[0] - x) * f + n, y + (to[1] - y) * f - n, depth];
      };
      edge.geometry.dispose();
      edge.geometry = new THREE.BufferGeometry();
      edge.geometry.setAttribute("position", new THREE.Float32BufferAttribute([...at(a, b, z), ...at(b, a, z), ...at(b, a, -z), ...at(a, b, -z)], 3));
      edge.geometry.setIndex([0, 1, 2, 0, 2, 3]);
      lamp.position.set((a[0] + b[0]) / 2 - side * 0.12, (a[1] + b[1]) / 2 + side * 0.12, 0.1);
    }
  };

  const mix = THREE.MathUtils.lerp;
  const colors = pair.map(({ glow }) => glow.color.clone());
  const dark = new THREE.Color(CARBON);

  const draw = ({ t, px, py, step, share, room }: DollarFrame) => {
    const { w, h } = size();
    shape(Math.min(1, Math.max(0, share)));

    const i = Math.min(POSES.length - 2, Math.floor(step));
    const [a, b, f] = [POSES[i]!, POSES[i + 1]!, step - i];
    const of = (get: (p: Pose) => number) => mix(get(a), get(b), f);
    slab.rotation.set(
      of((p) => p.turn[0]) + 0.02 * Math.sin(0.5 * t) + 0.05 * py,
      of((p) => p.turn[1]) + 0.03 * Math.sin(0.37 * t) + 0.09 * px,
      of((p) => p.lean),
    );
    slab.position.y = 0.025 * Math.sin(0.6 * t);
    const gap = of((p) => p.gap);
    pair.forEach(({ side, group, lamp, glow }, n) => {
      const at = (k: number) => of((p) => (side < 0 ? p.up : p.down)[k]!);
      group.position.set(at(0) + side * gap, at(1) - side * gap, at(2));
      group.rotation.y = at(3);
      const lit = Math.min(1, gap / 0.07);
      glow.color.copy(dark).lerp(colors[n]!, lit);
      lamp.intensity = 1.5 * lit;
    });

    // Fit the slab, opened a little, to its room, and look past it so that it stands in the middle.
    const half = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const dist = Math.max((W * 1.05 * h) / room.w, (H * 1.75 * h) / room.h) / (2 * half);
    camera.position.set(0, 0, dist / of((p) => p.near) + D / 2);
    camera.setViewOffset(w, h, w / 2 - room.x - room.w / 2, h / 2 - room.y - room.h / 2, w, h);
    render();
  };

  return { draw, dispose };
}
