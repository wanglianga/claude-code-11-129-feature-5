import { useState } from 'react';
import { useNat } from '../../state/natStore';
import { parsePoolText } from '../../sim/nat/validate';

/** 网关参数与两侧下一跳二层地址目录编辑 */
export function NatGatewayCard() {
  const nat = useNat((s) => s.nat);
  const updateConfig = useNat((s) => s.updateConfig);
  const upsertNeighbor = useNat((s) => s.upsertNeighbor);
  const removeNeighbor = useNat((s) => s.removeNeighbor);
  const restartGateway = useNat((s) => s.restartGateway);

  const [poolText, setPoolText] = useState(nat.pool.join(', '));
  const [lifetime, setLifetime] = useState(String(nat.lifetimeMs));
  const [delay, setDelay] = useState(String(nat.frameDelayMs));
  const [pubIp, setPubIp] = useState(nat.publicIp);
  const [innerIp, setInnerIp] = useState('');
  const [innerMac, setInnerMac] = useState('');
  const [outerIp, setOuterIp] = useState('');
  const [outerMac, setOuterMac] = useState('');

  const applyPool = () => {
    const r = parsePoolText(poolText);
    if (!r.ok) {
      useNat.getState().setNotice(r.error);
      return;
    }
    updateConfig({ pool: r.pool });
  };

  const applyTiming = () => {
    updateConfig({ lifetimeMs: Number(lifetime), frameDelayMs: Number(delay), publicIp: pubIp });
  };

  return (
    <section className="nat-card" data-testid="nat-gateway-card">
      <div className="nat-card-title">④ 网关参数与两侧二层目录</div>

      <label className="field">
        <span className="field-label">公网端口池（作者给定，逗号/空格分隔；分配取最小空闲）</span>
        <input className="input mono" name="nat-pool-text" value={poolText} onChange={(e) => setPoolText(e.target.value)} />
      </label>
      <div className="nat-btn-row">
        <button className="btn btn-small" onClick={applyPool}>应用端口池</button>
      </div>

      <div className="nat-form-grid">
        <label className="field">
          <span className="field-label">关系固定寿命 (ms)</span>
          <input className="input mono" name="nat-lifetime" value={lifetime} onChange={(e) => setLifetime(e.target.value)} />
        </label>
        <label className="field">
          <span className="field-label">每腿传输延迟 (ms)</span>
          <input className="input mono" name="nat-delay" value={delay} onChange={(e) => setDelay(e.target.value)} />
        </label>
        <label className="field span-2">
          <span className="field-label">共享公网地址（外接口 IP）</span>
          <input className="input mono" name="nat-public-ip" value={pubIp} onChange={(e) => setPubIp(e.target.value)} />
        </label>
      </div>
      <div className="nat-btn-row">
        <button className="btn btn-small" onClick={applyTiming}>应用时序/地址参数</button>
        <button className="btn btn-small btn-danger" onClick={restartGateway}>重启网关（清空映射）</button>
      </div>

      <NeighborDir
        title="内侧下一跳二层目录（回包还原后封内接口帧用）"
        entries={nat.innerNeighbors}
        ip={innerIp} mac={innerMac}
        onIp={setInnerIp} onMac={setInnerMac}
        onAdd={() => {
          if (upsertNeighbor('inner', { ip: innerIp, mac: innerMac })) {
            setInnerIp('');
            setInnerMac('');
          }
        }}
        onRemove={(ip) => removeNeighbor('inner', ip)}
        testId="nat-inner-neighbors"
      />
      <NeighborDir
        title="外侧下一跳二层目录（改写请求封外接口帧用）"
        entries={nat.outerNeighbors}
        ip={outerIp} mac={outerMac}
        onIp={setOuterIp} onMac={setOuterMac}
        onAdd={() => {
          if (upsertNeighbor('outer', { ip: outerIp, mac: outerMac })) {
            setOuterIp('');
            setOuterMac('');
          }
        }}
        onRemove={(ip) => removeNeighbor('outer', ip)}
        testId="nat-outer-neighbors"
      />
      <div className="hint">
        地址转换后的报文按所属接口封帧：出口下一跳 IP 在对应目录中查不到 MAC 时整帧拒绝
        （不建映射/不占端口）。删除某侧目录条目即可在界面复现「缺邻居则拒绝」。
      </div>
    </section>
  );
}

function NeighborDir(props: {
  title: string;
  entries: { ip: string; mac: string }[];
  ip: string; mac: string;
  onIp: (v: string) => void; onMac: (v: string) => void;
  onAdd: () => void;
  onRemove: (ip: string) => void;
  testId: string;
}) {
  return (
    <div>
      <div className="field-label" style={{ marginBottom: 3 }}>{props.title}</div>
      <table className="nat-nb-table" data-testid={props.testId}>
        <thead>
          <tr><th>下一跳 IP</th><th>二层 MAC</th><th></th></tr>
        </thead>
        <tbody>
          {props.entries.map((n) => (
            <tr key={n.ip}>
              <td className="mono">{n.ip}</td>
              <td className="mono">{n.mac}</td>
              <td style={{ textAlign: 'right' }}>
                <button className="btn btn-small btn-danger" onClick={() => props.onRemove(n.ip)} title="删除该邻居（模拟缺邻居）">删除</button>
              </td>
            </tr>
          ))}
          {props.entries.length === 0 && (
            <tr><td colSpan={3} className="empty">目录为空：去往该侧的报文将因缺邻居被拒绝</td></tr>
          )}
        </tbody>
      </table>
      <div className="nat-nb-add" style={{ marginTop: 4 }}>
        <input className="input mono" placeholder="IP" value={props.ip} onChange={(e) => props.onIp(e.target.value)} aria-label="邻居 IP" />
        <input className="input mono" placeholder="aa:bb:cc:dd:ee:ff" value={props.mac} onChange={(e) => props.onMac(e.target.value)} aria-label="邻居 MAC" />
        <button className="btn btn-small" onClick={props.onAdd}>添加</button>
      </div>
    </div>
  );
}
