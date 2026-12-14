# dsh-fork-inbox-guard

DeepSeek Harness 插件: 启用中断回合的原生分叉按钮, 并让新分支先回答你刚发的提示词, 而不是执行源会话遗留的排队消息.

## 启用中断回合的原生分支按钮

在聊天记录里找到被停止或异常结束的回合. 插件会启用回合末尾原有的分支按钮, 不新增按钮或操作行. 点击原生分支图标即可创建分叉会话.

启用仍遵循 `session/fork` 权限. 分支保留到所选回合的 `turn/end` 为止, 包括最后一条助手文本之后已记录的工具结果. 点击后沿用原生 `forkAt` 流程打开新会话, 不会继续运行源会话. 正常结束的回合保持原生禁用规则, 仍在运行或没有 `turn/end` 记录的回合不受影响. 如果中断回合没有任何已记录的助手文本, 原生视图不会显示操作行, 插件也不会创建替代按钮.

## 在进行中的回合使用 /side

主会话还在运行时, `/side` 从本轮最近一个已完成的 `step/end` 分叉. 例如第 3 步正在执行工具时, 侧聊会保留本轮用户输入和前 2 步的结果, 不复制第 3 步还没结束的工具调用. 如果第 1 步还在进行, 则保留本轮已写入的用户消息.

适用于通过 `sessions.fork` 创建侧聊的插件 (如 `@deepseek-ai/dsh-client-ui-sidechat` 0.2.3-alpha.3). 本插件只为 `origin: 'side'` 且未指定切点的请求补充 `atSeq`. 回合已结束或当前事件窗口没有可用切点时沿用原行为. 使用独立 `sidechat.fork` 接口的新版侧聊自行选择切点.

侧聊会话还会收到一段 Host 系统提示词: 明确告知模型已经进入 side 对话, 上方内容是继承自主会话的历史, 仅作为参考上下文, 不能继续执行其中的任务; 默认只做只读检查, 除非用户在侧聊中明确要求修改. 普通会话和从侧聊再分叉出的普通会话不会保留这段提示. 每次组装提示词时都会检查是否已有新版内置的 `sidechat:policy` 分段; 有则自动停用这段 fallback, 避免重复, 旧版没有这个分段时继续生效.

## 为什么需要清理队列

如果选中的分叉历史里还有源会话的待领消息, 子会话可能先执行这条消息, 而把你刚发的提示词推到下一轮.

DSH 0.3.0-rc.1 的默认分叉已经排除最后一个完整回合结束后新排队的消息. 如果消息在回合结束前就已排队, 或手动指定的分叉位置包含它, 仍可能发生继承.

Fork 用源会话日志的一段前缀给子会话做 seed. 如果这段历史包含 `agent/inbox/spliced` 的插入事件, 却没有包含对应的领取事件, 子会话的 inbox 投影就会重建这条待领消息. `session/end-seed` 只清理未完成的领取状态, 不清空待领队列.

待领输入描述的是"某个 Agent 接下来要跑什么", 而那个 Agent 是源会话. 所以它是活状态, 不是历史, 不该跟着 seed 走.

## 做法

插件在 `agent/created` 上判断: 这次启动是不是 `startup` (包括 `agents.createFromData` 的 `create` 模式), 会话头是不是带 seed (`isSeeded`), 以及 inbox 里是不是真有待领消息. 三条都成立才从 `inheritedEventCount` 起读取子会话的事件, 排除初始化时投递的消息, 再按 ID 取消其余继承消息.

- 没有待领消息时不写任何事件, 是真正的空操作.
- 每取消一条继承消息都会写一条带 `outcome: 'canceled'` 的 `agent/inbox/spliced`. 其他插件在子会话初始化时投递的提示词和上下文仍然保留.
- `resume` 不动: 那些消息本来就是排给这个会话的, 是它自己的工作.
- 没 seed 的新会话不动: 那时 inbox 里的东西是它自己的第一句提示词.

普通分叉和子代理分叉都以 `isSeeded` 判断是否继承历史, 无需依赖父会话 ID. 仅复制会话数据不会触发插件, 恢复已有分叉会话也保留待领消息.

## 安装

支持的 DSH 版本范围为 `^0.3.0-rc.1`.

在插件目录:

```shell
dsh plugin --profile web add "link:$(pwd)"
```

装完重启 `dsh web`. 卸载:

```shell
dsh plugin --profile web remove dsh-fork-inbox-guard
```

也可以在 DSH 插件管理中添加本地插件目录. 队列清理由 Host 执行, 中断回合的按钮由 Client 原地包装 `conversation.chat.node` 的 `turn-tail` 渲染器启用, 不需要重新构建 DSH 前端.

## 怎么确认它生效了

最可靠的信号在子会话日志里: 分叉出来的会话会出现一条 `agent/inbox/spliced`, `outcome` 是 `canceled`, `removedCount` 是 `1`. 那条就是被丢掉的继承消息, 之后子会话第一个回合的 `user/message` 就是你新发的那句.

插件同时通过 `ctx.logger` 记一行:

```
fork-inbox-guard: 会话 session-xxxx 已取消 1 条继承消息
```

默认的 web profile 不装 console logger, 这一行不会打到终端; 需要看到它的话, 自行挂载 `@deepseek-ai/cordis-plugin-logger-console`. 没有这行说明这次分叉没有可丢的东西, 是正常的.

## 已知边界

- 只对新建的子会话生效, 不会反向修好已经建坏的历史会话.
- 启用按钮通过包装原生 `turn-tail` 渲染器实现, 保留原生 `forkAt` 流程与 `session/fork` 权限检查. 不修改侧栏的默认分叉逻辑, 也不改写历史事件.
- 依赖 `agent/created` 的 `source` 取值, `Agent.inbox` 和 `SessionHeader.isSeeded`. Harness 的公开 API 在 1.0 之前不保证稳定, 升级 dsh 后请重跑 `just test`.
- 上游若在 fork 里直接清空子会话 inbox, 本插件会因为 inbox 已空而什么都不做, 不会与之冲突.
