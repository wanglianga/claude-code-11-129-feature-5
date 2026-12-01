import { useNat } from '../../state/natStore';

/** 两台内部主机的接收档案：回包最终回到原主机的证据 */
export function NatInboxCard() {
  const nat = useNat((s) => s.nat);
  return (
    <section className="nat-card" data-testid="nat-inbox-card">
      <div className="nat-card-title">⑤ 内部主机接收档案（回包归位）</div>
      {nat.hosts.map((h) => {
        const items = nat.hostInbox[h.id] ?? [];
        return (
          <div key={h.id}>
            <div className="field-label" style={{ marginBottom: 3 }}>
              {h.name} · {h.ip} · 已收 {items.length} 个回包
            </div>
            <div className="recv-list" style={{ maxHeight: 150 }} data-testid={`nat-inbox-${h.id}`}>
              {items.length === 0 && <div className="empty">暂无回包；发送请求并跑完回程后在此显示</div>}
              {items.map((d, i) => (
                <div className="nat-inbox-item" key={`${d.traceId}-${i}`}>
                  <div className="nat-inbox-head">
                    <span className="nat-rel-code">代号 {d.sessionCode}</span>
                    <span className="nat-rel-ep mono">{d.remote.ip}:{d.remote.port}</span>
                    <span className="nat-inbox-time">t={d.at}ms</span>
                  </div>
                  <div className="mono" style={{ color: '#a7f3d0' }}>
                    交付目的 {d.packet.dst.ip}:{d.packet.dst.port}（应为本主机内端点）
                  </div>
                  <div style={{ color: 'var(--text-dim)' }}>{d.packet.payload.slice(0, 90)}</div>
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </section>
  );
}
