# XPand 发布前稳定性验收

用 Node 22+ 运行 npm ci --ignore-scripts 并安装 Playwright Chromium。所有测试使用临时配置、无界面浏览器和合成数据，未命中的页面请求中止。

- CI 执行 `npm run test:browser` 和 `npm run test:perf`。新旧结构各复用 10 行加载 1,000 条帖子，分 4 段采样。另测一次 100 条批量更新、50 帧翻译重写、50 次站内切换。弹窗截图在浏览器验收附件的 health 目录。
- 发布前还需执行 `npm run test:perf:full`。此项包括两种页面静置 5 分钟、每种结构 10 个并存标签页（1 个活动、9 个非活动）以及 180 帧翻译重写。无界面模式不等同最小化桌面窗口。不要用前台窗口代替。
- 机器相关的回归阈值按每段统计。回收后 JS 堆小于 48 MiB，250 到 1,000 条增量小于 12 MiB，已分离但保留的节点不超过 50，页面元素少于 2,500，无未捕获异常，显示 1 到 48 张作者卡。每段超过 50 ms 的任务不多于 12，页面脚本时间小于 4,000 ms。阈值用于识别严重退步，不能证明所有设备都没有卡顿。
- 数据保存在 artifacts/p0。scriptMs 是 Chromium Performance 的文档脚本累计值，extensionMs 是 CPU profiler 按带扩展 URL 的调用栈估算的采样时间，两者口径不同。并行采样会带来额外负担，不要相加当作进程 CPU。
- 对照其他版本可运行 `node scripts/perf.mjs 标签名 已解包的扩展目录`，无插件目录填 none。使用 `--tabs` 单独重测并发页。仅对候选版 extension 目录强制阈值。
