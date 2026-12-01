import { NatSendCard } from './NatSendCard';
import { NatMappingsCard } from './NatMappingsCard';
import { NatInjectCard } from './NatInjectCard';
import { NatGatewayCard } from './NatGatewayCard';
import { NatInboxCard } from './NatInboxCard';

/** NAT 右侧检视器：发送/实验 → 映射寿命 → 异常注入 → 网关目录 → 主机接收 */
export function NatInspector() {
  return (
    <aside className="inspector nat-inspector" aria-label="NAT 检视器">
      <div className="inspector-body" style={{ gap: 10 }}>
        <NatSendCard />
        <NatMappingsCard />
        <NatInjectCard />
        <NatGatewayCard />
        <NatInboxCard />
        <div className="hint" style={{ marginBottom: 8 }}>
          本实验为纯前端虚构教学模拟：所有报文、MAC、端口与时钟都在浏览器内存/IndexedDB 中，
          不读取或发送真实网卡流量，无需账号与后端。
        </div>
      </div>
    </aside>
  );
}
