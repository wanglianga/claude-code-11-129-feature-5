import { useNat } from '../../state/natStore';
import { NAT_GW_INNER_PORTS, NAT_GW_OUTER_PORTS } from '../../sim/nat/presets';
import {
  NAT_GW_BOX,
  NAT_VIEW_H,
  NAT_VIEW_W,
  frameColor,
  frameEndpoints,
  lerp,
  progress,
  remoteLeftPort,
  hostRightPort,
} from './natGeometry';

/** NAT 拓扑 SVG 画布：内/外两条二层网、双接口网关、两台内部主机、三台回显主机、在途报文 */
export function NatCanvas() {
  const nat = useNat((s) => s.nat);
  const setSelectedTrace = useNat((s) => s.setSelectedTrace);

  return (
    <svg className="canvas nat-canvas" viewBox={`0 0 ${NAT_VIEW_W} ${NAT_VIEW_H}`} preserveAspectRatio="xMidYMid meet">
      <defs>
        <pattern id="nat-grid" width="30" height="30" patternUnits="userSpaceOnUse">
          <path d="M 30 0 L 0 0 0 30" fill="none" stroke="#1e293b" strokeWidth="0.6" />
        </pattern>
      </defs>
      <rect width={NAT_VIEW_W} height={NAT_VIEW_H} fill="url(#nat-grid)" />

      {/* 两侧二层网段背景 */}
      <rect x={24} y={36} width={392} height={492} rx={14} fill="rgba(59,130,246,0.07)" stroke="#1e3a5f" strokeWidth={1.5} />
      <text x={44} y={62} className="nat-zone-label" fill="#60a5fa">
        内网二层 · 192.168.10.0/24（主机 ↔ 网关内接口，直连）
      </text>
      <rect x={544} y={36} width={392} height={492} rx={14} fill="rgba(45,212,191,0.06)" stroke="#134e4a" strokeWidth={1.5} />
      <text x={564} y={62} className="nat-zone-label" fill="#2dd4bf">
        外网二层 · 作者给定直连回显端（不做路由扩展）
      </text>

      {/* 内侧链路：两台主机 → 网关内接口 */}
      {nat.hosts.map((h, i) => {
        const a = hostRightPort(h);
        const b = NAT_GW_INNER_PORTS[i] ?? NAT_GW_INNER_PORTS[0];
        return (
          <g key={`link-in-${h.id}`}>
            <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} className="nat-link nat-link-inner" />
            <text x={(a.x + b.x) / 2} y={(a.y + b.y) / 2 - 6} className="nat-link-label">
              内侧二层 · 延迟 {nat.frameDelayMs}ms
            </text>
            <circle cx={b.x} cy={b.y} r={5} className="nat-if-dot" fill="#3b82f6" />
          </g>
        );
      })}

      {/* 外侧链路：网关外接口 → 三个回显主机 */}
      {nat.remotes.map((r, i) => {
        const a = NAT_GW_OUTER_PORTS[i] ?? NAT_GW_OUTER_PORTS[0];
        const b = remoteLeftPort(r);
        return (
          <g key={`link-out-${r.id}`}>
            <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} className="nat-link nat-link-outer" />
            <text x={(a.x + b.x) / 2} y={(a.y + b.y) / 2 - 6} className="nat-link-label">
              外侧二层 · 邻居目录 {nat.outerNeighbors.some((n) => n.ip === r.ip) ? '✓' : '✗ 缺邻居'}
            </text>
            <circle cx={a.x} cy={a.y} r={5} className="nat-if-dot" fill="#2dd4bf" />
          </g>
        );
      })}

      {/* 双接口 NAT 网关 */}
      <g>
        <rect x={NAT_GW_BOX.x} y={NAT_GW_BOX.y} width={NAT_GW_BOX.w} height={NAT_GW_BOX.h} rx={12} className="nat-gw-rect" />
        <text x={NAT_GW_BOX.x + NAT_GW_BOX.w / 2} y={NAT_GW_BOX.y + 26} className="nat-gw-title">
          双接口 NAT 网关
        </text>
        <text x={NAT_GW_BOX.x + NAT_GW_BOX.w / 2} y={NAT_GW_BOX.y + 48} className="nat-gw-if">
          内接口 {nat.innerIface.ip}
        </text>
        <text x={NAT_GW_BOX.x + NAT_GW_BOX.w / 2} y={NAT_GW_BOX.y + 62} className="nat-gw-mac">
          {nat.innerIface.mac}
        </text>
        <line x1={NAT_GW_BOX.x + 14} y1={NAT_GW_BOX.y + 74} x2={NAT_GW_BOX.x + NAT_GW_BOX.w - 14} y2={NAT_GW_BOX.y + 74} stroke="#6d28d9" strokeWidth={1} />
        <text x={NAT_GW_BOX.x + NAT_GW_BOX.w / 2} y={NAT_GW_BOX.y + 92} className="nat-gw-if">
          外接口 {nat.outerIface.ip}
        </text>
        <text x={NAT_GW_BOX.x + NAT_GW_BOX.w / 2} y={NAT_GW_BOX.y + 106} className="nat-gw-mac">
          {nat.outerIface.mac}
        </text>
        <text x={NAT_GW_BOX.x + NAT_GW_BOX.w / 2} y={NAT_GW_BOX.y + 128} className="nat-gw-mac" fill="#fde68a">
          {nat.model === 'endpoint-reuse' ? '模型：内端点复用端口' : '模型：内端点+远端键'}
        </text>
        <text x={NAT_GW_BOX.x + NAT_GW_BOX.w / 2} y={NAT_GW_BOX.y + 146} className="nat-gw-mac">
          池 [{nat.pool.slice(0, 4).join(',')}{nat.pool.length > 4 ? '…' : ''}] · 寿命 {nat.lifetimeMs}ms
        </text>
      </g>

      {/* 内部主机 */}
      {nat.hosts.map((h) => (
        <g key={h.id}>
          <rect x={h.x} y={h.y} width={150} height={64} rx={8} className="nat-dev-rect nat-host-rect" />
          <text x={h.x + 75} y={h.y + 22} className="nat-dev-name">{h.name}</text>
          <text x={h.x + 75} y={h.y + 40} className="nat-dev-ip">{h.ip}</text>
          <text x={h.x + 75} y={h.y + 55} className="nat-dev-mac">{h.mac}</text>
          <circle cx={h.x + 150} cy={h.y + 32} r={5} fill="#3b82f6" stroke="#fff" strokeWidth={1} />
        </g>
      ))}

      {/* 外部回显主机 */}
      {nat.remotes.map((r) => (
        <g key={r.id}>
          <rect x={r.x} y={r.y} width={160} height={64} rx={8} className="nat-dev-rect nat-remote-rect" />
          <text x={r.x + 80} y={r.y + 22} className="nat-dev-name" fill="#ccfbf1">{r.name}（回显）</text>
          <text x={r.x + 80} y={r.y + 40} className="nat-remote-ip">{r.ip}:{r.echoPort}</text>
          <text x={r.x + 80} y={r.y + 55} className="nat-remote-mac">{r.mac}</text>
          <circle cx={r.x} cy={r.y + 32} r={5} fill="#2dd4bf" stroke="#fff" strokeWidth={1} />
        </g>
      ))}

      {/* 在途教学帧（按模拟时钟定位；点击追踪报文档案） */}
      {nat.inFlight.map((f) => {
        const { a, b } = frameEndpoints(f, nat);
        const t = progress(f.sentAt, f.arriveAt, nat.now);
        const pos = lerp(a, b, t);
        const color = frameColor(f.cat);
        return (
          <g
            key={f.frameId}
            className="nat-inflight"
            transform={`translate(${pos.x}, ${pos.y})`}
            onClick={(e) => {
              e.stopPropagation();
              setSelectedTrace(f.traceId);
            }}
          >
            <title>{`报文 #${f.no} ${f.leg}｜${f.packet.src.ip}:${f.packet.src.port} → ${f.packet.dst.ip}:${f.packet.dst.port}｜代号 ${f.packet.sessionCode}`}</title>
            <circle r={10} fill={color} />
            <text y={3.5} className="nat-chip-label">{f.no}</text>
          </g>
        );
      })}
    </svg>
  );
}
