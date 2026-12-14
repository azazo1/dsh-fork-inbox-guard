import assert from 'node:assert/strict'
import test from 'node:test'

import { apply, inheritedPendingInput, name } from '../lib/index.js'

/** A structural Agent stub: the guard reads only the session header and the inbox. */
function agent({ seeded, nextTurn = [], nextStep = [], ownEvents = [] }) {
  const removed = []
  return {
    id: 'session-stub',
    session: {
      header: { isSeeded: seeded },
      inheritedEventCount: 7,
      async readEvents(from) {
        assert.equal(from, 7)
        return [{ type: 'session/end-seed', data: { inherited: true } }, ...ownEvents]
      },
    },
    inbox: {
      nextTurn,
      nextStep,
      remove(id) {
        for (const queue of [nextStep, nextTurn]) {
          const index = queue.findIndex(message => message.id === id)
          if (index === -1) continue
          removed.push(...queue.splice(index, 1))
          return true
        }
        return false
      },
    },
    removed,
  }
}

/** A structural Context stub that records listeners and log lines. */
function context() {
  const listeners = new Map()
  const logged = []
  const sections = []
  const systemPrompt = {
    getSectionOrder(name) {
      assert.equal(name, 'PLAN_POLICY')
      return 100
    },
    section(section) {
      sections.push(section)
      return () => {
        const index = sections.indexOf(section)
        if (index !== -1) sections.splice(index, 1)
      }
    },
  }
  return {
    ctx: {
      on(event, listener) { listeners.set(event, listener) },
      logger: { info(message) { logged.push(message) } },
      get(name) { return name === 'systemPrompt' ? systemPrompt : undefined },
      inject(deps, callback) {
        assert.deepEqual(deps, ['systemPrompt'])
        callback({ get: name => name === 'systemPrompt' ? systemPrompt : undefined })
      },
    },
    async assemble(assembly, context = {}) {
      const listener = listeners.get('system-prompt/assemble')
      if (listener === undefined) throw new Error('no system-prompt/assemble listener')
      return listener(assembly, context, async () => assembly)
    },
    emit(event, payload) {
      const listener = listeners.get(event)
      if (listener === undefined) throw new Error(`no listener for ${event}`)
      return listener(payload)
    },
    logged,
    sections,
  }
}

test('exports the plugin module name and a function plugin form', () => {
  assert.equal(name, 'dsh-fork-inbox-guard')
  assert.equal(typeof apply, 'function')
})

test('side 会话提示强调继承历史仅作参考, 普通会话不注入', () => {
  const harness = context()
  apply(harness.ctx)
  assert.equal(harness.sections.length, 1)
  const section = harness.sections[0]
  assert.equal(section.name, 'fork-inbox-guard:side-policy')
  const sidePrompt = section.text({ session: { header: { origin: 'side' } } })
  assert.match(sidePrompt, /inherited history/)
  assert.match(sidePrompt, /reference context only/)
  assert.match(sidePrompt, /Only messages submitted in this side conversation/)
  assert.equal(section.text({ session: { header: {} } }), '')
  assert.ok(section.retirement)
})

test('检测到新版内置 sidechat:policy 时剔除 fallback 提示词', async () => {
  const harness = context()
  apply(harness.ctx)
  assert.equal(harness.sections.length, 1)
  const builtin = { name: 'sidechat:policy', order: 100, text: 'built-in' }
  const assembly = {
    sections: [builtin, ...harness.sections],
  }
  await harness.assemble(assembly, { session: { header: { origin: 'side' } } })
  assert.equal(harness.sections.length, 0)
  assert.deepEqual(assembly.sections, [builtin])
})

test('旧版没有内置 sidechat:policy 时保留 fallback 提示词', async () => {
  const harness = context()
  apply(harness.ctx)
  const assembly = { sections: [...harness.sections] }
  await harness.assemble(assembly, { session: { header: { origin: 'side' } } })
  assert.equal(harness.sections.length, 1)
  assert.equal(assembly.sections.length, 1)
  assert.equal(assembly.sections[0].name, 'fork-inbox-guard:side-policy')
})

test('flags pending input a seeded startup agent inherited', () => {
  assert.equal(inheritedPendingInput(agent({ seeded: true, nextTurn: [{}] }), 'startup'), true)
  assert.equal(inheritedPendingInput(agent({ seeded: true, nextStep: [{}] }), 'startup'), true)
})

test('ignores a seeded startup agent whose inbox is already empty', () => {
  assert.equal(inheritedPendingInput(agent({ seeded: true }), 'startup'), false)
})

test('ignores a fresh session whose first prompt is pending', () => {
  assert.equal(inheritedPendingInput(agent({ seeded: false, nextTurn: [{}] }), 'startup'), false)
})

test('keeps the inbox of a resumed session, whose pending input is its own work', () => {
  assert.equal(inheritedPendingInput(agent({ seeded: true, nextTurn: [{}] }), 'resume'), false)
})

test('ignores clear and compact, which run on an agent that already exists', () => {
  assert.equal(inheritedPendingInput(agent({ seeded: true, nextTurn: [{}] }), 'clear'), false)
  assert.equal(inheritedPendingInput(agent({ seeded: true, nextTurn: [{}] }), 'compact'), false)
})

test('显式分叉只取消继承消息, 保留子会话初始化时插入的提示词和上下文', async () => {
  const harness = context()
  apply(harness.ctx)
  const prompt = { id: 'child' }
  const contextMessage = { id: 'context' }
  const forked = agent({
    seeded: true,
    nextTurn: [prompt, { id: 'source' }],
    nextStep: [{ id: 'steer' }, contextMessage],
    ownEvents: [
      { type: 'agent/inbox/spliced', data: { target: 'next-turn', inserted: [prompt] } },
      { type: 'agent/inbox/spliced', data: { target: 'next-step', inserted: [contextMessage] } },
    ],
  })
  await harness.emit('agent/created', { agent: forked, source: 'startup' })
  assert.deepEqual(forked.inbox.nextTurn, [prompt])
  assert.deepEqual(forked.inbox.nextStep, [contextMessage])
  assert.equal(forked.removed.length, 2)
  assert.equal(harness.logged.length, 1)
})

test('默认分叉清理回合内遗留的排队消息, 异步读取期间的新投递继续保留', async () => {
  const harness = context()
  apply(harness.ctx)
  const forked = agent({ seeded: true, nextTurn: [{ id: 'source' }] })
  const ready = harness.emit('agent/created', { agent: forked, source: 'startup' })
  forked.inbox.nextTurn.push({ id: 'new' })
  await ready
  assert.deepEqual(forked.inbox.nextTurn, [{ id: 'new' }])
})

test('leaves the inbox alone for every other start', async () => {
  const harness = context()
  apply(harness.ctx)
  const resumed = agent({ seeded: true, nextTurn: [{}] })
  await harness.emit('agent/created', { agent: resumed, source: 'resume' })
  const fresh = agent({ seeded: false, nextTurn: [{}] })
  await harness.emit('agent/created', { agent: fresh, source: 'startup' })
  const empty = agent({ seeded: true })
  await harness.emit('agent/created', { agent: empty, source: 'startup' })
  assert.deepEqual(resumed.removed, [])
  assert.deepEqual(fresh.removed, [])
  assert.deepEqual(empty.removed, [])
  assert.deepEqual(harness.logged, [])
})
