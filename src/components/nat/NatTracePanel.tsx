import { useMemo } from 'react';
import { useNat } from '../../state/natStore';
import type { NatPacket, PacketTrace } from '../../sim/nat/types';

const LEG_LABEL: Record<PacketTrace['eth'][number]['leg'], string> = {
  'inner-in': '内侧帧：主机 → 网关内接口',
  'outer-out': '外侧帧：网关外接口 → 回显远端',
  'outer-in': '外侧帧：外部源 → 网关外接口',
  'inner-out': '内侧帧：网关内接口 → 内部主机',
};

function PacketGrid({ p, title, tone }: { p: NatPacket; title: string; tone: string }) {
  return (
    <div className="nat-pkt-block">
      <div className="nat-pkt-block-title">
        <span>{title}</span>
        <span style={{ color: 'var(--text-dim)', fontWeight: 400 }}>报文 #{p.no} · {p.kind}</span>
      </div>
      <div className="nat-pkt-grid">
        <span className="k">源 IP</span><span className="v">{p.src.ip}</span>
        <span className="k">源端口</span><span className="v">{p.src.port}</span>
        <span className="k">目的 IP</span><span className="v">{p.dst.ip}</span>
        <span className="k">目的端口</span><span className="v">{p.dst.port}</span>
        <span className="k">会话代号</span><span className="v" style={{ color: '#e9d5ff' }}>{p.sessionCode}</span>
        <span className="k">正文</span><span className="v">{p.payload}</span>
      </div>
      <div style={{ height: 4, background: tone }} />
    </div>
  );
}

export function NatTracePanel() {
  const nat = useNat((s) => s.nat);
  const selectedTraceId = useNat((s) => s.selectedTraceId);
  const setSelectedTrace = useNat((s) => s.setSelectedTrace);

  const trace = useMemo(
    () => nat.traces.find((t) => t.traceId === selectedTraceId) ?? null,
    [nat.traces, nat.traces.length, selectedTraceId],
  );
  const recent = useMemo(() => nat.traces.slice(-30).reverse(), [nat.traces.length]);

  return (
    <div className="bottom-col trace-col">
      <div className="panel-head">
        <span className="panel-title">报文档案：原报文 / 改写后帧</span>
        <select
          className="select select-small nat-trace-select"
          aria-label="选择报文档案"
          value={selectedTraceId ?? ''}
          onChange={(e) => setSelectedTrace(e.target.value || null)}
        >
          <option value="">选择报文…</option>
          {recent.map((t) => (
            <option key={t.traceId} value={t.traceId}>
              #{t.no} {t.kind === 'request' ? '请求' : '注入'} {t.sessionCode}（{t.result}）
            </option>
          ))}
        </select>
      </div>
      <div className="nat-trace-scroll" data-testid="nat-trace-panel">
        {!trace && (
          <div className="empty">
            点击任意日志行、画布上的报文圆点，或在此选择报文，
            即可查看「原报文 → 网关改写后报文 → 实际封帧（源/目的 MAC 与所属接口）→ 回包/还原」的完整档案。
            {recent.length > 0 && (
              <div style={{ marginTop: 8, display: 'flex', gap: 4, flexWrap: 'wrap', justifyContent: 'center' }}>
                {recent.slice(0, 12).map((t) => (
                  <button key={t.traceId} className="btn btn-small" onClick={() => setSelectedTrace(t.traceId)}>
                    #{t.no} {t.sessionCode}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {trace && (
          <div data-testid="nat-trace-detail" data-trace-id={trace.traceId}>
            <div className="nat-trace-head">
              <span className={`kind-tag ${trace.result === 'delivered' ? 'log-deliver' : trace.result === 'rejected' ? 'log-drop' : 'nat-kind-translate'}`}>
                {trace.result === 'delivered' ? '已交付主机' : trace.result === 'rejected' ? '已拒绝' : '在途/处理中'}
              </span>
              <span className="mono" style={{ color: 'var(--text-dim)' }}>
                {trace.kind === 'request' ? '主机请求链' : '外部注入回包'} · 建立于 t={trace.createdAt}ms
                {trace.mappingId ? ` · 映射 ${trace.mappingId} · 公网端口 ${trace.publicPort}` : ''}
              </span>
            </div>

            {trace.original && <PacketGrid p={trace.original} title={trace.kind === 'request' ? '① 原教学报文（主机发出）' : '① 注入的外部回包'} tone="#3b82f6" />}

            {trace.eth.length > 0 && (
              <div className="nat-pkt-block">
                <div className="nat-pkt-block-title"><span>② 按所属接口封帧（二层头）</span></div>
                {trace.eth.map((e, i) => (
                  <div className="nat-eth-line" key={i}>
                    <span className="iface">[{e.iface === 'inner' ? '内接口' : '外接口'}]</span> {LEG_LABEL[e.leg]}：
                    <span style={{ color: '#fca5a5' }}> 源MAC {e.srcMac}</span>
                    <span style={{ color: '#86efac' }}> → 目的MAC {e.dstMac}</span>
                  </div>
                ))}
              </div>
            )}

            {trace.rewritten && trace.kind === 'request' && (
              <PacketGrid p={trace.rewritten} title="③ 网关地址转换后的报文（源→公网端点）" tone="#0ea5e9" />
            )}
            {trace.echo && <PacketGrid p={trace.echo} title="④ 外部回显主机返回（交换后的端点 + 同一代号）" tone="#34d399" />}
            {trace.restored && <PacketGrid p={trace.restored} title="⑤ 网关核验后还原给内部主机的报文" tone="#34d399" />}

            {trace.result === 'rejected' && (
              <div className="nat-reject-box" data-testid="nat-trace-reject">
                <b>拒绝原因（{trace.rejectKind}）：</b>
                <br />
                {trace.rejectReason}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
