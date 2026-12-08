# 滨水慢行图档核查台

园区值班员改用离线图档复核合成的入口、步道和休憩点。值班员可以看临时封闭、路面和净宽如何影响不同人群的线路，也可以把核实过的一次巡检交给接班人复验。本项目自行约定坐标和施工资料，仅供本地软件演示。

## 本地使用

用 Node.js 22.15 或更新的 22.x 安装锁定依赖后，运行 `npm test`。执行 `npm run build && npm run acceptance` 会创建一套合成图档，展示桥封闭后的绕行、第二个施工点生效后断路、工程结束后恢复。命令帮助可用 `npm start -- --help` 查看。

- `pack-chart JSON CHART` 和 `pack-works JSON WORKS` 将原始图档和施工档转为有界二进制格式。`chart`、`works` 可核对文件内的版本、摘要和内容。
- `route CHART PROFILE MINUTE FROM TO [WORKS...]` 查观测分钟下的路线、替代路径和无路时的阻断点。文件按当时状态提供静态路线，费用按距离、坡度和路面估算。`windows` 比较一段时间内哪些施工窗口改变通行。
- `trail` 查看整条步道的原资料及限制理由，`junction` 对照同一岔路不同方向的准入。`near` 按坐标查附近的方式，`tile` 保留穿过图幅的边以及它所引用的外部节点。
- `overview` 查各入口可达点，`rests` 复核入口到休息台的往返，`islands` 显示忽略方向的地理连片，`health` 区分只能进入或出发的节点。地理连片不能证明存在双向路线。
- `walk` 核对手工巡检顺序读取的边，`itinerary` 计算各检查点之间的路线及总距离。`mark` 记录一条已核实的实际路线，`check` 使用原图档、工区资料和观测时间复核该条记录。查询发生条件变化时可以查看 `compare`、`editions` 和 `profiles`。
- `write-review` 写出可以回查的路线资料。输入格式或身份不符合要求时，已有报告仍可读取。无路时同样写入正式的负面核查结论。

## 图档输入

图档 JSON 有 `edition`、`vertices` 和 `trails`。节点填 `id`、`label`、整数 `x` 和 `y`、`kind`（`junction`、`gate` 或 `rest`）。边填 `id`、`from`、`to`、米数 `distance`、厘米 `width`、千分比 `incline`、`surface`（`paved`、`gravel`、`boardwalk`）、`setting`（`dry`、`bridge`、`shore`）、`oneway`。

施工档有场地图版 `edition`、来件身份 `name` 和 `orders`。订单字段为 `id`、`trail`、`start`、`until`、`action`（`close` 或 `narrow`）、`width`、`note`。施工以左闭右开的观测分钟表示，封闭宽度填零。限制叠加取最严格项。完全相同的工单可重复归档，冲突来件不会自动覆盖先前说明。

通行参数包括名称 `name`、最低净宽 `minWidth` 与最大坡度 `maxIncline`、允许的路面数组 `surfaces`、可否过桥 `bridge`。巡检输入可用 `{ "origin": "west", "trails": ["ramp"] }`，检查点文件使用节点编号数组。所有例子都在 `examples/fixtures.ts`，可修改字段生成独立资料。

二进制用外层定长头和检查摘要，内层节点、路径和施工记录有各自边界。系统核对变长 UTF-8、图端点、记录数量、附加尾字节以及施工与图版关系。摘要用于验证文件的完整性及回查一致性。
