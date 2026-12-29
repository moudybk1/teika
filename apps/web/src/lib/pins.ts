// The fingerprint in "Transparency": a SHA-256 is 256 bits, so it stands as a chip with 16 by 16 pins,
// tall for a 1 and short for a 0. Another file, or one changed digit, is another chip.
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { bitsOf } from "./format";
import { DOWN, UP, metal, openStudio, ribbonPaint } from "./studio";

const N = 16;
const PITCH = 0.15;
const TALL = 0.46;
const SHORT = 0.07;

export interface PinsFrame {
  t: number;
  k: number;
  px: number;
  py: number;
  still: boolean;
  hash: string;
  /** The hash to judge every pin against, or null while there is nothing to compare. */
  stored: string | null;
  busy: boolean;
  room: { x: number; y: number; w: number; h: number };
}

export function mountPins(canvas: HTMLCanvasElement) {
  const { scene, camera, key, rim, size, render, dispose } = openStudio(canvas);
  key.position.set(-2.6, 2.6, 4.2);
  key.angle = 0.62;
  key.intensity = 90;

  const chip = new THREE.Group();
  const side = N * PITCH;
  const box = (w: number, h: number, d: number, r: number, material: THREE.Material, z: number) => {
    const mesh = new THREE.Mesh(new RoundedBoxGeometry(w, h, d, 3, r), material);
    mesh.position.z = z;
    mesh.castShadow = mesh.receiveShadow = true;
    chip.add(mesh);
  };
  // The carrier has one corner cut at 45 degrees, the way a real one marks its first pin.
  const [o, c] = [side / 2 + 0.3, 0.34];
  const carrier = new THREE.Shape([[-o, -o], [o, -o], [o, o], [-o + c, o], [-o, o - c]].map(([x, y]) => new THREE.Vector2(x, y)));
  const plate = new THREE.Mesh(
    new THREE.ExtrudeGeometry(carrier, { depth: 0.12, bevelThickness: 0.02, bevelSize: 0.02, bevelOffset: -0.02, bevelSegments: 3 }),
    ribbonPaint.cobalt(),
  );
  plate.position.z = -0.24;
  plate.castShadow = plate.receiveShadow = true;
  chip.add(plate);
  box(side + 0.2, side + 0.2, 0.12, 0.03, metal(0x1a2438, 0.45, 0.7), -0.06);

  const steel = new THREE.Color(0xd5dcea);
  const tint = { up: new THREE.Color(UP), down: new THREE.Color(DOWN) };
  const pins = new THREE.InstancedMesh(new RoundedBoxGeometry(0.098, 0.098, 1, 2, 0.012), metal(0xffffff, 0.3, 0.75), N * N);
  pins.castShadow = pins.receiveShadow = true;
  chip.add(pins);
  const rig = new THREE.Group();
  rig.add(chip, key, key.target, rim);
  scene.add(rig);

  // Each pin's present height and colour; a change runs across the chip from the cut corner.
  const now = Array.from({ length: N * N }, () => ({ z: SHORT, color: steel.clone() }));
  const matrix = new THREE.Matrix4();
  let shown = "";
  let from = { bits: bitsOf("0".repeat(64)), judged: null as boolean[] | null };
  let to = from;
  let since = 0;

  const draw = ({ t, k, px, py, still, hash, stored, busy, room }: PinsFrame) => {
    const { w, h } = size();
    const next = `${hash}:${stored}`;
    if (next !== shown && hash.length === 64) {
      from = shown ? to : from;
      const bits = bitsOf(hash);
      const truth = stored ? bitsOf(stored) : null;
      to = { bits, judged: truth && bits.map((bit, i) => bit === truth[i]) };
      since = t;
      shown = next;
    }
    for (let i = 0; i < N * N; i++) {
      const [col, row] = [i % N, Math.floor(i / N)];
      const reached = still || t - since > (col + row) * 0.045;
      const goal = reached ? to : from;
      const pin = now[i]!;
      const swell = busy ? 0.09 * (1 + Math.sin(t * 9 - (col + row) * 0.55)) : 0;
      pin.z += ((goal.bits[i] ? TALL : SHORT) + swell - pin.z) * Math.min(1, k * 2.2);
      pin.color.lerp(goal.judged ? (goal.judged[i] ? tint.up : tint.down) : steel, Math.min(1, k * 2.2));
      matrix.makeScale(1, 1, pin.z);
      matrix.setPosition((col - (N - 1) / 2) * PITCH, ((N - 1) / 2 - row) * PITCH, pin.z / 2);
      pins.setMatrixAt(i, matrix);
      pins.setColorAt(i, pin.color);
    }
    pins.instanceMatrix.needsUpdate = true;
    pins.instanceColor!.needsUpdate = true;

    chip.rotation.set(-0.92 + 0.06 * py + 0.015 * Math.sin(0.5 * t), 0, 0.62 + 0.14 * px + 0.03 * Math.sin(0.33 * t), "XYZ");
    const half = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    camera.position.set(0, 0, Math.max((4.4 * h) / room.w, (3.5 * h) / room.h) / (2 * half));
    camera.setViewOffset(w, h, w / 2 - room.x - room.w / 2, h / 2 - room.y - room.h / 2, w, h);
    render();
  };

  return { draw, dispose };
}
