import { openDB, type IDBPDatabase } from 'idb';
import type { NatProject } from '../sim/nat/types';

/**
 * NAT 实验工程的 IndexedDB 自动保存槽。
 * 与二层实验台共用同一个库 `lan-lab-bench` 的 kv store，使用独立键
 * `nat-autosave`，互不覆盖。全部数据均为虚构教学报文，只存本机浏览器。
 */

const DB_NAME = 'lan-lab-bench';
const DB_VERSION = 1;
const STORE_PROJECTS = 'projects';
const STORE_KV = 'kv';
const NAT_AUTOSAVE_KEY = 'nat-autosave';

let dbPromise: Promise<IDBPDatabase> | null = null;

function db(): Promise<IDBPDatabase> {
  if (!dbPromise) {
    dbPromise = openDB(DB_NAME, DB_VERSION, {
      upgrade(database) {
        if (!database.objectStoreNames.contains(STORE_PROJECTS)) {
          database.createObjectStore(STORE_PROJECTS, { keyPath: 'id' });
        }
        if (!database.objectStoreNames.contains(STORE_KV)) {
          database.createObjectStore(STORE_KV);
        }
      },
    });
  }
  return dbPromise;
}

export async function putNatAutosave(project: NatProject): Promise<void> {
  await (await db()).put(STORE_KV, { at: Date.now(), data: project }, NAT_AUTOSAVE_KEY);
}

export async function getNatAutosave(): Promise<NatProject | null> {
  const v = await (await db()).get(STORE_KV, NAT_AUTOSAVE_KEY) as
    | { at: number; data: NatProject }
    | undefined;
  if (!v) return null;
  return migrateNat(v.data);
}

export async function clearNatAutosave(): Promise<void> {
  await (await db()).delete(STORE_KV, NAT_AUTOSAVE_KEY);
}

/** 轻量迁移：补齐后续版本可能新增的运行态字段 */
function migrateNat(raw: unknown): NatProject {
  if (typeof raw !== 'object' || raw === null) throw new Error('NAT 工程数据结构无效');
  const p = raw as Partial<NatProject>;
  if (p.kind !== 'nat' || !Array.isArray(p.hosts) || !Array.isArray(p.remotes)) {
    throw new Error('NAT 工程数据缺少 hosts/remotes');
  }
  p.version = 1;
  p.model ??= 'endpoint-reuse';
  p.pool ??= [50000, 50001];
  p.lifetimeMs ??= 4000;
  p.frameDelayMs ??= 3;
  p.innerNeighbors ??= [];
  p.outerNeighbors ??= [];
  p.now ??= 0;
  p.nextNo ??= 1;
  p.nextSeq ??= 1;
  p.nextFrameId ??= 1;
  p.nextMappingId ??= 1;
  p.nextRelationId ??= 1;
  p.mappings ??= [];
  p.inFlight ??= [];
  p.logs ??= [];
  p.traces ??= [];
  p.hostInbox ??= {};
  p.remoteInbox ??= {};
  p.tombstones ??= [];
  p.gatewayRestarts ??= 0;
  for (const h of p.hosts) p.hostInbox[h.id] ??= [];
  for (const r of p.remotes) p.remoteInbox[r.id] ??= [];
  return p as NatProject;
}
