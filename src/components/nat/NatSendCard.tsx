import { useState } from 'react';
import { useNat } from '../../state/natStore';
import type { ExperimentAResult, ExperimentBResult } from '../../sim/nat/scripts';

/** 发送教学请求表单 + 两组一键实验的结果摘要 */
export function NatSendCard() {
  const nat = useNat((s) => s.nat);
  const lastA = useNat((s) => s.lastExperimentA);
  const lastB = useNat((s) => s.lastExperimentB);
  const sendRequest = useNat((s) => s.sendRequest);

  const [hostId, setHostId] = useState(nat.hosts[0]?.id ?? '');
  const [srcPort, setSrcPort] = useState('30000');
  const [remoteId, setRemoteId] = useState(nat.remotes[0]?.id ?? '');
  const [dstPort, setDstPort] = useState(String(nat.remotes[0]?.echoPort ?? 80));
  const [code, setCode] = useState(`S-${String(nat.nextNo).padStart(4, '0')}`);
  const [payload, setPayload] = useState('hello-nat');

  const onRemoteChange = (id: string) => {
    setRemoteId(id);
    const r = nat.remotes.find((x) => x.id === id);
    if (r) setDstPort(String(r.echoPort));
  };

  const submit = () => {
    const sp = Number(srcPort);
    const dp = Number(dstPort);
    sendRequest({
      hostId,
      remoteId,
      srcPort: Number.isInteger(sp) ? sp : NaN,
      dstPort: Number.isInteger(dp) ? dp : NaN,
      sessionCode: code,
      payload,
    });
  };

  return (
    <section className="nat-card" data-testid="nat-send-card">
      <div className="nat-card-title">① 发送教学请求（主机 → 外网回显端）</div>
      <div className="nat-form-grid">
        <label className="field span-2">
          <span className="field-label">内部主机（内端点 = IP + 源端口）</span>
          <select className="select" name="nat-host" value={hostId} onChange={(e) => setHostId(e.target.value)}>
            {nat.hosts.map((h) => (
              <option key={h.id} value={h.id}>{h.name} · {h.ip}</option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field-label">源端口（16 位）</span>
          <input className="input mono" name="nat-src-port" value={srcPort} onChange={(e) => setSrcPort(e.target.value)} />
        </label>
        <label className="field">
          <span className="field-label">会话代号（防旧包字段）</span>
          <input className="input mono" name="nat-code" value={code} onChange={(e) => setCode(e.target.value)} />
        </label>
        <label className="field span-2">
          <span className="field-label">外部回显主机（远端 IP）</span>
          <select className="select" name="nat-remote" value={remoteId} onChange={(e) => onRemoteChange(e.target.value)}>
            {nat.remotes.map((r) => (
              <option key={r.id} value={r.id}>{r.name} · {r.ip}</option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field-label">目的远端端口</span>
          <input className="input mono" name="nat-dst-port" value={dstPort} onChange={(e) => setDstPort(e.target.value)} />
        </label>
        <label className="field">
          <span className="field-label">正文</span>
          <input className="input" name="nat-payload" value={payload} onChange={(e) => setPayload(e.target.value)} />
        </label>
      </div>
      <div className="nat-btn-row">
        <button className="btn btn-primary" name="nat-send-btn" onClick={submit}>发送请求</button>
        <button
          className="btn"
          title="生成一个不重复的建议会话代号"
          onClick={() => setCode(`S-${String(nat.nextNo + nat.logs.length).padStart(4, '0')}`)}
        >
          建议代号
        </button>
      </div>
      <div className="hint">
        报文字段：源/目的 IP、源/目的 16 位端口、会话代号、正文。发送后可用「单步」观察
        内网腿→网关改写→外网腿→回显→还原回程；点击底部日志或画布报文可看原报文与改写后帧。
      </div>
      {lastA && <ExperimentABox res={lastA} />}
      {lastB && <ExperimentBBox res={lastB} />}
    </section>
  );
}

function ExperimentABox({ res }: { res: ExperimentAResult }) {
  const ok = res.consistencyErrors.length === 0;
  const reuse = res.model === 'endpoint-reuse';
  return (
    <div className={`nat-exp-result ${reuse ? 'ok' : 'warn'}`} data-testid="nat-exp-a-result">
      <b>实验 A 结果（{reuse ? '复用模型' : '细粒度模型'}）</b>
      <br />
      映射 {res.mappingCount} · 关系 {res.relationCount} · 占用端口 [{res.poolUsedPorts.join(', ')}] ·
      H1 收到回包 {res.h1Deliveries}/3 · 池满丢弃 {res.poolFullRejects} · 其他拒绝 {res.remoteRejects + res.sessionRejects + res.neighborRejects}
      <br />
      {reuse
        ? '复用模型：同一内端点的三条远端关系共享端口 50000，三关系全部容纳（符合模型设计）。'
        : '细粒度模型：E1/E2 各占 50000/50001，E3 因池（仅 2 端口）耗尽被明确丢弃，不抢占已有关系。'}
      {!ok && <><br /><span style={{ color: '#fca5a5' }}>一致性自检：{res.consistencyErrors.join('；')}</span></>}
    </div>
  );
}

function ExperimentBBox({ res }: { res: ExperimentBResult }) {
  const ok = res.consistencyErrors.length === 0 && res.crossTalk === 0;
  return (
    <div className={`nat-exp-result ${ok ? 'ok' : 'warn'}`} data-testid="nat-exp-b-result">
      <b>实验 B 结果（两台主机相同源端口 30000 → E1）</b>
      <br />
      H1 收到 {res.h1Deliveries.length} 个（{res.h1Deliveries.map((d) => d.code).join(', ') || '无'}），
      还原目的 {res.h1Deliveries[0]?.restoredDst ?? '—'}
      <br />
      H2 收到 {res.h2Deliveries.length} 个（{res.h2Deliveries.map((d) => d.code).join(', ') || '无'}），
      还原目的 {res.h2Deliveries[0]?.restoredDst ?? '—'}
      <br />
      串线 {res.crossTalk} 次 · 映射 {res.mappingCount} 条 · 端口 [{res.poolUsedPorts.join(', ')}]
      {!ok && <><br /><span style={{ color: '#fca5a5' }}>异常：{res.consistencyErrors.join('；') || '存在串线'}</span></>}
    </div>
  );
}
