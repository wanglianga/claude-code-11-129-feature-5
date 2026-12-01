import { useState } from 'react';
import { useNat } from '../../state/natStore';

/** 伪远端回包注入表单：可任意指定源 IP/端口、目的公网端口、代号与正文 */
export function NatInjectCard() {
  const nat = useNat((s) => s.nat);
  const injectReply = useNat((s) => s.injectReply);

  const mappedPorts = nat.mappings.map((m) => m.publicPort);
  const [srcIp, setSrcIp] = useState('203.0.113.99');
  const [srcPort, setSrcPort] = useState('12345');
  const [dstPort, setDstPort] = useState(mappedPorts[0] ? String(mappedPorts[0]) : '50000');
  const [code, setCode] = useState('FAKE-CODE');
  const [payload, setPayload] = useState('这是伪造外部源的回包');

  return (
    <section className="nat-card" data-testid="nat-inject-card">
      <div className="nat-card-title">③ 异常注入：伪远端 / 旧代号回包</div>
      <div className="nat-form-grid">
        <label className="field">
          <span className="field-label">伪造源 IP（任意外部源）</span>
          <input className="input mono" name="nat-fake-src-ip" value={srcIp} onChange={(e) => setSrcIp(e.target.value)} />
        </label>
        <label className="field">
          <span className="field-label">伪造源端口</span>
          <input className="input mono" name="nat-fake-src-port" value={srcPort} onChange={(e) => setSrcPort(e.target.value)} />
        </label>
        <label className="field span-2">
          <span className="field-label">目的公网端口（回包打向的映射端口）</span>
          <input className="input mono" name="nat-fake-dst-port" list="nat-port-list" value={dstPort} onChange={(e) => setDstPort(e.target.value)} />
          <datalist id="nat-port-list">
            {nat.pool.map((p) => <option key={p} value={String(p)} />)}
          </datalist>
        </label>
        <label className="field span-2">
          <span className="field-label">会话代号（试旧代号/错代号）</span>
          <input className="input mono" name="nat-fake-code" value={code} onChange={(e) => setCode(e.target.value)} />
        </label>
        <label className="field span-2">
          <span className="field-label">正文</span>
          <input className="input" name="nat-fake-payload" value={payload} onChange={(e) => setPayload(e.target.value)} />
        </label>
      </div>
      <div className="nat-btn-row">
        <button
          className="btn btn-warn"
          name="nat-inject-btn"
          onClick={() =>
            injectReply({
              srcIp,
              srcPort: Number(srcPort),
              dstPort: Number(dstPort),
              sessionCode: code,
              payload,
            })
          }
        >
          注入回包（经网关核验）
        </button>
        <button
          className="btn btn-small"
          onClick={() => {
            // 一键填成「当前第一条关系的精确端点+代号」，用于对照合法回包
            const rel = nat.mappings[0]?.relations[0];
            const m = nat.mappings[0];
            if (rel && m) {
              setSrcIp(rel.remote.ip);
              setSrcPort(String(rel.remote.port));
              setDstPort(String(m.publicPort));
              setCode(rel.sessionCode);
            }
          }}
        >
          填入首条合法关系
        </button>
      </div>
      <div className="hint">
        网关只接受「同三元关系已发出过请求」的回包：远端 IP 与端口精确匹配、会话代号匹配。
        注入后点「单步/跑到回包静止」，在底部日志与右侧报文档案查看拒绝原因；
        也可直接用映射行的「到期瞬间回包」按钮复现到期顺序。
      </div>
    </section>
  );
}
