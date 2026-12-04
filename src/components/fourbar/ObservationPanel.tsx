/**
 * 观测数据面板：载入题目标准预设 / 强拖点案例、观测版本列表、
 * 9 个观测点表（θ 与 C 坐标、角色、所选候选逐点误差）、
 * 全量 JSON 导出与读入（读入后由独立核验弹窗展示结论）。
 */
import { useRef, useState } from 'react';
import { useFourBar } from '../../fourbar/store';
import { fmt } from '../../fourbar/format';
import type { ObsPoint } from '../../fourbar/types';

const ORIGIN_CN: Record<string, string> = {
  'preset-standard': '标准预设',
  'preset-severe': '强拖点案例',
  drag: '拖拽修订',
  import: 'JSON 读入',
  manual: '手工',
};

export function ObservationPanel({ onPickPoint }: { onPickPoint: (id: string, theta: number) => void }) {
  const { state, loadPreset, exportDoc, importText, selectPoint } = useFourBar();
  const doc = state.doc;
  const current = doc.obsVersions.find((v) => v.id === doc.currentObsId) ?? doc.obsVersions[0]!;
  const selected = doc.candidates.find((c) => c.id === doc.selectedCandidateId) ?? null;
  const residualMap = new Map<string, number>(
    selected && selected.obsVersionId === current.id ? selected.perPoint.map((r) => [r.pointId, r.residual]) : [],
  );
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [importError, setImportError] = useState<string | null>(null);

  async function onFile(file: File) {
    setImportError(null);
    const text = await file.text();
    const result = importText(text, file.name);
    if (result && !result.ok) setImportError(result.errors.join('；'));
  }

  function rowClick(p: ObsPoint) {
    selectPoint(p.id);
    onPickPoint(p.id, p.theta);
  }

  return (
    <div className="panel">
      <h2>② 观测序列与标记版本</h2>
      <div className="preset-row">
        <button className="primary" onClick={() => loadPreset('standard')} title="d=4,r=1,l=q=3 正支造数；9 个 θ∈[0.3,1.5]；前 8 点扰动≤0.005，第 9 点横向 +0.2">
          载入标准标定数据
        </button>
        <button className="danger" onClick={() => loadPreset('severe')} title="第 9 点再远拖，界内所有候选都无法满足 E=0.5">
          载入强拖点失败案例
        </button>
      </div>
      <div className="row" style={{ marginTop: 8 }}>
        <button onClick={exportDoc}>导出全部 JSON</button>
        <button onClick={() => fileRef.current?.click()}>读入 JSON 并独立核验</button>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void onFile(f);
            e.target.value = '';
          }}
        />
      </div>
      {importError && <div className="conflict-item" style={{ marginTop: 8 }}>读入失败：{importError}</div>}
      <div className="meta kv" style={{ margin: '6px 0' }}>
        导出内容含全部标记、界、准则、候选（初值/尝试/残差）与资格证据；读入会重算每点误差与整角区，
        不隐去拟合失败或未核区间。
      </div>

      <h3>观测版本（追加保存，原描点不被覆盖）</h3>
      <div className="lab-version-list">
        {[...doc.obsVersions].reverse().map((v) => (
          <div key={v.id} className={`entity ${v.id === current.id ? 'selected' : ''}`}>
            <div className="head">
              <span>
                <span className="badge coa">{ORIGIN_CN[v.origin] ?? v.origin}</span>{' '}
                {v.label}
              </span>
              {v.id === current.id && <span className="badge tree">当前</span>}
            </div>
            <div className="meta">
              {v.points.length} 点 · θ [{fmt(v.points[0]?.theta, 3)}, {fmt(v.points.at(-1)?.theta, 3)}] · {v.createdAt}
              {v.parentId ? ` · 父版本 ${v.parentId.slice(0, 18)}…` : ''}
            </div>
          </div>
        ))}
      </div>

      <h3>当前版本点表（点击行/画布点查看该时刻）</h3>
      <div className="frame-scroll" style={{ maxHeight: 300 }}>
        <table className="motion-table lab-point-table">
          <thead>
            <tr><th>#</th><th>θ</th><th>C.x</th><th>C.y</th><th>角色</th><th>候选 e</th></tr>
          </thead>
          <tbody>
            {current.points.map((p, i) => {
              const e = residualMap.get(p.id);
              const selectedRow = doc.selectedPointId === p.id;
              return (
                <tr
                  key={p.id}
                  className={selectedRow ? 'lab-row-selected' : ''}
                  onClick={() => rowClick(p)}
                  style={{ cursor: 'pointer' }}
                  title={p.note}
                >
                  <td>{i + 1}</td>
                  <td className="mono">{fmt(p.theta, 3)}</td>
                  <td className="mono">{fmt(p.x, 4)}</td>
                  <td className="mono">{fmt(p.y, 4)}</td>
                  <td>{p.role === 'outlier' ? <span className="badge back">偏点</span> : <span className="badge tree">主体</span>}</td>
                  <td className="mono" style={{ color: e === undefined ? undefined : !Number.isFinite(e) || e > doc.spec.E ? 'var(--bad)' : 'var(--ok)' }}>
                    {e === undefined ? '—' : fmt(e, 4)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
