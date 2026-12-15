import { useEffect, useRef } from 'react';

const PI = Math.PI;
const frames = 32;
const cell = 80;

// Project an extruded, reeded gold coin through half a turn. The two faces
// carry the same stamp, so the second half reuses these 32 small sprites.
function gold() {
  const atlas = document.createElement('canvas');
  atlas.width = 8 * cell;
  atlas.height = 5 * cell;
  const g = atlas.getContext('2d');
  if (!g) return null;
  const edge = g.createLinearGradient(0, 6, 0, 74);
  ['#fff9c4', '#ed9b1b', '#743306', '#ffcf49', '#fff6bf', '#b95a03', '#6d2803'].forEach((color, i) => edge.addColorStop(i / 6, color));
  for (let frame = 0; frame < frames; frame++) {
    const angle = frame * PI / frames;
    const width = Math.abs(Math.cos(angle));
    const rim = Math.sin(angle) * Math.sign(Math.cos(angle)) * 4.5;
    g.save();
    g.translate((frame % 8) * cell, Math.floor(frame / 8) * cell);
    g.fillStyle = edge;
    g.beginPath();
    g.ellipse(40 - rim, 40, 34 * width, 34, 0, 0, PI * 2);
    g.fill();
    g.fillRect(40 - rim, 6, 2 * rim, 68);
    g.fillStyle = '#62230188';
    for (let j = 0; j < 22; j++) g.fillRect(40 - rim, 40 - Math.cos(j * PI / 22) * 34, 2 * rim, 1.2);
    if (width > 0.01) {
      g.translate(40 + rim, 40);
      g.scale(width, 1);
      const face = g.createLinearGradient(-25, -24, 25, 24);
      const shine = 0.5 + 0.32 * Math.sin(angle * 2);
      face.addColorStop(0, '#fff3aa');
      face.addColorStop(shine - 0.16, '#f4a51b');
      face.addColorStop(shine, '#fffddb');
      face.addColorStop(shine + 0.16, '#ffcf41');
      face.addColorStop(1, '#b3540a');
      g.fillStyle = face;
      g.beginPath();
      g.arc(0, 0, 34, 0, PI * 2);
      g.fill();
      for (const [radius, color] of [[33, '#fff2a3'], [28, '#bd6406'], [25, '#fff4ab']]) {
        g.beginPath();
        g.arc(0, 0, radius, 0, PI * 2);
        g.lineWidth = 2;
        g.strokeStyle = color;
        g.stroke();
      }
      g.beginPath();
      g.moveTo(0, -19);
      g.bezierCurveTo(-35, 8, -9, 17, -2, 7);
      g.lineTo(-7, 17);
      g.lineTo(7, 17);
      g.lineTo(2, 7);
      g.bezierCurveTo(9, 17, 35, 8, 0, -19);
      g.fillStyle = '#ab5007';
      g.fill();
      g.strokeStyle = '#ffefa2';
      g.stroke();
    }
    g.restore();
  }
  // Last row holds the additive halo and a four-point specular reflection.
  g.translate(40, 4 * cell + 40);
  const halo = g.createRadialGradient(0, 0, 0, 0, 0, 40);
  halo.addColorStop(0, '#fffed5');
  halo.addColorStop(0.18, '#ffca41cf');
  halo.addColorStop(1, '#ff900000');
  g.fillStyle = halo;
  g.fillRect(-40, -40, 80, 80);
  g.translate(80, 0);
  g.fillStyle = '#fffbd5';
  g.beginPath();
  g.moveTo(0, -39);
  for (let i = 0; i < 4; i++) {
    g.quadraticCurveTo(2, -3, 39, 0);
    g.rotate(PI / 2);
  }
  g.fill();
  return atlas;
}

// Replay the same choreography on every screen. Absolute time controls
// the parabolas so dropping frames never slows a coin or delays the win.
function particles() {
  let seed = 87324;
  const random = () => ((seed = Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  return Array.from({ length: 70 }, (_, i) => ({
    x: (i % 2 ? 1 : -1) * (0.12 + random() * 0.87),
    height: 0.41 + random() * 0.52,
    delay: random() * 0.55,
    size: 0.04 + random() * 0.058,
    phase: random() * 2 * PI,
    spin: (i % 3 ? 1 : -1) * (1.4 + random() * 2.5),
  }));
}

function animate(ctx, atlas, points, winner, others, t, seeds) {
  const sprite = (n, x, y, r) => ctx.drawImage(atlas, n % 8 * cell, Math.floor(n / 8) * cell, cell, cell, x - r, y - r, 2 * r, 2 * r);
  function stars(origin, elapsed, count, radius, power) {
    if (elapsed < 0 || elapsed > 1.15) return;
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < count; i++) {
      const p = seeds[i];
      const u = (elapsed - p.delay * 0.68) / 0.76;
      if (u < 0 || u > 1) continue;
      const x = origin.x + p.x * origin.w * radius;
      const y = origin.y - (p.height - 0.42 + u * 0.32) * origin.w * radius;
      const r = p.size * origin.w * power * Math.sin(PI * u);
      ctx.globalAlpha = Math.sin(PI * u) * 0.82;
      sprite(32, x, y, r * 1.42);
      sprite(33, x, y, r);
    }
  }
  const { x, y, w } = winner;
  const age = t - 0.84;
  if (age < 1.84) {
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = age < 0 ? t * 0.52 : Math.max(0, 0.76 - age * 1.5);
    sprite(32, x, y, w * (age < 0 ? 0.18 : 0.53));
    for (const p of seeds) {
      const u = age - p.delay;
      if (u < 0 || u > 1.28) continue;
      ctx.globalAlpha = (1 - u / 1.28) * (0.65 + 0.33 * Math.sin(p.phase + u * 16));
      const lift = p.height * u * 2.4 - 1.22 * u * u;
      sprite(32, x + p.x * u * w, y - lift * w, w * p.size * 0.18);
    }
    ctx.globalCompositeOperation = 'source-over';
    for (let i = 0; i < 29; i++) {
      const p = seeds[i];
      const dt = age - p.delay * 0.75;
      if (dt < 0 || dt > 1.42) continue;
      const lift = Math.sqrt(9.6 * p.height) * dt - 2.4 * dt * dt;
      if (lift < -0.24) continue;
      const r = w * p.size * (0.24 + Math.min(dt, 0.28));
      ctx.save();
      ctx.translate(x + p.x * (0.08 + dt) * w, y - lift * w);
      ctx.rotate(p.phase + p.spin * dt);
      ctx.globalAlpha = Math.min(1, (lift + 0.24) * 3, dt * 32);
      const spin = dt * p.spin + p.phase;
      sprite(Math.floor((spin - Math.floor(spin)) * frames), 0, 0, r);
      ctx.restore();
    }
  }
  stars(points[others[0]], t - 1.98, 9, 0.44, 0.43);
  stars(points[others[1]], t - 2.46, 9, 0.44, 0.43);
  stars(winner, t - 3.05, 20, 0.59, 0.74);
}

export default function MysteryChestEffects({ selected, className }) {
  const canvas = useRef(null);
  useEffect(() => {
    if (![0, 1, 2].includes(selected) || !window.CanvasRenderingContext2D || !window.requestAnimationFrame) return;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (reduce?.matches || document.hidden) return;
    const node = canvas.current;
    const arts = node.parentElement.querySelectorAll('[data-chest-art]');
    if (arts.length !== 3) return;
    const start = performance.now();
    const ctx = node.getContext('2d');
    const atlas = ctx && gold();
    if (!atlas) return;
    const seeds = particles();
    const others = [0, 1, 2].filter(i => i !== selected);
    let frame, points, scale, sampled = false;
    function measure() {
      const box = node.getBoundingClientRect();
      if (!box.width || !box.height) return;
      scale = Math.min(window.devicePixelRatio || 1, 1.5, Math.sqrt(1800000 / (box.width * box.height)));
      node.width = Math.round(box.width * scale);
      node.height = Math.round(box.height * scale);
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      points = Array.from(arts, art => {
        const b = art.getBoundingClientRect();
        return { x: b.left - box.left + b.width / 2, y: b.top - box.top + b.height * 0.62, w: b.width };
      });
    }
    function stop() {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('resize', measure);
      document.removeEventListener('visibilitychange', stop);
      reduce?.removeEventListener?.('change', stop);
      node.width = node.height = 1;
    }
    function paint() {
      const t = (performance.now() - start) / 1000;
      if (t >= 4.2 || document.hidden || reduce?.matches) return stop();
      if (!points || (!sampled && t >= 0.79)) {
        measure();
        sampled = t >= 0.79;
      }
      if (points) {
        ctx.clearRect(0, 0, node.width / scale, node.height / scale);
        animate(ctx, atlas, points, points[selected], others, t, seeds);
      }
      frame = window.requestAnimationFrame(paint);
    }
    window.addEventListener('resize', measure);
    document.addEventListener('visibilitychange', stop);
    reduce?.addEventListener?.('change', stop);
    frame = window.requestAnimationFrame(paint);
    return stop;
  }, [selected]);
  return <canvas ref={canvas} className={className} aria-hidden="true" />;
}
