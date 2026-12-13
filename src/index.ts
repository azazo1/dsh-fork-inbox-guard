/**
 * 在分叉 Agent 开始消费队列前, 取消从源会话继承的待领消息.
 * 默认分叉和显式分叉都保留所选前缀中的队列, 但不会继承未完成的领取.
 *
 * @module dsh-fork-inbox-guard
 */

import type { Agent, SessionStartSource } from '@deepseek-ai/dsh-agent'
import type { Context } from '@deepseek-ai/cordis'

export const name = 'dsh-fork-inbox-guard'

export function apply(ctx: Context): void {
  ctx.on('agent/created', async ({ agent, source }) => {
    if (!inheritedPendingInput(agent, source)) return
    const { session, inbox } = agent
    // setup 和更早的监听器可能已投递新任务. 只读子会话自己的短后缀,
    // 且只处理读取前已在队列里的消息, 不影响读取期间的新投递.
    const pending = [...inbox.nextStep, ...inbox.nextTurn]
    const own = new Set<string>()
    for (const event of await session.readEvents(session.inheritedEventCount)) {
      if (event.type !== 'agent/inbox/spliced') continue
      for (const message of event.data.inserted) own.add(message.id)
    }
    let removed = 0
    for (const message of pending) {
      if (!own.has(message.id) && inbox.remove(message.id)) removed++
    }
    if (removed > 0) ctx.logger.info(`fork-inbox-guard: 会话 ${agent.id} 已取消 ${removed} 条继承消息`)
  }, { prepend: true })
}

/** 仅新建的分叉需要检查消息归属. 恢复会话保留其全部队列. */
export function inheritedPendingInput(agent: Agent, source: SessionStartSource): boolean {
  if (source !== 'startup') return false
  if (!agent.session.header.isSeeded) return false
  return agent.inbox.nextTurn.length > 0 || agent.inbox.nextStep.length > 0
}
