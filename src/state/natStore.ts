import { create } from 'zustand';
import { NatEngine, InjectReplyInput, SendRequestInput } from '../sim/nat/engine';
import { NAT_SCENARIOS, natScenarioById } from '../sim/nat/presets';
import { runExperimentA, runExperimentB, ExperimentAResult, ExperimentBResult } from '../sim/nat/scripts';
import { getNatAutosave, putNatAutosave } from '../db/natProjectStore';
import type { NatModel, NatProject } from '../sim/nat/types';

interface NatState {
  nat: NatProject;
  running: boolean;
  notice: string | null;
  selectedTraceId: string | null;
  lastExperimentA: ExperimentAResult | null;
  lastExperimentB: ExperimentBResult | null;

  setNotice: (n: string | null) => void;
  setSelectedTrace: (id: string | null) => void;
  setRunning: (r: boolean) => void;

  loadScenario: (id: string) => void;
  setModel: (model: NatModel) => void;

  sendRequest: (input: SendRequestInput) => boolean;
  injectReply: (input: InjectReplyInput) => boolean;
  replyFromRelation: (relationId: string) => boolean;
  expiryReplyFromRelation: (relationId: string) => boolean;

  runCanonicalA: () => ExperimentAResult | null;
  runCanonicalB: () => ExperimentBResult | null;

  step: () => void;
  runDrain: () => void;
  runAll: () => void;
  runUntil: (target: number) => void;
  resetRuntime: () => void;
  restartGateway: () => void;

  updateConfig: (patch: Partial<Pick<NatProject, 'pool' | 'lifetimeMs' | 'frameDelayMs' | 'publicIp'>>) => void;
  upsertNeighbor: (side: 'inner' | 'outer', entry: { ip: string; mac: string }) => boolean;
  removeNeighbor: (side: 'inner' | 'outer', ip: string) => void;

  persistAutosave: () => Promise<void>;
}

export const useNat = create<NatState>((set, get) => {
  const eng = () => new NatEngine(get().nat);
  /** 引擎原地修改工程，这里替换 nat 根引用以触发 React 更新 */
  const bumpNow = () => set({ nat: { ...get().nat } });

  return {
    // 默认载入实验 A（复用模型）——题面核心对照实验；开机自动保存会覆盖它
    nat: NAT_SCENARIOS[0].build(),
    running: false,
    notice: null,
    selectedTraceId: null,
    lastExperimentA: null,
    lastExperimentB: null,

    setNotice: (notice) => set({ notice }),
    setSelectedTrace: (selectedTraceId) => set({ selectedTraceId }),
    setRunning: (running) => set({ running }),

    loadScenario: (id) => {
      const def = natScenarioById(id);
      if (!def) return;
      set({
        nat: def.build(),
        running: false,
        selectedTraceId: null,
        lastExperimentA: null,
        lastExperimentB: null,
        notice: `已载入 NAT 场景：${def.title}`,
      });
    },

    setModel: (model) => {
      const e = eng();
      e.setModel(model);
      set({ running: false, lastExperimentA: null, lastExperimentB: null, notice: `映射模型已切换为 ${model === 'endpoint-reuse' ? '按内部端点复用' : '内端点+远端细粒度键'}，旧映射运行态已清空` });
      bumpNow();
    },

    sendRequest: (input) => {
      const r = eng().sendRequest(input);
      if (!r.ok) {
        set({ notice: r.error ?? '发送失败' });
        return false;
      }
      set({ selectedTraceId: r.traceId ?? null, notice: `教学报文 #${r.no} 已由主机发出，沿内侧二层腿前往网关` });
      bumpNow();
      return true;
    },

    injectReply: (input) => {
      const r = eng().injectReply(input);
      if (!r.ok) {
        set({ notice: r.error ?? '注入失败' });
        return false;
      }
      set({ selectedTraceId: r.traceId ?? null, notice: `已注入外部回包 #${r.no}，进入网关核验路径` });
      bumpNow();
      return true;
    },

    /** 对某条关系注入一条精确匹配的普通回包并跑完旅程（演示正常回程） */
    replyFromRelation: (relationId) => {
      const e = eng();
      const r = e.injectMatchingReply(relationId);
      if (!r.ok) {
        set({ notice: r.error ?? '注入失败' });
        return false;
      }
      e.runDrain();
      set({ selectedTraceId: r.traceId ?? null, notice: '已按该关系的精确远端与代号注入回包并完成回程' });
      bumpNow();
      return true;
    },

    /** 对某条关系注入「恰在到期时刻到达」的回包，并推进到该时刻（先清关系再处理） */
    expiryReplyFromRelation: (relationId) => {
      const e = eng();
      // 注入前先记录该关系的到期时刻（注入本身不改动关系）
      let expiresAt: number | null = null;
      for (const m of get().nat.mappings) {
        const rel = m.relations.find((x) => x.id === relationId);
        if (rel) expiresAt = rel.expiresAt;
      }
      const r = e.injectMatchingReply(relationId, { expireInstant: true });
      if (!r.ok) {
        set({ notice: r.error ?? '注入失败（关系可能已到期）' });
        return false;
      }
      if (expiresAt !== null) e.runUntil(expiresAt);
      const tr = get().nat.traces.find((t) => t.traceId === r.traceId);
      set({
        selectedTraceId: r.traceId ?? null,
        running: false,
        notice: tr?.result === 'rejected'
          ? `到期瞬间回包已按约定拒绝：${tr.rejectReason ?? tr.rejectKind}`
          : '到期瞬间回包竟被接受，请检查寿命/时刻顺序',
      });
      bumpNow();
      return tr?.result !== 'rejected';
    },

    runCanonicalA: () => {
      // 始终按当前模型载入题面实验 A 的标准拓扑（池=2），保证对照条件确定
      const model = get().nat.model;
      const id = model === 'endpoint-reuse' ? 'nat-a-reuse' : 'nat-a-fine';
      const p = natScenarioById(id)!.build();
      set({ nat: p, running: false, selectedTraceId: null, lastExperimentB: null });
      const res = runExperimentA(new NatEngine(p));
      const summary =
        res.model === 'endpoint-reuse'
          ? `实验A（复用模型）：1 个映射、${res.relationCount} 条关系共用端口 ${res.poolUsedPorts.join('/')}，H1 收到 ${res.h1Deliveries} 个回包；三远端关系全部容纳`
          : `实验A（细粒度模型）：${res.mappingCount} 个映射占用端口 ${res.poolUsedPorts.join('/')}，第 3 远端关系因池满丢弃 ${res.poolFullRejects} 次，H1 收到 ${res.h1Deliveries} 个回包`;
      set({ lastExperimentA: res, notice: summary });
      bumpNow();
      return res;
    },

    runCanonicalB: () => {
      const p = natScenarioById('nat-b-sameport')!.build();
      set({ nat: p, running: false, selectedTraceId: null, lastExperimentA: null });
      const res = runExperimentB(new NatEngine(p));
      set({
        lastExperimentB: res,
        notice: `实验B：H1/H2 同为源端口 30000 访问 E1，H1 收 ${res.h1Deliveries.length}、H2 收 ${res.h2Deliveries.length}，串线 ${res.crossTalk} 次`,
      });
      bumpNow();
      return res;
    },

    step: () => {
      const e = eng();
      const t = e.nextEventTime();
      if (t === null) {
        set({ running: false, notice: 'NAT 已完全静止：无在途帧，且所有关系均已到期、端口回池' });
        bumpNow();
        return;
      }
      e.step();
      if (e.isIdle) set({ running: false });
      bumpNow();
    },

    runDrain: () => {
      eng().runDrain();
      bumpNow();
    },

    runAll: () => {
      eng().runAll();
      set({ running: false, notice: '已推进到所有关系到期、端口全部释放' });
      bumpNow();
    },

    runUntil: (target) => {
      eng().runUntil(target);
      bumpNow();
    },

    resetRuntime: () => {
      eng().resetRuntime();
      set({ running: false, selectedTraceId: null, lastExperimentA: null, lastExperimentB: null, notice: 'NAT 运行态已清空（时钟归零），拓扑与配置保留' });
      bumpNow();
    },

    restartGateway: () => {
      eng().restartGateway();
      set({ running: false, notice: '网关已重开：映射/关系/在途帧清空，公网端口全部空闲；配置与二层目录保留' });
      bumpNow();
    },

    updateConfig: (patch) => {
      const err = eng().updateConfig(patch);
      if (err) {
        set({ notice: err });
        return;
      }
      bumpNow();
      set({ notice: '网关配置已更新（新分配按新池/寿命生效；已有关系的到期时刻不变，重发请求会刷新）' });
    },

    upsertNeighbor: (side, entry) => {
      const err = eng().upsertNeighbor(side, entry);
      if (err) {
        set({ notice: err });
        return false;
      }
      bumpNow();
      set({ notice: `已写入${side === 'inner' ? '内侧' : '外侧'}下一跳目录 ${entry.ip} → ${entry.mac}` });
      return true;
    },

    removeNeighbor: (side, ip) => {
      eng().removeNeighbor(side, ip);
      bumpNow();
      set({ notice: `已删除${side === 'inner' ? '内侧' : '外侧'}邻居 ${ip}，去往该下一跳的报文将因缺邻居被拒绝` });
    },

    persistAutosave: async () => {
      await putNatAutosave(get().nat);
    },
  };
});

/** 开机时尝试恢复 NAT 自动保存现场 */
export async function bootstrapNatAutosave(): Promise<boolean> {
  const data = await getNatAutosave();
  if (!data) return false;
  useNat.setState({ nat: data, notice: '已自动恢复上次的 NAT 实验现场（映射、关系寿命与时钟）' });
  return true;
}
