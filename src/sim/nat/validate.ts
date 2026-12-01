// NAT 教学模型的输入校验与小工具。

export function isPort(p: unknown): p is number {
  return typeof p === 'number' && Number.isInteger(p) && p >= 0 && p <= 65535;
}

export function isIPv4(s: unknown): s is string {
  if (typeof s !== 'string') return false;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s.trim());
  if (!m) return false;
  return m.slice(1).every((o) => Number(o) >= 0 && Number(o) <= 255);
}

/** 统一为小写冒号分隔 MAC；非法返回 null */
export function normalizeMac(raw: string): string | null {
  const s = raw.trim().toLowerCase();
  const m = /^([0-9a-f]{2}(?::[0-9a-f]{2}){5})$/.exec(s);
  return m ? s : null;
}

/** 解析逗号/空白分隔的端口池文本：去重、保持顺序、校验 16 位端口 */
export function parsePoolText(text: string): { ok: true; pool: number[] } | { ok: false; error: string } {
  const parts = text.split(/[\s,，;；]+/).filter(Boolean);
  if (parts.length === 0) return { ok: false, error: '公网端口池不能为空' };
  const pool: number[] = [];
  for (const p of parts) {
    if (!/^\d+$/.test(p)) return { ok: false, error: `端口「${p}」不是整数` };
    const n = Number(p);
    if (!isPort(n)) return { ok: false, error: `端口 ${n} 超出 16 位范围（0..65535）` };
    if (!pool.includes(n)) pool.push(n);
  }
  return { ok: true, pool };
}

export function endpointLabel(e: { ip: string; port: number }): string {
  return `${e.ip}:${e.port}`;
}

/** 固定的演示用会话代号生成（不使用 Math.random，保证测试与回放确定） */
export function makeSessionCode(no: number, tag = 'S'): string {
  return `${tag}-${String(no).padStart(4, '0')}`;
}
