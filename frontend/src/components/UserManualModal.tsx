import React, { useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  Box,
  Boxes,
  Check,
  Copy,
  Cpu,
  FolderPlus,
  HelpCircle,
  Play,
  ShieldCheck,
  SlidersHorizontal,
  Trophy,
  X,
  Zap,
} from 'lucide-react';

interface UserManualModalProps {
  isOpen: boolean;
  onClose: () => void;
}

interface Chapter {
  id: string;
  num: string;
  title: string;
  icon: React.ReactNode;
}

const CHAPTERS: Chapter[] = [
  { id: 'sec-overview', num: '01', title: '系统简介与定位', icon: <BookOpen className="h-3.5 w-3.5" /> },
  { id: 'sec-quickstart', num: '02', title: '快速上手与演示连招', icon: <Play className="h-3.5 w-3.5" /> },
  { id: 'sec-workbench', num: '03', title: '3D SOP 工作台详解', icon: <Box className="h-3.5 w-3.5" /> },
  { id: 'sec-constraints', num: '04', title: '物理与业务约束说明', icon: <SlidersHorizontal className="h-3.5 w-3.5" /> },
  { id: 'sec-twolevel', num: '05', title: '两级包装 (SKU→SPU)', icon: <Boxes className="h-3.5 w-3.5" /> },
  { id: 'sec-decisions', num: '06', title: 'What-If 与急单重优化', icon: <Zap className="h-3.5 w-3.5" /> },
  { id: 'sec-custom', num: '07', title: '自定义场景与批量导入', icon: <FolderPlus className="h-3.5 w-3.5" /> },
  { id: 'sec-arena-or', num: '08', title: '算法竞技场与 OR 原理', icon: <Trophy className="h-3.5 w-3.5" /> },
  { id: 'sec-export-faq', num: '09', title: '箱单导出与常见问题', icon: <HelpCircle className="h-3.5 w-3.5" /> },
];

const SAMPLE_CSV = `# 名称, 长(mm), 宽(mm), 高(mm), 重量(kg), 数量, 易碎(0/1), 立放(0/1), 主配件组, 互斥标签
主控主机, 280, 200, 120, 3.8, 2, 0, 1, KIT-A,
配套电源, 180, 140, 90, 2.2, 2, 0, 0, KIT-A,
备用锂电池, 220, 160, 100, 5.2, 1, 0, 1, , battery
光学玻璃盒, 220, 160, 80, 0.9, 1, 1, 1, , glass`;

export const UserManualModal: React.FC<UserManualModalProps> = ({ isOpen, onClose }) => {
  const [activeId, setActiveId] = useState<string>(CHAPTERS[0].id);
  const [copiedCsv, setCopiedCsv] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setActiveId(CHAPTERS[0].id);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const jumpTo = (id: string) => {
    setActiveId(id);
    const container = scrollRef.current;
    const target = document.getElementById(id);
    if (container && target) {
      const delta =
        target.getBoundingClientRect().top - container.getBoundingClientRect().top;
      container.scrollTo({ top: Math.max(0, container.scrollTop + delta - 16), behavior: 'smooth' });
    }
  };

  const handleScroll = () => {
    const container = scrollRef.current;
    if (!container) return;
    const containerTop = container.getBoundingClientRect().top;
    let current = CHAPTERS[0].id;
    for (const ch of CHAPTERS) {
      const el = document.getElementById(ch.id);
      if (el && el.getBoundingClientRect().top - containerTop <= 64) {
        current = ch.id;
      }
    }
    setActiveId(current);
  };

  const handleCopyCsv = async () => {
    try {
      await navigator.clipboard.writeText(SAMPLE_CSV);
      setCopiedCsv(true);
      window.setTimeout(() => setCopiedCsv(false), 1800);
    } catch {
      // Ignore clipboard failures in restricted environments
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-3 backdrop-blur-sm print:hidden"
      onClick={onClose}
    >
      <div
        className="flex h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 text-slate-100 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Modal Header */}
        <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900/95 px-5 py-3.5">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-sky-500/20 text-sky-300">
              <BookOpen className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-bold tracking-tight text-slate-100">
                SmartPack OR · 完整使用说明书
              </h2>
              <p className="text-xs text-slate-400">
                物理感知 3D 智能分箱决策系统 · 功能指南、操作手册与运筹学原理说明（按 ESC 关闭）
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-700/80 bg-slate-950 p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white"
            title="关闭说明书"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Two-pane Body: Sticky TOC + Scrollable Manual */}
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          {/* Left TOC */}
          <aside className="flex shrink-0 gap-1 overflow-x-auto border-b border-slate-800 bg-slate-950/60 p-2.5 md:w-56 md:flex-col md:overflow-y-auto md:border-b-0 md:border-r">
            <div className="mb-1 hidden px-2 text-[10px] font-semibold uppercase tracking-wider text-slate-500 md:block">
              目录导航（点击跳转）
            </div>
            {CHAPTERS.map((ch) => {
              const active = ch.id === activeId;
              return (
                <button
                  key={ch.id}
                  type="button"
                  onClick={() => jumpTo(ch.id)}
                  className={`flex shrink-0 items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition ${
                    active
                      ? 'bg-sky-500/20 font-semibold text-sky-200 ring-1 ring-sky-400/40'
                      : 'text-slate-400 hover:bg-slate-900 hover:text-slate-200'
                  }`}
                >
                  <span className="font-mono text-[10px] opacity-70">{ch.num}</span>
                  <span className="shrink-0">{ch.icon}</span>
                  <span className="truncate">{ch.title}</span>
                </button>
              );
            })}
          </aside>

          {/* Right Scrollable Content */}
          <div
            ref={scrollRef}
            onScroll={handleScroll}
            className="flex-1 space-y-8 overflow-y-auto px-6 py-5 text-xs leading-relaxed text-slate-300"
          >
            {/* 01 Overview */}
            <section id="sec-overview" className="space-y-3">
              <h3 className="flex items-center gap-2 border-b border-slate-800 pb-2 text-base font-bold text-sky-300">
                <span className="rounded bg-sky-500/20 px-1.5 py-0.5 font-mono text-xs">01</span>
                系统简介与定位
              </h3>
              <p>
                <strong className="text-slate-100">SmartPack OR</strong> 是一款受
                <strong className="text-slate-100">华为「自动分箱项目」</strong>（KDD 2019 / CIKM 2021）启发的
                <strong className="text-slate-100">物理感知 3D 智能分箱决策系统</strong>。
                传统学术简化 3D 装箱仅关注“物品不重叠”，在真实仓库打包中容易出现
                <em>悬空塌箱、重物压碎易碎品、重心严重偏斜、主配件被拆散、急单插单导致全部拆箱返工</em> 等痛点。
              </p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                {[
                  ['1. 输入与建模', '自定义或加载订单、异构箱型与物理/业务约束'],
                  ['2. 多引擎 OR 求解', '贪心 FFD / 束搜索+HiGHS / CP-SAT 精确模型'],
                  ['3. 全量物理体检', '碰撞、支撑率、级联承重、重心安全区 100% 审计'],
                  ['4. 3D SOP 落地', '拓扑排序逐件动画指导 + A4 打印 / CSV 箱单'],
                ].map(([head, body]) => (
                  <div
                    key={head}
                    className="rounded-lg border border-slate-800 bg-slate-950/60 p-3"
                  >
                    <div className="font-semibold text-sky-200">{head}</div>
                    <div className="mt-1 text-[11px] text-slate-400">{body}</div>
                  </div>
                ))}
              </div>
              <p className="text-[11px] text-slate-400">
                系统由顶部两大核心视图组成：<strong className="text-slate-200">「3D SOP 工作台」</strong>
                （交互式配置、3D 动画、What-If 对比、急单重优化与导出）与
                <strong className="text-slate-200">「算法竞技场」</strong>
                （3 引擎并行求解、数学理论下界 Gap 对比、动态图表与单画布 3D 方案快切）。
              </p>
            </section>

            {/* 02 Quickstart */}
            <section id="sec-quickstart" className="space-y-3">
              <h3 className="flex items-center gap-2 border-b border-slate-800 pb-2 text-base font-bold text-sky-300">
                <span className="rounded bg-sky-500/20 px-1.5 py-0.5 font-mono text-xs">02</span>
                快速上手与推荐演示连招
              </h3>
              <ol className="list-decimal space-y-1.5 pl-5">
                <li>
                  确认页面右上角状态为绿色 <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-emerald-300">在线</span>（后端默认运行在 <code className="text-sky-200">8000</code> 端口）。
                </li>
                <li>
                  在左侧 <strong className="text-slate-100">「切换场景」</strong> 中点击任意内置场景（<code className="text-sky-200">S1</code>–<code className="text-sky-200">S4</code>），或点右上角 <strong className="text-slate-100">「+ 新建」</strong> 输入自己的订单，系统会自动求解并渲染 3D 装箱方案。
                </li>
                <li>
                  点击 3D 画布下方的 <strong className="text-slate-100">播放按钮</strong> 观看按物理顺序逐件落箱的 SOP 动画；点击箱子标签可切换查看不同纸箱。
                </li>
              </ol>

              <div className="rounded-xl border border-amber-400/35 bg-amber-500/10 p-3.5 text-[11px]">
                <div className="mb-1.5 font-bold text-amber-200">
                  ★ 推荐 3 分钟高光体验连招（适合汇报或快速验收）
                </div>
                <ul className="space-y-1 text-amber-100/90">
                  <li>
                    <strong>第 1 招（精确最优 vs 物理 SOP）</strong>：选 <code>S3 · 物理易碎与重心极限单</code> → 点播放看重电池垫底、易碎玻璃置顶 → 勾选 <code>箱体爆炸展开视图</code> 与 <code>显示 3D 重心球</code>，确认红球落在底面绿色安全区内。
                  </li>
                  <li>
                    <strong>第 2 招（What-If 约束代价）</strong>：点 <code>设为基准 (What-If)</code> → 关掉左侧 <code>电池/玻璃互斥隔离</code> → 观察顶部紫色横幅即时弹出成本下降幅度 → 点 <code>恢复基准</code>。
                  </li>
                  <li>
                    <strong>第 3 招（急单锁箱局部重优化）</strong>：点 <code>BIN-01</code> 和 <code>BIN-02</code> 标签左侧的 🔓 锁成金色封箱 → 点 <code>急单插单重优化</code> → 加入紧急电源模块并执行 → 观察已锁箱子原封不动，并显示节省的返工箱数。
                  </li>
                  <li>
                    <strong>第 4 招（算法竞技场对比）</strong>：切到顶部 <code>算法竞技场</code> → 选 <code>S4 · 大规模压测单</code> 或 <code>S2</code> → 看 3 引擎与 HiGHS 理论下界的柱状图差距，并在下方单画布毫秒切换 3D 效果。
                  </li>
                </ul>
              </div>
            </section>

            {/* 03 Workbench */}
            <section id="sec-workbench" className="space-y-3">
              <h3 className="flex items-center gap-2 border-b border-slate-800 pb-2 text-base font-bold text-sky-300">
                <span className="rounded bg-sky-500/20 px-1.5 py-0.5 font-mono text-xs">03</span>
                3D SOP 工作台详解
              </h3>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
                  <div className="mb-1.5 font-semibold text-slate-100">3D 视口交互操作</div>
                  <ul className="space-y-1 text-[11px] text-slate-300">
                    <li>• <strong>左键拖动</strong>：360° 自由旋转视角</li>
                    <li>• <strong>滚轮缩放</strong>：拉近观察缝隙与支撑细节</li>
                    <li>• <strong>右键拖动</strong>：平移相机中心</li>
                    <li>• <strong>点击物料</strong>：黄色高亮并锁定右侧 SOP 详情卡</li>
                    <li>• <strong>点击空白处</strong>：取消选中，恢复跟随当前步序</li>
                  </ul>
                </div>

                <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
                  <div className="mb-1.5 font-semibold text-slate-100">3D 视觉图例速查</div>
                  <ul className="space-y-1 text-[11px] text-slate-300">
                    <li>• <span className="text-sky-300 font-semibold">蓝色透明线框</span>：普通纸箱外轮廓</li>
                    <li>• <span className="text-amber-300 font-semibold">金色透明线框</span>：已锁定封箱（局部重优化免拆）</li>
                    <li>• <span className="text-rose-400 font-semibold">红色 3D 球 + 垂线</span>：全箱质心（CoG）及其底面投影</li>
                    <li>• <span className="text-emerald-400 font-semibold">底面绿/红矩形</span>：重心安全区（绿=合格，红=越界）</li>
                    <li>• <span className="text-rose-300 font-semibold">顶面红色半透明层</span>：易碎品警示（禁止叠压）</li>
                    <li>• <span className="text-cyan-300 font-semibold">青色发光描边 / ⚡</span>：急单局部重优化新增物料</li>
                  </ul>
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="font-semibold text-slate-100">SOP 动画播放器与右侧体检面板</div>
                <p>
                  画布底部控制条提供 <strong className="text-slate-100">回到第 1 步 / 上一步 / 播放暂停 / 下一步 / 倍速（0.5×、1×、2×）/ 步序滑块</strong>。
                  新入箱的物料会沿垂直方向平滑下落，其先后顺序由图论 <strong className="text-slate-100">DAG 拓扑排序</strong> 保证，绝不会在悬空状态下先放上层物品。
                </p>
                <p>
                  右侧面板实时显示当前箱体的内径、空间利用率、载重/限重、<strong className="text-slate-100">重心三轴偏移（dx / dy / z）</strong>，
                  以及 6 项物理体检徽章（无碰撞、支撑达标、重心居中、易碎安全、承重达标、互斥合规）。若某项不达标，下方会列出具体违规原因。
                  点击下方任意步序条目可快速定位并高亮该物料。
                </p>
              </div>
            </section>

            {/* 04 Constraints */}
            <section id="sec-constraints" className="space-y-3">
              <h3 className="flex items-center gap-2 border-b border-slate-800 pb-2 text-base font-bold text-sky-300">
                <span className="rounded bg-sky-500/20 px-1.5 py-0.5 font-mono text-xs">04</span>
                物理与业务约束说明
              </h3>
              <p className="text-[11px] text-slate-400">
                <strong>坐标与单位约定</strong>：尺寸与坐标均为整数毫米（<strong>mm</strong>），重量为千克（<strong>kg</strong>），体积汇总为升（<strong>L</strong>）。
                后端采用标准三维装箱坐标系：<code>X</code> = 长度（左→右）、<code>Y</code> = 宽度（后→前）、<code>Z</code> = 高度（向上，箱底 <code>Z=0</code>），坐标表示物料的左下后角。
              </p>

              <div className="overflow-x-auto rounded-lg border border-slate-800">
                <table className="w-full border-collapse text-left text-[11px]">
                  <thead>
                    <tr className="border-b border-slate-800 bg-slate-950/80 text-slate-400">
                      <th className="px-3 py-2">约束开关 / 参数</th>
                      <th className="px-3 py-2">生效方式</th>
                      <th className="px-3 py-2">业务与物理含义</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    <tr>
                      <td className="px-3 py-1.5 font-medium text-slate-100">主配件同箱 (Must-Link)</td>
                      <td className="px-3 py-1.5 text-emerald-300">勾选即重算</td>
                      <td className="px-3 py-1.5">相同 <code>must_link_group</code>（如 <code>SBOM-A</code>）的所有物料必须装入同一个纸箱，防止主配件拆散寄丢。</td>
                    </tr>
                    <tr>
                      <td className="px-3 py-1.5 font-medium text-slate-100">易碎顶面禁压 (Fragile)</td>
                      <td className="px-3 py-1.5 text-emerald-300">勾选即重算</td>
                      <td className="px-3 py-1.5">标记为易碎的物料正上方禁止直接或间接堆叠任何其他物料。</td>
                    </tr>
                    <tr>
                      <td className="px-3 py-1.5 font-medium text-slate-100">重心居中安全区 (CoG)</td>
                      <td className="px-3 py-1.5 text-emerald-300">勾选即重算</td>
                      <td className="px-3 py-1.5">全箱加权质心在 X/Y 方向偏离箱底中心的比例需 ≤ δ，防止搬运歪斜倾倒。</td>
                    </tr>
                    <tr>
                      <td className="px-3 py-1.5 font-medium text-slate-100">单箱最大载重限制</td>
                      <td className="px-3 py-1.5 text-emerald-300">勾选即重算</td>
                      <td className="px-3 py-1.5">箱内所有物料总重量不得超过该纸箱的 <code>max_weight_kg</code>。</td>
                    </tr>
                    <tr>
                      <td className="px-3 py-1.5 font-medium text-slate-100">互斥隔离 (Cannot-Link)</td>
                      <td className="px-3 py-1.5 text-emerald-300">勾选即重算</td>
                      <td className="px-3 py-1.5">默认隔离 <code>battery</code>（锂电池）与 <code>glass</code>（易碎玻璃），禁止装入同一纸箱。</td>
                    </tr>
                    <tr>
                      <td className="px-3 py-1.5 font-medium text-slate-100">精密设备立放限制</td>
                      <td className="px-3 py-1.5 text-emerald-300">勾选即重算</td>
                      <td className="px-3 py-1.5">勾选 <code>up_only</code> 的物料仅允许绕 Z 轴水平旋转 0°/90°（2 种姿态），禁止侧放倒置。</td>
                    </tr>
                    <tr>
                      <td className="px-3 py-1.5 font-medium text-slate-100">最小底面支撑率 α</td>
                      <td className="px-3 py-1.5 text-amber-300">滑块后点应用</td>
                      <td className="px-3 py-1.5">非着地物料（Z &gt; 0）底面与下方紧贴物品的接触面积占比下限（50%–100%，默认 75%）。</td>
                    </tr>
                    <tr>
                      <td className="px-3 py-1.5 font-medium text-slate-100">重心最大偏移 δ</td>
                      <td className="px-3 py-1.5 text-amber-300">滑块后点应用</td>
                      <td className="px-3 py-1.5">允许质心相对箱底中心的偏移比例（10%–35%，如 18% 表示落在中心 36% 区域内）。</td>
                    </tr>
                    <tr>
                      <td className="px-3 py-1.5 font-medium text-slate-100">空隙浪费权重 w₂</td>
                      <td className="px-3 py-1.5 text-amber-300">滑块后点应用</td>
                      <td className="px-3 py-1.5">多目标函数 <code>w₁·成本 + w₂·空隙(L) + w₃·重心偏移</code> 中的空隙惩罚权重；调大更倾向紧凑小箱。</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <p className="text-[11px] text-slate-400">
                <ShieldCheck className="mr-1 inline h-3.5 w-3.5 text-emerald-400" />
                此外，系统会自动按<strong>接触面积比例</strong>执行自上而下的级联承重传递计算（例如顶层件压在中层件上，中层件跨接在两个底层件上，则两个底层件各自按接触面积分摊上层总重），并在右侧 SOP 卡片中实时显示「上方承重」。
              </p>
            </section>

            {/* 05 Two-Level */}
            <section id="sec-twolevel" className="space-y-3">
              <h3 className="flex items-center gap-2 border-b border-slate-800 pb-2 text-base font-bold text-sky-300">
                <span className="rounded bg-sky-500/20 px-1.5 py-0.5 font-mono text-xs">05</span>
                华为两级包装模式（SKU 小箱 → SPU 大箱）
              </h3>
              <p>
                在顶部切换为 <strong className="text-indigo-300">「两级 (SKU→SPU)」</strong>（选择 <code>S2</code> 时自动开启），系统将还原工业制造标准四步流程：
                <strong className="text-slate-100">输入订单 → 小箱包装 (SKU) → 大箱聚合 (SPU) → 分箱配置清单</strong>。
              </p>
              <ul className="list-disc space-y-1 pl-5">
                <li>
                  <strong>阶段 1（SKU 小箱）</strong>：按物料的 <code>sku_box_group</code>（默认取主配件组或 SKU 编码）分别装入标注为 <code>sku/any</code> 的紧凑小箱（编号 <code>SKU-01</code>, <code>SKU-02</code>...）。
                </li>
                <li>
                  <strong>阶段 2（SPU 大箱）</strong>：将封箱后的 SKU 小箱作为刚体（自动附加 <strong>0.35 kg</strong> 瓦楞纸箱自重），并继承内部易碎、立放与互斥属性，复用同一套 3D 引擎装入 <code>spu/any</code> 大箱（编号 <code>SPU-01</code>...）。
                </li>
                <li>
                  <strong>视图联动</strong>：在 3D 画布上方通过 <strong className="text-slate-100">「阶段 1 · SKU 小箱 / 阶段 2 · SPU 大箱」</strong> 按钮一键切换；在 SPU 大箱中点击任意小箱，右侧 SOP 卡片会展开该小箱的<strong>内部物料清单</strong>。
                </li>
              </ul>
            </section>

            {/* 06 Decisions */}
            <section id="sec-decisions" className="space-y-3">
              <h3 className="flex items-center gap-2 border-b border-slate-800 pb-2 text-base font-bold text-sky-300">
                <span className="rounded bg-sky-500/20 px-1.5 py-0.5 font-mono text-xs">06</span>
                What-If 灵敏度分析与急单局部重优化
              </h3>

              <div className="space-y-2 rounded-lg border border-violet-400/30 bg-violet-500/10 p-3">
                <div className="font-semibold text-violet-200">
                  A. Pin-Baseline 实时 What-If（量化“每一条约束的代价”）
                </div>
                <ol className="list-decimal space-y-1 pl-5 text-[11px]">
                  <li>得到任意满意方案后，点击左侧 <strong>「设为基准 (What-If)」</strong> 锁定快照。</li>
                  <li>修改任意约束开关、拖动参数滑块并应用、在「订单物料明细」中增减 SKU 数量，或切换求解器。</li>
                  <li>画布上方弹出紫色对比条，实时显示 <strong>Δ箱数 / Δ成本 / Δ装载率 / Δ最大重心偏移</strong>（绿色代表更优，红色代表新增代价）。</li>
                  <li>点击 <strong>「恢复基准」</strong> 可一键还原基准约束与求解器，或点 <code>×</code> 退出对比。</li>
                </ol>
              </div>

              <div className="space-y-2 rounded-lg border border-cyan-400/30 bg-cyan-500/10 p-3">
                <div className="font-semibold text-cyan-200">
                  B. 急单插单 & 锁箱局部重优化（单级分箱模式可用）
                </div>
                <ol className="list-decimal space-y-1 pl-5 text-[11px]">
                  <li>在多箱切换标签上点击 🔓 图标，或在重优化弹窗中勾选已封箱体进行锁定（🔒 <strong>金色线框</strong>）。</li>
                  <li>点击左侧 <strong>「急单插单重优化」</strong>，通过快捷模板或自定义表单添加急单物料，也可展开第 3 项勾选缺货取消件。</li>
                  <li>后端在保持锁箱坐标原封不动的前提下，自动评估 <strong>原位剩余空间插箱（最小返工）</strong> 与 <strong>未锁箱池重排（降低新增箱数/成本）</strong> 两种候选并择优返回。</li>
                  <li><em>智能解锁保护</em>：若待移除的缺货件或关联急单主配件（Must-Link）恰好位于某个锁箱内，系统会自动解锁该箱并在横幅中明确提示。</li>
                </ol>
              </div>
            </section>

            {/* 07 Custom Scenarios */}
            <section id="sec-custom" className="space-y-3">
              <h3 className="flex items-center gap-2 border-b border-slate-800 pb-2 text-base font-bold text-sky-300">
                <span className="rounded bg-sky-500/20 px-1.5 py-0.5 font-mono text-xs">07</span>
                自定义场景与 CSV / JSON 批量导入
              </h3>
              <p>
                除了内置的 4 套工业演示场景，你可以随时点击左侧场景栏（或竞技场顶部）的 <strong className="text-sky-300">「+ 新建」</strong> 创建自己的场景，
                也可以点击内置场景右侧的 <strong className="text-slate-100">复制图标</strong> 或「订单物料明细」旁的 <strong className="text-slate-100">「完整编辑」</strong> 另存为副本。
              </p>
              <ul className="list-disc space-y-1 pl-5">
                <li><strong>本地持久化</strong>：自定义场景带绿色 <code>自定义</code> 徽章，保存在浏览器 <code>localStorage</code> 中（刷新不丢失，支持编辑、删除与导出 JSON 备份）。</li>
                <li><strong>自定义纸箱库</strong>：可勾选启用/停用标准 5 种纸箱（XS–XL），直接改内径、限重、成本与库存，或点 <strong>「新增自定义纸箱」</strong>。</li>
                <li><strong>保存前可行性预检</strong>：如果某件物料单件超出所有已启用纸箱的尺寸（考虑立放限制）或限重，该行会自动标红并阻止保存，提示调大纸箱或调整物料。</li>
              </ul>

              <div className="rounded-lg border border-slate-800 bg-slate-950/80 p-3">
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="font-semibold text-slate-200">
                    CSV / TSV 批量导入示例（支持中文逗号、表头跳过、<code>#</code> 注释、保留空列）
                  </span>
                  <button
                    type="button"
                    onClick={handleCopyCsv}
                    className="flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[10px] text-slate-200 hover:border-sky-400 hover:text-sky-200"
                  >
                    {copiedCsv ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                    {copiedCsv ? '已复制' : '复制示例'}
                  </button>
                </div>
                <pre className="overflow-x-auto font-mono text-[10px] leading-relaxed text-sky-200">
                  {SAMPLE_CSV}
                </pre>
              </div>
            </section>

            {/* 08 Arena & OR */}
            <section id="sec-arena-or" className="space-y-3">
              <h3 className="flex items-center gap-2 border-b border-slate-800 pb-2 text-base font-bold text-sky-300">
                <span className="rounded bg-sky-500/20 px-1.5 py-0.5 font-mono text-xs">08</span>
                算法竞技场与运筹学核心原理
              </h3>
              <p>
                切换到顶部 <strong className="text-amber-300">「算法竞技场」</strong>，点击 <strong className="text-slate-100">「一键开赛」</strong>，
                后端通过线程池并行运行全部 3 个求解器，并与同一个 <strong className="text-slate-100">HiGHS 松弛整数规划理论下界（LB）</strong> 对比。
              </p>

              <div className="overflow-x-auto rounded-lg border border-slate-800">
                <table className="w-full border-collapse text-left text-[11px]">
                  <thead>
                    <tr className="border-b border-slate-800 bg-slate-950/80 text-slate-400">
                      <th className="px-3 py-2">求解引擎 / 组件</th>
                      <th className="px-3 py-2">核心技术与 OR 思想</th>
                      <th className="px-3 py-2">适用场景</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    <tr>
                      <td className="px-3 py-1.5 font-semibold text-indigo-300">理论下界器 (LB)</td>
                      <td className="px-3 py-1.5">HiGHS 求解 1D 体积 + 载重 + 单件/主配件可行性 + 互斥团有效不等式 MILP。</td>
                      <td className="px-3 py-1.5">所有可行 3D 解的严格成本下界，用于计算 Optimality Gap。</td>
                    </tr>
                    <tr>
                      <td className="px-3 py-1.5 font-semibold text-amber-300">贪心 FFD 基线</td>
                      <td className="px-3 py-1.5">Extreme Points 首次适应降序 + 刚体整体平移重心居中。</td>
                      <td className="px-3 py-1.5">毫秒级传统规则基线，用作优化效果对照靶子。</td>
                    </tr>
                    <tr>
                      <td className="px-3 py-1.5 font-semibold text-sky-300">束搜索 + HiGHS</td>
                      <td className="px-3 py-1.5">多排序极端点束搜索生成单箱模式池（Pricing）→ HiGHS 集合覆盖 MILP 选最优组合（Master）→ 精确划分去重与缩箱。</td>
                      <td className="px-3 py-1.5"><strong>主力大规模引擎</strong>（20–100+ 件 1–2 秒内出高质量解）。</td>
                    </tr>
                    <tr>
                      <td className="px-3 py-1.5 font-semibold text-emerald-300">OR-Tools CP-SAT</td>
                      <td className="px-3 py-1.5">精确整数/约束规划（同箱型对称破缺、易碎顶面保护、β=√α 线性化支撑、级联承重、分式重心线性化）。</td>
                      <td className="px-3 py-1.5"><strong>小中规模（n ≤ 20）精确最优基准</strong>；n &gt; 20 自动切换逻辑分解精化。</td>
                    </tr>
                  </tbody>
                </table>
              </div>

              <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-[11px]">
                <div className="mb-1 flex items-center gap-1.5 font-semibold text-slate-100">
                  <Cpu className="h-3.5 w-3.5 text-sky-400" />
                  核心建模线性化亮点
                </div>
                <ul className="space-y-1 text-slate-300">
                  <li>
                    • <strong>重心分式约束线性化</strong>：将质心坐标 <code>Σmᵢcᵢ / Σmᵢ</code> 不等式两边同乘箱内总质量 <code>Σmᵢ</code> 并整数缩放，转化为纯线性整数约束。
                  </li>
                  <li>
                    • <strong>底面支撑面积线性化</strong>：取轴向重叠因子 <code>β = √α</code>，要求 X 与 Y 轴重叠均 ≥ <code>β</code> 倍边长（4 条纯线性不等式），无需二次项即可严格保证接触面积 ≥ <code>α</code>。
                  </li>
                  <li>
                    • <strong>刚体整体平移居中</strong>：启发式装箱完成后，在不改变任意两件物料相对位置的前提下，将整个装配件在箱底空隙内刚体平移至质心居中，100% 保持无碰撞与支撑率。
                  </li>
                </ul>
              </div>
            </section>

            {/* 09 Export & FAQ */}
            <section id="sec-export-faq" className="space-y-3 pb-4">
              <h3 className="flex items-center gap-2 border-b border-slate-800 pb-2 text-base font-bold text-sky-300">
                <span className="rounded bg-sky-500/20 px-1.5 py-0.5 font-mono text-xs">09</span>
                SOP 箱单导出与常见问题 (FAQ)
              </h3>
              <ul className="list-disc space-y-1 pl-5">
                <li><strong>打印箱单 / 另存 PDF</strong>：点击右侧底部「打印箱单」，自动切换为离线 A4 白底仓库作业单（含 KPI、重心体检、带 <code>☐</code> 核验框的逐件指令表与签字栏）。</li>
                <li><strong>导出 CSV</strong>：内置 UTF-8 BOM 编码，使用 Excel 直接双击打开中文不乱码。</li>
                <li><strong>导出 JSON</strong>：导出完整结构化方案，便于存档或二次分析。</li>
              </ul>

              <div className="space-y-2 pt-1">
                {[
                  [
                    'Q：为什么有时 CP-SAT 显示“证明最优”，但成本 Gap (vs LB) 仍然大于 0%？',
                    'A：理论下界 (LB) 是松弛掉三维几何形状、易碎禁压和重心约束后的 1D 体积/载重松弛下界。当三维几何或物理约束本身更紧时，真实最优 3D 成本必然高于 1D 松弛下界，这属于运筹学中的正常松弛间隙（Integrality/Relaxation Gap）。',
                  ],
                  [
                    'Q：为什么 S4（64 件）时 CP-SAT 提示“逻辑分解”而不是整体精确求解？',
                    'A：整体三维非重叠模型含 O(n²) 对六向布尔变量，64 件超过 2000 对变量组合，无法在 3 秒内完成全局分支定界。因此当 n > 20 时系统自动采用 Logic-Based Benders 思路：先由束搜索+HiGHS 分配各箱，再用 CP-SAT 逐箱精化。',
                  ],
                  [
                    'Q：为什么两级包装模式下不能直接点「急单插单重优化」？',
                    'A：急单锁箱重优化针对单层纸箱的剩余空间与返工统计设计；切回顶部「单级分箱」即可直接锁定箱子并插单。',
                  ],
                  [
                    'Q：刷新页面或重启服务后，我新建的自定义场景会丢失吗？',
                    'A：不会。自定义场景存储在当前浏览器的 localStorage 中；如需换电脑或分享给队友，可在编辑器左下角点击「导出场景 JSON」，在另一台电脑通过「批量导入 CSV/JSON」一键导入。',
                  ],
                ].map(([q, a]) => (
                  <div key={q} className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
                    <div className="font-semibold text-slate-100">{q}</div>
                    <div className="mt-1 text-[11px] text-slate-300">{a}</div>
                  </div>
                ))}
              </div>
            </section>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-slate-800 bg-slate-900/95 px-5 py-2.5 text-[11px] text-slate-400">
          <span>SmartPack OR · FastAPI + OR-Tools CP-SAT + HiGHS + React Three Fiber</span>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-sky-500 px-4 py-1.5 font-semibold text-slate-950 hover:bg-sky-400"
          >
            我知道了，返回系统
          </button>
        </div>
      </div>
    </div>
  );
};
