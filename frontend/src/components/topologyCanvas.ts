/** Simulation and canvas drawing for the pod topology. Plain functions, no React state. */
import { NODE_ZONE_COLORS, type Connection, type PodNode } from './NetworkTopology';

export interface Zone { name: string; ip?: string; color: number; cx: number; cy: number; rx: number; ry: number }

interface Scene {
    connections: Connection[];
    selectedId: string | null;
    hoverId: string | null;
    dragId: string | null;
    isPaused: boolean;
    nsColors: Record<string, { fill: string; stroke: string; label: string }>;
    hiddenNs: Set<string>;
    showNsLinks: boolean;
}

const FONT = '"Geist Variable", system-ui, sans-serif';
const R = 19;

export function stepTopology(pods: PodNode[], zones: Zone[], dragId: string | null) {
    const n = pods.length;
    // Use the room each node has: fewer pods sit further apart.
    const counts = zones.map((_, i) => pods.reduce((c, p) => c + (p.zone === i ? 1 : 0), 0));
    const gaps = zones.map((z, i) => Math.max(66, Math.min(118, Math.sqrt((Math.PI * z.rx * z.ry) / Math.max(1, counts[i])) * 0.62)));
    for (let i = 0; i < n; i++) {
        const a = pods[i];
        if (a.ax !== undefined && a.ay !== undefined) {
            a.vx += (a.ax - a.x) * 0.0022;
            a.vy += (a.ay - a.y) * 0.0022;
        }
        for (let j = i + 1; j < n; j++) {
            const b = pods[j];
            if (a.zone !== b.zone) continue;
            const dx = b.x - a.x || 0.1;
            const dy = b.y - a.y || 0.1;
            const dist = Math.hypot(dx, dy);
            const want = gaps[a.zone ?? 0] + (a.namespace === b.namespace ? 0 : 22);
            if (dist < want) {
                const f = ((want - dist) / dist) * 0.05;
                a.vx -= dx * f; a.vy -= dy * f;
                b.vx += dx * f; b.vy += dy * f;
            }
        }
    }
    const t = performance.now() / 1000;
    pods.forEach((p, i) => {
        if (p.id === dragId) return;
        // A slow drift keeps the map alive without moving pods away from their group.
        p.vx += Math.cos(t * 0.7 + i * 1.7) * 0.012;
        p.vy += Math.sin(t * 0.6 + i * 2.3) * 0.012;
        p.vx *= 0.86; p.vy *= 0.86;
        p.x += p.vx; p.y += p.vy;
        const z = p.zone !== undefined ? zones[p.zone] : undefined;
        if (!z) return;
        // Keep pods, including their labels, inside their node.
        const rx = Math.max(30, z.rx - 46);
        const ry = Math.max(30, z.ry - 56);
        const k = Math.hypot((p.x - z.cx) / rx, (p.y - z.cy) / ry);
        if (k > 1) {
            p.x = z.cx + (p.x - z.cx) / k;
            p.y = z.cy + (p.y - z.cy) / k;
        }
    });
}

const bez = (a: number, c: number, b: number, t: number) => (1 - t) * (1 - t) * a + 2 * (1 - t) * t * c + t * t * b;

function glow(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, color);
    g.addColorStop(0.4, `${color}99`);
    g.addColorStop(1, `${color}00`);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
}

export function drawTopology(ctx: CanvasRenderingContext2D, all: PodNode[], zones: Zone[], scene: Scene) {
    const now = Date.now();
    const pods = all.filter((p) => !scene.hiddenNs.has(p.namespace));
    const byId = new Map(pods.map((p) => [p.id, p]));
    const focus = scene.hoverId ?? scene.selectedId;
    const near = new Set<string>();
    if (focus) {
        near.add(focus);
        scene.connections.forEach((c) => {
            if (c.source === focus) near.add(c.target);
            if (c.target === focus) near.add(c.source);
        });
    }
    const dim = (id: string) => focus !== null && !near.has(id) && near.size > 1;

    const dpr = ctx.canvas.width / (ctx.canvas.clientWidth || ctx.canvas.width);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);

    // 1. Node zones with a light orbiting the boundary
    zones.forEach((z, i) => {
        const c = NODE_ZONE_COLORS[Math.max(0, z.color) % NODE_ZONE_COLORS.length];
        ctx.save();
        ctx.beginPath();
        ctx.ellipse(z.cx, z.cy, z.rx, z.ry, 0, 0, Math.PI * 2);
        ctx.fillStyle = c.fill;
        ctx.fill();
        ctx.strokeStyle = c.stroke;
        ctx.lineWidth = 2;
        ctx.stroke();
        if (!scene.isPaused) {
            const a = (now / 5200 + i * 0.33) * Math.PI * 2;
            ctx.beginPath();
            ctx.ellipse(z.cx, z.cy, z.rx, z.ry, 0, a, a + 0.5);
            ctx.strokeStyle = c.label;
            ctx.lineWidth = 3;
            ctx.lineCap = 'round';
            ctx.shadowColor = c.label;
            ctx.shadowBlur = 14;
            ctx.stroke();
        }
        ctx.restore();

        const text = z.ip ? `${z.name}  ${z.ip}` : z.name;
        ctx.save();
        ctx.font = `600 12px ${FONT}`;
        const w = ctx.measureText(text).width + 22;
        const y = z.cy - z.ry;
        ctx.beginPath();
        ctx.roundRect(z.cx - w / 2, y - 12, w, 24, 12);
        ctx.fillStyle = '#0f0f0f';
        ctx.fill();
        ctx.strokeStyle = c.stroke;
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.fillStyle = c.label;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, z.cx, y + 1);
        ctx.restore();
    });

    // 2. Namespace groups, one per node
    const groups = new Map<string, PodNode[]>();
    pods.forEach((p) => {
        const k = `${p.zone}|${p.namespace}`;
        groups.set(k, [...(groups.get(k) ?? []), p]);
    });
    groups.forEach((list) => {
        const c = scene.nsColors[list[0].namespace];
        if (!c) return;
        const cx = list.reduce((s, p) => s + p.x, 0) / list.length;
        const cy = list.reduce((s, p) => s + p.y, 0) / list.length;
        const r = Math.max(...list.map((p) => Math.hypot(p.x - cx, p.y - cy))) + 42;
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fillStyle = c.fill;
        ctx.fill();
        ctx.setLineDash([6, 5]);
        if (!scene.isPaused) ctx.lineDashOffset = -(now / 90) % 11;
        ctx.strokeStyle = c.stroke;
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.restore();

        // Same-namespace mesh: grouping only, not observed traffic
        if (!scene.showNsLinks) return;
        ctx.save();
        ctx.strokeStyle = c.stroke.replace('0.30)', '0.26)');
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 7]);
        if (!scene.isPaused) ctx.lineDashOffset = -(now / 70) % 10;
        ctx.beginPath();
        for (let i = 0; i < list.length; i++) {
            for (let j = i + 1; j < list.length; j++) {
                ctx.moveTo(list[i].x, list[i].y);
                ctx.lineTo(list[j].x, list[j].y);
            }
        }
        ctx.stroke();
        ctx.restore();
    });

    // 3. Observed connections with moving packets
    scene.connections.forEach((conn, idx) => {
        const a = byId.get(conn.source);
        const b = byId.get(conn.target);
        if (!a || !b) return;
        const faded = focus !== null && near.size > 1 && a.id !== focus && b.id !== focus;
        const color = conn.latency > 10000 ? '#e5565f' : conn.latency > 5000 ? '#d9a036' : '#dfe7f3';
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const len = Math.hypot(dx, dy) || 1;
        const bend = Math.min(60, len * 0.18);
        const cx = (a.x + b.x) / 2 - (dy / len) * bend;
        const cy = (a.y + b.y) / 2 + (dx / len) * bend;
        ctx.save();
        ctx.globalAlpha = faded ? 0.12 : 1;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.quadraticCurveTo(cx, cy, b.x, b.y);
        ctx.strokeStyle = `${color}70`;
        ctx.lineWidth = Math.min(3.5, 1.2 + Math.log10(1 + conn.packets) * 0.7);
        ctx.stroke();

        const ang = Math.atan2(b.y - cy, b.x - cx);
        const tx = b.x - Math.cos(ang) * (R + 3);
        const ty = b.y - Math.sin(ang) * (R + 3);
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(tx - 9 * Math.cos(ang - 0.5), ty - 9 * Math.sin(ang - 0.5));
        ctx.lineTo(tx - 9 * Math.cos(ang + 0.5), ty - 9 * Math.sin(ang + 0.5));
        ctx.closePath();
        ctx.fillStyle = color;
        ctx.fill();

        if (conn.latency > 0) {
            ctx.font = `600 11px ${FONT}`;
            ctx.textAlign = 'center';
            ctx.fillStyle = color;
            ctx.fillText(`${(conn.latency / 1000).toFixed(1)} ms`, bez(a.x, cx, b.x, 0.5), bez(a.y, cy, b.y, 0.5) - 8);
        }
        if (!scene.isPaused && !faded) {
            for (let k = 0; k < 2; k++) {
                const t = (now / 1900 + k * 0.5 + idx * 0.17) % 1;
                glow(ctx, bez(a.x, cx, b.x, t), bez(a.y, cy, b.y, t), 7, color);
            }
        }
        ctx.restore();
    });

    // 4. Pods
    pods.forEach((pod) => {
        const selected = pod.id === scene.selectedId;
        const active = selected || pod.id === scene.hoverId || pod.id === scene.dragId;
        const r = active ? R + 4 : R;
        ctx.save();
        ctx.globalAlpha = dim(pod.id) ? 0.3 : 1;

        if (pod.health === 'critical' && !scene.isPaused) {
            for (let ring = 0; ring < 2; ring++) {
                const phase = ((now + ring * 700) % 1400) / 1400;
                ctx.beginPath();
                ctx.arc(pod.x, pod.y, r + 3 + phase * 15, 0, Math.PI * 2);
                ctx.strokeStyle = `rgba(239,68,68,${(1 - phase) * 0.55})`;
                ctx.lineWidth = 1.5;
                ctx.stroke();
            }
        }
        if (pod.health === 'warning') {
            ctx.save();
            ctx.setLineDash([4, 4]);
            if (!scene.isPaused) ctx.lineDashOffset = -(now / 60) % 16;
            ctx.beginPath();
            ctx.arc(pod.x, pod.y, r + 5, 0, Math.PI * 2);
            ctx.strokeStyle = 'rgba(251,191,36,.6)';
            ctx.lineWidth = 1.5;
            ctx.stroke();
            ctx.restore();
        }
        if (active) glow(ctx, pod.x, pod.y, r + 18, pod.health === 'critical' ? '#e5565f' : pod.health === 'warning' ? '#d9a036' : '#4a8ae8');

        const g = ctx.createRadialGradient(pod.x - r / 3, pod.y - r / 3, 0, pod.x, pod.y, r);
        const stops = pod.health === 'critical' ? ['#f2a0a5', '#e5565f', '#8f2a31']
            : pod.health === 'warning' ? ['#efd08d', '#d9a036', '#8a6114'] : ['#8db8f5', '#4a8ae8', '#2459a8'];
        g.addColorStop(0, stops[0]); g.addColorStop(0.6, stops[1]); g.addColorStop(1, stops[2]);
        ctx.beginPath();
        ctx.arc(pod.x, pod.y, r, 0, Math.PI * 2);
        ctx.fillStyle = g;
        ctx.shadowColor = 'rgba(0,0,0,.55)';
        ctx.shadowBlur = 12;
        ctx.shadowOffsetY = 4;
        ctx.fill();
        ctx.shadowColor = 'transparent';
        ctx.strokeStyle = selected ? '#fff' : 'rgba(255,255,255,.35)';
        ctx.lineWidth = selected ? 2.5 : 1.5;
        ctx.stroke();

        // DNS latency ring (full at 10 ms)
        const frac = Math.min((pod.metrics.dns_latency || 0) / 10000, 1);
        if (frac > 0.04) {
            ctx.beginPath();
            ctx.arc(pod.x, pod.y, r + 4, -Math.PI / 2, -Math.PI / 2 + frac * Math.PI * 2);
            ctx.strokeStyle = frac > 0.8 ? '#e5565f' : frac > 0.5 ? '#d9a036' : '#9dc1f7';
            ctx.lineWidth = 2;
            ctx.stroke();
        }

        // Kubernetes hexagon
        ctx.beginPath();
        for (let i = 0; i < 6; i++) {
            const a = (Math.PI / 3) * i - Math.PI / 2;
            ctx[i ? 'lineTo' : 'moveTo'](pod.x + 7.5 * Math.cos(a), pod.y + 7.5 * Math.sin(a));
        }
        ctx.closePath();
        ctx.fillStyle = 'rgba(255,255,255,.95)';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(pod.x, pod.y, 2.9, 0, Math.PI * 2);
        ctx.fillStyle = stops[2];
        ctx.fill();

        if (pod.connections > 0) {
            ctx.beginPath();
            ctx.arc(pod.x + r - 3, pod.y - r + 3, 8, 0, Math.PI * 2);
            ctx.fillStyle = '#0f0f0f';
            ctx.fill();
            ctx.strokeStyle = '#dfe7f3';
            ctx.lineWidth = 1.3;
            ctx.stroke();
            ctx.fillStyle = '#ededed';
            ctx.font = `600 9px ${FONT}`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(String(pod.connections), pod.x + r - 3, pod.y - r + 3.5);
        }

        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.font = `${active ? 600 : 500} 11px ${FONT}`;
        const name = active ? pod.name : pod.label ?? pod.name;
        ctx.lineWidth = 3;
        ctx.strokeStyle = 'rgba(10,10,10,.9)';
        ctx.strokeText(name, pod.x, pod.y + r + 6);
        ctx.fillStyle = '#ededed';
        ctx.fillText(name, pod.x, pod.y + r + 6);
        ctx.restore();
    });
}
