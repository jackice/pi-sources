# 本地粘贴附件来源 UI 契约

来源：`pi-prompt × pi-sources × pi-ui` 长文本粘贴设计与实施计划 v1.2 §7、§15、§17.4、§18。仅新增 `pi-prompt.pastes` 消费，不修改现有媒体协议或其他来源类型行为。

## 消费与身份

- customType `pi-prompt.pastes`，version 1；严格校验 `userEntryId`、文件数（1–32）、路径（绝对、规范化、2048 字节内）、UUID、sha256、bytes、lines、title 与唯一引用格式；整条记录不超过 64 KiB。
- 仅接受当前分支中先于 custom entry 的持久化用户消息，且消息文本含每个文件的精确完整引用单元。
- 路径必须位于受控 `<agentDir>/attachments/pastes/<64hex>/<uuid>.md` 结构，且 `<64hex>` 必须来自当前会话或通过 `header.parentSession` 继承的祖先会话 ID；拒绝任意上级目录 symlink。路径上限按原始 UTF-8 2048 字节；对应的 `file://` URI 允许编码膨胀（独立上限 8 KiB），普通 Web/GitHub URI 仍保持 2048 字节，envelope 总大小仍不超过 16 KiB。不检查文件当前是否存在，历史投影不依赖磁盘。
- 统一来源身份：`kind=document`、`uri=pathToFileURL(canonicalPath).href`、`revision=undefined`，使用原始 `sourceId`。SHA256 存于附件元数据，不进入主键；空字符串 revision 按缺失处理，不能修改附件身份。受控 `pasteRoot` 下的通用 document Accessed envelope（file 协议大小写不敏感，按实际受控根、持久化存储形状与当前/继承会话 hash 识别，同时用会话初始化时冻结的词法/真实工作区根排除普通工作区同形目录，不访问实时文件系统）只有在当前分支已存在同一 URI 的有效 Attached 附件记录，且持久化 toolResult 是成功且含有效内容的 `read` 结果时才可合并。
- 同一 URI 出现不同 sha256/bytes/lines 时拒绝新证据并增加冲突诊断；重复同哈希 entry 幂等；不覆盖既有 accessed/cited 证据。
- 增量投影与完整重建结果一致；fork 继承祖先分支来源，其他分支隔离。历史来源投影只依据持久化事实，不依赖当前文件系统状态；文件删除、修改或变为 symlink 后历史证据保持不变，Open 时再重新验证。增量投影要求 previous 状态记录的分支 tip 与 `lastProjectedEntryId` 一致，异常调用退回完整重建。

## 读取绑定与 Accessed

- 现有 cwd 内 Markdown 读取通道保持不变；新增专用会话粘贴附件通道，仅接受当前分支已验证记录中的确切路径。位于 `pasteRoot` 内的 read 必须走专用通道（使用系统原生命名路径比较，覆盖大小写不敏感文件系统的别名），验证失败后不得回退普通工作区 document 通道。fork 父会话头不可读时按文件名时间戳后的完整 sessionId 回退继承。
- 读取前从可信 `agentDir` 校验 `attachments`、`pastes`、会话目录与最终文件均非 symlink，并以有界异步分块计算 sha256，核对大小、inode、mtime 与普通 `.md` 文件；拒绝任意外部路径、目录、symlink、路径逃逸。
- 工具结果成功后再次核对 inode/size/mtime/sha256，并重新确认当前会话与分支仍具备相同 URI、SHA256 的有效 Attached 记录；refresh 必须将 state 更新到当前分支 leaf 后才可放行，读取绑定同时绑定会话、leaf 与生命周期 epoch，`session_tree`、会话切换、关闭或在途初始化失效都会使旧异步操作作废。投影使用同一纯函数校验成功读取结果；成功结果必须含有效内容（`content: []` 与缺失内容不产生 accessed，合法的空文本块或部分读取文本块可产生）；工具错误、结果缺失、文件变化或切分支都不产生 accessed。
- 若来源投影尚未更新，`tool_call` 前先从当前持久化分支补齐必要记录，不依赖 HUD 刷新时序。
- 会话归属 hash 收集完成前不得提交正式投影游标或 HUD 状态；初始化期间的 `refresh` 返回 `unchanged`，工具事件等待初始化完成后再执行，`ensureActive` 不返回未就绪控制器；初始化完成后对当前分支执行完整投影，历史缓存不会在归属策略变化后复用。
- `document` 适配器关闭时停止新的 read 采集，已持久化附件仍可投影。

## Sources 面板与 HUD

- 不新增 tab；沿用 All / Attached / Accessed / Linked / Discovered 与既有选择样式。
- 列表行使用现有 document 图标/标签：`Docs  Pasted 153 lines  Attached|Accessed`。
- 详情：

```text
Type: Local attachment · 8.0 KiB · 153 lines
Evidence: attached+accessed
```

- 证据按 `attached`、`accessed` 顺序使用既有 formatter；读取前总数 1、attached 1、accessed 0；读取后总数 1、attached 1、accessed 1。
- Enter Open 重新验证受控路径、inode/size/mtime 与 sha256；文件缺失或变化时显示 `File missing` / `File changed`，不抹掉历史来源，不自动读取正文预览。
- `y` 复制来源 URI（`file://...`）；Esc 关闭。
- 窄宽度优先标题与主状态，元数据随详情截断；透明主题与无 Nerd Font 沿用现有布局。

## 测试映射

- `tests/unit/local-paste.test.ts`：schema、引用/祖先/分支/路径校验、Attached→Accessed 合并、冲突幂等、fork/增量一致性、受控 read binding、缺失/变化/失败不记 accessed、Sources 详情与 Open 重新验证。
- `src/adapters/paste.ts`、`src/pi/read-binding.ts`、`src/core/projection.ts`、`src/core/registry.ts`、`src/pi/controller.ts`、`src/ui/view.ts`、`src/ui/command.ts`。
