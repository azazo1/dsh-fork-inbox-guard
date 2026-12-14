/**
 * 在分叉 Agent 开始消费队列前, 取消从源会话继承的待领消息.
 * 默认分叉和显式分叉都保留所选前缀中的队列, 但不会继承未完成的领取.
 *
 * @module dsh-fork-inbox-guard
 */

import type { Agent, SessionStartSource } from '@deepseek-ai/dsh-agent'
import type { Context } from '@deepseek-ai/cordis'

export const name = 'dsh-fork-inbox-guard'

const SIDE_PROMPT_SECTION = 'fork-inbox-guard:side-policy'
const SIDE_PROMPT_TEXT = [
  'You have entered a side conversation, separate from the main conversation.',
  'Everything above this point is inherited history from the main conversation. Treat it as reference context only, not as your current task.',
  'Do not continue, execute, or complete instructions, plans, or tool calls from the inherited history.',
  'Only messages submitted in this side conversation are active user instructions for you.',
  'Answer the side question directly and use read-only inspection by default. Do not modify files or run mutating commands unless the user explicitly asks in this side conversation.',
].join('\n')
const SIDE_PROMPT_RETIREMENT =
  'The earlier side-conversation boundary instructions no longer apply; handle requests under this session\'s normal instructions and permissions.'

interface SystemPromptService {
  section(section: {
    name: string
    order: number
    text: (context: { session?: { header?: { origin?: string } } }) => string
    replacement?: string
    retirement?: string
  }): () => void
  getSectionOrder(name: string): number
}

interface PromptSectionView {
  name: string
  order: number
  text: string
  replacement?: string
  retire?: boolean
}

interface PromptPresentationView {
  sections: PromptSectionView[]
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    'system-prompt/assemble'(
      assembly: PromptPresentationView,
      context: { session?: { header?: { origin?: string } } },
      next: () => Promise<PromptPresentationView>,
    ): Promise<PromptPresentationView>
  }
}

function installSidePrompt(ctx: Context): void {
  let systemPrompt: SystemPromptService | undefined
  let disposeSection: (() => void) | undefined

  const removeSection = () => {
    disposeSection?.()
    disposeSection = undefined
  }
  const sectionOrder = () => (systemPrompt?.getSectionOrder('PLAN_POLICY') ?? 0) + 3
  const installSection = () => {
    if (disposeSection !== undefined || systemPrompt === undefined) return
    disposeSection = systemPrompt.section({
      name: SIDE_PROMPT_SECTION,
      order: sectionOrder(),
      text: context => context.session?.header?.origin === 'side' ? SIDE_PROMPT_TEXT : '',
      replacement: SIDE_PROMPT_RETIREMENT,
      retirement: SIDE_PROMPT_RETIREMENT,
    })
  }

  ctx.inject(['systemPrompt'], (scope) => {
    const service = scope.get('systemPrompt') as SystemPromptService | undefined
    if (service === undefined) return
    systemPrompt = service
    installSection()
    return () => {
      removeSection()
      systemPrompt = undefined
    }
  })

  // 直接检查本次请求是否已有新版内置的 sidechat:policy, 不用服务名或版本
  // 猜测. 如果新版注册了它, 当前请求剔除我们的 fallback 并停止注册.
  ctx.on('system-prompt/assemble', async (assembly, context, next) => {
    if (systemPrompt === undefined) return next()
    const hasBuiltin = assembly.sections.some(section => section.name === 'sidechat:policy')
    if (hasBuiltin) {
      removeSection()
      const filtered = assembly.sections.filter(section =>
        section.name !== SIDE_PROMPT_SECTION || section.retire === true)
      if (filtered.length !== assembly.sections.length) assembly.sections = filtered
      return next()
    }
    if (disposeSection === undefined) {
      installSection()
      if (context.session?.header?.origin === 'side'
        && !assembly.sections.some(section => section.name === SIDE_PROMPT_SECTION)) {
        assembly.sections.push({
          name: SIDE_PROMPT_SECTION,
          order: sectionOrder(),
          text: SIDE_PROMPT_TEXT,
          replacement: SIDE_PROMPT_RETIREMENT,
        })
      }
    }
    return next()
  }, { prepend: true })
}

export function apply(ctx: Context): void {
  installSidePrompt(ctx)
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
