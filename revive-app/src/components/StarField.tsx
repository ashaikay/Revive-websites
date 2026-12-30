import { useEffect, useRef } from 'react';

interface Star { x: number; y: number; tx: number; ty: number; r: number; seed: number; word: boolean; hue: number }
const LINK = 0.052; // how close two stars must be to join, as a share of the word's width

/**
 * A night sky. With a word, stars drift in, find their places and join up to spell it; without one they only twinkle.
 * Decoration only: hidden from screen readers, still for people who ask for less motion, and paused in a hidden tab.
 */
export function StarField({ word, className = '' }: { word?: string; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current, ctx = canvas?.getContext?.('2d');
    if (!canvas || !ctx) return;
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    let stars: Star[] = [], links: [Star, Star][] = [], w = 0, h = 0, frame = 0, began = performance.now();
    const pointer = { x: -999, y: -999 };

    const plan = () => {
      const box = canvas.getBoundingClientRect(), ratio = Math.min(2, window.devicePixelRatio || 1);
      w = box.width; h = box.height;
      if (!w || !h) return;
      canvas.width = Math.round(w * ratio); canvas.height = Math.round(h * ratio); ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      const at = (tx: number, ty: number, r: number, inWord: boolean): Star => ({ x: still ? tx : Math.random() * w, y: still ? ty : Math.random() * h, tx, ty, r, seed: Math.random() * 6.28, word: inWord, hue: tx / w });
      stars = Array.from({ length: Math.round(Math.min(150, (w * h) / 5200)) }, () => { const s = at(Math.random() * w, Math.random() * h, Math.random() * 1.1 + 0.3, false); s.x = s.tx; s.y = s.ty; return s; });
      links = [];
      if (!word) return;
      // Draw the word off screen, then stand stars along it, never too close together.
      const pen = document.createElement('canvas').getContext('2d');
      if (!pen) return;
      const width = Math.min(w * 0.8, 520), size = Math.min(width / (word.length * 0.66), h * 0.72);
      pen.canvas.width = Math.ceil(w); pen.canvas.height = Math.ceil(h);
      pen.font = `800 ${size}px Inter, system-ui, sans-serif`; pen.textAlign = 'center'; pen.textBaseline = 'middle'; pen.fillText(word, w / 2, h / 2);
      const ink = pen.getImageData(0, 0, pen.canvas.width, pen.canvas.height).data, gap = size * 0.058, placed: Star[] = [];
      for (let tries = 0; tries < 9000 && placed.length < 260; tries += 1) {
        const x = w / 2 + (Math.random() - 0.5) * width * 1.2, y = h / 2 + (Math.random() - 0.5) * size;
        if (x < 0 || y < 0 || x >= w || y >= h || !ink[(Math.floor(y) * pen.canvas.width + Math.floor(x)) * 4 + 3]) continue;
        if (placed.some(p => (p.tx - x) ** 2 + (p.ty - y) ** 2 < gap * gap)) continue;
        placed.push(at(x, y, Math.random() * 1.3 + 0.8, true));
      }
      const reach = Math.max(gap * 1.9, width * LINK);
      placed.forEach((a, i) => placed.slice(i + 1).forEach(b => {
        const mid = (Math.floor((a.ty + b.ty) / 2) * pen.canvas.width + Math.floor((a.tx + b.tx) / 2)) * 4 + 3;
        if ((a.tx - b.tx) ** 2 + (a.ty - b.ty) ** 2 < reach * reach && ink[mid]) links.push([a, b]);
      }));
      stars.push(...placed);
    };

    const draw = (now: number) => {
      ctx.clearRect(0, 0, w, h);
      const age = still ? 9 : (now - began) / 1000, joined = Math.max(0, Math.min(1, (age - 1.4) / 1.6));
      // A soft wave of light crosses the word every few seconds.
      const wave = still ? -1 : ((age - 3) / 5.5 % 1) * 1.6 - 0.3;
      for (const s of stars) {
        const pull = s.word && !still ? 1 - Math.exp(-Math.max(0, age - 0.25) * 0.05) : 1;
        if (s.word) {
          s.x += (s.tx + Math.sin(age * 0.8 + s.seed) * 1.4 - s.x) * pull; s.y += (s.ty + Math.cos(age * 0.7 + s.seed) * 1.4 - s.y) * pull;
          const dx = s.x - pointer.x, dy = s.y - pointer.y, d = Math.hypot(dx, dy);
          if (d < 70 && d > 0) { s.x += (dx / d) * (70 - d) * 0.12; s.y += (dy / d) * (70 - d) * 0.12; }
        }
      }
      ctx.lineWidth = 0.8;
      for (const [a, b] of joined ? links : []) {
        const lit = Math.max(0, 1 - Math.abs(a.hue - wave) * 7);
        ctx.strokeStyle = `rgba(${Math.round(129 - 73 * a.hue)}, ${Math.round(140 + 60 * a.hue)}, 255, ${(0.26 + lit * 0.6) * joined})`;
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      }
      for (const s of stars) {
        const lit = s.word ? Math.max(0, 1 - Math.abs(s.hue - wave) * 7) : 0;
        ctx.globalAlpha = s.word ? 0.95 : 0.25 + 0.45 * (0.5 + 0.5 * Math.sin(age * 1.1 + s.seed * 3));
        ctx.fillStyle = s.word ? '#eef4ff' : '#b9c6ff';
        ctx.beginPath(); ctx.arc(s.x, s.y, s.r + lit * 1.3, 0, 6.29); ctx.fill();
      }
      ctx.globalAlpha = 1;
      if (!still && !document.hidden) frame = requestAnimationFrame(draw);
    };
    const restart = () => { cancelAnimationFrame(frame); plan(); frame = requestAnimationFrame(draw); };
    const wake = () => { if (!document.hidden) { cancelAnimationFrame(frame); frame = requestAnimationFrame(draw); } };
    const move = (e: PointerEvent) => { const box = canvas.getBoundingClientRect(); pointer.x = e.clientX - box.left; pointer.y = e.clientY - box.top; };
    restart();
    let last = w;
    // A phone keyboard changes the height, not the width: don't throw the stars about while someone types.
    const resized = () => { const next = canvas.getBoundingClientRect().width; if (Math.abs(next - last) > 4) { last = next; began = performance.now(); restart(); } };
    window.addEventListener('resize', resized); window.addEventListener('pointermove', move); document.addEventListener('visibilitychange', wake);
    return () => { cancelAnimationFrame(frame); window.removeEventListener('resize', resized); window.removeEventListener('pointermove', move); document.removeEventListener('visibilitychange', wake); };
  }, [word]);
  return <canvas ref={ref} className={className} aria-hidden="true" />;
}
