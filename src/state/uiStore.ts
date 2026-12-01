import { create } from 'zustand';

/** 顶层实验模式：保留 0-1 交付的二层交换实验，新增 NAT 网关实验 */
export type UiMode = 'l2' | 'nat';

function initialMode(): UiMode {
  if (typeof window !== 'undefined' && window.location.hash === '#nat') return 'nat';
  return 'l2';
}

interface UiState {
  mode: UiMode;
  setMode: (mode: UiMode) => void;
}

export const useUi = create<UiState>((set) => ({
  mode: initialMode(),
  setMode: (mode) => {
    if (typeof window !== 'undefined') {
      window.location.hash = mode === 'nat' ? 'nat' : '';
    }
    set({ mode });
  },
}));
