window.__ModuleLoader__.load({
  id: 'dsh-fork-inbox-guard',
  factory(require) {
    const { createElement: h, useState } = require('react')
    const ns = 'dsh-fork-inbox-guard'
    const slot = 'conversation.chat.turnTail'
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

    // 与原生操作行一致: 最后一条文本后还有工具或其他可见内容时, 原生分支不可用.
    function needsBranch(snapshot, turn) {
      if (!interrupted.has(turn.end?.data.reason.kind)) return false
      const tail = turn.data.get('turn-tail')
      if (!tail?.closing || tail.branchUnavailable) return true
      const keys = snapshot.locations.getTurn(turn.turn)
      for (let i = keys.length - 1; i >= 0; i--) {
        const node = snapshot.nodes.get(keys[i])
        if (!node || ['turn-tail', 'turn-process', 'turn-max-tokens'].includes(node.kind)) continue
        return node.anchorSeq > tail.closing.finalNode.seq
      }
      return false
    }

    function BranchButton({ fork, t }) {
      const [pending, setPending] = useState(false)
      const [error, setError] = useState(null)
      async function onClick() {
        setPending(true)
        setError(null)
        try {
          await fork()
        } catch (cause) {
          setError(cause?.message || String(cause))
        } finally {
          setPending(false)
        }
      }
      return h('div', null,
        h('style', null, `
          .dsh-fork-inbox-guard-action {
            color: var(--dsw-alias-label-secondary);
            background: transparent;
            font: inherit;
            font-size: var(--dsh-content-font-size-secondary, 13px);
            border: 0;
            border-radius: var(--dsw-radius-sm);
            padding: 4px 8px;
            min-height: 28px;
            cursor: pointer;
          }
          .dsh-fork-inbox-guard-action:hover { background: var(--dsw-alias-interactive-bg-hover); }
          .dsh-fork-inbox-guard-action:focus-visible { outline: 2px solid currentColor; }
          .dsh-fork-inbox-guard-action:disabled { cursor: progress; }
        `),
        h('button', {
          className: 'dsh-fork-inbox-guard-action', type: 'button', onClick, disabled: pending, 'aria-busy': pending,
        }, t(pending ? 'pending' : 'branch')),
        error && h('div', { role: 'alert', style: { overflowWrap: 'anywhere' } }, t('failed'), error),
      )
    }

    return {
      inject: ['slots', 'locale', 'uiWorkspace', 'sessions'],
      apply(ctx) {
        ctx.effect(() => installSideBoundary(ctx.sessions))
        ctx.effect(() => ctx.locale.register(ns, {
          zh: { branch: '从中断处新建分支', pending: '正在创建分支...', failed: '分支操作失败. ' },
          en: { branch: 'Fork from interruption', pending: 'Creating fork...', failed: 'Fork failed. ' },
        }))
        ctx.slots.inject(slot, () => ctx.slots.register({
          name: slot, id: ns, locale: ns, order: 30,
        }, function InterruptedTurn({ turn, useAccess, useChat, sessionId, t }) {
          const allowed = useAccess('session/fork')
          const needed = useChat(snapshot => needsBranch(snapshot, turn))
          if (!allowed || !needed) return null
          // 槽位的 seq 可能是较早的助手消息, 必须按 turn/end 保留后续工具结果.
          const atSeq = turn.end.seq
          return h(BranchButton, {
            t,
            async fork() {
              const child = await ctx.uiWorkspace.forkSession(sessionId, undefined, { atSeq })
              ctx.uiWorkspace.openSession(child)
            },
          })
        }))
      },
    }
  },
})
