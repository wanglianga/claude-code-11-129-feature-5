import { useNat } from '../../state/natStore';
import { endpoint } from '../../sim/nat/engine';

/** 映射表 + 每条三元关系的剩余寿命与「正常回包 / 到期瞬间回包」检查按钮 */
export function NatMappingsCard() {
  const nat = useNat((s) => s.nat);
  const replyFromRelation = useNat((s) => s.replyFromRelation);
  const expiryReplyFromRelation = useNat((s) => s.expiryReplyFromRelation);

  const usedPorts = new Map(nat.mappings.map((m) => [m.publicPort, m.id]));
  const relationCount = nat.mappings.reduce((n, m) => n + m.relations.length, 0);

  return (
    <section className="nat-card" data-testid="nat-mappings-card">
      <div className="nat-card-title">
        ② 映射表与三元关系剩余寿命
        <span className={`nat-model-badge ${nat.model === 'endpoint-reuse' ? 'nat-badge-reuse' : 'nat-badge-fine'}`}>
          {nat.model === 'endpoint-reuse' ? '复用：键=内端点' : '细粒度：键=内+远端'}
        </span>
      </div>

      <div>
        <div className="field-label" style={{ marginBottom: 3 }}>
          作者给定公网端口池（分配取最小空闲；{usedPorts.size}/{nat.pool.length} 占用）
        </div>
        <div className="nat-pool-row" data-testid="nat-pool">
          {nat.pool.map((p) => (
            <span key={p} className={`nat-pool-chip ${usedPorts.has(p) ? 'used' : 'free'}`} title={usedPorts.get(p) ? `被映射 ${usedPorts.get(p)} 占用` : '空闲'}>
              {p}
            </span>
          ))}
        </div>
      </div>

      {nat.mappings.length === 0 && (
        <div className="nat-empty">
          当前没有活跃映射。<br />
          发送请求或点击顶部「一键实验 A / B」后，这里会实时显示
          公网端口、内部端点、各获准远端、会话代号与关系剩余寿命。
        </div>
      )}

      {nat.mappings.map((m) => (
        <div className="nat-mapping" key={m.id} data-testid="nat-mapping-row" data-mapping-id={m.id}>
          <div className="nat-mapping-head">
            <span className="nat-mapping-port">公网 {nat.publicIp}:{m.publicPort}</span>
            <span className="nat-mapping-key">
              ← 内端点 {endpoint(m.inner)}
              {m.remoteKey ? ` ｜ 远端键 ${endpoint(m.remoteKey)}` : ' ｜ 多远端复用'}
            </span>
            <span className="tag tag-ok">映射 {m.id}</span>
          </div>
          {m.relations.map((r) => {
            const remain = Math.max(0, r.expiresAt - nat.now);
            const pct = Math.max(0, Math.min(100, (remain / nat.lifetimeMs) * 100));
            return (
              <div className="nat-rel" key={r.id} data-testid="nat-relation-row" data-rel-id={r.id}>
                <div className="nat-rel-row1">
                  <span className="nat-rel-ep">远端 {endpoint(r.remote)}</span>
                  <span className="nat-rel-code" title="教学协议显式防旧包字段（真实 UDP 无此保护）">代号 {r.sessionCode}</span>
                  <span className="nat-rel-counts">请求 {r.requestCount} · 回包 {r.replyCount}</span>
                </div>
                <div className="nat-life">
                  <div className="nat-life-bar">
                    <div className="nat-life-fill" style={{ width: `${pct}%` }} />
                  </div>
                  <span className="nat-life-text">{(remain / 1000).toFixed(2)}s / {(nat.lifetimeMs / 1000).toFixed(0)}s</span>
                </div>
                <div className="nat-rel-actions">
                  <button
                    className="btn btn-small"
                    data-testid="nat-relation-reply"
                    onClick={() => replyFromRelation(r.id)}
                    title="注入一条与该关系远端 IP/端口、代号完全匹配的回包，走完回程交付主机"
                  >
                    模拟该远端回包
                  </button>
                  <button
                    className="btn btn-small btn-warn"
                    data-testid="nat-relation-expiry"
                    onClick={() => expiryReplyFromRelation(r.id)}
                    title="让一条精确匹配回包恰好在关系到期时刻到达：网关先清关系再处理回包，应被拒绝"
                  >
                    到期瞬间回包
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      ))}
      {relationCount > 0 && (
        <div className="hint">
          寿命自「最后一次已发出的请求」起固定，回包不续期；复用映射须等其下<b>所有</b>关系到期才释放端口。
          暂停时模拟时钟与剩余寿命冻结，点「单步/连续」推进。
        </div>
      )}
    </section>
  );
}
