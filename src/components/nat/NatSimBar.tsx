import { useEffect, useRef } from 'react';
import { useNat } from '../../state/natStore';
import { NatEngine } from '../../sim/nat/engine';

/** NAT 模拟控制条：模拟时钟（暂停/恢复不丢关系寿命）、单步、连续、跑到回包静止、全部到期、重置 */
export function NatSimBar() {
  const nat = useNat((s) => s.nat);
  const running = useNat((s) => s.running);
  const timer = useRef<number | null>(null);
  const { step, setRunning, runDrain, runAll, resetRuntime, persistAutosave } = useNat.getState();

  // 连续模拟：固定墙钟节拍推进离散事件；暂停时模拟时钟与剩余寿命冻结
  useEffect(() => {
    if (!running) {
      if (timer.current !== null) {
        window.clearInterval(timer.current);
        timer.current = null;
      }
      return;
    }
    timer.current = window.setInterval(() => {
      const st = useNat.getState();
      const eng = new NatEngine(st.nat);
      if (eng.nextEventTime() === null) {
        st.setRunning(false);
        return;
      }
      // 每个节拍最多推进 8 个事件时刻
      for (let i = 0; i < 8; i++) {
        const t = new NatEngine(useNat.getState().nat).nextEventTime();
        if (t === null) {
          useNat.getState().setRunning(false);
          break;
        }
        useNat.getState().step();
        if (useNat.getState().running === false) break;
      }
      void useNat.getState().persistAutosave();
    }, 120);
    return () => {
      if (timer.current !== null) window.clearInterval(timer.current);
    };
  }, [running]);

  // 时钟/日志/映射变化时自动保存完整现场（刷新后可恢复）
  useEffect(() => {
    void persistAutosave();
  }, [nat.now, nat.logs.length, nat.mappings.length, nat.traces.length, persistAutosave]);

  const nextT = new NatEngine(nat).nextEventTime();
  const relationCount = nat.mappings.reduce((n, m) => n + m.relations.length, 0);

  return (
    <div className="simbar nat-simbar">
      <div className="clock">
        <span className="clock-label">模拟时钟</span>
        <span className="clock-value">{nat.now} ms</span>
        <span className="clock-next">
          {nextT === null ? '无待处理事件（可发新报文）' : `下一事件 t=${nextT}ms`}
        </span>
      </div>
      <div className="sim-actions">
        <button className="btn" onClick={() => step()} title="推进一个事件时刻；同刻先清到期关系，再处理到达帧">
          单步 ▸
        </button>
        <button className={`btn ${running ? 'btn-warn' : 'btn-primary'}`} onClick={() => setRunning(!running)}>
          {running ? '暂停 ❚❚' : '连续模拟 ▶'}
        </button>
        <button
          className="btn"
          onClick={() => {
            setRunning(false);
            runDrain();
          }}
          title="只跑完在途报文的四腿旅程（不主动快进关系寿命），用于观察请求/回包"
        >
          跑到回包静止 ⏭
        </button>
        <button className="btn" onClick={() => runAll()} title="推进到所有三元关系到期、映射端口全部释放">
          全部到期 ⏭⏭
        </button>
        <button className="btn btn-danger" onClick={resetRuntime} title="清空全部运行态并把时钟归零（拓扑与配置保留）">
          重置运行态
        </button>
      </div>
      <div className="sim-meta">
        映射 {nat.mappings.length} · 关系 {relationCount} · 在途 {nat.inFlight.length} · 日志 {nat.logs.length} · 网关重开 {nat.gatewayRestarts} 次
      </div>
    </div>
  );
}
