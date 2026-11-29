import { useEffect, useRef } from 'react';

const YELLOW = '255, 207, 36';

/**
 * The product mark as a live picture: pods orbit outside, packets travel inwards through the
 * iris (the kernel hooks) to the pupil, and the pupil follows the pointer.
 */
export function KernelEyeCanvas({ pods }: { pods: number }) {
    const ref = useRef<HTMLCanvasElement>(null);
    const podCount = useRef(pods);
    podCount.current = pods;

    useEffect(() => {
        const canvas = ref.current;
        const ctx = canvas?.getContext('2d');
        if (!canvas || !ctx) return;
        const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        let w = 0;
        let h = 0;
        const target = { x: 0, y: 0 };
        const look = { x: 0, y: 0 };
        let raf = 0;

        const draw = (now: number) => {
            const t = still ? 4 : now / 1000;
            const s = Math.min(w / 2.62, h / 1.8);
            const cx = w / 2;
            const cy = h / 2;
            look.x += (target.x - look.x) * 0.06;
            look.y += (target.y - look.y) * 0.06;
            const px = cx + look.x * s * 0.09;
            const py = cy + look.y * s * 0.07;
            // A short blink every 7 seconds
            const phase = t % 7;
            const open = !still && phase < 0.28 ? Math.abs(Math.cos((phase / 0.28) * Math.PI)) : 1;

            ctx.clearRect(0, 0, w, h);
            const lid = () => {
                ctx.beginPath();
                ctx.moveTo(cx - s * 1.16, cy);
                ctx.bezierCurveTo(cx - s * 0.6, cy - s * 0.92 * open, cx + s * 0.6, cy - s * 0.92 * open, cx + s * 1.16, cy);
                ctx.bezierCurveTo(cx + s * 0.6, cy + s * 0.92 * open, cx - s * 0.6, cy + s * 0.92 * open, cx - s * 1.16, cy);
                ctx.closePath();
            };

            // Pods and their packet paths
            const n = Math.max(12, Math.min(40, podCount.current || 24));
            for (let i = 0; i < n; i++) {
                const a = (i / n) * Math.PI * 2 + t * 0.035;
                const rx = s * (1.2 + 0.05 * Math.sin(i * 2.4));
                const ry = s * (0.8 + 0.05 * Math.cos(i * 1.7));
                const x = cx + Math.cos(a) * rx;
                const y = cy + Math.sin(a) * ry;
                ctx.strokeStyle = 'rgba(255, 255, 255, .055)';
                ctx.lineWidth = 1;
                ctx.beginPath();
                ctx.moveTo(x, y);
                ctx.lineTo(px, py);
                ctx.stroke();
                const k = (t * 0.22 + i * 0.381) % 1;
                const mx = x + (px - x) * k;
                const my = y + (py - y) * k;
                ctx.fillStyle = `rgba(${YELLOW}, ${0.15 + 0.85 * Math.sin(k * Math.PI)})`;
                ctx.beginPath();
                ctx.arc(mx, my, 1.8, 0, Math.PI * 2);
                ctx.fill();
                ctx.beginPath();
                for (let c = 0; c < 6; c++) {
                    const q = (Math.PI / 3) * c - Math.PI / 2;
                    ctx[c ? 'lineTo' : 'moveTo'](x + 5 * Math.cos(q), y + 5 * Math.sin(q));
                }
                ctx.closePath();
                ctx.fillStyle = '#080808';
                ctx.fill();
                ctx.strokeStyle = i % 5 === 0 ? `rgba(${YELLOW}, .95)` : 'rgba(255, 255, 255, .45)';
                ctx.lineWidth = 1.3;
                ctx.stroke();
            }

            // Iris, clipped by the lids
            ctx.save();
            lid();
            ctx.fillStyle = 'rgba(6, 6, 6, .82)';
            ctx.fill();
            ctx.clip();
            const rings = [0.3, 0.42, 0.55];
            rings.forEach((r, ri) => {
                const count = 54 + ri * 26;
                for (let i = 0; i < count; i++) {
                    const a = (i / count) * Math.PI * 2 + t * (ri % 2 ? -0.06 : 0.05);
                    const wave = 0.5 + 0.5 * Math.sin(i * 0.55 + t * (1.4 - ri * 0.3) + ri * 2);
                    const len = s * (0.03 + 0.065 * wave);
                    const r0 = s * r;
                    ctx.strokeStyle = wave > 0.72 ? `rgba(${YELLOW}, ${0.35 + 0.6 * wave})` : `rgba(255, 255, 255, ${0.1 + 0.2 * wave})`;
                    ctx.lineWidth = 1.5;
                    ctx.beginPath();
                    ctx.moveTo(px + Math.cos(a) * r0, py + Math.sin(a) * r0);
                    ctx.lineTo(px + Math.cos(a) * (r0 + len), py + Math.sin(a) * (r0 + len));
                    ctx.stroke();
                }
            });
            // Sweep
            const sweep = t * 0.9;
            const g = ctx.createConicGradient(sweep, px, py);
            g.addColorStop(0, `rgba(${YELLOW}, 0)`);
            g.addColorStop(0.82, `rgba(${YELLOW}, 0)`);
            g.addColorStop(1, `rgba(${YELLOW}, .2)`);
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(px, py, s * 0.66, 0, Math.PI * 2);
            ctx.fill();
            // Pupil
            ctx.beginPath();
            for (let c = 0; c < 6; c++) {
                const q = (Math.PI / 3) * c - Math.PI / 2;
                ctx[c ? 'lineTo' : 'moveTo'](px + s * 0.22 * Math.cos(q), py + s * 0.22 * Math.sin(q));
            }
            ctx.closePath();
            ctx.lineJoin = 'round';
            ctx.lineWidth = s * 0.03;
            ctx.strokeStyle = ctx.fillStyle = `rgb(${YELLOW})`;
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = '#080808';
            ctx.beginPath();
            ctx.arc(px, py, s * 0.095, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();

            lid();
            ctx.strokeStyle = '#f2f2f2';
            ctx.lineWidth = Math.max(2, s * 0.011);
            ctx.lineJoin = 'round';
            ctx.stroke();
            if (!still) raf = requestAnimationFrame(draw);
        };

        const resize = () => {
            const dpr = window.devicePixelRatio || 1;
            w = canvas.clientWidth;
            h = canvas.clientHeight;
            canvas.width = w * dpr;
            canvas.height = h * dpr;
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            if (still) draw(0);
        };
        const move = (e: MouseEvent) => {
            const r = canvas.getBoundingClientRect();
            target.x = Math.max(-1, Math.min(1, (e.clientX - (r.left + r.width / 2)) / (r.width / 2)));
            target.y = Math.max(-1, Math.min(1, (e.clientY - (r.top + r.height / 2)) / (r.height / 2)));
        };
        const ro = new ResizeObserver(resize);
        ro.observe(canvas);
        resize();
        window.addEventListener('mousemove', move);
        if (!still) raf = requestAnimationFrame(draw);
        return () => {
            cancelAnimationFrame(raf);
            ro.disconnect();
            window.removeEventListener('mousemove', move);
        };
    }, []);

    return <canvas ref={ref} className="kl-eye" aria-hidden="true" />;
}
