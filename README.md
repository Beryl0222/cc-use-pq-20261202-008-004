# 展陈言语证据工作台

工作台供文史展览编辑核对展板、馆藏摘录、访客来信和情景脚本中的说话人、年代与主张。默认人物、关系和示例文稿为合成资料。程序适用于本地已整理的文稿，采用确定性的有限语法。它将归属不明或材料冲突交给编辑复核。

## 运行

需要 Node.js 22.16 以上的 22 系列和锁定的开发依赖。

- `npm run build` 编译程序。
- `npm test` 检查文本坐标、引语语境、词法判断、查找、复核和归档。
- `npm run acceptance` 在独立服务进程上完成导入、查找反证和校验证据包。
- `EXHIBIT_DB=./desk.sqlite PORT=8080 npm start` 运行本地工作台。省略数据库时为内存档案。
- `npm run archive -- --help` 查看离线命令。读写 SQLite 的命令共用同一个 `EXHIBIT_DB`。

HTTP 服务仅监听回环地址，面向同一办公机上的受信操作者。证据包的摘要用于比较内容，接收人应另行核对可信的来源摘要。可用 `EXHIBIT_REGISTRY` 指定人物和谓词 JSON。每个档案库固定一份词表，可在另一库试用新版。

## 输入

登记文稿时传入 `id,revision,parent,title,text,kind,lineage,passages,cues`。版本从 1 开始，之后的 parent 为紧邻的上一个版本。相同来源的转载由编辑登记同一 lineage。对照相同人物不表示两条材料是独立来源。

- 段落有 `id,start,end,world,anchor,narrator`，一份文档由不重叠的连续段落覆盖。anchor 为可选的年份区间 `{first,last}`。
- 引语标记包含 `start,end,speaker,world,anchor`，坐标覆盖引号内全部原文。标记者可从登记的人物 ID 或称谓注明说话人。嵌套引语在没有直接归属标记时不借用外层人物。
- 文稿与证据坐标是 JavaScript 的 UTF-16 单元偏移，左闭右开。可查到原字形。表情或扩展汉字的代理对不可拆开；查找中的整片匹配 Unicode 字素规范化后会还原完整字素，不会把连字或合成字符切一半。
- 词表中人物有 `id,label,years,labels`，每个称谓声明适用年份。谓词有 `id,forms`。系统对匹配影子使用 NFKC 和小写，优先最长的合法词形。相同词形若可指多人，先根据年代排除不可能的候选，余下多位时返回候选。

## 解释与查找

支持中文引号、直角引号及尖双引号。段内标记只作用于准确匹配的引语。访客来信与情景脚本内部的套引仍按外层文体查阅。未闭合的引号有诊断。第一人称依赖当前话语中的明确信号，第三人称在同一作用域内找最近一组称谓。句中连接词、古文省略和不在词表的表达可能需要补标。数字年、中文年、到至区间和以可信上下文为基准的相对年支持检索。相对年份在当前话语片段独立累进。世界类型、肯定、否定、假设和疑问分开保留。

展册分开固定各稿版本和复核选择。复核 `accept` 接受当前输出，`suppress` 隐藏此条，`resolve` 只能从已识别的歧义人物中确定一位。复核依据包含原文字句、坐标、语境与词表指纹。旧展册不会被后来的文稿或复核覆盖。同人物、同谓词、相交年份内的历史肯定与否定才纳入反证核对，且双方必须来自不同 lineage。它们是待核对的文稿证据。

检索按中文字及相邻双字、拉丁词和词频排序。可以按人物、谓词、语气、话语类型或年份过滤，也可要求完整短语。默认同一来源只返回排名第一的证据和同组数量。按年可以查看各方实际主张和时间不明的证据。版本对照按同文稿、同段落、同一谓词的原文双字交集配对，用于编辑审读。文字改动过多、调换段落或相似词重复时可能需要人工核对配对。

## 残片底本与补读解释

馆藏册数字化时，折缝缺字、页末右引号存疑、称谓缺一字、否定词脱落等情况，先登记为**残片底本**，再以一套套**补读解释**接入上面的言语分析。确定的纸面字、缺损区（原始记号）与候选恢复字始终带来源说明，不把候选合并成一条确定字符串。

登记残片用 `POST /fragments`，载荷为 `id,title,volume?,world,narrator?,anchor?,pages,materials,gaps,cues`：

- `pages` 为 `{page,text,material?}`：`page` 是页号，`text` 是录入员照底本记录的页文，原始记号（如 `□`）保留在页文中；页号唯一，页文为 UTF-16 字符串且不切断代理对。
- `materials` 为材质台账 `{id,kind,label?,digest?,note?}`，`kind` 取 `paper`（纸面）、`photo`（照片）、`rubbing`（拓片）、`transcript`（抄本）、`record`（录入记号）。照片与抄本不能为所有缺字提供同等依据。
- `gaps` 为缺损区/原始记号：`{id,page,start,end,marker,kind,note?,crossPage?,candidates}`。坐标是页内 UTF-16 左闭右开偏移，`marker` 必须等于 `page.text.slice(start,end)`；同页缺损区不得重叠。`kind` 取 `char,quote,negation,appellation,punctuation,boundary,other`，分别对应缺字、右引号、否定词、称谓一字、标点与跨页界线。`crossPage` 可注明与本处界线相关的次页页号。
- `candidates` 为候选读法 `{id,value,note?,sources[]}`：`value` 是可能补出的一个字或好几个字；`value:""` 表示**留空**读法。同一缺损区候选编号唯一、读法值不重复，且至多一个留空。`sources` 为 `{material,role,note?}`，`role` 取 `visible,reads,confirms,copies`，材质必须已登记。
- `cues` 是引语标记，形状同文稿 `cues`，但坐标针对各页直接拼接（不加页间字符）后的底本字符串，**可以跨越页界**；跨页引语的界线由编译后的引号扫描与次页标点共同核对。

来源等级由有限规则确定性给出：候选含拓片 `confirms` 来源为 `confirmed`；含拓片读取或两类以上材质支撑为 `corroborated`；有任一来源为 `suggested`；无来源为 `unsupported`。只有 `rubbing` 材质上的确认记录能在版本中把选定候选提升为 `confirmed`。

一套补读解释是 `choices:[{gap,candidate}]`，必须为每个缺损区选定一个候选（留空也要显式选择）。`POST /fragments/{id}/compile` 编译单套解释，`POST /fragments/{id}/enumerate` 枚举全部组合（上限 20000 套）。编译产物包含：

- `text`：该解释的重建字符串；`segments`：重建文本逐段来源，`origin` 为 `visible`（纸面可见，带页内 `pageStart,pageEnd`）或 `restored`（补读，带 `gap,candidate,level`）；留空候选不产生补读段，缺口记为 `replacement:null`。
- `gaps`：每个缺损区的选定候选、来源等级、材质来源与拓片确认；`pageMap/basePages` 与正反向坐标映射，可把重建坐标换回页内/拼接底本坐标。
- 编译时构造同名文稿并运行既有 `analyse`（词表仍由 `EXHIBIT_REGISTRY` 绑定），所以引号作用域、说话人、肯定/否定、年份与反证规则对每套解释分别成立。
- `coherent` 与 `issues`：重建文本的引号结构必须自洽。例如页末昏暗处被补成右引号、而次页已有可见右引号时，扫描报 `unexpected-quote-close`，该解释判为不成立；与次页标点一致的“续读/留空”解释为可成立解释。枚举结果同时给出 `divergences`：按稳定的底本触发坐标对齐同一主张在各解释下的 `person/voice/position` 变体，凡说话人或话语类型随补读改变即标 `attributionDiverges`——简单合并补读会把叙述者确定的话错推给引语人物，分歧表把这一风险留在明处。
- `POST /fragments/{id}/search` 只在各页**纸面可见段**（剔除记号与候选）上做字素规范化检索，返回页号与页内坐标；远离缺损的确定内容始终可检索。展册检索（`/editions/{id}/search`）则作用于封存的重建文稿，可命中补读字。

新拓片确认一个补读时，用 `POST /fragments/{id}/versions` 封存下一版说明：载荷 `{id,base,revision,parent,choices,confirmations?,note?,editor?}`，版本按底本从 1 起、`parent` 必须紧邻上一版；`confirmations` 须引用本版选定的候选且材质 kind 为 `rubbing`。封存会把该解释编译为**文稿 id 等于残片 id、revision 等于版本序号**的文稿版本，因此既有 `GET /documents/{id}/{revision}`、复核、展册固定、检索、反证与证据包全部复用。旧展册固定旧文稿版本与复核编号，新说明版本不会覆盖旧回看；`GET /fragments/{id}/versions/{revision}` 可查看任一版的来源分段与对应证据。

`POST /fragments/{id}/compare` 传 `{before,after}` 两个版本序号，返回 `choicesChanged`（补字内容变化）、`claimChanges`（按底本触发坐标配对的主张及其 `person/voice/position/years/text` 字段变化）、`confirmationsAdded` 与 `counts`。变化被清楚分类为：`text`（文字内容/补读值改变）、`attribution`（引语归属或话语类型改变）、`provenanceOnly`（选择与主张完全不变，仅新增拓片确认等出处补足）。同文稿两版的既有证据对照另附 `editionDelta`。

证据包与审计：

- `POST /fragments/{id}/packets` 传 `{revision}` 或 `{revisions:[...]}`，导出 `schema:"fragment-packet-1"` 的证据包。包内有 `pages`（原始页文与记号坐标）、`materials`、`gaps`（选定读法、等级、来源、确认材质）、`ranges`（重建文本逐段 visible/restored 来源）、`text` 与 `fingerprint`。
- `POST /fragments/verify` 校验残片包；既有 `POST /verify` 按 `schema` 自动分发到残片包校验。校验重算指纹，并核对：记号坐标等于页文切片、来源分段值等于重建文本切片且分段拼回全文、可见段能在原页文中找到、补读段等于登记候选、`confirmed` 段必有拓片确认；语义问题列入 `promotions`，代码为 `guess-as-visible`（把补读区声明为纸面可见）、`unauthorized-confirmation`（猜读伪标确认）、`candidate-substituted`（导出字与授权候选不符）、`provenance-gap`（缺来源说明）。
- `POST /fragments/{id}/audit` 传 `{revision}` 重核封存包，或传 `{packet}` 对照登记底本校验，或传 `{revision,export:{text,labels?}}` 审计外部导出：文本与授权读法在补读位置的差异报 `candidate-substituted`，自带来源标签把补读段标成 `visible/confirmed` 报 `guess-as-visible`/`unauthorized-confirmation`，可发现人为把猜读换成确定原字。
- `POST /fragments/{id}/quality` 接受与 `/editions/{id}/quality` 相同的人工标注（坐标针对封存重建文稿），额外把触发范围落在补读段或逆映射回原始记号上的标注列入 `lacuna`（含缺口与来源等级），并给出剔除缺损后的 `adjusted.recall` 与 `adjusted.missedAfterLacuna`：底本缺字属于残损，不计为提取漏检。

离线命令（共用 `EXHIBIT_DB` 与 `EXHIBIT_REGISTRY`）：`npm run archive -- fregister fragment.json` 登记底本；`fenumerate <id>` 枚举解释与分歧；`fcompile <id> compile.json` 编译单套；`fsearch <id> query.json` 可见检索；`fversion version.json` 封存说明版本；`fsource <id> <revision>` 回看版本；`fpacket <id> <revision> out.json` 导出残片证据包；`fcompare <id> <before> <after>` 版本分类对照；`faudit <id> audit.json` 来源审计；`fquality <id> quality.json` 缺损感知质量核对；`verify packet.json` 同时识别普通证据包与残片证据包（含 `{packets:[...]}` 包装）。

## 接口

- `GET /health`、`GET /registry` 查看服务与词表版本。
- `POST /documents` 保存文稿。 `GET /documents/{id}` 分页列版本，`GET /documents/{id}/{revision}` 查看原文与证据。
- `POST /documents/{id}/{revision}/window` 使用 `start,end` 查看原文窗口。 `GET /documents/{id}/{revision}/audit` 检查段落的引语、时间与人物警告。
- `POST /reviews` 按原文依据登记复核。 `POST /editions` 传入 `id,documents,reviews` 固定展册。
- `POST /bundles` 用 `id,documents,reviews,edition` 原子导入。重复使用同一编号与内容返回相同回执。
- `GET /editions/{id}` 查看展册。 `GET /editions/{id}/replay` 复算并校验。 `GET /editions/{id}/conflicts` 查看独立材料中的反证。
- `POST /editions/{id}/search` 检索。 `POST /editions/{id}/concordance` 按源对读。 `GET /editions/{id}/timeline` 按 `person,verb,from,to` 查询。
- `POST /editions/{id}/triage` 复核待办，可选择 `reason,includeAccepted,limit,cursor`。游标绑定封存展册和筛选条件。
- `POST /editions/{id}/packets` 用 `bases` 选择证据，`POST /verify` 校验其中单个证据包。
- `POST /editions/{id}/compare` 传 `after` 比对另一版。 `POST /editions/{id}/quality` 按固定的文稿版本和确切原文触发坐标比较人工标注，区分漏检、额外结果和属性不一致。
- 残片底本：`POST /fragments` 登记，`GET /fragments/{id}` 查看；`POST /fragments/{id}/enumerate` 枚举补读解释与归属分歧，`POST /fragments/{id}/compile` 编译单套解释，`POST /fragments/{id}/search` 只检索页内纸面可见内容。
- 补读说明版本：`POST /fragments/{id}/versions` 封存（同时生成同名文稿版本），`GET /fragments/{id}/versions/{revision}` 回看；`POST /fragments/{id}/compare` 传 `before,after`，把差异分为文字内容、引语归属或仅补足出处。
- 残片证据：`POST /fragments/{id}/packets` 导出来源分段包，`POST /fragments/verify` 校验；`POST /fragments/{id}/audit` 审计猜读冒充原字；`POST /fragments/{id}/quality` 在人工标注核对中把缺损区标为 lacuna 而非漏检。`POST /verify` 按 `schema` 自动识别两类证据包。
