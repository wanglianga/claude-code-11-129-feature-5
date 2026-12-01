import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './components/App';
import { bootstrapAutosave, useLab } from './state/labStore';
import { bootstrapNatAutosave, useNat } from './state/natStore';
import { useUi } from './state/uiStore';
import './styles.css';
import './components/nat/nat.css';

// 开发环境暴露 store，供无头浏览器端到端冒烟使用；生产构建中不存在该钩子
if (import.meta.env.DEV) {
  (window as unknown as { __lab: typeof useLab }).__lab = useLab;
  (window as unknown as { __nat: typeof useNat }).__nat = useNat;
  (window as unknown as { __ui: typeof useUi }).__ui = useUi;
}

// 启动时尝试恢复两个实验台的自动保存现场（IndexedDB），然后再挂载界面
void Promise.all([bootstrapAutosave(), bootstrapNatAutosave()]).finally(() => {
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
});
