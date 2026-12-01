import { useNat } from '../../state/natStore';
import { NAT_SCENARIOS } from '../../sim/nat/presets';
import type { NatModel } from '../../sim/nat/types';

interface Props {
  onHelp: () => void;
}

/** NAT 实验顶部工具条：场景载入、模型选择、两组一键实验、网关重开、说明 */
export function NatToolbar({ onHelp }: Props) {
  const nat = useNat((s) => s.nat);
  const { loadScenario, setModel, runCanonicalA, runCanonicalB, restartGateway } = useNat.getState();

  const models: { id: NatModel; label: string; title: string }[] = [
    {
      id: 'endpoint-reuse',
      label: '复用映射',
      title: '映射键=内部端点：同一内端点访问多远端共享一个公网端口，映射内保存各获准远端与租期；须等所有关系到期才释放端口',
    },
    {
      id: 'endpoint-remote',
      label: '细粒度键',
      title: '映射键=内部端点+远端端点：每个远端独占一个池槽，隔离直接但更耗端口',
    },
  ];

  return (
    <div className="toolbar nat-toolbar">
      <div className="toolbar-group">
        <span className="brand">NAT 地址转换网关实验台</span>
      </div>
      <div className="toolbar-group">
        <select
          className="select"
          defaultValue=""
          aria-label="载入 NAT 场景"
          onChange={(e) => {
            if (e.target.value) loadScenario(e.target.value);
            e.target.value = '';
          }}
        >
          <option value="" disabled>载入 NAT 验证场景…</option>
          {NAT_SCENARIOS.map((s) => (
            <option key={s.id} value={s.id}>{s.title}</option>
          ))}
        </select>
      </div>
      <div className="toolbar-group">
        <div className="nat-model-seg" role="group" aria-label="映射模型">
          {models.map((m) => (
            <button
              key={m.id}
              className={nat.model === m.id ? 'active' : ''}
              title={m.title}
              onClick={() => setModel(m.id)}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>
      <div className="toolbar-group">
        <button className="btn btn-primary" onClick={() => runCanonicalA()} title="按当前模型载入实验A标准拓扑（池=2）并发送 H1→E1/E2/E3 三请求">
          一键实验 A：三远端·池2
        </button>
        <button className="btn btn-primary" onClick={() => runCanonicalB()} title="载入实验B：H1/H2 同用源端口 30000 访问 E1，验证回包不串线">
          一键实验 B：同源端口
        </button>
        <button className="btn btn-danger" onClick={restartGateway} title="模拟网关重开：清空全部映射/关系/在途帧，端口全部回池（配置与目录保留）">
          重启网关
        </button>
        <button className="btn" onClick={onHelp}>实验说明</button>
      </div>
    </div>
  );
}
