import type { NatFrame, NatProject } from '../../sim/nat/types';
import { NAT_GW_BOX, NAT_GW_INNER_PORTS, NAT_GW_OUTER_PORTS } from '../../sim/nat/presets';

export interface Pt {
  x: number;
  y: number;
}

export const NAT_VIEW_W = 960;
export const NAT_VIEW_H = 560;
export const HOST_BOX_W = 150;
export const DEV_BOX_H = 64;
export const REMOTE_BOX_W = 160;

export function hostRightPort(h: { x: number; y: number }): Pt {
  return { x: h.x + HOST_BOX_W, y: h.y + DEV_BOX_H / 2 };
}

export function remoteLeftPort(r: { x: number; y: number }): Pt {
  return { x: r.x, y: r.y + DEV_BOX_H / 2 };
}

export function gwInnerPort(index: number): Pt {
  return NAT_GW_INNER_PORTS[Math.min(index, NAT_GW_INNER_PORTS.length - 1)];
}

export function gwOuterPort(index: number): Pt {
  return NAT_GW_OUTER_PORTS[Math.min(index, NAT_GW_OUTER_PORTS.length - 1)];
}

/** 计算一条在途帧所在腿的起止点（用于按模拟时钟定位动画） */
export function frameEndpoints(f: NatFrame, nat: NatProject): { a: Pt; b: Pt } {
  switch (f.leg) {
    case 'inner-in': {
      const hi = nat.hosts.findIndex((h) => h.id === f.fromHostId);
      const h = nat.hosts[Math.max(0, hi)];
      return { a: hostRightPort(h), b: gwInnerPort(Math.max(0, hi)) };
    }
    case 'inner-out': {
      const hi = nat.hosts.findIndex((h) => h.id === f.toHostId);
      const h = nat.hosts[Math.max(0, hi)];
      return { a: gwInnerPort(Math.max(0, hi)), b: hostRightPort(h) };
    }
    case 'outer-out': {
      const ri = nat.remotes.findIndex((r) => r.id === f.toRemoteId);
      const r = nat.remotes[Math.max(0, ri)];
      return { a: gwOuterPort(Math.max(0, ri)), b: remoteLeftPort(r) };
    }
    case 'outer-in': {
      const ri = nat.remotes.findIndex((r) => r.ip === f.packet.src.ip);
      if (ri >= 0) {
        const r = nat.remotes[ri];
        return { a: remoteLeftPort(r), b: gwOuterPort(ri) };
      }
      // 注入的伪远端不在目录/拓扑中：从外网区右缘中部进入
      return { a: { x: NAT_VIEW_W - 24, y: 280 }, b: gwOuterPort(1) };
    }
  }
}

export function progress(sentAt: number, arriveAt: number, now: number): number {
  if (arriveAt <= sentAt) return 1;
  return Math.max(0, Math.min(1, (now - sentAt) / (arriveAt - sentAt)));
}

export function lerp(a: Pt, b: Pt, t: number): Pt {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

export function frameColor(cat: NatFrame['cat']): string {
  if (cat === 'request') return '#38bdf8';
  if (cat === 'echo') return '#34d399';
  return '#fbbf24'; // injected
}

export { NAT_GW_BOX };
