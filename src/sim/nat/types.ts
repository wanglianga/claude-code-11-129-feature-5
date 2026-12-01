// 双接口地址转换网关（NAT）教学实验的核心数据类型。
// 所有报文均为内存中的虚构教学报文：不读取/发送真实网卡流量。
//
// 与真实 UDP/NAT 的边界（必须在界面与 README 中明确）：
//  - 教学报文携带显式「会话代号」字段，这是本教学协议专门的防旧包字段；
//    真实 UDP 没有任何等价的显式会话代号保护，不能宣称真实 UDP 天然具备该保护。
//  - 本模型的端口分配、关系寿命、精确远端匹配均为教学约定，不是对真实 NAT
//    实现（如 conntrack 超时、端口复用策略）的完整复刻。

/** 映射模型：按内部端点复用端口，或把远端端点一并纳入映射键 */
export type NatModel = 'endpoint-reuse' | 'endpoint-remote';

/** IP + 16 位端口定位的端点（内部端点 / 远端端点 / 公网端点均用它） */
export interface Endpoint {
  ip: string;
  /** 16 位端口，取值 0..65535 */
  port: number;
}

/** 二层下一跳地址目录项：某侧网段上「下一跳 IP → 其二层 MAC」 */
export interface NeighborEntry {
  ip: string;
  mac: string;
}

/** 内网侧教学主机（两台借一个公网地址的主机之一） */
export interface NatHost {
  id: string;
  name: string;
  ip: string;
  mac: string;
  /** SVG 逻辑坐标 */
  x: number;
  y: number;
}

/** 外网侧回显主机：按收到的请求返回「交换后的端点 + 同一会话代号」 */
export interface NatRemote {
  id: string;
  name: string;
  ip: string;
  mac: string;
  x: number;
  y: number;
  /** 回显服务监听端口（教学请求通常发往该端口） */
  echoPort: number;
}

/**
 * 教学报文组成：源目的 IP、源目的 16 位端口、会话代号、正文。
 * kind 标记同一逻辑报文在 NAT 旅程中的不同形态（原始/改写/回显/还原/注入）。
 */
export interface NatPacket {
  /** 关联的教学报文编号：一次主机请求及其改写/回包共享同一编号 */
  no: number;
  kind: 'original' | 'rewritten' | 'echo' | 'restored' | 'injected';
  src: Endpoint;
  dst: Endpoint;
  /** 会话代号：教学协议显式防旧包字段（真实 UDP 无此字段） */
  sessionCode: string;
  payload: string;
}

/** 帧在两段二层网上的旅程腿 */
export type FrameLeg = 'inner-in' | 'outer-out' | 'outer-in' | 'inner-out';

/** 链路上正在传输的教学帧（携带某一形态的教学报文与实际封帧结果） */
export interface NatFrame {
  frameId: string;
  no: number;
  leg: FrameLeg;
  /** 帧类别，用于画布配色与日志措辞 */
  cat: 'request' | 'echo' | 'injected';
  packet: NatPacket;
  /** 按所属接口封帧后的二层头 */
  ethSrcMac: string;
  ethDstMac: string;
  sentAt: number;
  /** 完整帧到达处理者的模拟时刻 */
  arriveAt: number;
  /** inner-in 腿的发送主机 */
  fromHostId?: string;
  /** inner-out 腿的交付主机 */
  toHostId?: string;
  /** outer-out 腿的目的回显主机 */
  toRemoteId?: string;
  traceId: string;
}

/**
 * 三元关系：（内部端点, 远端端点, 会话代号）。
 * 寿命从「最后一次已发出的请求」时刻起固定；回包不续期。
 */
export interface NatRelation {
  id: string;
  inner: Endpoint;
  remote: Endpoint;
  sessionCode: string;
  /** 最后一次该三元关系的请求被网关发出的模拟时刻 */
  lastRequestAt: number;
  /** 到期时刻 = lastRequestAt + lifetimeMs；到期瞬间先清关系再处理回包 */
  expiresAt: number;
  requestCount: number;
  replyCount: number;
}

/**
 * 一条地址转换映射。
 * - endpoint-reuse（复用模型）：键仅为 inner；一个映射持一个公网端口，
 *   relations 中保存该内端点访问过的各获准远端（及各自租期）。
 * - endpoint-remote（细粒度模型）：键为 inner + remoteKey；每个远端一条映射、
 *   独占一个池槽，隔离直接但更耗端口。
 */
export interface NatMapping {
  id: string;
  model: NatModel;
  /** 内部端点（两种模型都有） */
  inner: Endpoint;
  /** 细粒度模型的远端键；复用模型为 null（一个映射服务多个远端） */
  remoteKey: Endpoint | null;
  /** 分配到的公网端口（属于 NatProject.publicIp），取池内最小空闲 */
  publicPort: number;
  createdAt: number;
  relations: NatRelation[];
}

/** 已到期关系的墓碑记录：用于对「旧代号回包」给出精确拒绝原因 */
export interface ExpiredTombstone {
  port: number;
  sessionCode: string;
  remoteIp: string;
  remotePort: number;
  innerIp: string;
  innerPort: number;
  at: number;
}

export type NatLogKind =
  | 'host-send'          // 主机发出原始教学报文
  | 'nat-translate'      // 网关改写并建立/刷新映射与关系
  | 'pool-full'           // 端口池耗尽，新关系丢弃（不抢占）
  | 'no-neighbor-outer'   // 外侧缺下一跳二层邻居，拒绝封帧
  | 'no-neighbor-inner'   // 内侧缺下一跳二层邻居，拒绝封帧
  | 'echo'                // 外部回显主机返回交换端点与同代号
  | 'reply-allow'         // 回包精确匹配，核验通过并还原
  | 'drop-no-mapping'     // 回包公网目的端口无映射
  | 'drop-remote'         // 远端 IP/端口未精确获准
  | 'drop-session'        // 会话代号不匹配（旧代号/伪造代号）
  | 'relation-expire'      // 三元关系到期清除
  | 'port-release'        // 映射下关系全到期，公网端口释放回池
  | 'deliver-host'        // 回包交付内部主机
  | 'drop-topo'            // 帧引用的拓扑端点已不存在（防御）
  | 'inject'              // 测试注入外部回包（伪远端）
  | 'gateway-restart'     // 网关重开，运行态清空
  | 'config';            // 模型/池/寿命/邻居等配置变更

export interface NatLogEvent {
  seq: number;
  time: number;
  kind: NatLogKind;
  detail: string;
  traceId?: string;
  mappingId?: string;
  port?: number;
}

/** 一次请求（或一次注入回包）的完整报文档案：原报文 → 改写后帧 → 回包 → 还原 */
export interface PacketTrace {
  traceId: string;
  no: number;
  direction: 'out' | 'in';
  kind: 'request' | 'inject';
  sessionCode: string;
  createdAt: number;
  /** 主机原始报文（out 请求）或注入的外部回包（in） */
  original?: NatPacket;
  /** 网关地址转换后的报文（out：源改公网端点；in 核验通过后为还原报文） */
  rewritten?: NatPacket;
  /** 回显主机生成的回包（仅请求链） */
  echo?: NatPacket;
  /** 网关还原给内部主机的报文 */
  restored?: NatPacket;
  /** 每次封帧的二层头与所属接口（按旅程顺序） */
  eth: { leg: FrameLeg; iface: 'inner' | 'outer'; srcMac: string; dstMac: string }[];
  result: 'in-flight' | 'delivered' | 'rejected';
  rejectKind?: NatLogKind;
  rejectReason?: string;
  mappingId?: string;
  publicPort?: number;
  hostId?: string;
  remoteId?: string;
  updatedAt?: number;
}

/** 内部主机接收档案中的一条交付记录 */
export interface HostDelivery {
  traceId: string;
  no: number;
  at: number;
  sessionCode: string;
  remote: Endpoint;
  packet: NatPacket;
}

/** 外部回显主机收到的请求记录 */
export interface RemoteRequestRecord {
  traceId: string;
  no: number;
  at: number;
  sessionCode: string;
  packet: NatPacket;
}

/** 可整体持久化的 NAT 实验工程（配置 + 运行态 + 模拟时钟） */
export interface NatProject {
  version: 1;
  kind: 'nat';
  name: string;
  model: NatModel;
  /** 两台内部主机共享的公网地址（网关外接口地址） */
  publicIp: string;
  /** 网关内接口（接内网二层） */
  innerIface: { ip: string; mac: string };
  /** 网关外接口（接外网二层，ip 即 publicIp） */
  outerIface: { ip: string; mac: string };
  /** 作者给定的公网端口池（有序；分配始终取最小空闲端口） */
  pool: number[];
  /** 三元关系固定寿命（模拟毫秒） */
  lifetimeMs: number;
  /** 每条二层腿的简化传输延迟（序列化+传播，正整数毫秒） */
  frameDelayMs: number;
  /** 网关内侧下一跳二层地址目录 */
  innerNeighbors: NeighborEntry[];
  /** 网关外侧下一跳二层地址目录 */
  outerNeighbors: NeighborEntry[];
  hosts: NatHost[];
  remotes: NatRemote[];

  now: number;
  nextNo: number;
  nextSeq: number;
  nextFrameId: number;
  nextMappingId: number;
  nextRelationId: number;

  mappings: NatMapping[];
  inFlight: NatFrame[];
  logs: NatLogEvent[];
  traces: PacketTrace[];
  hostInbox: Record<string, HostDelivery[]>;
  remoteInbox: Record<string, RemoteRequestRecord[]>;
  tombstones: ExpiredTombstone[];
  gatewayRestarts: number;
}
