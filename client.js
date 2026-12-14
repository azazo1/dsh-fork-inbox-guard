window.__ModuleLoader__.load({
  id: 'dsh-fork-inbox-guard',
  factory(require) {
    const { createElement: h, useState } = require('react')
    const ns = 'dsh-fork-inbox-guard'
    const slot = 'conversation.chat.turnTail'
    const interrupted = new Set(['aborted', 'interrupted', 'error', 'blocked', 'max-tokens'])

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
      inject: ['slots', 'locale', 'uiWorkspace'],
      apply(ctx) {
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
