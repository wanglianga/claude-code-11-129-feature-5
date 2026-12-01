import {
  Endpoint,
  ExpiredTombstone,
  NatFrame,
  NatLogEvent,
  NatLogKind,
  NatMapping,
  NatModel,
  NatPacket,
  NatProject,
  NatRelation,
  PacketTrace,
} from './types';
import { isIPv4, isPort, normalizeMac } from './validate';

/**
 * 双接口地址转换网关离散事件引擎（纯 TypeScript，无 DOM 依赖）。
 *
 * 关键教学约定（与题面一一对应）：
 * 1. 网关直接接内/外两条二层网，不做路由扩展；按报文所属接口查「下一跳二层地址
 *    目录」封帧，缺邻居即拒绝。
 * 2. 公网端口池由作者给定；分配始终取最小空闲端口；无空闲端口的新关系丢弃并
 *    给出明确原因，绝不抢占已有关系。
 * 3. 两种映射模型（界面可切换并展示）：
 *    - endpoint-reuse：映射键仅为内部端点，一个公网端口被该内端点的所有获准
 *      远端关系复用；映射内保存各获准远端与租期；映射须等其下所有关系到期才
 *      释放端口。
 *    - endpoint-remote：映射键为「内部端点 + 远端端点」，每个远端独占池槽，
 *      隔离直接但更耗端口。
 * 4. 两个方向都只接受「本三元关系已发出过请求」的远端回包：远端 IP 与端口都
 *    精确匹配，会话代号也必须匹配；不接受任意外部源。
 * 5. 每个（内端点, 远端, 会话代号）关系寿命固定，从最后一次已发出请求起算；
 *    回包不续期。同一模拟时刻先清到期关系（expiresAt <= t），再处理到达回包，
 *    因此「到期瞬间到达的回包」必被拒绝。
 * 6. 会话代号是本教学协议的显式防旧包字段，不是真实 UDP 的能力；端口释放再
 *    分配后，旧代号回包按无匹配关系拒绝。
 */

export interface SendRequestInput {
  hostId: string;
  /** 内部源端口；省略时用 30000（实验 B 中两台主机显式使用相同源端口） */
  srcPort?: number;
  remoteId: string;
  /** 目的远端端口；省略时用回显主机的 echoPort */
  dstPort?: number;
  sessionCode: string;
  payload?: string;
}

export interface InjectReplyInput {
  srcIp: string;
  srcPort: number;
  /** 回包目的公网 IP；省略时为网关公网地址 */
  dstIp?: string;
  /** 回包目的公网端口（通常是某条映射的 publicPort） */
  dstPort: number;
  sessionCode: string;
  payload?: string;
  /** 绝对模拟时刻的到达时间；省略则为 now + frameDelayMs（到期瞬间测试可传 expiresAt） */
  arriveAt?: number;
}

export interface ActionResult {
  ok: boolean;
  error?: string;
  traceId?: string;
  no?: number;
}

const MAX_TOMBSTONES = 300;
const MAX_TRACE_DETAIL = 200;

export class NatEngine {
  constructor(public state: NatProject) {}

  // ---------------------------------------------------------------- 查询

  /** 下一个事件时刻：在途帧到达 与 关系到期 取最早 */
  nextEventTime(): number | null {
    let t: number | null = null;
    const consider = (x: number) => {
      if (t === null || x < t) t = x;
    };
    for (const f of this.state.inFlight) consider(f.arriveAt);
    for (const m of this.state.mappings) {
      for (const r of m.relations) consider(r.expiresAt);
    }
    return t;
  }

  /** 是否还有在途帧（用于「跑到回包静止」，不把关系寿命快进掉） */
  get hasInFlight(): boolean {
    return this.state.inFlight.length > 0;
  }

  /** 完全静止：无在途帧且无活跃映射（关系全部到期、端口全部回池） */
  get isIdle(): boolean {
    return this.state.inFlight.length === 0 && this.state.mappings.length === 0;
  }

  /** 当前被映射占用的公网端口集合 */
  usedPorts(): Set<number> {
    return new Set(this.state.mappings.map((m) => m.publicPort));
  }

  /** 端口池占用明细（界面池槽展示与测试断言用） */
  poolStatus(): { port: number; usedByMapping?: string }[] {
    const used = new Map(this.state.mappings.map((m) => [m.publicPort, m.id]));
    return this.state.pool.map((p) => ({ port: p, usedByMapping: used.get(p) }));
  }

  /** 剩余寿命（毫秒，不为负） */
  remainingMs(r: NatRelation, at: number = this.state.now): number {
    return Math.max(0, r.expiresAt - at);
  }

  /**
   * 一致性自检：映射端口唯一、关系端点自洽、每条交付都有对应允许日志等。
   * 返回违例描述数组（空数组表示映射表与日志/接收档案一致）。
   */
  consistencyErrors(): string[] {
    const errs: string[] = [];
    const ports = this.state.mappings.map((m) => m.publicPort);
    if (new Set(ports).size !== ports.length) errs.push('存在两条映射占用同一公网端口');
    for (const m of this.state.mappings) {
      if (m.relations.length === 0) errs.push(`映射 ${m.id} 已无关系却未释放端口 ${m.publicPort}`);
      for (const r of m.relations) {
        if (r.expiresAt <= this.state.now) errs.push(`关系 ${r.id} 已到期但仍在映射表中`);
        if (m.model === 'endpoint-remote') {
          if (!m.remoteKey) errs.push(`细粒度映射 ${m.id} 缺少远端键`);
          else if (
            m.inner.ip !== r.inner.ip ||
            m.inner.port !== r.inner.port ||
            m.remoteKey.ip !== r.remote.ip ||
            m.remoteKey.port !== r.remote.port
          ) {
            errs.push(`细粒度映射 ${m.id} 的键与关系 ${r.id} 端点不一致`);
          }
        }
      }
    }
    // 主机接收档案中的每条交付都应能在日志中找到 deliver-host
    const deliverSeqs = new Set(
      this.state.logs.filter((l) => l.kind === 'deliver-host').map((l) => l.traceId ?? ''),
    );
    for (const [hostId, items] of Object.entries(this.state.hostInbox)) {
      for (const d of items) {
        if (!deliverSeqs.has(d.traceId)) errs.push(`主机 ${hostId} 的交付 ${d.traceId} 缺少 deliver-host 日志`);
      }
    }
    // 标记 delivered 的 trace 必须有主机交付记录
    for (const tr of this.state.traces) {
      if (tr.result === 'delivered') {
        const got = Object.values(this.state.hostInbox).some((list) => list.some((d) => d.traceId === tr.traceId));
        if (!got) errs.push(`报文档案 ${tr.traceId} 标记 delivered 但主机接收档案无记录`);
      }
      if (tr.result === 'rejected' && !tr.rejectKind) errs.push(`报文档案 ${tr.traceId} 标记 rejected 但无拒绝原因`);
    }
    return errs;
  }

  // ---------------------------------------------------------------- 日志/编号

  private log(kind: NatLogKind, detail: string, extra?: Partial<NatLogEvent>): NatLogEvent {
    const ev: NatLogEvent = { seq: this.state.nextSeq++, time: this.state.now, kind, detail, ...extra };
    this.state.logs.push(ev);
    return ev;
  }

  private newFrameId(): string {
    return `nf${this.state.nextFrameId++}`;
  }

  private newMappingId(): string {
    return `nm${this.state.nextMappingId++}`;
  }

  private newRelationId(): string {
    return `nr${this.state.nextRelationId++}`;
  }

  private findTrace(traceId: string): PacketTrace | undefined {
    return this.state.traces.find((t) => t.traceId === traceId);
  }

  // ---------------------------------------------------------------- 主机发请求

  /** 内部主机亲手发出一条教学请求（先进入内侧二层腿，到达网关后才做 NAT） */
  sendRequest(input: SendRequestInput): ActionResult {
    const s = this.state;
    const host = s.hosts.find((h) => h.id === input.hostId);
    if (!host) return { ok: false, error: '发送方内部主机不存在' };
    const remote = s.remotes.find((r) => r.id === input.remoteId);
    if (!remote) return { ok: false, error: '目的外部回显主机不存在' };

    const srcPort = input.srcPort ?? 30000;
    const dstPort = input.dstPort ?? remote.echoPort;
    if (!isPort(srcPort)) return { ok: false, error: `源端口 ${srcPort} 不是合法 16 位端口` };
    if (!isPort(dstPort)) return { ok: false, error: `目的端口 ${dstPort} 不是合法 16 位端口` };
    if (!isIPv4(host.ip)) return { ok: false, error: `主机 ${host.name} 的 IP 非法：${host.ip}` };
    if (!isIPv4(remote.ip)) return { ok: false, error: `回显主机 ${remote.name} 的 IP 非法：${remote.ip}` };
    const code = (input.sessionCode ?? '').trim();
    if (!code) return { ok: false, error: '会话代号不能为空（它是本教学协议的显式防旧包字段）' };
    if (code.length > 64) return { ok: false, error: '会话代号过长（最多 64 字符）' };
    const payload = input.payload ?? 'ping';

    const no = s.nextNo++;
    const traceId = `NT${no}`;
    const original: NatPacket = {
      no,
      kind: 'original',
      src: { ip: host.ip, port: srcPort },
      dst: { ip: remote.ip, port: dstPort },
      sessionCode: code,
      payload,
    };
    const trace: PacketTrace = {
      traceId,
      no,
      direction: 'out',
      kind: 'request',
      sessionCode: code,
      createdAt: s.now,
      original,
      eth: [],
      result: 'in-flight',
      hostId: host.id,
      remoteId: remote.id,
    };
    s.traces.push(trace);
    if (s.traces.length > MAX_TRACE_DETAIL) s.traces.shift();

    // 内侧二层帧：主机 MAC → 网关内接口 MAC（入向封帧信息在发送时即确定）
    const frame: NatFrame = {
      frameId: this.newFrameId(),
      no,
      leg: 'inner-in',
      cat: 'request',
      packet: original,
      ethSrcMac: host.mac,
      ethDstMac: s.innerIface.mac,
      sentAt: s.now,
      arriveAt: s.now + s.frameDelayMs,
      fromHostId: host.id,
      toRemoteId: remote.id,
      traceId,
    };
    s.inFlight.push(frame);
    trace.eth.push({ leg: 'inner-in', iface: 'inner', srcMac: host.mac, dstMac: s.innerIface.mac });

    this.log(
      'host-send',
      `${host.name} 发出教学报文 #${no}：${endpoint(original.src)} → ${endpoint(original.dst)}，` +
        `会话代号 ${code}，正文「${payload}」；内侧封帧 ${host.mac} → ${s.innerIface.mac}，` +
        `预计 t=${frame.arriveAt}ms 到达网关`,
      { traceId },
    );
    return { ok: true, traceId, no };
  }

  /**
   * 测试/教学用：向网关外侧注入一条「外部回包」（可任意伪造源 IP/端口/代号）。
   * 它与真实回显主机的回包走完全相同的网关核验路径。
   */
  injectReply(input: InjectReplyInput): ActionResult {
    const s = this.state;
    if (!isIPv4(input.srcIp)) return { ok: false, error: `伪源 IP 非法：${input.srcIp}` };
    if (!isPort(input.srcPort)) return { ok: false, error: `伪源端口 ${input.srcPort} 非法` };
    if (!isPort(input.dstPort)) return { ok: false, error: `目的公网端口 ${input.dstPort} 非法` };
    const dstIp = input.dstIp ?? s.publicIp;
    if (!isIPv4(dstIp)) return { ok: false, error: `目的公网 IP 非法：${dstIp}` };
    const code = (input.sessionCode ?? '').trim();
    if (!code) return { ok: false, error: '会话代号不能为空' };
    const payload = input.payload ?? 'fake-reply';
    const arriveAt = input.arriveAt ?? s.now + s.frameDelayMs;
    if (!Number.isInteger(arriveAt) || arriveAt < s.now) {
      return { ok: false, error: `到达时刻必须是不小于当前时钟（t=${s.now}ms）的整数` };
    }

    const no = s.nextNo++;
    const traceId = `NT${no}`;
    const packet: NatPacket = {
      no,
      kind: 'injected',
      src: { ip: input.srcIp, port: input.srcPort },
      dst: { ip: dstIp, port: input.dstPort },
      sessionCode: code,
      payload,
    };
    // 注入帧在外侧二层上到达网关：目的 MAC 是网关外接口；源 MAC 尽量查目录，
    // 查不到则用确定性的占位 L2 源（L3 核验仍按题面严格进行）。
    const nb = s.outerNeighbors.find((n) => n.ip === input.srcIp);
    const srcMac = nb?.mac ?? `02:00:00:aa:${String(no % 256).padStart(2, '0')}:ff`;
    const trace: PacketTrace = {
      traceId,
      no,
      direction: 'in',
      kind: 'inject',
      sessionCode: code,
      createdAt: s.now,
      original: packet,
      eth: [{ leg: 'outer-in', iface: 'outer', srcMac, dstMac: s.outerIface.mac }],
      result: 'in-flight',
    };
    s.traces.push(trace);
    if (s.traces.length > MAX_TRACE_DETAIL) s.traces.shift();

    const frame: NatFrame = {
      frameId: this.newFrameId(),
      no,
      leg: 'outer-in',
      cat: 'injected',
      packet,
      ethSrcMac: srcMac,
      ethDstMac: s.outerIface.mac,
      sentAt: s.now,
      arriveAt,
      traceId,
    };
    s.inFlight.push(frame);
    this.log(
      'inject',
      `注入外部回包 #${no}（伪远端测试）：${endpoint(packet.src)} → ${endpoint(packet.dst)}，` +
        `代号 ${code}，正文「${payload}」；外侧封帧 ${srcMac} → ${s.outerIface.mac}，t=${arriveAt}ms 到达网关`,
      { traceId, port: input.dstPort },
    );
    return { ok: true, traceId, no };
  }

  /** 为某条现存关系构造一条「精确匹配」的回包并注入（界面关系行按钮用） */
  injectMatchingReply(relationId: string, opts: { expireInstant?: boolean; payload?: string } = {}): ActionResult {
    const found = this.findRelation(relationId);
    if (!found) return { ok: false, error: '关系不存在或已到期清除' };
    const { mapping, relation } = found;
    const arriveAt = opts.expireInstant ? relation.expiresAt : this.state.now + this.state.frameDelayMs;
    if (arriveAt < this.state.now) return { ok: false, error: '该关系已到期，无法再注入到期瞬间回包' };
    return this.injectReply({
      srcIp: relation.remote.ip,
      srcPort: relation.remote.port,
      dstIp: this.state.publicIp,
      dstPort: mapping.publicPort,
      sessionCode: relation.sessionCode,
      payload: opts.payload ?? `echo-for-${relation.sessionCode}`,
      arriveAt,
    });
  }

  // ---------------------------------------------------------------- 时钟推进

  /** 推进到下一个事件时刻；同刻顺序：先到期清理，再处理到达 */
  step(): NatLogEvent[] {
    const t = this.nextEventTime();
    if (t === null || t < this.state.now) return [];
    this.state.now = t;
    const before = this.state.logs.length;

    // 阶段 1：关系到期（到期时刻先清关系），随后释放已空映射的端口
    this.expireDue(t);

    // 阶段 2：到达帧按 报文编号 → frameId 排序处理
    const arrivals = this.state.inFlight
      .filter((f) => f.arriveAt === t)
      .sort((a, b) => a.no - b.no || (a.frameId < b.frameId ? -1 : a.frameId > b.frameId ? 1 : 0));
    this.state.inFlight = this.state.inFlight.filter((f) => f.arriveAt !== t);
    for (const f of arrivals) this.handleArrival(f);

    return this.state.logs.slice(before);
  }

  /** 推进直到没有在途帧（回包旅程跑完；不主动快进关系寿命） */
  runDrain(maxTicks = 100000): NatLogEvent[] {
    const out: NatLogEvent[] = [];
    let guard = 0;
    while (this.state.inFlight.length > 0 && guard++ < maxTicks) {
      out.push(...this.step());
    }
    return out;
  }

  /** 推进到 target（含）之前/等于的所有事件，用于精确观察到期瞬间 */
  runUntil(target: number, maxTicks = 100000): NatLogEvent[] {
    const out: NatLogEvent[] = [];
    let guard = 0;
    while (guard++ < maxTicks) {
      const t = this.nextEventTime();
      if (t === null || t > target) break;
      out.push(...this.step());
    }
    return out;
  }

  /** 跑完全部事件（含所有关系到期与端口释放） */
  runAll(maxTicks = 100000): NatLogEvent[] {
    const out: NatLogEvent[] = [];
    let guard = 0;
    while (this.nextEventTime() !== null && guard++ < maxTicks) out.push(...this.step());
    return out;
  }

  // ---------------------------------------------------------------- 到期清理

  private expireDue(t: number): void {
    const s = this.state;
    const expired: { mapping: NatMapping; relation: NatRelation }[] = [];
    for (const m of s.mappings) {
      const kept: NatRelation[] = [];
      for (const r of m.relations) {
        if (r.expiresAt <= t) expired.push({ mapping: m, relation: r });
        else kept.push(r);
      }
      m.relations = kept;
    }
    expired.sort((a, b) => a.relation.expiresAt - b.relation.expiresAt || a.relation.id.localeCompare(b.relation.id));
    for (const { mapping, relation } of expired) {
      const tomb: ExpiredTombstone = {
        port: mapping.publicPort,
        sessionCode: relation.sessionCode,
        remoteIp: relation.remote.ip,
        remotePort: relation.remote.port,
        innerIp: relation.inner.ip,
        innerPort: relation.inner.port,
        at: t,
      };
      s.tombstones.push(tomb);
      if (s.tombstones.length > MAX_TOMBSTONES) s.tombstones.shift();
      this.log(
        'relation-expire',
        `三元关系到期清除：内端点 ${endpoint(relation.inner)} ｜ 远端 ${endpoint(relation.remote)} ｜ ` +
          `代号 ${relation.sessionCode}（最后请求 t=${relation.lastRequestAt}ms + 寿命 ${s.lifetimeMs}ms = ` +
          `t=${relation.expiresAt}ms；回包不续期）`,
        { mappingId: mapping.id, port: mapping.publicPort },
      );
    }
    // 映射下所有关系都到期 → 释放公网端口（复用模型必须等全部关系到期）
    const survivors: NatMapping[] = [];
    for (const m of s.mappings) {
      if (m.relations.length === 0) {
        this.log(
          'port-release',
          `映射 ${m.id}（${modelLabel(m.model)}，内端点 ${endpoint(m.inner)}${
            m.remoteKey ? `，远端键 ${endpoint(m.remoteKey)}` : '，复用多远端'
          }）下所有关系均已到期，公网端口 ${s.publicIp}:${m.publicPort} 释放回池`,
          { mappingId: m.id, port: m.publicPort },
        );
      } else {
        survivors.push(m);
      }
    }
    s.mappings = survivors;
  }

  // ---------------------------------------------------------------- 到达处理

  private handleArrival(f: NatFrame): void {
    switch (f.leg) {
      case 'inner-in':
        this.handleOutboundAtGateway(f);
        break;
      case 'outer-out':
        this.handleEchoAtRemote(f);
        break;
      case 'outer-in':
        this.handleReplyAtGateway(f);
        break;
      case 'inner-out':
        this.handleDeliveryToHost(f);
        break;
    }
  }

  /** 内侧请求帧到达网关：NAT 决策、分配、改写、按外接口封帧 */
  private handleOutboundAtGateway(f: NatFrame): void {
    const s = this.state;
    const t = s.now;
    const trace = this.findTrace(f.traceId);
    const host = s.hosts.find((h) => h.id === f.fromHostId);
    const remote = s.remotes.find((r) => r.id === f.toRemoteId);
    if (!host || !remote) {
      const reason = '请求帧的源主机或目的回显主机已不存在，丢弃';
      this.rejectTrace(trace, 'drop-topo', reason);
      this.log('drop-topo', reason, { traceId: f.traceId });
      return;
    }
    const p0 = f.packet;
    const inner: Endpoint = { ip: host.ip, port: p0.src.port };
    const remoteEp: Endpoint = { ip: remote.ip, port: p0.dst.port };

    // 先查外侧下一跳目录：转换后的报文要按外接口封帧，缺邻居即拒绝（不改动映射）
    const nb = s.outerNeighbors.find((n) => n.ip === remoteEp.ip);
    if (!nb) {
      const planned = this.planPort(inner, remoteEp);
      const rewritten = this.buildRewritten(p0, planned.port ?? 0);
      if (trace) trace.rewritten = rewritten;
      const reason =
        `外侧二层地址目录缺少下一跳 ${remoteEp.ip} 的 MAC 条目，改写后报文无法按外接口（${s.outerIface.mac}）封帧，拒绝发送` +
        (planned.port !== null ? `；本次本应分配公网端口 ${planned.port}` : '；且端口池已无空闲');
      this.rejectTrace(trace, 'no-neighbor-outer', reason);
      this.log('no-neighbor-outer', reason, { traceId: f.traceId });
      return;
    }

    // 映射解析/创建（含最小空闲端口分配与池满判定）
    const resolved = this.resolveMapping(inner, remoteEp, p0.sessionCode, t);
    if (!resolved.ok) {
      this.rejectTrace(trace, 'pool-full', resolved.error);
      this.log('pool-full', resolved.error, { traceId: f.traceId });
      return;
    }
    const { mapping, relation, createdMapping, createdRelation } = resolved;

    // 地址改写：源端点 → 公网地址:分配端口；目的不变
    const rewritten = this.buildRewritten(p0, mapping.publicPort);
    if (trace) {
      trace.rewritten = rewritten;
      trace.mappingId = mapping.id;
      trace.publicPort = mapping.publicPort;
    }

    // 按所属接口封帧：外接口源 MAC = 网关外接口 MAC，目的 = 下一跳目录 MAC
    const ethSrc = s.outerIface.mac;
    const ethDst = nb.mac;
    const out: NatFrame = {
      frameId: this.newFrameId(),
      no: f.no,
      leg: 'outer-out',
      cat: 'request',
      packet: rewritten,
      ethSrcMac: ethSrc,
      ethDstMac: ethDst,
      sentAt: t,
      arriveAt: t + s.frameDelayMs,
      toRemoteId: remote.id,
      traceId: f.traceId,
    };
    s.inFlight.push(out);
    trace?.eth.push({ leg: 'outer-out', iface: 'outer', srcMac: ethSrc, dstMac: ethDst });

    const actionText = createdMapping
      ? `新建${modelLabel(mapping.model)}映射 ${mapping.id}`
      : createdRelation
        ? `映射 ${mapping.id} 新增获准远端关系`
        : `映射 ${mapping.id} 刷新同一三元关系`;
    this.log(
      'nat-translate',
      `${actionText}：${endpoint(inner)} → ${s.publicIp}:${mapping.publicPort}（最小空闲分配）；` +
        `远端 ${endpoint(remoteEp)}；代号 ${p0.sessionCode}；关系寿命至 t=${relation.expiresAt}ms` +
        `（剩余 ${s.lifetimeMs}ms）；外侧封帧 ${ethSrc} → ${ethDst}；池占用 ${this.usedPorts().size}/${s.pool.length}`,
      { traceId: f.traceId, mappingId: mapping.id, port: mapping.publicPort },
    );
  }

  /** 回显主机收到改写后的请求，按请求返回「交换后的端点 + 同一代号」 */
  private handleEchoAtRemote(f: NatFrame): void {
    const s = this.state;
    const t = s.now;
    const remote = s.remotes.find((r) => r.id === f.toRemoteId);
    if (!remote) return;
    const req = f.packet; // 已是改写后报文：src = 公网端点
    const record = {
      traceId: f.traceId,
      no: f.no,
      at: t,
      sessionCode: req.sessionCode,
      packet: req,
    };
    (s.remoteInbox[remote.id] ??= []).push(record);

    const reply: NatPacket = {
      no: f.no,
      kind: 'echo',
      src: { ip: remote.ip, port: req.dst.port },
      dst: { ip: req.src.ip, port: req.src.port },
      sessionCode: req.sessionCode,
      payload:
        `[ECHO] 回显交换后端点：请求所见 ${endpoint(req.src)} → ${endpoint(req.dst)}；` +
        `会话代号 ${req.sessionCode}（原样返回）；正文：${req.payload}`,
    };
    const ethSrc = remote.mac;
    const ethDst = s.outerIface.mac; // 回包在外侧二层上的下一跳就是网关外接口
    const frame: NatFrame = {
      frameId: this.newFrameId(),
      no: f.no,
      leg: 'outer-in',
      cat: 'echo',
      packet: reply,
      ethSrcMac: ethSrc,
      ethDstMac: ethDst,
      sentAt: t,
      arriveAt: t + s.frameDelayMs,
      traceId: f.traceId,
    };
    s.inFlight.push(frame);
    const trace = this.findTrace(f.traceId);
    if (trace) {
      trace.echo = reply;
      trace.eth.push({ leg: 'outer-in', iface: 'outer', srcMac: ethSrc, dstMac: ethDst });
    }
    this.log(
      'echo',
      `${remote.name} 回显 ${endpoint(reply.src)} → ${endpoint(reply.dst)}，代号 ${reply.sessionCode}；` +
        `外侧封帧 ${ethSrc} → ${ethDst}，t=${frame.arriveAt}ms 到达网关`,
      { traceId: f.traceId, port: reply.dst.port },
    );
  }

  /** 网关收到外侧回包（回显或注入）：精确核验 + 还原 + 内侧封帧 */
  private handleReplyAtGateway(f: NatFrame): void {
    const s = this.state;
    const t = s.now;
    const pkt = f.packet;
    const trace = this.findTrace(f.traceId);

    // 1) 目的公网端点必须落在某条现存映射上
    const mapping = s.mappings.find((m) => m.publicPort === pkt.dst.port && pkt.dst.ip === s.publicIp);
    if (!mapping) {
      const reason =
        `回包目的 ${endpoint(pkt.dst)} 不是当前任何映射的公网端点：端口未分配，或映射已随全部关系到期释放；` +
        `旧代号/旧端口回包拒绝`;
      this.rejectTrace(trace, 'drop-no-mapping', reason);
      this.log('drop-no-mapping', reason, { traceId: f.traceId, port: pkt.dst.port });
      return;
    }

    // 2) 三元关系必须精确匹配：远端 IP+端口 与 会话代号 全部一致
    const relation = mapping.relations.find(
      (r) =>
        r.remote.ip === pkt.src.ip &&
        r.remote.port === pkt.src.port &&
        r.sessionCode === pkt.sessionCode,
    );
    if (!relation) {
      const sameRemote = mapping.relations.some(
        (r) => r.remote.ip === pkt.src.ip && r.remote.port === pkt.src.port,
      );
      const tomb = s.tombstones.find(
        (tb) =>
          tb.port === mapping.publicPort &&
          tb.sessionCode === pkt.sessionCode &&
          tb.remoteIp === pkt.src.ip &&
          tb.remotePort === pkt.src.port,
      );
      let kind: NatLogKind;
      let reason: string;
      if (tomb) {
        kind = 'drop-session';
        reason =
          `回包 ${endpoint(pkt.src)} 携带代号 ${pkt.sessionCode}，但其三元关系已于 t=${tomb.at}ms 到期清除` +
          `（到期时刻先清关系再处理回包；回包不续期）；会话代号是教学协议防旧包字段，拒绝旧包`;
      } else if (sameRemote) {
        kind = 'drop-session';
        reason =
          `远端 ${endpoint(pkt.src)} 虽在映射 ${mapping.id} 的获准远端列表中，但代号 ${pkt.sessionCode} ` +
          `与任何现存三元关系不匹配（旧代号或伪造代号）；若端口已释放再分配，新映射也不承认旧代号`;
      } else {
        kind = 'drop-remote';
        reason =
          `外部源 ${endpoint(pkt.src)} 未在映射 ${mapping.id}（内端点 ${endpoint(mapping.inner)}）` +
          `已获准的远端列表中：远端 IP 与 16 位端口必须精确匹配，不接受任意外部源回包`;
      }
      this.rejectTrace(trace, kind, reason);
      this.log(kind, reason, { traceId: f.traceId, mappingId: mapping.id, port: mapping.publicPort });
      return;
    }

    // 3) 核验通过：把目的还原为内部端点
    const restored: NatPacket = {
      no: f.no,
      kind: 'restored',
      src: { ...pkt.src },
      dst: { ...relation.inner },
      sessionCode: pkt.sessionCode,
      payload: pkt.payload,
    };

    // 4) 内侧下一跳目录：还原后按内接口封帧，缺邻居拒绝
    const nb = s.innerNeighbors.find((n) => n.ip === relation.inner.ip);
    if (!nb) {
      const reason =
        `内侧二层地址目录缺少下一跳 ${relation.inner.ip} 的 MAC 条目，还原后的回包无法按内接口封帧，拒绝`;
      if (trace) trace.restored = restored;
      this.rejectTrace(trace, 'no-neighbor-inner', reason);
      this.log('no-neighbor-inner', reason, { traceId: f.traceId, mappingId: mapping.id, port: mapping.publicPort });
      return;
    }
    const host = s.hosts.find((h) => h.ip === relation.inner.ip);
    if (!host) {
      const reason = `内端点 ${endpoint(relation.inner)} 对应的内部主机已不存在，回包无法交付`;
      this.rejectTrace(trace, 'drop-no-mapping', reason);
      this.log('drop-no-mapping', reason, { traceId: f.traceId, mappingId: mapping.id });
      return;
    }

    const ethSrc = s.innerIface.mac;
    const ethDst = nb.mac;
    const out: NatFrame = {
      frameId: this.newFrameId(),
      no: f.no,
      leg: 'inner-out',
      cat: f.cat === 'injected' ? 'injected' : 'echo',
      packet: restored,
      ethSrcMac: ethSrc,
      ethDstMac: ethDst,
      sentAt: t,
      arriveAt: t + s.frameDelayMs,
      toHostId: host.id,
      traceId: f.traceId,
    };
    s.inFlight.push(out);
    relation.replyCount++;
    if (trace) {
      trace.restored = restored;
      trace.mappingId = mapping.id;
      trace.publicPort = mapping.publicPort;
      trace.eth.push({ leg: 'inner-out', iface: 'inner', srcMac: ethSrc, dstMac: ethDst });
    }
    this.log(
      'reply-allow',
      `回包核验通过：${endpoint(pkt.src)} 与获准远端及代号 ${pkt.sessionCode} 精确匹配 → 映射 ${mapping.id} ` +
        `公网端口 ${mapping.publicPort} → 还原目的为 ${endpoint(relation.inner)}；内侧封帧 ${ethSrc} → ${ethDst}；` +
        `关系剩余寿命 ${this.remainingMs(relation, t)}ms（回包不续期）`,
      { traceId: f.traceId, mappingId: mapping.id, port: mapping.publicPort },
    );
  }

  /** 内侧帧到达内部主机：记入接收档案并完成报文档案 */
  private handleDeliveryToHost(f: NatFrame): void {
    const s = this.state;
    const t = s.now;
    const host = s.hosts.find((h) => h.id === f.toHostId);
    if (!host) return;
    const item = {
      traceId: f.traceId,
      no: f.no,
      at: t,
      sessionCode: f.packet.sessionCode,
      remote: { ...f.packet.src },
      packet: f.packet,
    };
    (s.hostInbox[host.id] ??= []).push(item);
    const trace = this.findTrace(f.traceId);
    if (trace) {
      trace.result = 'delivered';
      trace.updatedAt = t;
    }
    this.log(
      'deliver-host',
      `${host.name} 收到回包 #${f.no}：${endpoint(f.packet.src)} → ${endpoint(f.packet.dst)}，` +
        `代号 ${f.packet.sessionCode}，正文「${truncate(f.packet.payload, 80)}」（回包已回到原主机，未串线）`,
      { traceId: f.traceId },
    );
  }

  // ---------------------------------------------------------------- 映射/关系

  /**
   * 解析或创建映射与三元关系。
   * 分配规则：取端口池中「未被任何活跃映射占用」的最小端口；池满则失败，
   * 不抢占已有关系。
   */
  private resolveMapping(
    inner: Endpoint,
    remote: Endpoint,
    code: string,
    t: number,
  ):
    | { ok: true; mapping: NatMapping; relation: NatRelation; createdMapping: boolean; createdRelation: boolean }
    | { ok: false; error: string } {
    const s = this.state;
    const model = s.model;

    const mapping = s.mappings.find((m) => this.mappingKeyMatches(m, inner, remote, model));
    if (mapping) {
      const rel = mapping.relations.find(
        (r) => r.remote.ip === remote.ip && r.remote.port === remote.port && r.sessionCode === code,
      );
      if (rel) {
        // 同一三元关系再次发出请求：刷新最后请求时刻与固定寿命
        rel.lastRequestAt = t;
        rel.expiresAt = t + s.lifetimeMs;
        rel.requestCount++;
        return { ok: true, mapping, relation: rel, createdMapping: false, createdRelation: false };
      }
      const relation = this.makeRelation(inner, remote, code, t);
      mapping.relations.push(relation);
      return { ok: true, mapping, relation, createdMapping: false, createdRelation: true };
    }

    // 新映射需要一个最小空闲端口
    const used = this.usedPorts();
    const port = s.pool.find((p) => !used.has(p));
    if (port === undefined) {
      const usedList = s.pool.filter((p) => used.has(p)).join(', ');
      return {
        ok: false,
        error:
          `公网端口池已耗尽：作者给定池 [${s.pool.join(', ')}] 共 ${s.pool.length} 个端口，` +
          `当前全部被活跃映射占用（${usedList}）；新关系 ${endpoint(inner)} → ${endpoint(remote)}` +
          `（代号 ${code}）被丢弃。分配始终取最小空闲端口，且不抢占已有关系；` +
          (model === 'endpoint-remote'
            ? '当前为「内端点+远端」细粒度模型：每个远端独占一个池槽，可切换为按内端点复用模型节省端口。'
            : '当前为按内端点复用模型：同一内端点的多个远端共享端口，需等该映射所有关系到期才释放。'),
      };
    }

    const newMapping: NatMapping = {
      id: this.newMappingId(),
      model,
      inner: { ...inner },
      remoteKey: model === 'endpoint-remote' ? { ...remote } : null,
      publicPort: port,
      createdAt: t,
      relations: [],
    };
    const relation = this.makeRelation(inner, remote, code, t);
    newMapping.relations.push(relation);
    s.mappings.push(newMapping);
    return { ok: true, mapping: newMapping, relation, createdMapping: true, createdRelation: true };
  }

  private mappingKeyMatches(m: NatMapping, inner: Endpoint, remote: Endpoint, model: NatModel): boolean {
    if (m.inner.ip !== inner.ip || m.inner.port !== inner.port) return false;
    if (model === 'endpoint-reuse') return m.remoteKey === null;
    return (
      m.remoteKey !== null && m.remoteKey.ip === remote.ip && m.remoteKey.port === remote.port
    );
  }

  private makeRelation(inner: Endpoint, remote: Endpoint, code: string, t: number): NatRelation {
    return {
      id: this.newRelationId(),
      inner: { ...inner },
      remote: { ...remote },
      sessionCode: code,
      lastRequestAt: t,
      expiresAt: t + this.state.lifetimeMs,
      requestCount: 1,
      replyCount: 0,
    };
  }

  /** 仅计算本次请求会用到的端口（缺邻居拒绝时的提示用，不改状态） */
  private planPort(inner: Endpoint, remote: Endpoint): { port: number | null } {
    const m = this.state.mappings.find((x) => this.mappingKeyMatches(x, inner, remote, this.state.model));
    if (m) return { port: m.publicPort };
    const used = this.usedPorts();
    return { port: this.state.pool.find((p) => !used.has(p)) ?? null };
  }

  private buildRewritten(p0: NatPacket, publicPort: number): NatPacket {
    return {
      no: p0.no,
      kind: 'rewritten',
      src: { ip: this.state.publicIp, port: publicPort },
      dst: { ...p0.dst },
      sessionCode: p0.sessionCode,
      payload: p0.payload,
    };
  }

  private rejectTrace(trace: PacketTrace | undefined, kind: NatLogKind, reason: string): void {
    if (!trace) return;
    trace.result = 'rejected';
    trace.rejectKind = kind;
    trace.rejectReason = reason;
    trace.updatedAt = this.state.now;
  }

  private findRelation(relationId: string): { mapping: NatMapping; relation: NatRelation } | null {
    for (const m of this.state.mappings) {
      const r = m.relations.find((x) => x.id === relationId);
      if (r) return { mapping: m, relation: r };
    }
    return null;
  }

  // ---------------------------------------------------------------- 配置/重启

  /** 网关重开：保留拓扑与配置，清空全部映射/关系/在途/墓碑（端口全部回池） */
  restartGateway(): void {
    const s = this.state;
    s.mappings = [];
    s.inFlight = [];
    s.tombstones = [];
    s.gatewayRestarts++;
    this.log(
      'gateway-restart',
      `双接口地址转换网关重开（第 ${s.gatewayRestarts} 次）：接口、端口池 [${s.pool.join(', ')}]、` +
        `寿命 ${s.lifetimeMs}ms 与两侧二层目录保留；所有映射、三元关系与在途帧已清空，公网端口全部空闲。` +
        `重开前的旧代号回包将因无匹配关系被拒绝`,
    );
  }

  /** 重置运行态（等同清空映射与在途，时钟归零由 store/工厂决定；这里只清运行态） */
  resetRuntime(): void {
    const s = this.state;
    s.mappings = [];
    s.inFlight = [];
    s.tombstones = [];
    s.logs = [];
    s.traces = [];
    s.hostInbox = {};
    s.remoteInbox = {};
    s.now = 0;
    s.nextNo = 1;
    s.nextSeq = 1;
    s.nextFrameId = 1;
    s.nextMappingId = 1;
    s.nextRelationId = 1;
    s.gatewayRestarts = 0;
  }

  /** 切换映射模型：模型键语义不同，必须清空旧映射运行态 */
  setModel(model: NatModel): void {
    if (model === this.state.model) return;
    this.state.model = model;
    this.state.mappings = [];
    this.state.inFlight = [];
    this.state.tombstones = [];
    this.log(
      'config',
      `映射模型切换为「${modelLabel(model)}」：旧模型映射运行态已清空，端口池 [${this.state.pool.join(', ')}] 重新从最小空闲分配`,
    );
  }

  updateConfig(patch: Partial<Pick<NatProject, 'pool' | 'lifetimeMs' | 'frameDelayMs' | 'publicIp'>>): string | null {
    const s = this.state;
    if (patch.pool !== undefined) {
      if (patch.pool.length === 0) return '端口池不能为空';
      if (patch.pool.some((p) => !isPort(p))) return '端口池中存在非法 16 位端口';
      s.pool = [...new Set(patch.pool)];
    }
    if (patch.lifetimeMs !== undefined) {
      if (!Number.isInteger(patch.lifetimeMs) || patch.lifetimeMs <= 0) return '关系寿命必须为正整数毫秒';
      s.lifetimeMs = patch.lifetimeMs;
    }
    if (patch.frameDelayMs !== undefined) {
      if (!Number.isInteger(patch.frameDelayMs) || patch.frameDelayMs <= 0) return '帧传输延迟必须为正整数毫秒';
      s.frameDelayMs = patch.frameDelayMs;
    }
    if (patch.publicIp !== undefined) {
      if (!isIPv4(patch.publicIp)) return `公网 IP 非法：${patch.publicIp}`;
      s.publicIp = patch.publicIp;
      s.outerIface.ip = patch.publicIp;
    }
    this.log('config', `网关配置已更新：池 [${s.pool.join(', ')}]，寿命 ${s.lifetimeMs}ms，帧延迟 ${s.frameDelayMs}ms，公网 ${s.publicIp}`);
    return null;
  }

  upsertNeighbor(side: 'inner' | 'outer', entry: NeighborLike): string | null {
    if (!isIPv4(entry.ip)) return `邻居 IP 非法：${entry.ip}`;
    const mac = normalizeMac(entry.mac);
    if (!mac) return `邻居 MAC 格式非法（应为 xx:xx:xx:xx:xx:xx）：${entry.mac}`;
    const dir = side === 'inner' ? this.state.innerNeighbors : this.state.outerNeighbors;
    const idx = dir.findIndex((n) => n.ip === entry.ip);
    if (idx >= 0) dir[idx] = { ip: entry.ip, mac };
    else dir.push({ ip: entry.ip, mac });
    this.log('config', `${side === 'inner' ? '内侧' : '外侧'}二层目录写入下一跳 ${entry.ip} → ${mac}`);
    return null;
  }

  removeNeighbor(side: 'inner' | 'outer', ip: string): void {
    const dir = side === 'inner' ? this.state.innerNeighbors : this.state.outerNeighbors;
    const i = dir.findIndex((n) => n.ip === ip);
    if (i >= 0) {
      const [removed] = dir.splice(i, 1);
      this.log('config', `${side === 'inner' ? '内侧' : '外侧'}二层目录删除邻居 ${removed.ip} → ${removed.mac}；其后去往该下一跳的报文将因缺邻居被拒绝`);
    }
  }
}

interface NeighborLike {
  ip: string;
  mac: string;
}

export function endpoint(e: Endpoint): string {
  return `${e.ip}:${e.port}`;
}

export function modelLabel(model: NatModel): string {
  return model === 'endpoint-reuse' ? '按内部端点复用（NAPT 端点复用）' : '内端点+远端细粒度键';
}

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}
