import { NatModel, NatProject } from './types';

/**
 * 内置 NAT 教学场景（与题面两组必验实验对应）。
 * 坐标使用 960×560 的 SVG 逻辑坐标系，供 NatCanvas 直接布局。
 */

export const NAT_PUBLIC_IP = '203.0.113.10';
export const NAT_INNER_GW = { ip: '192.168.10.1', mac: '02:00:00:00:00:01' };
export const NAT_OUTER_GW = { ip: NAT_PUBLIC_IP, mac: '02:00:00:00:00:02' };

export const NAT_HOSTS = [
  {
    id: 'nh1',
    name: '主机 H1',
    ip: '192.168.10.11',
    mac: '02:00:00:00:10:11',
    x: 56,
    y: 92,
  },
  {
    id: 'nh2',
    name: '主机 H2',
    ip: '192.168.10.12',
    mac: '02:00:00:00:10:12',
    x: 56,
    y: 416,
  },
] as const;

export const NAT_REMOTES = [
  {
    id: 'ne1',
    name: '回显 E1',
    ip: '198.51.100.1',
    mac: '02:00:00:00:20:01',
    x: 760,
    y: 64,
    echoPort: 80,
  },
  {
    id: 'ne2',
    name: '回显 E2',
    ip: '198.51.100.2',
    mac: '02:00:00:00:20:02',
    x: 760,
    y: 248,
    echoPort: 80,
  },
  {
    id: 'ne3',
    name: '回显 E3',
    ip: '198.51.100.3',
    mac: '02:00:00:00:20:03',
    x: 760,
    y: 432,
    echoPort: 80,
  },
] as const;

/** 网关矩形与两侧接线锚点（NatCanvas / natGeometry 共用） */
export const NAT_GW_BOX = { x: 418, y: 196, w: 124, h: 168 };
export const NAT_GW_INNER_PORTS = [
  { x: NAT_GW_BOX.x, y: NAT_GW_BOX.y + 44 },
  { x: NAT_GW_BOX.x, y: NAT_GW_BOX.y + 124 },
];
export const NAT_GW_OUTER_PORTS = [
  { x: NAT_GW_BOX.x + NAT_GW_BOX.w, y: NAT_GW_BOX.y + 30 },
  { x: NAT_GW_BOX.x + NAT_GW_BOX.w, y: NAT_GW_BOX.y + 84 },
  { x: NAT_GW_BOX.x + NAT_GW_BOX.w, y: NAT_GW_BOX.y + 138 },
];

export interface CreateNatOptions {
  pool?: number[];
  lifetimeMs?: number;
  frameDelayMs?: number;
  /** 缺省给全两侧目录；测试/异常场景可传入裁剪后的目录 */
  withNeighbors?: boolean;
}

export function createNatProject(
  name: string,
  model: NatModel,
  opts: CreateNatOptions = {},
): NatProject {
  const hosts = NAT_HOSTS.map((h) => ({ ...h }));
  const remotes = NAT_REMOTES.map((r) => ({ ...r }));
  const withNeighbors = opts.withNeighbors !== false;
  return {
    version: 1,
    kind: 'nat',
    name,
    model,
    publicIp: NAT_PUBLIC_IP,
    innerIface: { ...NAT_INNER_GW },
    outerIface: { ...NAT_OUTER_GW },
    pool: opts.pool ?? [50000, 50001, 50002, 50003, 50004, 50005, 50006, 50007, 50008, 50009],
    lifetimeMs: opts.lifetimeMs ?? 4000,
    frameDelayMs: opts.frameDelayMs ?? 3,
    innerNeighbors: withNeighbors ? hosts.map((h) => ({ ip: h.ip, mac: h.mac })) : [],
    outerNeighbors: withNeighbors ? remotes.map((r) => ({ ip: r.ip, mac: r.mac })) : [],
    hosts,
    remotes,

    now: 0,
    nextNo: 1,
    nextSeq: 1,
    nextFrameId: 1,
    nextMappingId: 1,
    nextRelationId: 1,

    mappings: [],
    inFlight: [],
    logs: [],
    traces: [],
    hostInbox: Object.fromEntries(hosts.map((h) => [h.id, []])) as NatProject['hostInbox'],
    remoteInbox: Object.fromEntries(remotes.map((r) => [r.id, []])) as NatProject['remoteInbox'],
    tombstones: [],
    gatewayRestarts: 0,
  };
}

/**
 * 实验 A 拓扑：一个内部端点（H1:30000）同时访问 E1/E2/E3 三个不同远端，
 * 公网端口池作者只给两个端口（50000、50001）。
 * - endpoint-reuse：一个映射复用 50000，保存三条获准远端关系 → 三关系全部容纳；
 * - endpoint-remote：每远端一条映射独占槽位 → 第三条因池满被明确丢弃。
 */
export function buildExperimentA(model: NatModel): NatProject {
  const p = createNatProject(
    model === 'endpoint-reuse' ? '实验A：一端点三远端·池2（复用模型）' : '实验A：一端点三远端·池2（细粒度模型）',
    model,
    { pool: [50000, 50001], lifetimeMs: 4000, frameDelayMs: 3 },
  );
  return p;
}

/**
 * 实验 B 拓扑：H1 与 H2 使用相同源端口 30000 访问同一远端 E1:80。
 * 内端点由 IP+端口共同定位，因此是两条不同映射、两个不同公网端口，回包不得串线。
 */
export function buildExperimentB(): NatProject {
  return createNatProject('实验B：两台主机相同源端口访问同一远端', 'endpoint-reuse', {
    pool: [50000, 50001, 50002],
    lifetimeMs: 4000,
    frameDelayMs: 3,
  });
}

/** 自由沙盒：完整拓扑、10 端口池，供手动发报与异常注入 */
export function buildSandbox(): NatProject {
  return createNatProject('NAT 自由沙盒：双主机 × 三回显', 'endpoint-reuse', {
    pool: [50000, 50001, 50002, 50003, 50004, 50005, 50006, 50007, 50008, 50009],
    lifetimeMs: 3000,
    frameDelayMs: 2,
  });
}

export interface NatScenarioDef {
  id: string;
  title: string;
  description: string;
  build: () => NatProject;
}

export const NAT_SCENARIOS: NatScenarioDef[] = [
  {
    id: 'nat-a-reuse',
    title: '实验A｜复用模型：1 内端点→3 远端，池仅 2 端口',
    description: '按内部端点复用一个公网端口，映射保存三个获准远端与各自租期，三关系全部成功。',
    build: () => buildExperimentA('endpoint-reuse'),
  },
  {
    id: 'nat-a-fine',
    title: '实验A｜细粒度模型：内端点+远端为键，池仅 2 端口',
    description: '每个远端独占一个池槽，前两关系成功，第三关系因端口池耗尽被丢弃且不抢占。',
    build: () => buildExperimentA('endpoint-remote'),
  },
  {
    id: 'nat-b-sameport',
    title: '实验B｜两台主机相同源端口→同一远端',
    description: 'H1/H2 都用源端口 30000 访问 E1；内端点含 IP，映射与回包按主机精确归位。',
    build: () => buildExperimentB(),
  },
  {
    id: 'nat-sandbox',
    title: '自由沙盒｜双主机三回显 + 异常注入',
    description: '完整端口池与两侧邻居目录，可手动发请求、注入伪远端回包、切换模型、删邻居、重启网关。',
    build: buildSandbox,
  },
];

export function natScenarioById(id: string): NatScenarioDef | undefined {
  return NAT_SCENARIOS.find((s) => s.id === id);
}
