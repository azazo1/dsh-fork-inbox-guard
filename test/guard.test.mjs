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
  return {
    ctx: {
      on(event, listener) { listeners.set(event, listener) },
      logger: { info(message) { logged.push(message) } },
    },
    emit(event, payload) {
      const listener = listeners.get(event)
      if (listener === undefined) throw new Error(`no listener for ${event}`)
      return listener(payload)
    },
    logged,
  }
}

test('exports the plugin module name and a function plugin form', () => {
  assert.equal(name, 'dsh-fork-inbox-guard')
  assert.equal(typeof apply, 'function')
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
