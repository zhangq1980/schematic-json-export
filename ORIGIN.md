# 来源说明

本公开插件从私有仓库 `jlceda-enhanced-plugin-clean` 的「导出原理图审核 JSON」能力剥离而来。

- 起始版本：公开 v0.1.0（对应私有套件约 0.6.174 的导出引擎）
- 私有主项目路径（仅本机）：`C:\\Users\\Administrator\\Desktop\\jlceda-enhanced-plugin-clean`
- 本目录可整体挪走 / 单独建 GitHub 仓库，不依赖主项目的 projects/lab/workbench。

后续若要同步导出引擎修复：只搬运
`schematicReview.ts` / `schSnapshot.ts` / `exportReviewHost.ts` / `export-review.html`
相关改动，不要把摆件工作台一并拷进来。
