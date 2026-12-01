import { NatLogPanel } from './NatLogPanel';
import { NatTracePanel } from './NatTracePanel';

/** NAT 底部：事件日志 + 报文档案（原报文/改写帧） */
export function NatBottomPanel() {
  return (
    <div className="bottom-panel nat-bottom">
      <NatLogPanel />
      <NatTracePanel />
    </div>
  );
}
