/**
 * 应用骨架：
 * 左＝结构编辑（草稿）；中＝SVG 示意 + 模拟运行；右＝约束资格与采用/撤销。
 * 模拟运行时画布切换到启动快照与当前帧角，编辑态不再影响画面轮角。
 */
import { GearCanvas } from './components/GearCanvas';
import { EditorPanel } from './components/EditorPanel';
import { QualificationPanel } from './components/QualificationPanel';
import { SimulationPanel } from './components/SimulationPanel';
import { useStore } from './store/store';

export function App() {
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
