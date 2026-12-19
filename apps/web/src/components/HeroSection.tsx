import React, { useEffect, useRef } from "react";
import { dateFromUtcPeriod, formatUsd } from "../lib/format";
import type { OracleFixing } from "@teika/clients";

interface HeroSectionProps {
  latestFixing: { period: number; fixing: OracleFixing } | null;
  isOracleStale: boolean;
}

const VERT = "attribute vec2 a; void main() { gl_Position = vec4(a, 0.0, 1.0); }";

// A matte white sphere resting in pale liquid, ripples leaving it, lit from the upper right.
// Every pixel is one ray: it meets the sphere or the liquid surface, both solved directly (no marching).
// Units are sphere radii; the camera looks straight at the sphere, so it lands exactly on uOrb.
const FRAG = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 uRes;   // canvas size in pixels
uniform vec3 uOrb;   // sphere on screen: centre x, centre y (from the top), radius
uniform float uT;    // seconds
uniform float uGrow; // 0 at rest, 1 once the sphere has filled the frame
uniform vec3 uPage;  // page colour: still liquid is exactly this, so the scene has no edge

const float D = 9.0;      // camera distance
const float PITCH = 0.42; // camera looks down 24 degrees
const float SEA = -0.8;   // liquid level: the sphere sits a fifth of the way in
const float RW = 0.6;     // radius of the waterline, sqrt(1 - SEA * SEA)
const float AMB = 0.45;
const float DIF = 0.75;

float hash(vec2 v) { return fract(sin(dot(v, vec2(12.9898, 78.233))) * 43758.5453); }

void main() {
  vec3 L = normalize(vec3(0.72, 0.62, 0.3));
  vec2 q = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y) - uOrb.xy;
  float rad = uOrb.z * (1.0 + 8.5 * pow(uGrow, 2.6));
  float sp = sin(PITCH), cp = cos(PITCH);
  vec3 ro = D * vec3(0.0, sp, cp);
  vec3 rd = normalize(vec3(0.0, -sp, -cp) * rad * sqrt(D * D - 1.0) + vec3(q.x, -q.y * cp, q.y * sp));
  float px = 1.0 / rad;

  vec3 col = uPage;

  if (rd.y < -0.001) {
    vec3 p = ro + rd * ((SEA - ro.y) / rd.y);
    float r = length(p.xz);
    float s = max(r - RW, 0.0);
    vec2 dir = p.xz / max(r, 0.001);
    // Slope of the surface along the way out: a wave that travels, widens and dies down.
    float sl = 0.19 * exp(-s * 0.15) * smoothstep(0.0, 0.5, s) * sin(5.6 * pow(s, 0.88) - uT * 1.15);
    vec3 n = normalize(vec3(-sl * dir.x, 1.0, -sl * dir.y));

    // The sphere's shadow, softer the further it falls, and the dark seam where it meets the liquid.
    float along = max(dot(-p, L), 0.0);
    float pen = 0.1 + 0.26 * along;
    float sun = smoothstep(1.0 - pen, 1.0 + pen, length(p + L * along));
    float seam = 1.0 - 0.34 * exp(-s * 4.0);

    float light = AMB * (0.5 + 0.5 * n.y) * seam + DIF * max(dot(n, L), 0.0) * mix(0.6, 1.0, sun);
    // Slopes that face the camera mirror the bright room overhead, the others its dim horizon.
    vec3 m = reflect(rd, n);
    vec3 liquid = uPage * (light / (AMB + DIF * L.y) + 0.27 * (m.y + rd.y));
    // The liquid sits a little in shade, more so towards the camera.
    liquid *= 0.95 - 0.07 * smoothstep(-1.0, 3.0, p.z);

    // The sphere mirrored in the liquid, bent by the ripples.
    float mb = dot(p, m);
    float mh = mb * mb - dot(p, p) + 1.0;
    liquid = mix(liquid, vec3(0.97), 0.3 * smoothstep(0.0, 0.6, mh) * step(mb, 0.0));

    col = mix(min(liquid, vec3(1.0)), uPage, smoothstep(2.4, 9.0, r));
  }

  float b = dot(ro, rd);
  float h = b * b - dot(ro, ro) + 1.0;
  if (h > 0.0) {
    vec3 ns = ro + rd * (-b - sqrt(h));
    float wrap = clamp((dot(ns, L) + 0.55) / 1.55, 0.0, 1.0);
    float bounce = 0.16 * max(-ns.y - 0.1, 0.0);
    float seam = 1.0 - 0.3 * exp(-(ns.y - SEA) * 8.0);
    float light = (0.13 + 0.36 * (0.5 + 0.5 * ns.y) + 0.66 * wrap * (0.6 + 0.4 * wrap) + bounce) * seam;
    vec3 ball = mix(vec3(0.71, 0.725, 0.76), vec3(1.0), clamp(light, 0.0, 1.0));
    float edge = 1.0 - smoothstep(1.0 - 1.5 * px, 1.0, sqrt(max(dot(ro, ro) - b * b, 0.0)));
    col = mix(col, ball, edge * smoothstep(-2.0 * px, 2.0 * px, ns.y - SEA));
  }

  col = mix(col, uPage, smoothstep(0.7, 1.0, uGrow));
  gl_FragColor = vec4(col + (hash(gl_FragCoord.xy) - 0.5) / 255.0, 1.0);
}`;

/** The water and the sphere, drawn by one fragment shader. It sits behind the hero and the calculator. */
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
    const [uRes, uOrb, uT, uGrow, uPage] = ["uRes", "uOrb", "uT", "uGrow", "uPage"].map((name) =>
      gl.getUniformLocation(prog, name),
    );

    // The page colour is a CSS mix, so the browser reports it as rgb(0-255) or color(srgb 0-1).
    const css = getComputedStyle(document.body).backgroundColor;
    const [r = 0.93, g = 0.94, b = 0.95] = (css.match(/[\d.]+/g) ?? []).map(
      (v) => Number(v) / (css.startsWith("rgb") ? 255 : 1),
    );
    gl.uniform3f(uPage!, r, g, b);

    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    // Where the page pins the hero (see app.css), scrolling grows the sphere until it fills the frame.
    const pinned = !still && CSS.supports("animation-timeline: view()");
    let frame = 0;
    let seen = true;
    let lastGrow = -1;

    const draw = (ms: number) => {
      frame = 0;
      const grow = pinned ? Math.min(1, Math.max(0, (scrollY / innerHeight - 0.02) / 0.78)) : 0;
      // Once the sphere has filled the frame the picture is one flat colour: nothing left to redraw.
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
    };
  }, []);

  return (
    <div className="tk-water" aria-hidden="true">
      <canvas ref={ref} />
      {/* Marks where the sphere sits for the shader, and stands in for it where WebGL is missing. */}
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
