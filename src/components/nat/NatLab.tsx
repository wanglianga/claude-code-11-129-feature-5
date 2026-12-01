import { useEffect, useState } from 'react';
import { useNat } from '../../state/natStore';
import { NatToolbar } from './NatToolbar';
import { NatSimBar } from './NatSimBar';
import { NatCanvas } from './NatCanvas';
import { NatInspector } from './NatInspector';
import { NatBottomPanel } from './NatBottomPanel';
import { NatHelpModal } from './NatHelpModal';

/** NAT 网关实验台整体布局（与二层实验台并列，由顶层模式条切换） */
export function NatLab() {
  const notice = useNat((s) => s.notice);
  const [helpOpen, setHelpOpen] = useState(false);
  const { setNotice, persistAutosave } = useNat.getState();

  // 提示条自动消失
  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(null), 6000);
    return () => window.clearTimeout(t);
  }, [notice, setNotice]);

  // 关闭页面前再保存一次完整 NAT 现场
  useEffect(() => {
    const onUnload = () => {
      void persistAutosave();
    };
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [persistAutosave]);

  return (
    <div className="nat-app" data-testid="nat-lab">
      <NatToolbar onHelp={() => setHelpOpen(true)} />
      <NatSimBar />
      <div className="workspace nat-workspace">
        <div className="canvas-wrap">
          <NatCanvas />
          <button className="btn help-fab" onClick={() => setHelpOpen(true)}>NAT 实验说明</button>
          <div className="nat-canvas-legend">
            <span><i className="nat-legend-dot" style={{ background: '#38bdf8' }} />请求/原始链</span>
            <span><i className="nat-legend-dot" style={{ background: '#34d399' }} />回显/回程</span>
            <span><i className="nat-legend-dot" style={{ background: '#fbbf24' }} />注入帧</span>
          </div>
        </div>
        <NatInspector />
      </div>
      <NatBottomPanel />
      {notice && (
        <div className="toast" role="status" onClick={() => setNotice(null)} style={{ bottom: 330, maxWidth: '70vw' }}>
          {notice}
        </div>
      )}
      {helpOpen && <NatHelpModal onClose={() => setHelpOpen(false)} />}
    </div>
  );
}
