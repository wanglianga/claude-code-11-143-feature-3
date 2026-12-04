/**
 * 四杆标定室 React 层 SSR 冒烟：在 Node 下真实渲染整棵标定室组件树
 * （注入已完成预设拟合的状态，不依赖 IndexedDB/effects），
 * 验证双准则对照、合规状态、资格证据、确认入口与强拖点未完成横幅都能到达界面。
 */
import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { FourBarProvider, createFourBarState } from './store';
import { FourBarLab } from '../components/FourBarLab';

function renderLab(kind: 'standard' | 'severe' = 'standard') {
  const state = { ...createFourBarState(kind), hydrated: true };
  return renderToString(
    <FourBarProvider initialState={state}>
      <FourBarLab />
    </FourBarProvider>,
  ).replace(/<!--.*?-->/g, '');
}

describe('四杆标定室渲染冒烟', () => {
  it('标准预设：标题、输入、双准则、合规候选、资格与确认入口齐全', () => {
    const html = renderLab('standard');
    expect(html).toContain('四杆轨迹标定室');
    expect(html).toContain('载入标准标定数据');
    expect(html).toContain('载入强拖点失败案例');
    expect(html).toContain('平方残差和');
    expect(html).toContain('Huber');
    expect(html).toContain('合规可确认');
    expect(html).toContain('连续角区可动资格');
    expect(html).toContain('确认候选，生成独立可播放机构');
    expect(html).toContain('当前合规候选');
    expect(html).toContain('两圆候选');
    expect(html).toContain('导出全部 JSON');
    // 9 个观测时刻 chips
    expect(html).toContain('0.30');
    expect(html).toContain('1.50');
  });

  it('强拖点案例：显示未完成横幅与超硬误差状态，确认按钮禁用', () => {
    const html = renderLab('severe');
    expect(html).toContain('未完成状态');
    expect(html).toContain('超硬误差 E');
    expect(html).toContain('候选状态为「rejected-e」');
    // 确认按钮必须带 disabled（无合规候选不能确认）
    expect(html).toMatch(/<button[^>]*disabled[^>]*>确认候选，生成独立可播放机构<\/button>/);
  });
});
