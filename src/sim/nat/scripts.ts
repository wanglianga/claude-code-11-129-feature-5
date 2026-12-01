import { NatEngine } from './engine';
import { NatLogKind } from './types';

/**
 * 两组题面必验实验的确定性脚本：在当前工程上按固定序列发请求并跑到回包静止，
 * 返回可直接断言的结果摘要。UI「一键执行」与端到端冒烟共用。
 */

export interface ExperimentAResult {
  model: string;
  sends: { remote: string; code: string; ok: boolean; error?: string }[];
  /** H1（192.168.10.11:30000）实际收到的回包数 */
  h1Deliveries: number;
  mappingCount: number;
  relationCount: number;
  poolUsedPorts: number[];
  poolFullRejects: number;
  remoteRejects: number;
  sessionRejects: number;
  neighborRejects: number;
  translateCount: number;
  echoCount: number;
  deliverCount: number;
  /** 关键结论：复用模型应容纳 3 关系；细粒度模型应出现 1 次池满 */
  expected: 'reuse-3-relations' | 'fine-third-pool-full';
  consistencyErrors: string[];
}

export function runExperimentA(engine: NatEngine): ExperimentAResult {
  const s = engine.state;
  const h1 = s.hosts.find((h) => h.ip === '192.168.10.11') ?? s.hosts[0];
  const remotes = s.remotes.slice(0, 3);
  const codes = ['NAT-A1', 'NAT-A2', 'NAT-A3'];

  const sends = remotes.map((r, i) => {
    const res = engine.sendRequest({
      hostId: h1.id,
      srcPort: 30000,
      remoteId: r.id,
      dstPort: r.echoPort,
      sessionCode: codes[i],
      payload: `实验A请求${i + 1}：${h1.ip}:30000 访问 ${r.ip}`,
    });
    return { remote: `${r.name} ${r.ip}`, code: codes[i], ok: res.ok, error: res.error };
  });

  engine.runDrain();

  const count = (k: NatLogKind) => s.logs.filter((l) => l.kind === k).length;
  const h1Deliveries = s.hostInbox[h1.id]?.length ?? 0;
  const relationCount = s.mappings.reduce((n, m) => n + m.relations.length, 0);

  return {
    model: s.model,
    sends,
    h1Deliveries,
    mappingCount: s.mappings.length,
    relationCount,
    poolUsedPorts: [...engine.usedPorts()].sort((a, b) => a - b),
    poolFullRejects: count('pool-full'),
    remoteRejects: count('drop-remote'),
    sessionRejects: count('drop-session'),
    neighborRejects: count('no-neighbor-outer') + count('no-neighbor-inner'),
    translateCount: count('nat-translate'),
    echoCount: count('echo'),
    deliverCount: count('deliver-host'),
    expected: s.model === 'endpoint-reuse' ? 'reuse-3-relations' : 'fine-third-pool-full',
    consistencyErrors: engine.consistencyErrors(),
  };
}

export interface ExperimentBResult {
  h1Deliveries: { code: string; restoredDst: string; remote: string }[];
  h2Deliveries: { code: string; restoredDst: string; remote: string }[];
  /** 串线次数：回包还原目的 IP 与接收主机不一致 */
  crossTalk: number;
  mappingCount: number;
  poolUsedPorts: number[];
  consistencyErrors: string[];
}

export function runExperimentB(engine: NatEngine): ExperimentBResult {
  const s = engine.state;
  const h1 = s.hosts.find((h) => h.ip === '192.168.10.11') ?? s.hosts[0];
  const h2 = s.hosts.find((h) => h.ip === '192.168.10.12') ?? s.hosts[1];
  const e1 = s.remotes.find((r) => r.ip === '198.51.100.1') ?? s.remotes[0];

  const r1 = engine.sendRequest({
    hostId: h1.id,
    srcPort: 30000,
    remoteId: e1.id,
    dstPort: e1.echoPort,
    sessionCode: 'NAT-B-H1',
    payload: '来自 H1 的相同源端口请求',
  });
  const r2 = engine.sendRequest({
    hostId: h2.id,
    srcPort: 30000,
    remoteId: e1.id,
    dstPort: e1.echoPort,
    sessionCode: 'NAT-B-H2',
    payload: '来自 H2 的相同源端口请求',
  });
  if (!r1.ok || !r2.ok) {
    throw new Error(`实验B 发送失败：${r1.error ?? r2.error}`);
  }
  engine.runDrain();

  const describe = (hostId: string, hostIp: string) =>
    (s.hostInbox[hostId] ?? []).map((d) => ({
      code: d.sessionCode,
      restoredDst: `${d.packet.dst.ip}:${d.packet.dst.port}`,
      remote: `${d.remote.ip}:${d.remote.port}`,
      hostIp,
    }));

  const h1Deliveries = describe(h1.id, h1.ip);
  const h2Deliveries = describe(h2.id, h2.ip);
  const crossTalk = [...h1Deliveries, ...h2Deliveries].filter((d) => {
    const ip = d.restoredDst.split(':')[0];
    return ip !== d.hostIp;
  }).length;

  return {
    h1Deliveries,
    h2Deliveries,
    crossTalk,
    mappingCount: s.mappings.length,
    poolUsedPorts: [...engine.usedPorts()].sort((a, b) => a - b),
    consistencyErrors: engine.consistencyErrors(),
  };
}
