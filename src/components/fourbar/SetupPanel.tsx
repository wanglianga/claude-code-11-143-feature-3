/**
 * 标定输入面板：d、装配符号、r/l/q 正有限上下界、统一硬误差 E、
 * Huber 阈值 δ、活动准则与杆长锁定。
 * 所有数值以文本编辑、应用时统一解析校验；失败不会自动改 d/角/标记。
 */
import { useEffect, useState } from 'react';
import { useFourBar } from '../../fourbar/store';
import { specFingerprint } from '../../fourbar/geometry';
import type { AssemblySign, CalibSpec, CriterionKind } from '../../fourbar/types';

interface LockForm { on: boolean; value: string }
interface FormState {
  d: string;
  E: string;
  delta: string;
  rLo: string; rHi: string;
  lLo: string; lHi: string;
  qLo: string; qHi: string;
  sign: AssemblySign;
  criterion: CriterionKind;
  locks: Record<'r' | 'l' | 'q', LockForm>;
}

function formFromSpec(spec: CalibSpec): FormState {
  const mid = (b: [number, number]) => String((b[0] + b[1]) / 2);
  return {
    d: String(spec.d),
    E: String(spec.E),
    delta: String(spec.huberDelta),
    rLo: String(spec.bounds.r[0]), rHi: String(spec.bounds.r[1]),
    lLo: String(spec.bounds.l[0]), lHi: String(spec.bounds.l[1]),
    qLo: String(spec.bounds.q[0]), qHi: String(spec.bounds.q[1]),
    sign: spec.sign,
    criterion: spec.criterion,
    locks: {
      r: { on: spec.locks.r !== null, value: String(spec.locks.r ?? mid(spec.bounds.r)) },
      l: { on: spec.locks.l !== null, value: String(spec.locks.l ?? mid(spec.bounds.l)) },
      q: { on: spec.locks.q !== null, value: String(spec.locks.q ?? mid(spec.bounds.q)) },
    },
  };
}

function parsePos(s: string, label: string): number {
  const v = Number(s.trim());
  if (!Number.isFinite(v) || v <= 0) throw new Error(`${label} 必须是正有限数（当前“${s}”）`);
  return v;
}

/** 纯函数：表单 → 规格；校验失败返回错误信息。 */
export function specFromForm(f: FormState): { ok: true; spec: CalibSpec } | { ok: false; error: string } {
  try {
    const d = parsePos(f.d, '固定铰间距 d');
    const E = parsePos(f.E, '硬误差上限 E');
    const huberDelta = parsePos(f.delta, 'Huber 阈值 δ');
    const mkBound = (loS: string, hiS: string, name: string): [number, number] => {
      const lo = parsePos(loS, `${name} 下界`);
      const hi = parsePos(hiS, `${name} 上界`);
      if (!(hi > lo)) throw new Error(`${name} 上界必须严格大于下界`);
      return [lo, hi];
    };
    const bounds = {
      r: mkBound(f.rLo, f.rHi, '曲柄 r'),
      l: mkBound(f.lLo, f.lHi, '连杆 l'),
      q: mkBound(f.qLo, f.qHi, '摇杆 q'),
    };
    const locks: CalibSpec['locks'] = { r: null, l: null, q: null };
    (['r', 'l', 'q'] as const).forEach((k) => {
      const lf = f.locks[k];
      if (lf.on) {
        const v = parsePos(lf.value, `锁定杆长 ${k}`);
        if (v < bounds[k][0] - 1e-12 || v > bounds[k][1] + 1e-12) {
          throw new Error(`锁定杆长 ${k}=${v} 必须落在界 [${bounds[k][0]}, ${bounds[k][1]}] 内`);
        }
        locks[k] = v;
      }
    });
    return { ok: true, spec: { d, sign: f.sign, bounds, E, huberDelta, criterion: f.criterion, locks } };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export function SetupPanel() {
  const { state, applySpec, setCriterion, setLock } = useFourBar();
  const spec = state.doc.spec;
  const [form, setForm] = useState<FormState>(() => formFromSpec(spec));
  const [error, setError] = useState<string | null>(null);
  const [appliedFlash, setAppliedFlash] = useState(false);

  // 外部规格变化（载入预设/导入/锁长变化）时同步表单。
  useEffect(() => {
    setForm(formFromSpec(spec));
    setError(null);
  }, [spec]);

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  function applyForm(next: FormState) {
    const parsed = specFromForm(next);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    setError(null);
    applySpec(parsed.spec);
    setAppliedFlash(true);
    window.setTimeout(() => setAppliedFlash(false), 1600);
  }

  function switchSign(sign: AssemblySign) {
    const next = { ...form, sign };
    setForm(next);
    const parsed = specFromForm(next);
    if (parsed.ok) applySpec(parsed.spec);
    else setError(parsed.error);
  }

  function toggleLock(key: 'r' | 'l' | 'q', on: boolean) {
    const next = { ...form, locks: { ...form.locks, [key]: { ...form.locks[key], on } } };
    setForm(next);
    if (on) {
      const v = Number(form.locks[key].value);
      if (Number.isFinite(v) && v > 0) setLock(key, v);
    } else {
      setLock(key, null); // 撤销锁长：立即以自由维重新拟合，装配符号不变
    }
  }

  function commitLockValue(key: 'r' | 'l' | 'q') {
    if (!form.locks[key].on) return;
    const v = Number(form.locks[key].value);
    if (Number.isFinite(v) && v > 0) setLock(key, v);
  }

  const boundRow = (key: 'r' | 'l' | 'q', name: string, loKey: 'rLo' | 'lLo' | 'qLo', hiKey: 'rHi' | 'lHi' | 'qHi') => (
    <div className="lab-bound-row" key={key}>
      <span className="lab-bound-name">{name}</span>
      <input aria-label={`${name}下界`} value={form[loKey]} onChange={(e) => set(loKey, e.target.value)} className="mono" />
      <span className="lab-bound-sep">~</span>
      <input aria-label={`${name}上界`} value={form[hiKey]} onChange={(e) => set(hiKey, e.target.value)} className="mono" />
      <label className="lab-lock" title="锁定该杆长到指定值">
        <input type="checkbox" checked={form.locks[key].on} onChange={(e) => toggleLock(key, e.target.checked)} />
        锁
        <input
          className="mono lab-lock-value"
          aria-label={`锁定 ${key} 的值`}
          value={form.locks[key].value}
          disabled={!form.locks[key].on}
          onChange={(e) => setForm((f) => ({ ...f, locks: { ...f.locks, [key]: { ...f.locks[key], value: e.target.value } } }))}
          onBlur={() => commitLockValue(key)}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
        />
      </label>
    </div>
  );

  return (
    <div className="panel">
      <h2>① 标定输入（d / 装配支 / 杆长界 / 硬 E / δ）</h2>

      <div className="row">
        <label className="kv">固定铰间距 d</label>
        <input className="mono lab-num" value={form.d} onChange={(e) => set('d', e.target.value)} aria-label="d" />
        <span className="kv">A=(0,0)，D=(d,0)，已知正数</span>
      </div>

      <div className="row">
        <label className="kv">装配符号</label>
        <div className="lab-seg" role="radiogroup" aria-label="装配符号">
          <button type="button" className={form.sign === 1 ? 'active' : ''} onClick={() => switchSign(1)}
            title="sign(cross(D-B, C-B)) &gt; 0 的圆交根支">
            正支 sign=+1（cross&gt;0）
          </button>
          <button type="button" className={form.sign === -1 ? 'active' : ''} onClick={() => switchSign(-1)}
            title="sign(cross(D-B, C-B)) &lt; 0 的圆交根支">
            负支 sign=−1（cross&lt;0）
          </button>
        </div>
      </div>
      <div className="meta kv" style={{ marginBottom: 8 }}>
        符号由你显式声明；全部观测与首尾间整个连续角段都锁定同一支，求解不会逐点换两圆根。
      </div>

      <h3>杆长正有限上下界（勾选“锁”可固定某一杆长，撤销锁即恢复自由维）</h3>
      {boundRow('r', '曲柄 r', 'rLo', 'rHi')}
      {boundRow('l', '连杆 l', 'lLo', 'lHi')}
      {boundRow('q', '摇杆 q', 'qLo', 'qHi')}

      <div className="row" style={{ marginTop: 8 }}>
        <label className="kv">统一硬上限 E</label>
        <input className="mono lab-num" value={form.E} onChange={(e) => set('E', e.target.value)} aria-label="E" />
        <span className="kv">每个观测欧氏误差 eᵢ ≤ E 才可确认，与准则无关</span>
      </div>
      <div className="row">
        <label className="kv">Huber 阈值 δ</label>
        <input className="mono lab-num" value={form.delta} onChange={(e) => set('delta', e.target.value)} aria-label="delta" />
        <span className="kv">e≤δ 取 e²/2；e&gt;δ 取 δ(e−δ/2)</span>
      </div>

      <div className="row">
        <label className="kv">活动准则</label>
        <select
          value={form.criterion}
          onChange={(e) => {
            const c = e.target.value as CriterionKind;
            set('criterion', c);
            setCriterion(c);
          }}
          aria-label="拟合准则"
        >
          <option value="sse">平方残差和 Σe²（主准则）</option>
          <option value="huber">Huber 损失（δ 如上，抗偏点）</option>
        </select>
      </div>
      <div className="meta kv" style={{ marginBottom: 8 }}>
        同一轮求解会<b>同时</b>产出两路候选，都保留全部观测并共用同一硬 E；你只需选择查看/确认哪一路，
        底层为自研多初值数值求解，不代选任何拟合库。
      </div>

      {error && <div className="conflict-item" style={{ marginBottom: 8 }}>输入无效：{error}</div>}
      <div className="row">
        <button className="primary" onClick={() => applyForm(form)}>应用参数并重新拟合</button>
        {appliedFlash && <span className="badge tree">已应用，求解已启动</span>}
        <span className="kv mono lab-fingerprint">指纹 {specFingerprint(spec).slice(0, 56)}…</span>
      </div>
    </div>
  );
}
