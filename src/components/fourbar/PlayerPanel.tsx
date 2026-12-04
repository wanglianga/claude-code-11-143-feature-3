/**
 * 确认机构播放器：确认后生成的独立四杆机构快照（参数/符号/角区冻结），
 * 用解析运动驱动真实 C(θ) 轨迹播放，支持播放/暂停、滑块定位与循环。
 * 播放状态纯本地，不回写候选/观测，暂停或拖动角度都不会改变装配支。
 */
import { useEffect, useRef, useState } from 'react';
import { useFourBar } from '../../fourbar/store';
import { PlayerCanvas } from './LabCanvas';
import { fmt } from '../../fourbar/format';

const TICK_MS = 60;
const THETA_PER_TICK = 0.02; // ≈ 0.33 rad/s

export function PlayerPanel() {
  const { state } = useFourBar();
  const confirmed = state.doc.confirmed;
  const [theta, setTheta] = useState(0.9);
  const [playing, setPlaying] = useState(false);
  const [loop, setLoop] = useState(false);
  const timer = useRef<number | null>(null);

  // 新确认机构：角度回到角区中点并暂停，避免继承旧播放位置。
  useEffect(() => {
    if (confirmed) {
      setTheta((confirmed.range.lo + confirmed.range.hi) / 2);
      setPlaying(false);
    }
  }, [confirmed?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!playing || !confirmed) return;
    timer.current = window.setInterval(() => {
      setTheta((t) => {
        const next = t + THETA_PER_TICK;
        if (next >= confirmed.range.hi) {
          if (loop) return confirmed.range.lo + ((next - confirmed.range.hi) % (confirmed.range.hi - confirmed.range.lo));
          setPlaying(false);
          return confirmed.range.hi;
        }
        return next;
      });
    }, TICK_MS);
    return () => {
      if (timer.current !== null) window.clearInterval(timer.current);
    };
  }, [playing, confirmed, loop]);

  if (!confirmed) {
    return (
      <div className="panel">
        <h2>⑥ 独立可播放机构</h2>
        <div className="status-line free">
          尚未确认任何候选。候选通过逐点硬 E 与整角区解析资格后，点“确认候选”即在此生成
          独立播放机构（与原描点、后续拖点和旧候选历史完全隔离）。
        </div>
      </div>
    );
  }

  return (
    <div className="panel">
      <h2>⑥ 独立可播放机构（确认快照 · 真实解析运动）</h2>
      <div className="status-line ok">
        机构 {confirmed.id} 已生成于 {confirmed.confirmedAt}；来源候选 {confirmed.candidateId.slice(0, 20)}…
      </div>
      <PlayerCanvas mechanism={confirmed} theta={theta} />
      <div className="sim-controls" style={{ marginTop: 8 }}>
        <button className="primary" onClick={() => setPlaying((v) => !v)}>
          {playing ? '暂停' : '播放'}
        </button>
        <button onClick={() => { setPlaying(false); setTheta(confirmed.range.lo); }}>回到起点</button>
        <label className="kv" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <input type="checkbox" checked={loop} onChange={(e) => setLoop(e.target.checked)} style={{ width: 'auto' }} />
          循环
        </label>
        <span className="kv mono">θ={fmt(theta, 4)}</span>
      </div>
      <input
        type="range"
        className="lab-range"
        min={confirmed.range.lo}
        max={confirmed.range.hi}
        step={(confirmed.range.hi - confirmed.range.lo) / 1000}
        value={theta}
        onChange={(e) => { setPlaying(false); setTheta(Number(e.target.value)); }}
        aria-label="播放角度定位"
        style={{ marginTop: 8 }}
      />
      <div className="meta kv" style={{ marginTop: 6 }}>
        d={fmt(confirmed.d, 3)} · r={fmt(confirmed.params.r, 4)} · l={fmt(confirmed.params.l, 4)} · q={fmt(confirmed.params.q, 4)}
        · 装配支 {confirmed.sign > 0 ? '+1' : '−1'} · 硬 E={fmt(confirmed.E, 2)} · 角区 [{fmt(confirmed.range.lo, 3)}, {fmt(confirmed.range.hi, 3)}]
      </div>
    </div>
  );
}
