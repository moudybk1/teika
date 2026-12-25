// What the page's 3D scenes share: the room they are lit in, and the two materials of the logo's ribbons.
import * as THREE from "three";

export const COBALT = 0x2563eb;
export const PORCELAIN = 0xf7f9fc;
export const CARBON = 0x0c1220;
export const UP = 0x10b981;
export const DOWN = 0xe11d48;

export const metal = (color: number, roughness: number, metalness = 1) =>
  new THREE.MeshStandardMaterial({ color, roughness, metalness });

export const ribbonPaint = {
  porcelain: () =>
    new THREE.MeshPhysicalMaterial({ color: PORCELAIN, roughness: 0.42, metalness: 0.08, clearcoat: 0.35, clearcoatRoughness: 0.4 }),
  cobalt: () =>
    new THREE.MeshPhysicalMaterial({ color: COBALT, roughness: 0.36, metalness: 0.35, clearcoat: 0.5, clearcoatRoughness: 0.3 }),
};

/** A studio in the dark: a few soft boxes for the metal to reflect, and nothing else. */
function studio(renderer: THREE.WebGLRenderer): THREE.Texture {
  const room = new THREE.Scene();
  room.background = new THREE.Color(0x101a30);
  const panel = (w: number, h: number, at: [number, number, number], power: number, tint = 0xffffff) => {
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(tint).multiplyScalar(power), side: THREE.DoubleSide }),
    );
    mesh.position.set(...at);
    mesh.lookAt(0, 0, 0);
    room.add(mesh);
  };
  panel(7, 3, [2, 6, 3], 7); // the window overhead
  panel(2.2, 7, [-6, 1.5, 2.5], 6); // a strip on the left, for a long highlight down the edges
  panel(2.4, 5, [6.5, 0.5, 1], 2.6, 0xbcd0ff);
  panel(8, 1, [0, -5, 4], 0.7, 0x9db8ff);
  panel(5, 2.5, [-1, 2, -7], 3, 0x88a8ff); // from behind, so the outline lifts off the background
  const pmrem = new THREE.PMREMGenerator(renderer);
  const map = pmrem.fromScene(room, 0.03).texture;
  pmrem.dispose();
  return map;
}

/** A lit, empty scene on a canvas with a transparent background. */
export function openStudio(canvas: HTMLCanvasElement) {
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: "high-performance" });
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1.1;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  const scene = new THREE.Scene();
  const env = studio(renderer);
  scene.environment = env;
  scene.environmentIntensity = 0.95;

  const key = new THREE.SpotLight(0xffffff, 95, 0, 0.55, 0.9);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.012;
  key.shadow.radius = 5;
  Object.assign(key.shadow.camera, { near: 2, far: 10 });
  const rim = new THREE.DirectionalLight(0x7ea2ff, 2.4);
  rim.position.set(-4, 1.5, -3);

  const camera = new THREE.PerspectiveCamera(26, 1, 0.1, 40);
  let w = 0;
  let h = 0;

  return {
    scene,
    camera,
    key,
    rim,
    /** Follows the canvas's size on the page, and returns it. */
    size: () => {
      if (canvas.clientWidth !== w || canvas.clientHeight !== h) {
        w = canvas.clientWidth;
        h = canvas.clientHeight;
        renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
      }
      return { w, h };
    },
    render: () => {
      camera.updateProjectionMatrix();
      renderer.render(scene, camera);
    },
    dispose: () => {
      scene.traverse((o) => {
        if (o instanceof THREE.Mesh) o.geometry.dispose();
      });
      env.dispose();
      renderer.dispose();
    },
  };
}
