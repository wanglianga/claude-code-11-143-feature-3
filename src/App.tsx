/**
 * 应用骨架：顶部在「齿轮传动编排台」（原工程）与「四杆轨迹标定室」
 * （本题新增，独立 FourBarProvider + IndexedDB 文档）之间切换。
 * 默认仍为齿轮台，保证原有用法与 SSR 冒烟不变；标定室可从原应用头部一键打开。
 */
import { useState } from 'react';
import { GearCanvas } from './components/GearCanvas';
import { EditorPanel } from './components/EditorPanel';
import { QualificationPanel } from './components/QualificationPanel';
import { SimulationPanel } from './components/SimulationPanel';
import { FourBarLab } from './components/FourBarLab';
import { FourBarProvider } from './fourbar/store';
import { useStore } from './store/store';

type AppMode = 'gear' | 'fourbar';

const MODE_KEY = 'app-mode';

function initialMode(): AppMode {
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
      return localStorage.getItem(MODE_KEY) === 'fourbar' ? 'fourbar' : 'gear';
    }
  } catch {
    /* 隐私模式/测试环境无 localStorage */
  }
  return 'gear';
}

export function App() {
  const [mode, setMode] = useState<AppMode>(initialMode);

  function switchMode(next: AppMode) {
    setMode(next);
    try {
      localStorage.setItem(MODE_KEY, next);
    } catch {
      /* 忽略持久化失败 */
    }
  }

  if (mode === 'fourbar') {
    return (
      <FourBarProvider>
        <FourBarLab onExit={() => switchMode('gear')} />
      </FourBarProvider>
    );
  }
  return <GearWorkspace onOpenFourBar={() => switchMode('fourbar')} />;
}

/** 原齿轮传动编排台三栏布局（行为与历史版本一致）。 */
function GearWorkspace({ onOpenFourBar }: { onOpenFourBar: () => void }) {
  const { state, dispatch } = useStore();

  if (!state.hydrated) {
    return <div style={{ padding: 24, color: '#8b98a8' }}>正在从 IndexedDB 恢复工程…</div>;
  }

  const sim = state.sim;
  const canvasProject = sim ? sim.snapshot.project : state.draft;
  const canvasSolution = sim ? sim.snapshot.solution : state.preview;
  const lastFrame = sim?.frames[sim.frames.length - 1] ?? null;
  const backSet = new Set(canvasSolution.backRelationIds);

  return (
    <div>
      <header className="app-header">
        <h1>齿轮传动编排台</h1>
        <span className="sub">
          虚构教具 · 不控制真实机器 · 不按画上圆距推断齿形接触 · 全程精确有理运算，相等不靠浮点容差
        </span>
        <span className="grow" />
        <button className="primary tiny" onClick={onOpenFourBar} title="打开四杆轨迹标定室：从描点标定 r/l/q 并核验连续运动">
          四杆轨迹标定室 →
        </button>
        <span className="sub">
          {sim ? '画布数据源：启动快照（与编辑隔离）' : state.adopted ? '画布数据源：草稿（待采用稿）' : '画布数据源：草稿（尚无采用基线）'}
        </span>
      </header>

      <div className="layout">
        <div>
          <EditorPanel />
        </div>

        <div>
          <div className="canvas-wrap">
            <GearCanvas
              project={canvasProject}
              solution={canvasSolution}
              frameAngles={lastFrame?.angles}
              backRelationIds={backSet}
              selectedWheelId={state.selectedWheelId}
              onSelect={(id) => dispatch({ type: 'SELECT', wheelId: id })}
            />
            <div className="disclaimer">
              示意说明：圆半径只按齿数做视觉缩放，圆心距离不参与任何啮合判定；角度以不回绕圈数存储，
              仅屏幕显示时对 1 取余。外啮合反向、内啮合同向、刚性同轴 1:1，相位常数 b 为有理数。
            </div>
          </div>
          <SimulationPanel />
        </div>

        <div>
          <QualificationPanel />
        </div>
      </div>
    </div>
  );
}
