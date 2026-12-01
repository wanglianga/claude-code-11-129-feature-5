import { describe, expect, it } from 'vitest';
import { NatEngine } from './engine';
import {
  buildExperimentA,
  buildExperimentB,
  createNatProject,
  NAT_REMOTES,
} from './presets';
import { runExperimentA, runExperimentB } from './scripts';
import { parsePoolText } from './validate';
import type { NatProject } from './types';

function engine(p: NatProject = createNatProject('test', 'endpoint-reuse')): NatEngine {
  return new NatEngine(p);
}

function kinds(p: NatProject): string[] {
  return p.logs.map((l) => l.kind);
}

function findTrace(p: NatProject, traceId: string) {
  return p.traces.find((t) => t.traceId === traceId)!;
}

/** 跑完一条请求的完整四腿旅程 */
function sendAndDrain(e: NatEngine, hostId: string, remoteId: string, code: string, opts: {
  srcPort?: number; dstPort?: number; payload?: string;
} = {}) {
  const r = e.sendRequest({
    hostId,
    remoteId,
    sessionCode: code,
    srcPort: opts.srcPort ?? 30000,
    dstPort: opts.dstPort,
    payload: opts.payload ?? `body-${code}`,
  });
  expect(r.ok, r.error).toBe(true);
  e.runDrain();
  return r;
}

describe('基础往返：原报文 → 改写帧 → 回显 → 还原交付', () => {
  it('完整旅程字段齐全，回包回到原主机且报文档案四形态可追溯', () => {
    const p = createNatProject('basic', 'endpoint-reuse', { frameDelayMs: 2, lifetimeMs: 5000 });
    const e = new NatEngine(p);
    const h1 = p.hosts[0];
    const e1 = p.remotes[0];
    const r = sendAndDrain(e, h1.id, e1.id, 'BASIC-1');

    // 主机收到 1 条交付，还原目的是 H1 的内部端点
    const inbox = p.hostInbox[h1.id];
    expect(inbox).toHaveLength(1);
    const d = inbox[0];
    expect(d.sessionCode).toBe('BASIC-1');
    expect(d.packet.dst).toEqual({ ip: h1.ip, port: 30000 });
    expect(d.remote).toEqual({ ip: e1.ip, port: 80 });

    const tr = findTrace(p, r.traceId!);
    expect(tr.result).toBe('delivered');
    expect(tr.original?.src).toEqual({ ip: h1.ip, port: 30000 });
    expect(tr.original?.dst).toEqual({ ip: e1.ip, port: 80 });
    // 改写后：源变成公网地址 + 最小空闲端口 50000
    expect(tr.rewritten?.src).toEqual({ ip: p.publicIp, port: 50000 });
    expect(tr.rewritten?.dst).toEqual({ ip: e1.ip, port: 80 });
    expect(tr.rewritten?.sessionCode).toBe('BASIC-1');
    // 回显包携带交换后的端点与同一代号
    expect(tr.echo?.sessionCode).toBe('BASIC-1');
    expect(tr.echo?.dst).toEqual({ ip: p.publicIp, port: 50000 });
    expect(tr.echo?.payload).toContain(`${p.publicIp}:50000`);
    expect(tr.echo?.payload).toContain('BASIC-1');
    // 还原报文
    expect(tr.restored?.dst).toEqual({ ip: h1.ip, port: 30000 });
    // 四段封帧都有二层头与所属接口
    expect(tr.eth.map((x) => x.leg)).toEqual(['inner-in', 'outer-out', 'outer-in', 'inner-out']);
    expect(tr.eth[1]).toMatchObject({ iface: 'outer', srcMac: p.outerIface.mac, dstMac: e1.mac });
    expect(tr.eth[3]).toMatchObject({ iface: 'inner', srcMac: p.innerIface.mac, dstMac: h1.mac });

    expect(kinds(p)).toEqual(expect.arrayContaining([
      'host-send', 'nat-translate', 'echo', 'reply-allow', 'deliver-host',
    ]));
    expect(e.consistencyErrors()).toEqual([]);
  });
});

describe('实验 A：一个内部端点访问三个远端、池仅 2 端口', () => {
  it('复用模型：一个映射/一个端口容纳三条获准远端关系，三回包全部到达', () => {
    const p = buildExperimentA('endpoint-reuse');
    const e = new NatEngine(p);
    const res = runExperimentA(e);

    expect(res.expected).toBe('reuse-3-relations');
    expect(res.sends.every((s) => s.ok)).toBe(true);
    expect(res.mappingCount).toBe(1);
    expect(res.relationCount).toBe(3);
    expect(res.poolUsedPorts).toEqual([50000]); // 始终取最小空闲
    expect(res.poolFullRejects).toBe(0);
    expect(res.h1Deliveries).toBe(3);
    expect(res.deliverCount).toBe(3);
    expect(res.consistencyErrors).toEqual([]);

    const m = p.mappings[0];
    expect(m.publicPort).toBe(50000);
    expect(m.inner).toEqual({ ip: '192.168.10.11', port: 30000 });
    expect(m.remoteKey).toBeNull();
    expect(m.relations.map((r) => r.remote.ip).sort()).toEqual([
      '198.51.100.1', '198.51.100.2', '198.51.100.3',
    ].sort());
    // 每条关系都收到了自己远端的回包，且 replyCount 不被续期逻辑改动寿命
    expect(m.relations.every((r) => r.replyCount === 1)).toBe(true);
  });

  it('细粒度模型：每远端独占槽位，第三关系池满丢弃且不抢占前两个', () => {
    const p = buildExperimentA('endpoint-remote');
    const e = new NatEngine(p);
    const res = runExperimentA(e);

    expect(res.expected).toBe('fine-third-pool-full');
    expect(res.mappingCount).toBe(2);
    expect(res.relationCount).toBe(2);
    expect(res.poolUsedPorts).toEqual([50000, 50001]);
    expect(res.poolFullRejects).toBe(1);
    expect(res.h1Deliveries).toBe(2);
    expect(res.deliverCount).toBe(2);
    expect(res.consistencyErrors).toEqual([]);

    // 前两条映射的键分别包含各自远端
    const keys = p.mappings.map((m) => `${m.publicPort}:${m.remoteKey?.ip}`).sort();
    expect(keys).toEqual(['50000:198.51.100.1', '50001:198.51.100.2']);

    // 第三条请求的报文档案被明确标记池满拒绝，原因含「不抢占」
    const rejected = p.traces.filter((t) => t.result === 'rejected');
    expect(rejected).toHaveLength(1);
    expect(rejected[0].rejectKind).toBe('pool-full');
    expect(rejected[0].rejectReason).toContain('端口池已耗尽');
    expect(rejected[0].rejectReason).toContain('不抢占');
    // 池满日志对应第三条请求（E3 / 代号 NAT-A3）
    const poolLog = p.logs.find((l) => l.kind === 'pool-full')!;
    expect(poolLog.detail).toContain('198.51.100.3');
    expect(poolLog.detail).toContain('NAT-A3');
    expect(kinds(p).filter((k) => k === 'pool-full')).toHaveLength(1);
  });

  it('两种模型结果数量差异是模型差异：复用 3 关系 vs 细粒度 2 关系 + 1 丢弃', () => {
    const reuse = runExperimentA(new NatEngine(buildExperimentA('endpoint-reuse')));
    const fine = runExperimentA(new NatEngine(buildExperimentA('endpoint-remote')));
    expect(reuse.relationCount).toBe(3);
    expect(fine.relationCount).toBe(2);
    expect(fine.poolFullRejects).toBe(1);
    expect(reuse.h1Deliveries - fine.h1Deliveries).toBe(1);
  });
});

describe('实验 B：两台主机使用相同源端口访问同一远端', () => {
  it('内端点由 IP+端口共同定位，两条映射两个端口，回复绝不串线', () => {
    const p = buildExperimentB();
    const e = new NatEngine(p);
    const res = runExperimentB(e);

    expect(res.crossTalk).toBe(0);
    expect(res.mappingCount).toBe(2);
    expect(res.poolUsedPorts).toEqual([50000, 50001]);
    expect(res.h1Deliveries).toHaveLength(1);
    expect(res.h2Deliveries).toHaveLength(1);
    expect(res.h1Deliveries[0]).toMatchObject({
      code: 'NAT-B-H1',
      restoredDst: '192.168.10.11:30000',
      remote: '198.51.100.1:80',
    });
    expect(res.h2Deliveries[0]).toMatchObject({
      code: 'NAT-B-H2',
      restoredDst: '192.168.10.12:30000',
      remote: '198.51.100.1:80',
    });
    expect(res.consistencyErrors).toEqual([]);

    // 映射键的内部 IP 不同，尽管端口都是 30000
    const inners = p.mappings.map((m) => m.inner).sort((a, b) => a.ip.localeCompare(b.ip));
    expect(inners).toEqual([
      { ip: '192.168.10.11', port: 30000 },
      { ip: '192.168.10.12', port: 30000 },
    ]);
  });
});

describe('回包准入：远端 IP/端口精确匹配 + 会话代号', () => {
  function liveRelationProject(lifetimeMs = 5000): { p: NatProject; e: NatEngine; relationId: string; port: number } {
    const p = createNatProject('fake', 'endpoint-reuse', { frameDelayMs: 1, lifetimeMs });
    const e = new NatEngine(p);
    const h1 = p.hosts[0];
    const e1 = p.remotes[0];
    sendAndDrain(e, h1.id, e1.id, 'LIVE-1');
    const m = p.mappings[0];
    return { p, e, relationId: m.relations[0].id, port: m.publicPort };
  }

  it('伪造外部 IP 的回包被 drop-remote 拒绝，主机收不到', () => {
    const { p, e, port } = liveRelationProject();
    const h1 = p.hosts[0];
    const before = p.hostInbox[h1.id].length;
    const r = e.injectReply({
      srcIp: '203.0.113.66', srcPort: 12345, dstPort: port,
      sessionCode: 'LIVE-1', payload: 'fake',
    });
    expect(r.ok).toBe(true);
    e.runDrain();
    const tr = findTrace(p, r.traceId!);
    expect(tr.result).toBe('rejected');
    expect(tr.rejectKind).toBe('drop-remote');
    expect(tr.rejectReason).toContain('精确匹配');
    expect(p.hostInbox[h1.id]).toHaveLength(before);
    expect(kinds(p)).toContain('drop-remote');
  });

  it('合法远端 IP 但端口不精确（9999≠80）同样拒绝', () => {
    const { p, e, port } = liveRelationProject();
    const r = e.injectReply({
      srcIp: '198.51.100.1', srcPort: 9999, dstPort: port, sessionCode: 'LIVE-1',
    });
    e.runDrain();
    expect(findTrace(p, r.traceId!).rejectKind).toBe('drop-remote');
  });

  it('远端端点精确但会话代号错误 → drop-session（不接受旧/伪代号）', () => {
    const { p, e, port } = liveRelationProject();
    const r = e.injectReply({
      srcIp: '198.51.100.1', srcPort: 80, dstPort: port, sessionCode: 'WRONG-CODE',
    });
    e.runDrain();
    const tr = findTrace(p, r.traceId!);
    expect(tr.result).toBe('rejected');
    expect(tr.rejectKind).toBe('drop-session');
  });

  it('公网目的端口无映射（端口从未分配/已释放）→ drop-no-mapping', () => {
    const { p, e } = liveRelationProject();
    const r = e.injectReply({
      srcIp: '198.51.100.1', srcPort: 80, dstPort: 49999, sessionCode: 'LIVE-1',
    });
    e.runDrain();
    expect(findTrace(p, r.traceId!).rejectKind).toBe('drop-no-mapping');
  });
});

describe('寿命与同刻顺序', () => {
  it('回包不续期：处理回包后 expiresAt 与 lastRequestAt 不变', () => {
    const p = createNatProject('ttl', 'endpoint-reuse', { frameDelayMs: 1, lifetimeMs: 100 });
    const e = new NatEngine(p);
    const h1 = p.hosts[0];
    const e1 = p.remotes[0];
    sendAndDrain(e, h1.id, e1.id, 'TTL-1');
    const rel = p.mappings[0].relations[0];
    const expBefore = rel.expiresAt;
    const lastBefore = rel.lastRequestAt;
    expect(expBefore).toBe(p.now + 97); // 关系在 t=1 建立：1 + 100；drain 结束于 t=4
    // 再注入一条精确匹配回包并跑完
    const r = e.injectMatchingReply(rel.id);
    expect(r.ok).toBe(true);
    e.runDrain();
    expect(rel.expiresAt).toBe(expBefore);
    expect(rel.lastRequestAt).toBe(lastBefore);
    expect(rel.replyCount).toBe(2); // 真实回显 1 + 注入匹配回包 1
  });

  it('到期瞬间到达的回包：先清关系再处理回包，回包被拒绝且顺序正确', () => {
    const p = createNatProject('expiry-instant', 'endpoint-reuse', { frameDelayMs: 1, lifetimeMs: 100 });
    const e = new NatEngine(p);
    const h1 = p.hosts[0];
    const e1 = p.remotes[0];
    sendAndDrain(e, h1.id, e1.id, 'EXP-1'); // now=4，关系 expiresAt=101
    const rel = p.mappings[0].relations[0];
    const expiry = rel.expiresAt;
    expect(expiry).toBe(101);

    const injected = e.injectMatchingReply(rel.id, { expireInstant: true });
    expect(injected.ok).toBe(true);
    e.runUntil(expiry);

    // 到期清理与端口释放都发生
    expect(kinds(p)).toContain('relation-expire');
    expect(kinds(p)).toContain('port-release');
    expect(p.mappings).toHaveLength(0);
    expect(e.usedPorts().size).toBe(0);
    // 注入回包被拒绝（映射已随最后关系清除 → 无映射），主机没有新增交付
    const tr = findTrace(p, injected.traceId!);
    expect(tr.result).toBe('rejected');
    expect(tr.rejectKind).toMatch(/^drop-/);
    expect(p.hostInbox[h1.id]).toHaveLength(1);
    // 日志顺序：到期事件先于该回包的拒绝事件
    const expireIdx = p.logs.findIndex((l) => l.kind === 'relation-expire');
    const rejectIdx = p.logs.findIndex((l) => l.traceId === injected.traceId && l.kind.startsWith('drop'));
    expect(expireIdx).toBeGreaterThanOrEqual(0);
    expect(rejectIdx).toBeGreaterThan(expireIdx);
    // 到期时刻精确
    expect(p.logs[expireIdx].time).toBe(101);
  });

  it('复用映射中一条关系到期而映射仍存活时，其到期瞬间旧代号回包走墓碑拒绝', () => {
    const p = createNatProject('partial-expiry', 'endpoint-reuse', { frameDelayMs: 1, lifetimeMs: 100 });
    const e = new NatEngine(p);
    const h1 = p.hosts[0];
    sendAndDrain(e, h1.id, p.remotes[0].id, 'A'); // relA exp=101
    sendAndDrain(e, h1.id, p.remotes[1].id, 'B'); // t=4 发送，网关 t=5 建 relB exp=105
    const m = p.mappings[0];
    const relA = m.relations.find((r) => r.sessionCode === 'A')!;
    expect(m.relations).toHaveLength(2);

    const injected = e.injectMatchingReply(relA.id, { expireInstant: true });
    e.runUntil(101);

    expect(p.mappings).toHaveLength(1); // relB 仍在，端口不释放
    expect(p.mappings[0].relations.map((r) => r.sessionCode)).toEqual(['B']);
    const tr = findTrace(p, injected.traceId!);
    expect(tr.rejectKind).toBe('drop-session');
    expect(tr.rejectReason).toContain('到期');
    expect(p.tombstones).toHaveLength(1);
    // 跑完全部寿命后端口才释放
    e.runAll();
    expect(p.mappings).toHaveLength(0);
    expect(kinds(p).filter((k) => k === 'port-release')).toHaveLength(1);
  });

  it('端口释放再分配后，旧代号回包必须拒绝（防旧包核心场景）', () => {
    const p = createNatProject('realloc', 'endpoint-reuse', {
      pool: [50000, 50001], frameDelayMs: 1, lifetimeMs: 100,
    });
    const e = new NatEngine(p);
    const h1 = p.hosts[0];
    const h2 = p.hosts[1];
    const e1 = p.remotes[0];

    // 第一代：H1:30000 代号 OLD 占用 50000，随后到期释放
    sendAndDrain(e, h1.id, e1.id, 'OLD');
    e.runUntil(101);
    expect(p.mappings).toHaveLength(0);

    // 第二代：H2:30000 代号 NEW 重新分配到最小空闲端口 50000
    sendAndDrain(e, h2.id, e1.id, 'NEW');
    const m2 = p.mappings[0];
    expect(m2.publicPort).toBe(50000);
    expect(m2.inner).toEqual({ ip: h2.ip, port: 30000 });
    expect(m2.relations[0].sessionCode).toBe('NEW');

    // 旧代号 OLD 的回包（来自同一远端精确端点）到达新映射
    const oldReply = e.injectReply({
      srcIp: e1.ip, srcPort: 80, dstPort: 50000, sessionCode: 'OLD', payload: 'stale',
    });
    e.runDrain();
    const tr = findTrace(p, oldReply.traceId!);
    expect(tr.result).toBe('rejected');
    expect(tr.rejectKind).toBe('drop-session');
    // 旧回包没有交给 H1；H2 只收到自己 NEW 会话的回显
    expect(p.hostInbox[h1.id]).toHaveLength(1);
    expect(p.hostInbox[h2.id]).toHaveLength(1);
    expect(p.hostInbox[h2.id][0].sessionCode).toBe('NEW');
    expect(e.consistencyErrors()).toEqual([]);
  });

  it('重复同一三元请求刷新寿命但不新增关系', () => {
    const p = createNatProject('refresh', 'endpoint-reuse', { frameDelayMs: 1, lifetimeMs: 1000 });
    const e = new NatEngine(p);
    const h1 = p.hosts[0];
    const e1 = p.remotes[0];
    sendAndDrain(e, h1.id, e1.id, 'SAME');
    const rel = p.mappings[0].relations[0];
    const firstExpiry = rel.expiresAt;
    // 时钟停在 t=4 时再次发送同一三元
    const r = e.sendRequest({ hostId: h1.id, remoteId: e1.id, sessionCode: 'SAME', srcPort: 30000 });
    expect(r.ok).toBe(true);
    e.runDrain();
    expect(p.mappings[0].relations).toHaveLength(1);
    expect(rel.requestCount).toBe(2);
    expect(rel.expiresAt).toBe(5 + 1000); // 第二次在 t=5 被网关处理
    expect(rel.expiresAt).toBeGreaterThan(firstExpiry);
  });
});

describe('二层邻居目录与封帧', () => {
  it('外侧缺下一跳邻居：改写后帧拒绝且不创建映射/不占端口', () => {
    const p = createNatProject('no-outer-nb', 'endpoint-reuse', { withNeighbors: false });
    const e = new NatEngine(p);
    const h1 = p.hosts[0];
    const e1 = p.remotes[0];
    const r = e.sendRequest({ hostId: h1.id, remoteId: e1.id, sessionCode: 'NO-NB' });
    e.runDrain();
    const tr = findTrace(p, r.traceId!);
    expect(tr.result).toBe('rejected');
    expect(tr.rejectKind).toBe('no-neighbor-outer');
    expect(p.mappings).toHaveLength(0);
    expect(e.usedPorts().size).toBe(0);
    expect(kinds(p)).toContain('no-neighbor-outer');
  });

  it('运行中删除外侧邻居后，新请求被缺邻居拒绝', () => {
    const p = createNatProject('del-outer', 'endpoint-reuse');
    const e = new NatEngine(p);
    e.removeNeighbor('outer', NAT_REMOTES[0].ip);
    const r = e.sendRequest({ hostId: p.hosts[0].id, remoteId: p.remotes[0].id, sessionCode: 'X' });
    e.runDrain();
    expect(findTrace(p, r.traceId!).rejectKind).toBe('no-neighbor-outer');
  });

  it('内侧缺主机邻居：回包通过核验但无法按内接口封帧，拒绝交付', () => {
    const p = createNatProject('no-inner-nb', 'endpoint-reuse', { frameDelayMs: 1 });
    const e = new NatEngine(p);
    // 先删 H1 的内侧目录项（请求出站只依赖外侧目录，仍可完成 NAT 与回显）
    e.removeNeighbor('inner', p.hosts[0].ip);
    const r = e.sendRequest({ hostId: p.hosts[0].id, remoteId: p.remotes[0].id, sessionCode: 'NO-IN' });
    e.runDrain();
    expect(p.hostInbox[p.hosts[0].id]).toHaveLength(0);
    const tr = findTrace(p, r.traceId!);
    expect(tr.result).toBe('rejected');
    expect(tr.rejectKind).toBe('no-neighbor-inner');
    // 映射与关系仍在（回包已通过三元核验，仅 L2 封帧失败）
    expect(p.mappings).toHaveLength(1);
  });

  it('upsertNeighbor 校验 IP/MAC，删除邻居有日志', () => {
    const p = createNatProject('nb-edit', 'endpoint-reuse');
    const e = new NatEngine(p);
    expect(e.upsertNeighbor('outer', { ip: 'bad', mac: 'aa:bb:cc:dd:ee:ff' })).toContain('IP');
    expect(e.upsertNeighbor('outer', { ip: '198.51.100.9', mac: 'zz' })).toContain('MAC');
    expect(e.upsertNeighbor('outer', { ip: '198.51.100.9', mac: 'AA:BB:CC:DD:EE:09' })).toBeNull();
    expect(p.outerNeighbors.some((n) => n.ip === '198.51.100.9' && n.mac === 'aa:bb:cc:dd:ee:09')).toBe(true);
    e.removeNeighbor('outer', '198.51.100.9');
    expect(p.outerNeighbors.some((n) => n.ip === '198.51.100.9')).toBe(false);
  });
});

describe('端口池分配与网关重开', () => {
  it('端口释放后重新分配取最小空闲端口', () => {
    const p = createNatProject('min-free', 'endpoint-remote', {
      pool: [50000, 50001, 50002], frameDelayMs: 1, lifetimeMs: 50,
    });
    const e = new NatEngine(p);
    // 细粒度：H1 访问 E1、E2 各占一个槽（50000、50001）
    sendAndDrain(e, p.hosts[0].id, p.remotes[0].id, 'P1');
    sendAndDrain(e, p.hosts[0].id, p.remotes[1].id, 'P2');
    expect(p.mappings.map((m) => m.publicPort).sort()).toEqual([50000, 50001]);
    e.runUntil(1000); // 全部关系到期、端口释放
    expect(p.mappings).toHaveLength(0);
    // 新会话访问 E3，应重新拿到最小空闲 50000
    sendAndDrain(e, p.hosts[1].id, p.remotes[2].id, 'P3');
    expect(p.mappings[0].publicPort).toBe(50000);
  });

  it('网关重开清空映射与在途，配置与目录保留；旧代号回包被拒', () => {
    const p = buildExperimentA('endpoint-reuse');
    const e = new NatEngine(p);
    const res = runExperimentA(e);
    expect(res.relationCount).toBe(3);

    e.restartGateway();
    expect(p.gatewayRestarts).toBe(1);
    expect(p.mappings).toHaveLength(0);
    expect(p.inFlight).toHaveLength(0);
    expect(e.usedPorts().size).toBe(0);
    // 配置保留
    expect(p.pool).toEqual([50000, 50001]);
    expect(p.outerNeighbors).toHaveLength(3);
    expect(kinds(p)).toContain('gateway-restart');

    // 重开后新请求重新分配 50000
    sendAndDrain(e, p.hosts[1].id, p.remotes[0].id, 'AFTER-RESTART');
    expect(p.mappings[0].publicPort).toBe(50000);
    // 重开前的旧代号回包到达 → 新映射不承认
    const old = e.injectReply({
      srcIp: p.remotes[0].ip, srcPort: 80, dstPort: 50000, sessionCode: 'NAT-A1',
    });
    e.runDrain();
    expect(findTrace(p, old.traceId!).rejectKind).toBe('drop-session');
  });

  it('切换模型清空旧运行态并记录配置日志', () => {
    const p = buildExperimentA('endpoint-reuse');
    const e = new NatEngine(p);
    runExperimentA(e);
    expect(p.mappings.length).toBe(1);
    e.setModel('endpoint-remote');
    expect(p.model).toBe('endpoint-remote');
    expect(p.mappings).toHaveLength(0);
    expect(kinds(p)).toContain('config');
    const res = runExperimentA(e);
    expect(res.poolFullRejects).toBe(1);
  });

  it('配置校验：池/寿命/延迟/公网 IP 非法值被拒绝', () => {
    const p = createNatProject('cfg', 'endpoint-reuse');
    const e = new NatEngine(p);
    expect(e.updateConfig({ pool: [] })).toContain('池');
    expect(e.updateConfig({ pool: [70000] })).toContain('端口');
    expect(e.updateConfig({ lifetimeMs: 0 })).toContain('寿命');
    expect(e.updateConfig({ frameDelayMs: -1 })).toContain('延迟');
    expect(e.updateConfig({ publicIp: '999.1.1.1' })).toContain('IP');
    expect(e.updateConfig({ lifetimeMs: 250 })).toBeNull();
    expect(p.lifetimeMs).toBe(250);
  });
});

describe('输入校验与持久化', () => {
  it('sendRequest / injectReply 拒绝非法输入', () => {
    const e = engine();
    expect(e.sendRequest({ hostId: 'nope', remoteId: p_remote(e), sessionCode: 'x' }).ok).toBe(false);
    const h1 = e.state.hosts[0];
    const r1 = e.sendRequest({ hostId: h1.id, remoteId: e.state.remotes[0].id, sessionCode: '' });
    expect(r1.ok).toBe(false);
    const r2 = e.sendRequest({ hostId: h1.id, remoteId: e.state.remotes[0].id, sessionCode: 'x', srcPort: 70000 });
    expect(r2.ok).toBe(false);
    const r3 = e.injectReply({ srcIp: 'not-ip', srcPort: 1, dstPort: 50000, sessionCode: 'x' });
    expect(r3.ok).toBe(false);
    e.state.now = 100;
    const r4 = e.injectReply({ srcIp: '1.1.1.1', srcPort: 1, dstPort: 50000, sessionCode: 'x', arriveAt: 1 });
    expect(r4.ok).toBe(false); // 到达时刻早于当前时钟
  });

  it('parsePoolText 解析/去重/校验', () => {
    expect(parsePoolText('50000, 50001 50000\n50002')).toEqual({ ok: true, pool: [50000, 50001, 50002] });
    expect(parsePoolText('')).toEqual({ ok: false, error: expect.any(String) });
    expect(parsePoolText('abc')).toEqual({ ok: false, error: expect.any(String) });
    expect(parsePoolText('70000')).toEqual({ ok: false, error: expect.any(String) });
  });

  it('工程可 JSON 序列化/反序列化并在恢复后的引擎上继续运行（刷新恢复）', () => {
    const p = buildExperimentA('endpoint-reuse');
    const e = new NatEngine(p);
    runExperimentA(e);
    const json = JSON.stringify(p);
    const restored = JSON.parse(json) as NatProject;
    const e2 = new NatEngine(restored);
    expect(restored.now).toBe(p.now);
    expect(restored.logs.length).toBe(p.logs.length);
    expect(restored.mappings).toHaveLength(1);
    // 恢复后注入到期瞬间回包仍能按持久化的关系处理
    const rel = restored.mappings[0].relations[0];
    const injected = e2.injectMatchingReply(rel.id, { expireInstant: true });
    expect(injected.ok).toBe(true);
    e2.runUntil(rel.expiresAt);
    const tr = restored.traces.find((t) => t.traceId === injected.traceId)!;
    expect(tr.result).toBe('rejected');
    expect(e2.consistencyErrors()).toEqual([]);
  });
});

function p_remote(e: NatEngine): string {
  return e.state.remotes[0].id;
}
