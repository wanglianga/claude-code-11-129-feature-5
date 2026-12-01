import { useMemo, useState } from 'react';
import { useNat } from '../../state/natStore';
import type { NatLogKind } from '../../sim/nat/types';

const KIND_META: Record<NatLogKind, { text: string; cls: string }> = {
  'host-send': { text: '主机发送', cls: 'log-send' },
  'nat-translate': { text: '地址转换', cls: 'nat-kind-translate' },
  'pool-full': { text: '池满丢弃', cls: 'log-drop' },
  'no-neighbor-outer': { text: '外侧缺邻居', cls: 'log-drop' },
  'no-neighbor-inner': { text: '内侧缺邻居', cls: 'log-drop' },
  echo: { text: '回显', cls: 'nat-kind-echo' },
  'reply-allow': { text: '回包放行', cls: 'log-deliver' },
  'drop-no-mapping': { text: '无映射拒绝', cls: 'log-drop' },
  'drop-remote': { text: '远端未获准', cls: 'log-drop' },
  'drop-session': { text: '代号不匹配', cls: 'log-drop' },
  'relation-expire': { text: '关系到期', cls: 'log-age' },
  'port-release': { text: '端口释放', cls: 'nat-kind-expire' },
  'deliver-host': { text: '交付主机', cls: 'log-deliver' },
  'drop-topo': { text: '拓扑缺失', cls: 'log-drop' },
  inject: { text: '注入回包', cls: 'nat-kind-inject' },
  'gateway-restart': { text: '网关重开', cls: 'log-link' },
  config: { text: '配置变更', cls: 'nat-kind-config' },
};

type FilterId = 'all' | 'journey' | 'drop' | 'life';

const FILTERS: { id: FilterId; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'journey', label: '报文旅程' },
  { id: 'drop', label: '丢弃/拒绝' },
  { id: 'life', label: '寿命/重启/配置' },
];

function matchFilter(k: NatLogKind, f: FilterId): boolean {
  if (f === 'all') return true;
  if (f === 'drop') {
    return k.startsWith('drop') || k === 'pool-full' || k.startsWith('no-neighbor');
  }
  if (f === 'journey') {
    return ['host-send', 'nat-translate', 'echo', 'reply-allow', 'deliver-host', 'inject'].includes(k);
  }
  return ['relation-expire', 'port-release', 'gateway-restart', 'config'].includes(k);
}

export function NatLogPanel() {
  const nat = useNat((s) => s.nat);
  const selectedTraceId = useNat((s) => s.selectedTraceId);
  const setSelectedTrace = useNat((s) => s.setSelectedTrace);
  const [filter, setFilter] = useState<FilterId>('all');

  const visible = useMemo(() => {
    const all = nat.logs.slice(-500);
    return all.filter((l) => matchFilter(l.kind, filter));
    // 引擎原地修改数组，依赖长度触发重算
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nat.logs.length, filter]);

  return (
    <div className="bottom-col log-col">
      <div className="panel-head">
        <span className="panel-title">NAT 事件日志（实际模拟生成，{nat.logs.length} 条）</span>
        <div className="filter-row">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              className={`btn btn-small ${filter === f.id ? 'btn-primary' : ''}`}
              onClick={() => setFilter(f.id)}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>
      <div className="log-scroll" data-testid="nat-log-scroll">
        <table className="log-table">
          <tbody>
            {visible.map((l) => {
              const meta = KIND_META[l.kind];
              const selected = l.traceId && l.traceId === selectedTraceId;
              return (
                <tr
                  key={l.seq}
                  className={`log-row nat-log-row-clickable ${meta.cls.startsWith('log-drop') ? '' : ''} ${selected ? 'nat-log-row-selected' : ''}`}
                  data-testid="nat-log-row"
                  onClick={() => l.traceId && setSelectedTrace(l.traceId)}
                  title={l.traceId ? '点击查看该报文的原报文/改写帧档案' : undefined}
                >
                  <td className="log-seq">#{l.seq}</td>
                  <td className="log-time">{l.time}ms</td>
                  <td><span className={`kind-tag ${meta.cls}`}>{meta.text}</span></td>
                  <td className="log-detail">{l.detail}</td>
                </tr>
              );
            })}
            {visible.length === 0 && (
              <tr><td colSpan={4} className="empty">暂无日志：发送请求、执行一键实验或注入回包后，这里由实际模拟事件填充</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
