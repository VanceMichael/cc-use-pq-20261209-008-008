# 滨水慢行图档核查台

园区值班员改用离线图档复核合成的入口、步道和休憩点。值班员可以看临时封闭、路面和净宽如何影响不同人群的线路，也可以把核实过的一次巡检交给接班人复验。本项目自行约定坐标和施工资料，仅供本地软件演示。

## 本地使用

用 Node.js 22.15 或更新的 22.x 安装锁定依赖后，运行 `npm test`。执行 `npm run build && npm run acceptance` 会创建一套合成图档，展示桥封闭后的绕行、第二个施工点生效后断路、工程结束后恢复。`npm run atlas-demo` 演示相邻图幅的正确拼接，以及错指下一点、异版改标号、坏字节三类来件的隔离与界线两侧查询。命令帮助可用 `npm start -- --help` 查看。

- `pack-chart JSON CHART` 和 `pack-works JSON WORKS` 将原始图档和施工档转为有界二进制格式。`chart`、`works` 可核对文件内的版本、摘要和内容。
- `route CHART PROFILE MINUTE FROM TO [WORKS...]` 查观测分钟下的路线、替代路径和无路时的阻断点。文件按当时状态提供静态路线，费用按距离、坡度和路面估算。`windows` 比较一段时间内哪些施工窗口改变通行。
- `trail` 查看整条步道的原资料及限制理由，`junction` 对照同一岔路不同方向的准入。`near` 按坐标查附近的方式，`tile` 保留穿过图幅的边以及它所引用的外部节点。
- `overview` 查各入口可达点，`rests` 复核入口到休息台的往返，`islands` 显示忽略方向的地理连片，`health` 区分只能进入或出发的节点。地理连片不能证明存在双向路线。
- `walk` 核对手工巡检顺序读取的边，`itinerary` 计算各检查点之间的路线及总距离。`mark` 记录一条已核实的实际路线，`check` 使用原图档、工区资料和观测时间复核该条记录。查询发生条件变化时可以查看 `compare`、`editions` 和 `profiles`。
- `write-review` 写出可以回查的路线资料。输入格式或身份不符合要求时，已有报告仍可读取。无路时同样写入正式的负面核查结论。
- `stitch MANIFEST` 拼接多份相邻图幅：清单为 `{ "tiles": ["左图幅", "右图幅"], "report": "拼接报告.json", "chart": "合并图.chart" }`，路径相对清单目录；写出逐幅核查报告与可直接喂给其余命令的合并二进制图。`stitch-tiles TILE...` 把完整拼接报告直接打到标准输出。`atlas-view MANIFEST` 额外带 `profile`、`minute`、`works`，一次返回去重后的入口、界线两侧方向查询和施工汇总。拼接有被拒图幅或关联冲突时命令仍产出报告，退出码为 2。

## 图幅拼接

湖边图被拆成相邻图幅时，岔口可能恰好压在界线上，两张图幅会以同一登记 id 携带同一岔口或同一路段的边界片段。`src/desk/stitch.ts` 的 `stitchTiles(inputs)` 只按图档中登记的身份合并，规则如下：

- **登记才关联**：只有相同 `id` 的节点或边构成跨界关联；坐标重合、线段相交/看似接触只记入报告的 `contacts`（每项 `linked:false`），绝不会据此新增连接。没有登记的连接不会因为几何接触出现。
- **同一出口只算一次**：同一 `id` 的节点/路段去重，重复的边界片段（`sharedTrails`/`fragments`）合并为一条；`exits` 是去重后的入口，`sources` 记录它出现在哪些图幅。
- **顺序无关**：合并用 id 索引，冲突胜者按内容指纹与名称的规范序决定；交换图幅参数不改变 `chart` 与 `stamp`。
- **义务保留**：合并后的边原样保留 `oneway` 等字段，`route`/`junction` 的 `away`、`towards` 继续表达真实双向或单向义务；界线两边对同一岔口的查询落到同一节点。
- **版本闸门**：各图幅的 `edition` 分组，取图幅数最多（平局取字典序最小）的版次为拼接版；其他版次（包括外观相同、仅把同一岔口标号改过的图幅）记为 `edition` 拒绝，不凭位置相近合并，也不把其标号写入合并图。
- **坏字节隔离**：每份图幅独立走信封、校验和与嵌套边界解码；损坏文件记为 `bad-bytes` 及 `MapFault` 类别，不影响其余图幅。
- **关联冲突不硬并**：同一重复路段的端点不一致（一份指向错误的下一点）或单向义务互相矛盾时，`sharedTrails`/`boundaries` 标 `conflict` 并列入 `conflicts`；`strict:true` 时改为抛出 `MapFault('conflict')`。
- **本地图幅兜底**：被拒图幅不参与合并，但仍完整的图幅可直接用 `assemble`/`reviewTile` 配合其自身施工与参数回答原有查询；`stitchReview` 则在规范合并图上构建普通 `Review`，使 `route`、`junction`、`overview`、`islands`、`walk` 等全部既有命令可跨界线使用。

`examples/tiles.ts` 提供覆盖上述全部情形的合成图幅与施工档（正常拼接、错指下一点、`bay-v2` 改标号、截断/翻坏字节、坐标重合但 id 不同的几何陷阱）；`tests/stitch.test.ts` 逐条核验这些不变量，`npm run atlas-demo` 输出端到端结果。

## 图档输入

图档 JSON 有 `edition`、`vertices` 和 `trails`。节点填 `id`、`label`、整数 `x` 和 `y`、`kind`（`junction`、`gate` 或 `rest`）。边填 `id`、`from`、`to`、米数 `distance`、厘米 `width`、千分比 `incline`、`surface`（`paved`、`gravel`、`boardwalk`）、`setting`（`dry`、`bridge`、`shore`）、`oneway`。

施工档有场地图版 `edition`、来件身份 `name` 和 `orders`。订单字段为 `id`、`trail`、`start`、`until`、`action`（`close` 或 `narrow`）、`width`、`note`。施工以左闭右开的观测分钟表示，封闭宽度填零。限制叠加取最严格项。完全相同的工单可重复归档，冲突来件不会自动覆盖先前说明。

通行参数包括名称 `name`、最低净宽 `minWidth` 与最大坡度 `maxIncline`、允许的路面数组 `surfaces`、可否过桥 `bridge`。巡检输入可用 `{ "origin": "west", "trails": ["ramp"] }`，检查点文件使用节点编号数组。所有例子都在 `examples/fixtures.ts`，可修改字段生成独立资料。

二进制用外层定长头和检查摘要，内层节点、路径和施工记录有各自边界。系统核对变长 UTF-8、图端点、记录数量、附加尾字节以及施工与图版关系。摘要用于验证文件的完整性及回查一致性。
