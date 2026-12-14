window.__ModuleLoader__.load({
  id: 'dsh-fork-inbox-guard',
  factory(require) {
    const { createElement: h } = require('react')
    const nodeSlot = 'conversation.chat.node'
    const turnTailKey = 'turn-tail'
    const interrupted = new Set(['aborted', 'interrupted', 'error', 'blocked', 'max-tokens'])

    // 只看当前回合. 首步还没结束时, 至少保留已经提交的用户输入.
    function sideBoundary(entries) {
      let input
      for (let i = entries.length - 1; i >= 0; i--) {
        const { type, event } = entries[i]
        if (type !== 'event') continue
        if (event.type === 'turn/end' || event.type === 'session/end-seed') return undefined
        if (event.type === 'turn/start') break
        if (event.type === 'step/end') return event.seq
        if (event.type === 'user/message' && event.surfaceOp === 'append') input ??= event.seq
      }
      return input
    }

    // /side 没有独立的切点钩子. 仅给未指定切点的侧聊请求补 atSeq,
    // 标题, onCreated, 右侧栏导航和失败提示仍由原插件处理.
    function installSideBoundary(sessions) {
      const original = sessions.fork
      const own = Object.getOwnPropertyDescriptor(sessions, 'fork')
      let active = true
      function fork(options) {
        if (active && options.origin === 'side' && options.atSeq === undefined) {
          const source = sessions.binding(options.sessionId)?.eventSource
          const atSeq = source && sideBoundary(source.getSnapshot().entries)
          if (atSeq !== undefined) options = { ...options, atSeq }
        }
        return original.call(this, options)
      }
      sessions.fork = fork
      return () => {
        active = false
        if (sessions.fork !== fork) return
        if (own) Object.defineProperty(sessions, 'fork', own)
        else delete sessions.fork
      }
    }

    function isInterruptedTurn(node) {
      const location = node?.location
      if (location?.kind !== 'turn' && location?.kind !== 'step') return false
      const reason = location.turn?.end?.data?.reason
      return reason !== undefined && interrupted.has(reason.kind)
    }

    // 保留原生 TurnTailNodeView 的图标, 操作行, 权限和 forkAt 逻辑, 只放开
    // 中断回合的禁用状态. 原组件用第一个 useChat 计算 hasLaterChatNode.
    function enableNativeBranch(original) {
      return function EnabledTurnTail(props) {
        const { node, useChat } = props
        if (!isInterruptedTurn(node) || !node.data?.closing || typeof useChat !== 'function') {
          return h(original, props)
        }
        let calls = 0
        function useEnabledBranchChat(selector) {
          const first = calls++ === 0
          return useChat(first ? () => false : selector)
        }
        const data = { ...node.data, branchUnavailable: false }
        return h(original, { ...props, node: { ...node, data }, useChat: useEnabledBranchChat })
      }
    }

    // 原生分支按钮的禁用状态来自 TurnTailNodeView 的 props. 通过原地包装其
    // slot 条目保留原有 children, locale 和 inject 座位, 不写历史事件.
    function installNativeBranchEnabler(ctx) {
      const slots = ctx.slots
      let wrapped
      let sentinel
      let active = true

      function restore() {
        if (wrapped?.entry.component === wrapped.wrapper) wrapped.entry.component = wrapped.original
        wrapped = undefined
      }

      function notifyChange() {
        if (!active) return
        if (sentinel !== undefined) {
          sentinel()
          sentinel = undefined
        }
        const priorities = slots.entries(nodeSlot)
          .filter(entry => entry.options.key === turnTailKey)
          .map(entry => entry.options.priority ?? 0)
        const priority = Math.max(-1, ...priorities) + 1
        const options = {
          name: nodeSlot, key: turnTailKey, priority,
        }
        // 生命周期由本插件显式管理, 避免哨兵条目随 effect 先于恢复步骤卸载.
        const core = slots._core
        sentinel = typeof core?.register === 'function'
          ? core.register(options, () => null)
          : slots.register(options, () => null)
      }

      function sync() {
        if (!active) return
        const entries = slots.entriesOfSlot ? slots.entriesOfSlot(nodeSlot) : slots.entries(nodeSlot)
        const winner = entries.find(entry => entry.options.key === turnTailKey)
        if (wrapped && (wrapped.entry !== winner || wrapped.entry.component !== wrapped.wrapper)) {
          restore()
        }
        if (!winner || wrapped) return
        const original = winner.component
        if (original == null || (typeof original !== 'function' && typeof original !== 'object')) return
        const wrapper = enableNativeBranch(original)
        winner.component = wrapper
        wrapped = { entry: winner, original, wrapper }
        notifyChange()
      }

      ctx.effect(() => {
        const unsubscribe = slots.subscribe(nodeSlot, sync)
        sync()
        return () => {
          active = false
          unsubscribe()
          restore()
          if (sentinel !== undefined) {
            sentinel()
            sentinel = undefined
          }
        }
      })
    }

    return {
      inject: ['slots', 'sessions'],
      apply(ctx) {
        ctx.effect(() => installSideBoundary(ctx.sessions))
        installNativeBranchEnabler(ctx)
      },
    }
  },
})
