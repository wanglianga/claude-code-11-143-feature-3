/**
 * 读入 JSON 后的独立核验报告弹窗：逐候选展示存档 vs 重算的每点最大误差、
 * 状态对照与整角区资格；任何失败/未核区间都原样列出，不隐藏。
 */
import type { ImportVerification } from '../../fourbar/types';
import { fmt } from '../../fourbar/format';

export function ImportModal({ verification, onClose }: { verification: ImportVerification; onClose: () => void }) {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal lab-verify-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="JSON 独立核验报告">
        <h2 style={{ color: verification.ok ? 'var(--ok)' : 'var(--warn)' }}>
          JSON 重读独立核验：{verification.ok ? '全部候选与整角区复算一致' : '发现不一致 / 失败项（已原样保留）'}
        </h2>
        <div className="kv" style={{ marginBottom: 10 }}>
          {verification.fileName ? `文件：${verification.fileName} · ` : ''}核验时间 {verification.importedAt}
        </div>

        {verification.errors.length > 0 && (
          <div className="conflict-item" style={{ marginBottom: 8 }}>
            <b>文档级问题：</b>
            <ul className="lab-note-list">
              {verification.errors.map((e, i) => <li key={i}>{e}</li>)}
            </ul>
          </div>
        )}

        <div className="frame-scroll" style={{ maxHeight: 320 }}>
          <table className="motion-table">
            <thead>
              <tr><th>候选</th><th>准则/版本</th><th>存档 max e</th><th>重算 max e</th><th>状态对照</th><th>区间资格</th><th>问题</th></tr>
            </thead>
            <tbody>
              {verification.candidateChecks.map((c) => (
                <tr key={c.candidateId}>
                  <td className="mono">{c.candidateId.slice(0, 14)}…</td>
                  <td>{c.criterion}<br /><span className="path-line">{c.obsVersionId.slice(0, 16)}…</span></td>
                  <td className="mono">{fmt(c.storedMax, 5)}</td>
                  <td className="mono">{fmt(c.recomputedMax, 5)}</td>
                  <td className="mono">{c.storedStatus} → <b style={{ color: c.recomputedStatus === 'compliant' ? 'var(--ok)' : 'var(--bad)' }}>{c.recomputedStatus}</b></td>
                  <td>{c.qualificationPass === null ? '—' : c.qualificationPass ? <span className="badge tree">通过</span> : <span className="badge back">不通过</span>}</td>
                  <td>
                    {c.problems.length === 0 ? <span className="badge tree">一致</span> : (
                      <ul className="lab-note-list">
                        {c.problems.map((p, i) => <li key={i}>{p}</li>)}
                      </ul>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {verification.unverifiedIntervals.length > 0 && (
          <div className="conflict-item" style={{ borderLeftColor: 'var(--warn)', background: 'rgba(224,164,49,0.08)', marginTop: 8 }}>
            <b>未核区间（本次已补核或仍缺记录）：</b>
            <ul className="lab-note-list">
              {verification.unverifiedIntervals.map((u, i) => <li key={i}>{u}</li>)}
            </ul>
          </div>
        )}

        <div className="row" style={{ marginTop: 12 }}>
          <button className="primary" onClick={onClose}>知道了，进入标定室</button>
          <span className="kv">恢复的文档保留全部拟合失败候选与未核区间，可在“历史候选/候选详情”中查看。</span>
        </div>
      </div>
    </div>
  );
}
