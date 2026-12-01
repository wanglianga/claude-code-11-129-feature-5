import { useEffect, useState } from 'react';
import { Canvas } from './Canvas';
import { Inspector } from './Inspector';
import { LogPanel } from './LogPanel';
import { SimBar } from './SimBar';
import { Toolbar } from './Toolbar';
import { useLab } from '../state/labStore';
import { useUi } from '../state/uiStore';
import { HelpModal } from './HelpModal';
import { NatLab } from './nat/NatLab';

export function App() {
  const mode = useUi((s) => s.mode);
  const setMode = useUi((s) => s.setMode);

  const notice = useLab((s) => s.notice);
  const autoSave = useLab((s) => s.autoSave);
  const [helpOpen, setHelpOpen] = useState(false);
  const { setNotice, persistAutosave, refreshSaved } = useLab.getState();

  useEffect(() => {
    void refreshSaved();
  }, [refreshSaved]);

  // 提示条自动消失
  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(null), 4200);
    return () => window.clearTimeout(t);
  }, [notice, setNotice]);

  // 关闭页面前再保存一次完整现场（队列、学习表、时钟、事件序号）
  useEffect(() => {
    const onUnload = () => {
      if (autoSave) void persistAutosave();
    };
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [autoSave, persistAutosave]);

  return (
    <div className="app">
      <div className="mode-bar">
        <span className="mode-brand">网络协议教学实验台</span>
        <div className="mode-tabs" role="tablist" aria-label="实验模式">
          <button
            role="tab"
            aria-selected={mode === 'l2'}
            className={`mode-tab ${mode === 'l2' ? 'active' : ''}`}
            onClick={() => setMode('l2')}
            data-testid="mode-l2"
          >
            二层转发实验（交换机）
          </button>
          <button
            role="tab"
            aria-selected={mode === 'nat'}
            className={`mode-tab ${mode === 'nat' ? 'active' : ''}`}
            onClick={() => setMode('nat')}
            data-testid="mode-nat"
          >
            NAT 地址转换网关实验
          </button>
        </div>
        <span className="mode-hint">纯虚构教学报文 · 无真实流量 · 数据仅存本机浏览器</span>
      </div>

      {mode === 'nat' ? (
        <NatLab />
      ) : (
        <>
          <Toolbar />
          <SimBar />
          <div className="workspace">
            <div className="canvas-wrap">
              <Canvas />
              <button className="btn help-fab" onClick={() => setHelpOpen(true)}>
                实验说明
              </button>
            </div>
            <Inspector />
          </div>
          <LogPanel />
          {notice && (
            <div className="toast" onClick={() => setNotice(null)}>
              {notice}
            </div>
          )}
          {helpOpen && <HelpModal onClose={() => setHelpOpen(false)} />}
        </>
      )}
    </div>
  );
}
