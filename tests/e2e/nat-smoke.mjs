// NAT 网关实验端到端冒烟：真实浏览器驱动 React UI + window.__nat store 钩子。
// 运行：先启动 `npm run dev -- --port 8099`，再 `npm run smoke:nat`
// （可用 SMOKE_URL 覆盖地址；需先 `npx playwright install chromium`）。
import { chromium } from 'playwright';

const BASE = process.env.SMOKE_URL || 'http://localhost:8099';
const errors = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ baseURL: BASE });
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(`console.error: ${m.text()}`);
});
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));

await page.goto('/#nat');
await page.waitForFunction(() => window.__nat !== undefined && window.__ui !== undefined);
// 等待 NAT 界面挂载（默认模式由 hash=#nat 进入）
await page.waitForSelector('[data-testid="nat-lab"]', { timeout: 10000 });

const getNat = () => page.evaluate(() => window.__nat.getState().nat);
const natAction = (name, ...args) =>
  page.evaluate(([n, a]) => window.__nat.getState()[n](...a), [name, args]);

// ---------- 0. 模式切换与基础渲染 ----------
const modeNatActive = await page.locator('[data-testid="mode-nat"].active').count();
if (modeNatActive !== 1) throw new Error('URL #nat 未直接进入 NAT 模式');
await page.waitForSelector('.nat-canvas', { timeout: 5000 });
const canvasText = await page.locator('.nat-canvas').textContent();
for (const kw of ['双接口 NAT 网关', '主机 H1', '主机 H2', '回显 E1', '回显 E2', '回显 E3']) {
  if (!canvasText.includes(kw)) throw new Error(`NAT 画布缺少设备标签：${kw}`);
}
if ((await page.locator('[data-testid="nat-mappings-card"]').count()) !== 1) {
  throw new Error('映射卡片未渲染');
}

// 切到二层实验再切回，验证两个实验台共存且 L2 钩子仍可用
await page.click('[data-testid="mode-l2"]');
await page.waitForSelector('.toolbar', { timeout: 5000 });
if (!(await page.evaluate(() => window.__lab !== undefined))) throw new Error('二层实验 store 钩子丢失');
await page.click('[data-testid="mode-nat"]');
await page.waitForSelector('[data-testid="nat-lab"]');

// ---------- 1. 实验 A（复用模型）：一端点三远端、池 2 ----------
const aReuse = await natAction('runCanonicalA');
await sleep(150);
let nat = await getNat();
if (aReuse.relationCount !== 3 || aReuse.mappingCount !== 1) {
  throw new Error(`实验A复用：应为 1 映射 3 关系，实际 ${aReuse.mappingCount}/${aReuse.relationCount}`);
}
if (JSON.stringify(aReuse.poolUsedPorts) !== JSON.stringify([50000])) {
  throw new Error(`实验A复用：应只占最小端口 50000，实际 ${aReuse.poolUsedPorts}`);
}
if (aReuse.h1Deliveries !== 3 || aReuse.poolFullRejects !== 0) {
  throw new Error(`实验A复用：H1 应收 3 回包且无池满，实际 ${aReuse.h1Deliveries}/${aReuse.poolFullRejects}`);
}
if (aReuse.consistencyErrors.length !== 0) throw new Error(`实验A复用一致性：${aReuse.consistencyErrors.join('；')}`);
if ((await page.locator('[data-testid="nat-mapping-row"]').count()) !== 1) throw new Error('映射表应渲染 1 行');
if ((await page.locator('[data-testid="nat-relation-row"]').count()) !== 3) throw new Error('映射表应渲染 3 条关系');
if ((await page.locator('[data-testid="nat-log-row"]').count()) < 10) throw new Error('NAT 日志未渲染实际事件');
// 点击第一条日志行，报文档案应出现
await page.locator('[data-testid="nat-log-row"]').first().click();
await page.waitForSelector('[data-testid="nat-trace-detail"]', { timeout: 3000 });
const traceText = await page.locator('[data-testid="nat-trace-panel"]').innerText();
if (!traceText.includes('原教学报文') || !traceText.includes('地址转换后的报文')) {
  throw new Error('报文档案缺少原报文/改写后报文展示');
}
if (!traceText.includes('源MAC') || !traceText.includes('内接口') && !traceText.includes('外接口')) {
  throw new Error('报文档案缺少封帧二层头信息');
}

// ---------- 2. 切换细粒度模型再跑实验 A：第三关系池满 ----------
await natAction('setModel', 'endpoint-remote');
const aFine = await natAction('runCanonicalA');
await sleep(150);
if (aFine.model !== 'endpoint-remote') throw new Error('模型未切换为细粒度');
if (aFine.mappingCount !== 2 || aFine.relationCount !== 2) {
  throw new Error(`实验A细粒度：应 2 映射 2 关系，实际 ${aFine.mappingCount}/${aFine.relationCount}`);
}
if (aFine.poolFullRejects !== 1 || aFine.h1Deliveries !== 2) {
  throw new Error(`实验A细粒度：应池满 1 次、H1 收 2，实际池满 ${aFine.poolFullRejects}、收 ${aFine.h1Deliveries}`);
}
if (aFine.consistencyErrors.length !== 0) throw new Error(`实验A细粒度一致性：${aFine.consistencyErrors.join('；')}`);
if ((await page.locator('[data-testid="nat-mapping-row"]').count()) !== 2) throw new Error('细粒度应渲染 2 个映射行');
const poolChips = await page.locator('[data-testid="nat-pool"] .nat-pool-chip').allInnerTexts();
if (!poolChips.includes('50000') || !poolChips.includes('50001')) throw new Error('池槽显示异常');

// ---------- 3. 实验 B：两台主机相同源端口 → 同一远端，不串线 ----------
const b = await natAction('runCanonicalB');
await sleep(150);
if (b.crossTalk !== 0) throw new Error(`实验B：出现 ${b.crossTalk} 次串线`);
if (b.h1Deliveries.length !== 1 || b.h2Deliveries.length !== 1) {
  throw new Error(`实验B：H1/H2 应各收 1，实际 ${b.h1Deliveries.length}/${b.h2Deliveries.length}`);
}
if (b.h1Deliveries[0].restoredDst !== '192.168.10.11:30000' || b.h1Deliveries[0].code !== 'NAT-B-H1') {
  throw new Error(`实验B：H1 归位错误 ${JSON.stringify(b.h1Deliveries[0])}`);
}
if (b.h2Deliveries[0].restoredDst !== '192.168.10.12:30000' || b.h2Deliveries[0].code !== 'NAT-B-H2') {
  throw new Error(`实验B：H2 归位错误 ${JSON.stringify(b.h2Deliveries[0])}`);
}
const inboxH1 = await page.locator('[data-testid="nat-inbox-nh1"]').innerText();
const inboxH2 = await page.locator('[data-testid="nat-inbox-nh2"]').innerText();
if (!inboxH1.includes('NAT-B-H1') || !inboxH1.includes('192.168.10.11:30000')) throw new Error('H1 接收档案渲染不正确');
if (!inboxH2.includes('NAT-B-H2') || !inboxH2.includes('192.168.10.12:30000')) throw new Error('H2 接收档案渲染不正确');

// ---------- 4. 伪远端回复被拒（UI 注入表单 + store 驱动推进） ----------
nat = await getNat();
const bMapPort = nat.mappings[0].publicPort;
const fakeOk = await natAction('injectReply', {
  srcIp: '203.0.113.99', srcPort: 12345, dstPort: bMapPort, sessionCode: 'FAKE-X', payload: '伪远端',
});
if (fakeOk !== true) throw new Error('伪回包注入应被接受进入引擎');
await natAction('runDrain');
nat = await getNat();
const fakeTrace = nat.traces.filter((t) => t.kind === 'inject').at(-1);
if (!fakeTrace || fakeTrace.result !== 'rejected' || fakeTrace.rejectKind !== 'drop-remote') {
  throw new Error(`伪远端回包应 drop-remote 拒绝，实际 ${fakeTrace?.result}/${fakeTrace?.rejectKind}`);
}
await natAction('setSelectedTrace', fakeTrace.traceId);
await page.waitForSelector('[data-testid="nat-trace-reject"]', { timeout: 3000 });
const rejectText = await page.locator('[data-testid="nat-trace-reject"]').innerText();
if (!rejectText.includes('精确匹配') || !rejectText.includes('203.0.113.99')) {
  throw new Error('拒绝原因未说明远端精确匹配与伪源');
}
// 错误代号但远端端点合法 → drop-session
await natAction('injectReply', {
  srcIp: '198.51.100.1', srcPort: 80, dstPort: bMapPort, sessionCode: 'OLD-CODE',
});
await natAction('runDrain');
nat = await getNat();
const oldCodeTrace = nat.traces.filter((t) => t.kind === 'inject').at(-1);
if (oldCodeTrace.rejectKind !== 'drop-session') throw new Error(`错代号应 drop-session，实际 ${oldCodeTrace.rejectKind}`);

// ---------- 5. 到期瞬间回包：先清关系再处理，必须拒绝 ----------
await natAction('loadScenario', 'nat-a-reuse');
const a2 = await natAction('runCanonicalA');
if (a2.relationCount !== 3) throw new Error('到期测试前置：复用 A 应有 3 关系');
nat = await getNat();
const relId = nat.mappings[0].relations[0].id;
const expiryBefore = nat.mappings[0].relations[0].expiresAt;
const expiryResult = await natAction('expiryReplyFromRelation', relId);
if (expiryResult === true) throw new Error('到期瞬间回包不应被接受');
nat = await getNat();
const expLogs = nat.logs.map((l) => ({ kind: l.kind, time: l.time, traceId: l.traceId }));
const expireIdx = expLogs.findIndex((l) => l.kind === 'relation-expire');
const expReject = expLogs.find((l) => l.traceId && nat.traces.find((t) => t.traceId === l.traceId)?.kind === 'inject' && l.kind.startsWith('drop'));
if (expireIdx < 0) throw new Error('缺少关系到期日志');
if (!expReject) throw new Error('到期瞬间注入回包后缺少拒绝日志');
if (expReject.time < expiryBefore) throw new Error('到期处理时刻异常');
// 映射表应已清空（三关系同刻到期，端口释放），表与日志一致
if (nat.mappings.length !== 0) throw new Error('到期后复用映射应随全部关系释放');
if (!nat.logs.some((l) => l.kind === 'port-release')) throw new Error('缺少端口释放日志');
if ((await page.locator('[data-testid="nat-relation-row"]').count()) !== 0) throw new Error('到期后关系表应清空');

// ---------- 6. 端口释放再分配 + 旧代号回包拒绝 ----------
await natAction('sendRequest', {
  hostId: 'nh2', srcPort: 30000, remoteId: 'ne1', dstPort: 80, sessionCode: 'AFTER-REUSE', payload: '重分配后新会话',
});
await natAction('runDrain');
nat = await getNat();
if (nat.mappings.length !== 1 || nat.mappings[0].publicPort !== 50000) {
  throw new Error(`端口释放后新关系应重新分配最小空闲 50000，实际 ${nat.mappings.map((m) => m.publicPort)}`);
}
await natAction('injectReply', {
  srcIp: '198.51.100.1', srcPort: 80, dstPort: 50000, sessionCode: 'NAT-A1', payload: '旧代号',
});
await natAction('runDrain');
nat = await getNat();
const stale = nat.traces.filter((t) => t.kind === 'inject').at(-1);
if (stale.result !== 'rejected' || stale.rejectKind !== 'drop-session') {
  throw new Error(`端口再分配后旧代号回包必须 drop-session，实际 ${stale.result}/${stale.rejectKind}`);
}
// H1 的收件箱仍是实验 A 时的 3 个（没有被旧包污染），H2 只有新会话 1 个
if ((nat.hostInbox.nh1 ?? []).length !== 3) throw new Error('H1 接收档案被旧包污染或数量不符');
if ((nat.hostInbox.nh2 ?? []).length !== 1 || nat.hostInbox.nh2[0].sessionCode !== 'AFTER-REUSE') {
  throw new Error('H2 应只收到新会话回包');
}

// ---------- 7. 网关重开（真实点击工具栏按钮） ----------
const restartsBefore = (await getNat()).gatewayRestarts;
await page.locator('.nat-toolbar button.btn-danger', { hasText: '重启网关' }).click();
await sleep(150);
nat = await getNat();
if (nat.gatewayRestarts !== restartsBefore + 1) throw new Error('重启网关计数未增加');
if (nat.mappings.length !== 0 || nat.inFlight.length !== 0) throw new Error('重启后映射/在途应清空');
if (nat.pool.length !== 2 || nat.outerNeighbors.length !== 3) throw new Error('重启应保留端口池与二层目录配置');
if (!nat.logs.some((l) => l.kind === 'gateway-restart')) throw new Error('缺少网关重开日志');

// ---------- 8. 缺邻居拒绝（删内侧邻居后，回包无法封帧交付） ----------
await natAction('loadScenario', 'nat-sandbox');
await natAction('removeNeighbor', 'inner', '192.168.10.11');
const noNb = await natAction('sendRequest', {
  hostId: 'nh1', srcPort: 30000, remoteId: 'ne1', dstPort: 80, sessionCode: 'NO-INNER-NB',
});
if (noNb !== true) throw new Error('缺邻居场景发送失败');
await natAction('runDrain');
nat = await getNat();
const noNbTrace = nat.traces.find((t) => t.sessionCode === 'NO-INNER-NB');
if (noNbTrace?.rejectKind !== 'no-neighbor-inner') {
  throw new Error(`内侧缺邻居应 no-neighbor-inner 拒绝，实际 ${noNbTrace?.rejectKind}`);
}
if ((nat.hostInbox.nh1 ?? []).some((d) => d.sessionCode === 'NO-INNER-NB')) throw new Error('缺邻居回包不应交付主机');

// ---------- 9. IndexedDB 刷新恢复（映射表/日志/时钟一致） ----------
await natAction('loadScenario', 'nat-b-sameport');
await natAction('runCanonicalB');
await sleep(700); // 等待自动写入 IndexedDB
const before = await getNat();
const snapshot = { now: before.now, logs: before.logs.length, seq: before.nextSeq, traces: before.traces.length };
await page.reload();
await page.waitForFunction(() => window.__nat !== undefined, { timeout: 10000 });
await page.waitForFunction(
  (s) => {
    const n = window.__nat.getState().nat;
    return n.logs.length === s.logs && n.nextSeq === s.seq && n.now === s.now;
  },
  snapshot,
  { timeout: 10000 },
);
const after = await getNat();
if (after.logs.length !== snapshot.logs || after.nextSeq !== snapshot.seq || after.now !== snapshot.now) {
  throw new Error('刷新后 NAT 时钟/日志/序号恢复不一致');
}
if ((after.hostInbox.nh1 ?? []).length !== 1 || (after.hostInbox.nh2 ?? []).length !== 1) {
  throw new Error('刷新后主机接收档案未恢复');
}

if (errors.length) throw new Error('浏览器控制台错误：\n' + errors.join('\n'));
console.log('NAT SMOKE OK：实验A两模型对照 + 实验B不串线 + 伪远端/错代号 + 到期瞬间 + 端口再分配旧代号 + 网关重开 + 缺邻居 + IndexedDB 恢复全部通过，无控制台错误');
await browser.close();
