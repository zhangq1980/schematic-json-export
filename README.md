# 原理图 JSON 导出

嘉立创 EDA 专业版扩展。**一键导出当前原理图为结构化 JSON**。

> **简洁 · 可靠 · 实用**  
> 只读，不摆件，不改图。适合 AI 审图、网表核对、外部脚本分析。

## 功能演示

### 使用流程

![使用流程](images/demo-workflow.png)

### 导出界面演示（GIF）

从选择模式 → 导出中 → 导出完成：

![导出演示 GIF](images/demo-export.gif)

### 界面截图

**1. 准备导出**

![准备导出](images/demo-step1-ready.png)

**2. 导出完成（统计 + JSON 预览）**

![导出完成](images/demo-export-result.png)

> 演示数据为示例。实际数值以你当前原理图为准。全程本地、只读不改图。

## 功能说明

打开原理图后，通过菜单 **原理图 JSON 导出 → 导出原理图 JSON**，即可生成本地结构化 JSON。

### 能做什么

- 一键导出当前原理图
- 汇总元件 / 引脚 / 网络
- 标出未接引脚与常见问题、警告
- 精简 / 完整双模式
- 一键复制 JSON，或下载 .json 文件
- 全程本地离线，不要求登录，不上传服务器

### 不能做什么

- 不摆件、不连线、不标注
- 不修改原理图
- 不做 PCB 导出
- 不依赖网络

### 两种模式

| 模式 | 包含内容 | 适用场景 |
|--|--|--|
| **精简（推荐）** | 元件、引脚、按网络汇总连接、未接脚、问题/警告 | 日常导出、给 AI、体积小 |
| **完整** | 额外含导线坐标、网表文本、原始采样等 | 对不上数据时排错 |

## 使用方法

1. 安装本扩展（见下方「安装」）
2. 打开要导出的原理图
3. 菜单：**原理图 JSON 导出 → 导出原理图 JSON**
4. 选择模式：
   - **精简（推荐）**：日常使用
   - **完整**：数据对不上时再开
5. 点击 **开始导出**
6. 查看统计：元件 / 网络 / 引脚 / 未接脚 / 问题 / 警告
7. **复制 JSON** 或 **下载文件**

### 给 AI 审图时

1. 用精简模式导出
2. 复制 JSON
3. 粘贴给 AI，可附带如下提示：

`	ext
这是嘉立创原理图的结构化导出（精简模式）。
请只根据 JSON 检查：
1) unconnectedPins
2) issues / warnings
3) netsByName 中 islands > 1 的网络
请输出风险列表（高/中/低）+ 对应 ref/net + 一句建议。
不要发明 JSON 中不存在的器件。
`

### 导出字段速查

| 字段 | 说明 |
|--|--|
| schema | 固定为 schematic-review-json |
| mode | lite 或 ull |
| summary | 数量总览 |
| components | 元件列表（位号、值、封装等） |
| componentPins | 引脚及连接情况 |
| 
etsByName | 按网络名汇总；含 islands |
| unconnectedPins | 未接引脚 |
| issues / warnings | 问题与警告 |
| 
ecommendedForAi | 给大模型的简要提示 |
| errors | 读取阶段失败信息（如有） |

完整字段说明见 [docs/USAGE.zh-CN.md](docs/USAGE.zh-CN.md)。

## 安装

### 方式 A：安装已打包扩展

1. 使用 schematic-json-export-v011.eext
2. 嘉立创 EDA 专业版 → **扩展** → **安装本地插件**  
   或在 [扩展广场](https://jlc-ext.com) 搜索安装

### 方式 B：从源码构建

`ash
npm install
npm run build
`

构建产物：schematic-json-export-v011.eext

## 设计原则

1. **简洁**：一个菜单入口，两种模式，三步完成
2. **可靠**：只读 API；读取超时保护；错误写入 errors，不静默失败
3. **实用**：结果可复制、可下载；统计面板直接显示关键数字

## 常见问题

**Q: 会改我的原理图吗？**  
A: 不会。只调用只读 API。

**Q: 需要联网吗？**  
A: 不需要。导出、复制、下载都在本地完成。

**Q: 精简和完整怎么选？**  
A: 默认精简。只有排查数据对不上、需要导线或原始采样时再开完整。

**Q: 导出失败？**  
A: 确认当前页是原理图页，而不是 PCB 或其他页面。

## 开发

`ash
npm install
npm run build
`

核心文件：

- src/schematicReview.ts — 生成导出 JSON
- src/schSnapshot.ts — 读取原理图图元
- src/exportReviewHost.ts — 导出窗口与进度
- iframe/export-review.html — 导出界面

更新记录见 [CHANGELOG.md](CHANGELOG.md)。

## License

Apache-2.0

---

## English summary

**Schematic JSON Export** for EasyEDA / JLCPCB EDA Pro.

One-click, read-only export of the current schematic to structured JSON (lite/full). Local and offline. Good for AI review, net checks, and external tools.

Menu: **Schematic JSON Export → Export Schematic JSON**.

License: Apache-2.0
