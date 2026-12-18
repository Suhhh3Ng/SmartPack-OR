# SmartPack OR

**融合精确规划（OR-Tools CP-SAT / HiGHS）与树搜索的物理感知 3D 智能分箱决策系统**

SmartPack OR 是受华为「自动分箱项目」（KDD 2019 / CIKM 2021）启发设计的运筹学（Operations Research）全栈课程项目，面向制造与电商多级自动分箱场景，打通了 **数学建模 → 多引擎求解 → 物理体检 → 3D SOP 交互演示 → 纸质/CSV 作业单导出** 的完整闭环。

---

## 核心功能

### 1. 3D SOP 智能分箱工作台（视图 1）
- **交互式 3D 装载视口（Three.js / React Three Fiber）**：透明线框纸箱、自动相机适配、箱体平滑爆炸展开、点击任意物料高亮查看详情。
- **物理真实感体检与可视化**：
  - 实时校验 6 项核心指标：**无三维碰撞、底面支撑率防悬空、重心居中安全区、易碎顶面禁压、自上而下级联承重、互斥标签隔离**，并支持全局 **主配件同箱（Must-Link）** 与 **立放限制（Up-Only）**。
  - 3D **重心球（CoG）** 与箱底绿色/红色安全投影区，带悬浮状态标；易碎品顶面红色警示层、急单新增件青色描边、锁定封箱金色线框。
- **仓库打包员 SOP 动画播放**：基于垂直支撑依赖 DAG 的 **Kahn 拓扑排序** 生成严格无悬空的第 $1 \to N$ 步装箱顺序与中文操作指令，支持阻尼下落飞入动画、播放/暂停、单步步进、**`0.5× / 1× / 2×` 倍速**与步序滑块。
- **华为两级包装模式（`SKU 小箱 → SPU 大箱`）**：一键切换「单级分箱 / 两级 (SKU→SPU)」，并在同一 3D 画布中切换查看「阶段 1 · SKU 小箱」与「阶段 2 · SPU 大箱」，点击大箱内的小箱可查看其内部物料清单。
- **Pin-Baseline 实时 What-If 灵敏度分析**：点击「设为基准」后任意修改约束开关、**最小底面支撑率 $\alpha$ / 重心偏移 $\delta$ / 空隙浪费权重 $w_2$** 或调整订单 SKU 数量，顶部即时展示箱数、成本、装载率与重心偏移的增量代价，支持一键恢复基准。
- **急单插单 & 锁箱局部重优化**：支持在多箱标签或弹窗中锁定已封箱体（免拆箱），临时添加急单物料（含 3 种快捷模板与自定义表单）或勾选缺货取消件；算法自动在**原位剩余空间插箱**与**未锁箱池重排**之间择优，并量化展示相比全量重排节省的返工箱数。
- **SOP 箱单打印与导出**：
  - **打印箱单 / 另存 PDF**：离线 `@media print` A4 白底工业作业单（含汇总 KPI、单箱重心体检、带 `☐` 核验框的逐件 SOP 指令表及签字栏，支持两级清单）。
  - **导出 CSV**：UTF-8 BOM 编码，Excel 直接打开中文无乱码。
  - **导出 JSON**：完整结构化求解方案。
- **自定义场景编辑器（本地持久化）**：点击左侧「+ 新建」或复制任意内置场景，可在表格中完整增删改物料（尺寸、重量、数量、易碎、立放、承重、主配件组、互斥标签）与自定义纸箱规格库，支持 **CSV / TSV / JSON 批量粘贴或文件导入**、单件可行性实时预检与导出；自动保存至浏览器 `localStorage`，在工作台与算法竞技场同步可用。

### 2. OR 算法竞技场（视图 2）
- **一键开赛（并行求解）**：后端基于 `ThreadPoolExecutor` 并行运行 **贪心 FFD / 束搜索 + HiGHS 集合覆盖 / OR-Tools CP-SAT 精确解**，共享同一 HiGHS 数学理论下界并自动评选最优引擎。
- **量化对比表 & Recharts 可视化图表**：并列展示用箱数、纸箱总成本、**成本 Gap (vs 理论下界)**、平均空间利用率、空隙浪费、最大重心偏移、综合目标值、求解耗时与体检状态；配备 3 张对比柱状图（含**理论下界虚线参考线**）。
- **单画布 3D 方案快切**：保持单一 WebGL 上下文，点击表格行或方案标签即可快速切换查看各算法 3D 装载结果，并支持一键载入工作台播放 SOP。

---

## 运筹学模型与求解引擎

| 模块 | 底层算法 / 工具 | 核心职责与 OR 知识点 |
| :--- | :--- | :--- |
| **理论下界器 (LB)** | **HiGHS** (`scipy.optimize.milp`) | 体积 + 载重 + 单件/主配件可行性 + 互斥团（Cannot-Link）有效不等式松弛整数规划，给出严格成本与箱数下界。 |
| **规则贪心基线 (`greedy_ffd`)** | Extreme Points + 首次适应降序 | 毫秒级传统规则基线，含刚体整体平移重心居中。 |
| **束搜索 + 集合覆盖 (`beam_setcover`)** | **Beam Search + HiGHS MILP** | **主力大规模引擎**：多排序极端点束搜索生成候选单箱装载模式池（Pricing），HiGHS 求解二进制集合覆盖主问题（Master）并做精确划分去重与缩箱降本。 |
| **精确 3D 求解 (`exact_cpsat`)** | **OR-Tools CP-SAT** | 完整整数/约束规划模型（同箱型对称破缺、易碎顶面保护、$\beta=\sqrt{\alpha}$ 线性化底面支撑、级联承重传递、**分式重心安全区线性化**）。$n \le 20$ 求解整体精确模型，$n > 20$ 自动启用 Logic-Based Benders 逻辑分解。 |
| **局部重优化 (`reoptimize`)** | 锁箱固定变量 + 增量重排 | 冻结已封箱体三维坐标，在最小返工与降低新增箱数间权衡。 |
| **SOP 步序 (`sop_order`)** | DAG + Kahn 拓扑排序 | 按垂直支撑依赖图与 `(z, y, x)` 优先级生成物理无悬空人工装箱顺序。 |

---

## 内置 4 套工业演示场景与基准参考

| 场景 | 规模与特点 | 理论下界 LB | 贪心 FFD | 束搜索 + HiGHS | OR-Tools CP-SAT |
| :--- | :--- | :---: | :---: | :---: | :---: |
| **S1 小单精确验证** | 10 件，含主配件同箱与易碎传感器 | `1箱 / ¥19` | `1箱 / ¥28 / 35.8%` | `1箱 / ¥19 / 63.1%` | **`1箱 / ¥19 / 63.1%（证明最优）`** |
| **S2 华为两级主配件单** | 18 件，3 组 SBOM（单级对比） | `1箱 / ¥26` | `1箱 / ¥42 / 22.1%` | `1箱 / ¥28 / 42.2%` | **`2箱 / ¥26 / 61.3%（击中下界）`** |
| **S3 物理易碎重心极限** | 14 件，重锂电/易碎玻璃互斥与重心约束 | `2箱 / ¥31` | `2箱 / ¥56 / 27.2%` | `4箱 / ¥48 / 46.0%` | **`4箱 / ¥48 / 46.0%（证明最优）`** |
| **S4 大规模多箱型压测** | 64 件，8 SKU × 5 种异构箱型 | `2箱 / ¥77` | `3箱 / ¥126 / 43.1%` | **`3箱 / ¥98 / 63.3%`** | `逻辑分解 CP-SAT` |

> S2 在**两级模式（SKU→SPU）**下：18 件物料 → 阶段 1 封装为 3 个 SKU 小箱（¥36）→ 阶段 2 聚合为 2 个 SPU 大箱（¥47），约 100ms 完成且全箱体检通过。

---

## 技术栈

- **后端**：Python 3.10+ · FastAPI · Pydantic v2 · Google OR-Tools (CP-SAT) · SciPy (HiGHS) · highspy · NumPy · Pytest
- **前端**：React 18 · TypeScript · Vite 5 · TailwindCSS 3 · Three.js (`@react-three/fiber` + `@react-three/drei`) · Recharts · Lucide Icons

---

## 目录结构

```text
SmartPack-OR/
├── README.md
├── project_plan_solo.md            # 单人版详细设计方案与数学模型文档
├── task_description.md             # 课程项目任务要求
├── course_project_description.pdf  # 华为自动分箱参考背景材料
├── start.sh                        # 本地一键启动脚本（前后端同时拉起）
├── backend/
│   ├── requirements.txt
│   ├── pyproject.toml
│   ├── app/
│   │   ├── main.py                 # FastAPI 路由（/health, /presets, /solve, /arena, /reoptimize）
│   │   ├── schemas.py              # Pydantic 请求/响应与领域模型（mm / kg / L）
│   │   ├── core/
│   │   │   ├── geometry.py         # 6姿态、碰撞检测、支撑率、级联承重、重心与体检器
│   │   │   ├── sop_order.py        # 支撑依赖 DAG + 拓扑排序 & SOP 指令生成
│   │   │   └── lower_bound.py      # HiGHS 松弛整数规划理论下界
│   │   ├── solvers/
│   │   │   ├── ep_kernel.py        # 3D 极端点内核、刚体居中与缩箱工具
│   │   │   ├── greedy_ffd.py       # 贪心 FFD 基线
│   │   │   ├── beam_setcover.py    # 束搜索 + HiGHS 集合覆盖 MILP
│   │   │   ├── exact_cpsat.py      # OR-Tools CP-SAT 精确求解（含大单逻辑分解）
│   │   │   ├── two_level.py        # 两级包装（SKU -> SPU）编排器
│   │   │   └── reoptimize.py       # 锁箱急单局部重优化
│   │   └── data/
│   │       └── presets.py          # 4 套精选工业演示场景与箱型库
│   └── tests/                      # 24 项全链路单元测试（Day 1/2/3/5）
└── frontend/
    ├── package.json
    └── src/
        ├── api/client.ts           # API 客户端封装
        ├── types/packing.ts        # 与后端对齐的 TypeScript 类型
        ├── utils/
        │   ├── exportSop.ts        # UTF-8 BOM CSV / JSON 导出
        │   └── customScenarios.ts  # 自定义场景 localStorage 持久化与 CSV/JSON 解析
        ├── components/
        │   ├── PackingCanvas3D.tsx # 3D 渲染、下落动画、重心球、爆炸视图与锁箱视觉
        │   ├── OrderSidebar.tsx    # 场景切换/新建、约束滑块、订单编辑与 What-If/急单入口
        │   ├── ScenarioEditorModal.tsx # 自定义场景创建/编辑/复制与批量导入弹窗
        │   ├── UserManualModal.tsx # 内置完整使用说明书弹窗（9 章目录联动）
        │   ├── ReoptimizeModal.tsx # 急单插单、缺货取消与锁箱选择弹窗
        │   ├── ArenaView.tsx       # 算法竞技场（指标表、Recharts 图表、单画布3D快切）
        │   └── PrintableSopSheet.tsx # 离线 A4 打印/PDF SOP 作业单
        └── App.tsx
```

---

## 快速开始

### 1. 环境准备

```bash
# 安装后端依赖（推荐使用虚拟环境）
cd backend
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt

# 安装前端依赖
cd ../frontend
npm install
```

### 2. 启动服务

```bash
# 方式一：根目录一键启动（推荐）
./start.sh

# 方式二：分终端手动启动
# 终端 1（后端 API & Swagger 文档: http://127.0.0.1:8000/docs）
cd backend && .venv/bin/uvicorn app.main:app --reload --port 8000

# 终端 2（前端页面: http://127.0.0.1:5173）
cd frontend && npm run dev
```

### 3. 运行测试与构建检查

```bash
# 后端单元测试（24 项）
cd backend && .venv/bin/pytest -v

# 前端 TypeScript 校验与生产构建
cd frontend && npm run build
```

---

## 主要 API 接口

| 接口 | 方法 | 说明 |
| :--- | :---: | :--- |
| `/api/health` | `GET` | 服务健康检查与 OR 求解器依赖检测 |
| `/api/presets` | `GET` | 获取 4 套工业演示场景、箱型库与默认约束 |
| `/api/solve` | `POST` | 单引擎求解（`greedy_ffd` / `beam_setcover` / `exact_cpsat`，支持 `single` / `two_level`） |
| `/api/arena` | `POST` | 并行运行多引擎并对比共享 HiGHS 理论下界 |
| `/api/reoptimize` | `POST` | 锁定指定已封箱体，执行急单插单/缺货取消的局部重优化 |
| `/api/validate-bin` | `POST` | 校验单个箱体三维布局的物理合规性并生成 SOP 步序 |
