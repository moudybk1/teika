import React, { useEffect, useRef } from "react";
import { dateFromUtcPeriod, formatUsd } from "../lib/format";
import type { OracleFixing } from "@teika/clients";

interface HeroSectionProps {
  latestFixing: { period: number; fixing: OracleFixing } | null;
  isOracleStale: boolean;
}

const VERT = "attribute vec2 a; void main() { gl_Position = vec4(a, 0.0, 1.0); }";

// A graphics card. Its two fans speed up and slow down by themselves, the way the market's price
// does; the Cobalt strip along its top edge burns steadily: the price you fix. Every pixel is one
// ray, walked up to the nearest surface (sphere tracing), with a second walk towards the lamp for
// soft shadows. One unit of length is half the card's length.
const FRAG = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 uRes;   // canvas size in pixels
uniform vec3 uOrb;   // the card on screen: centre x, centre y (from the top), and one unit of length
uniform float uT;    // seconds
uniform float uGrow; // 0 at rest, 1 once the card's back has filled the frame
uniform float uIn;   // 0 on load, 1 once the card has turned into place
uniform float uHold; // 1 while the pointer rests on the lock: both fans hold one steady speed
uniform vec3 uPage;  // page colour: what the frame turns into once the card's back has filled it

const float D = 9.0;      // camera distance
const float PITCH = 0.42; // camera looks down 24 degrees
const float RB = 1.36;    // nothing reaches past this radius
const float FLOOR = -1.02;
const vec3 L = vec3(0.6007, 0.7409, 0.3004); // towards the lamp: upper right, a little in front
const vec3 CARBON = vec3(0.047, 0.071, 0.125);
const vec3 F1 = vec3(-0.46, 0.0, 0.16); // the fans' centres, on the face
const vec3 F2 = vec3(0.48, 0.0, 0.16);

mat3 toObj;  // world to the card's own axes: x along its length, y up its height, z out of its face
vec3 lift;   // where its centre floats
float spinA; // the two fans' angles
float spinB;

float hash(vec2 v) { return fract(sin(dot(v, vec2(12.9898, 78.233))) * 43758.5453); }

mat3 rx(float a) { float c = cos(a), s = sin(a); return mat3(1.0, 0.0, 0.0, 0.0, c, s, 0.0, -s, c); }
mat3 ry(float a) { float c = cos(a), s = sin(a); return mat3(c, 0.0, -s, 0.0, 1.0, 0.0, s, 0.0, c); }
mat3 rz(float a) { float c = cos(a), s = sin(a); return mat3(c, s, 0.0, -s, c, 0.0, 0.0, 0.0, 1.0); }

// Distance to a box of half-size b with corners eased by r.
float box(vec3 p, vec3 b, float r) {
  vec3 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0) - r;
}

// Distance to a disc of radius r and half-thickness h lying in the face.
float disc(vec3 p, float r, float h) {
  vec2 d = vec2(length(p.xy) - r, abs(p.z) - h);
  return min(max(d.x, d.y), 0.0) + length(max(d, 0.0));
}

// The lit strip along the top edge, the slot bracket at one end and the edge connector underneath.
float strip(vec3 q) { return box(q - vec3(0.1, 0.432, 0.0), vec3(0.62, 0.014, 0.1), 0.005); }
float bracket(vec3 q) { return box(q - vec3(-1.05, -0.05, 0.0), vec3(0.012, 0.52, 0.19), 0.006); }
float tab(vec3 q) { return box(q - vec3(-0.28, -0.47, -0.08), vec3(0.42, 0.07, 0.012), 0.004); }

// One fan blade: a thin plate at radius r and angle a from its own middle, pitched like a propeller.
float blade(float r, float a, float z) {
  vec3 b = vec3(r * cos(a) - 0.2, r * sin(a), z);
  b.yz = vec2(0.8253 * b.y + 0.5646 * b.z, 0.8253 * b.z - 0.5646 * b.y);
  return box(b, vec3(0.115, 0.07, 0.008), 0.006);
}

// A nine-blade fan with its hub. The nearest blade may be the next one round, so both are measured.
float fan(vec3 q, float spin) {
  const float SEC = 0.6981317;
  float r = length(q.xy);
  float a = mod(atan(q.y, q.x) + spin + 0.5 * SEC, SEC) - 0.5 * SEC;
  float d = min(blade(r, a, q.z), blade(r, a - sign(a) * SEC, q.z));
  return min(d, disc(q, 0.095, 0.045) - 0.012);
}

// The round wells the fans sit in, and the fans themselves.
float wells(vec3 q) { return min(disc(q - F1, 0.35, 0.11), disc(q - F2, 0.35, 0.11)); }
float fans(vec3 q) { return min(fan(q - F1 + vec3(0.0, 0.0, 0.06), spinA), fan(q - F2 + vec3(0.0, 0.0, 0.06), spinB)); }

// Distance to the nearest surface of the card.
float map(vec3 p) {
  vec3 q = toObj * (p - lift);
  float d = max(box(q, vec3(1.0, 0.43, 0.16), 0.045), -wells(q));
  d = min(d, fans(q));
  d = min(d, strip(q));
  d = min(d, bracket(q));
  return min(d, tab(q));
}

// How much of the lamp reaches p: 1 in the open, 0 behind the card, soft at the edges.
// A larger k is a smaller lamp, so a sharper edge.
float lamp(vec3 p, float k) {
  float b = dot(p, L);
  float h = b * b - dot(p, p) + RB * RB;
  if (h < 0.0) return 1.0;
  h = sqrt(h);
  float t = max(-b - h, 0.02);
  float end = -b + h;
  float res = 1.0;
  for (int i = 0; i < 26; i++) {
    if (t > end) break;
    float d = map(p + L * t);
    res = min(res, k * d / t);
    if (res < 0.01) break;
    t += clamp(d, 0.02, 0.2);
  }
  return smoothstep(0.0, 1.0, res);
}

// The floor under it: Deep Carbon, a little lighter where the lamp falls and darker in the card's shadow.
vec3 ground(vec3 ro, vec3 rd) {
  if (rd.y > -0.001) return CARBON;
  vec3 p = ro + rd * ((FLOOR - ro.y) / rd.y);
  float pool = exp(-dot(p.xz, p.xz) / 5.0);
  return mix(CARBON, vec3(0.1, 0.145, 0.24), 0.62 * pool) * mix(0.4, 1.0, lamp(p, 20.0));
}

// What a ray from the camera meets: the card's colour there and 1, or nothing and 0.
vec4 card(vec3 ro, vec3 rd) {
  float b = dot(ro, rd);
  float h = b * b - dot(ro, ro) + RB * RB;
  if (h < 0.0) return vec4(0.0);
  h = sqrt(h);
  float t = -b - h;
  float end = -b + h;
  float hit = 0.0;
  for (int i = 0; i < 80; i++) {
    float d = map(ro + rd * t);
    if (d < 0.0015) {
      hit = 1.0;
      break;
    }
    t += 0.9 * d;
    if (t > end) break;
  }
  if (hit < 0.5) return vec4(0.0);

  vec3 p = ro + rd * t;
  vec2 e = vec2(0.002, -0.002);
  vec3 n = normalize(e.xyy * map(p + e.xyy) + e.yyx * map(p + e.yyx) + e.yxy * map(p + e.yxy) + e.xxx * map(p + e.xxx));
  // Matte: light wraps round to the far side, the sky fills from above, and nearby surfaces dim each other.
  float near = 0.5 + 0.5 * clamp(map(p + n * 0.09) / 0.09, 0.0, 1.0);
  float wrap = clamp((dot(n, L) + 0.55) / 1.55, 0.0, 1.0);
  float light = (0.14 + 0.34 * (0.5 + 0.5 * n.y) + 0.66 * wrap * (0.6 + 0.4 * wrap) * mix(0.42, 1.0, lamp(p + n * 0.012, 9.0))) * near;
  light = clamp(light, 0.0, 1.0);

  // What the surface is made of: its colour in shade and in full light. White unless told otherwise.
  vec3 q = toObj * (p - lift);
  vec3 lo = vec3(0.4, 0.48, 0.64);
  vec3 hi = vec3(1.0);
  if (strip(q) < 0.004) {
    lo = vec3(0.12, 0.33, 0.9); // the strip is lit from inside: Electric Cobalt even in shade
    hi = vec3(0.3, 0.56, 1.0);
  } else if (tab(q) < 0.004 || bracket(q) < 0.004) {
    lo = vec3(0.23, 0.28, 0.4);
    hi = vec3(0.78, 0.82, 0.9);
  } else if (fans(q) < 0.004) {
    lo = vec3(0.2, 0.25, 0.38);
    hi = vec3(0.84, 0.88, 0.95);
  } else if (wells(q) < 0.006) {
    lo = vec3(0.02, 0.03, 0.06);
    hi = vec3(0.14, 0.18, 0.29);
  }
  return vec4(mix(lo, hi, light), 1.0);
}

void main() {
  // The fans wander by themselves; the lock's hover, or scrolling on, holds them at one steady speed.
  float market = (1.0 - uHold) * (1.0 - smoothstep(0.0, 0.22, uGrow));
  spinA = 1.9 * uT + 1.6 * market * sin(0.7 * uT);
  spinB = 1.9 * uT + 1.9 * market * sin(0.45 * uT + 1.3);

  // At rest the card floats at an angle, having turned into place on load. Scrolling rolls it over
  // its long edge, the lit strip passing first, until its plain back squarely faces the camera.
  float turn = smoothstep(0.0, 0.62, uGrow);
  float rest = 1.0 - turn;
  lift = vec3(0.0, rest * (0.03 * sin(0.6 * uT) - 0.12 * (1.0 - uIn)), 0.0);
  toObj = rz(0.1 * rest)
    * rx(mix(-0.06 + 0.03 * sin(0.23 * uT + 1.0), PITCH - 3.14159265, turn))
    * ry(-rest * (0.5 + 0.1 * sin(0.31 * uT) + 0.9 * (1.0 - uIn)));

  // And brings it closer, until that back fills the frame.
  float zoom = 1.0 + 9.5 * pow(uGrow, 2.2);
  float sp = sin(PITCH), cp = cos(PITCH);
  vec3 ro = D * vec3(0.0, sp, cp);
  vec3 fwd = vec3(0.0, -sp, -cp) * uOrb.z * zoom * sqrt(D * D - 1.0);
  vec2 q = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y) - uOrb.xy;
  vec3 rd = normalize(fwd + vec3(q.x, -q.y * cp, q.y * sp));

  vec3 col = ground(ro, rd);

  // Near the card each pixel is four rays, so its edges are smooth. While it rushes at the camera
  // one is enough, and four would cost too much on a screen it fills.
  float b = dot(ro, rd);
  if (b * b - dot(ro, ro) + (RB + 0.02) * (RB + 0.02) > 0.0) {
    vec4 sum = vec4(0.0);
    float rays = 0.0;
    vec2 o = vec2(0.125, 0.375);
    for (int i = 0; i < 4; i++) {
      if (i > 0 && uGrow > 0.25) break;
      vec2 s = q + o;
      vec4 g = card(ro, normalize(fwd + vec3(s.x, -s.y * cp, s.y * sp)));
      sum += vec4(g.rgb * g.a, g.a);
      rays += 1.0;
      o = vec2(-o.y, o.x);
    }
    col = mix(col, sum.rgb / max(sum.a, 0.001), sum.a / rays);
  }

  col = mix(CARBON, col, smoothstep(0.0, 0.2, uIn));
  col = mix(col, uPage, smoothstep(0.7, 1.0, uGrow));
  gl_FragColor = vec4(col + (hash(gl_FragCoord.xy) - 0.5) / 255.0, 1.0);
}`;

/** Whether the page pins the hero while the card turns over and fills the frame (see app.css). */
const pins = () =>
  !matchMedia("(prefers-reduced-motion: reduce)").matches && CSS.supports("animation-timeline: view()");

/** The graphics card, drawn by one fragment shader. It sits behind the hero and the calculator. */
export const Water: React.FC = () => {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current!;
    const host = canvas.parentElement!;
    const orb = host.querySelector<HTMLElement>(".tk-orb")!;
    const gl = canvas.getContext("webgl", { alpha: false, antialias: false });
    const flat = () => host.setAttribute("data-flat", "");
    if (!gl) return flat();

    const prog = gl.createProgram()!;
    for (const [type, src] of [
      [gl.VERTEX_SHADER, VERT],
      [gl.FRAGMENT_SHADER, FRAG],
    ] as const) {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) console.warn(gl.getShaderInfoLog(sh));
      gl.attachShader(prog, sh);
    }
    gl.bindAttribLocation(prog, 0, "a");
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return flat();
    gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const [uRes, uOrb, uT, uGrow, uPage, uIn, uHold] = [
      "uRes",
      "uOrb",
      "uT",
      "uGrow",
      "uPage",
      "uIn",
      "uHold",
    ].map((name) => gl.getUniformLocation(prog, name));

    // The page colour is a CSS mix, so the browser reports it as rgb(0-255) or color(srgb 0-1).
    const css = getComputedStyle(document.body).backgroundColor;
    const [r = 0.97, g = 0.98, b = 0.99] = (css.match(/[\d.]+/g) ?? []).map(
      (v) => Number(v) / (css.startsWith("rgb") ? 255 : 1),
    );
    gl.uniform3f(uPage!, r, g, b);

    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    // Where the page pins the hero (see app.css), scrolling turns the card over and brings it closer.
    const pinned = pins();
    let frame = 0;
    let seen = true;
    let lastGrow = -1;
    let born = 0; // when the first frame was drawn: the card turns into place from then
    let then = 0;
    // Resting the pointer on the lock, or tabbing to it, holds both fans at one steady speed.
    const lock = document.querySelector(".tk-hero__cta");
    let holding = false;
    let hold = 0;
    const grip = (e: Event) => {
      holding = e.type === "pointerenter" || e.type === "focus";
    };
    const GRIPS = ["pointerenter", "pointerleave", "focus", "blur"];
    if (!still) for (const type of GRIPS) lock?.addEventListener(type, grip);

    const draw = (ms: number) => {
      frame = 0;
      born ||= ms;
      hold += ((holding ? 1 : 0) - hold) * (1 - Math.exp((then - ms) / 170));
      then = ms;
      const grow = pinned ? Math.min(1, Math.max(0, (scrollY / innerHeight - 0.02) / 0.78)) : 0;
      // Once the card's back has filled the frame the picture is one flat colour: nothing left to redraw.
      if (grow < 1 || lastGrow < 1) {
        // The picture is soft everywhere, so 1.5 device pixels is as sharp as it can look.
        const k = Math.min(devicePixelRatio, 1.5);
        const w = Math.round(canvas.clientWidth * k);
        const h = Math.round(canvas.clientHeight * k);
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
          gl.viewport(0, 0, w, h);
        }
        gl.uniform2f(uRes!, w, h);
        gl.uniform3f(uOrb!, orb.offsetLeft * k, orb.offsetTop * k, (orb.offsetWidth / 2) * k);
        gl.uniform1f(uT!, still ? 2.2 : ms / 1000);
        gl.uniform1f(uGrow!, grow);
        gl.uniform1f(uIn!, still ? 1 : 1 - (1 - Math.min(1, (ms - born) / 2400)) ** 3);
        gl.uniform1f(uHold!, hold);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      lastGrow = grow;
      if (!still && seen && !document.hidden) frame = requestAnimationFrame(draw);
    };
    const wake = () => {
      if (!frame) frame = requestAnimationFrame(draw);
    };

    const sizes = new ResizeObserver(() => {
      lastGrow = -1;
      wake();
    });
    sizes.observe(canvas);
    const views = new IntersectionObserver(([entry]) => {
      seen = entry!.isIntersecting;
      if (seen) wake();
    });
    views.observe(canvas);
    document.addEventListener("visibilitychange", wake);
    canvas.addEventListener("webglcontextlost", flat);

    return () => {
      cancelAnimationFrame(frame);
      sizes.disconnect();
      views.disconnect();
      document.removeEventListener("visibilitychange", wake);
      canvas.removeEventListener("webglcontextlost", flat);
      for (const type of GRIPS) lock?.removeEventListener(type, grip);
    };
  }, []);

  // The hero is Deep Carbon until the card's back has grown past the nav or, where the page does not
  // pin it, until it has scrolled away. The page is told, so the nav can wear its dark-surface colours.
  useEffect(() => {
    const pinned = pins();
    const mark = () =>
      document.documentElement.toggleAttribute(
        "data-night",
        scrollY < (pinned ? innerHeight * 0.6 : Math.max(innerHeight, 520) - 60),
      );
    mark();
    addEventListener("scroll", mark, { passive: true });
    addEventListener("resize", mark);
    return () => {
      removeEventListener("scroll", mark);
      removeEventListener("resize", mark);
    };
  }, []);

  return (
    <div className="tk-water" aria-hidden="true">
      <canvas ref={ref} />
      {/* Marks where the card sits and how long it is; shows a plain flat card where WebGL is missing. */}
      <div className="tk-orb" />
    </div>
  );
};

export const HeroSection: React.FC<HeroSectionProps> = ({ latestFixing, isOracleStale }) => (
  <section className="tk-hero" id="top">
    <div className="tk-hero__pin">
      <div className="tk-hero__copy">
        <p className="tk-eyebrow">
          {latestFixing
            ? `H100 index · ${formatUsd(latestFixing.fixing.median, 3)} per GPU-hour`
            : "H100 compute, priced on Stellar"}
        </p>
        <h1 className="tk-h1">
          Fix your GPU price,
          <br />
          one hour at a time.
        </h1>
      </div>

      <a className="tk-hero__cta" href="#market">
        Lock this price
      </a>

      <p className="tk-hero__net">
        <span className={`tk-dot ${!latestFixing ? "" : isOracleStale ? "tk-dot--down" : "tk-dot--up"}`} />
        {latestFixing
          ? `Stellar testnet · ${latestFixing.fixing.sources} providers · ${dateFromUtcPeriod(latestFixing.period)}`
          : "Reading the oracle on Stellar testnet"}
      </p>

      <a className="tk-hero__more" href="#calculator">
        See what it costs
      </a>
    </div>
  </section>
);
