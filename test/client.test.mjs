import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { Context } from '@deepseek-ai/cordis'

// 只捕获渲染调用的参数, 不渲染界面.
const code = await readFile(new URL(import.meta.resolve('dsh-fork-inbox-guard/client')), 'utf8')
function loadPlugin() {
  let entry
  const loader = { load(module) { entry = module } }
  runInNewContext(code, { window: { __ModuleLoader__: loader } })
  return entry.factory(() => ({ createElement: (type, props) => ({ type, props }) }))
}

function mount(uiWorkspace = {}, native = function NativeTurnTail() {}) {
  let view
  const registrations = []
  const entry = { options: { key: 'turn-tail', priority: 0 }, component: native }
  const entries = [entry]
  const slots = {
    inject(name, install) { install() },
    subscribe(name, listener) { return () => {} },
    entries(name) { return name === 'conversation.chat.node' ? entries : [] },
    entriesOfSlot(name) { return name === 'conversation.chat.node' ? entries : [] },
    register(options, component) {
      registrations.push(options)
      return () => {}
    },
  }
  const cleanups = []
  loadPlugin().apply({
    uiWorkspace,
    sessions: {},
    slots,
    effect(fn) {
      const cleanup = fn()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
      return cleanup
    },
  })
  function turnProps(kind, overrides = {}) {
    const node = {
      kind: 'turn-tail',
      location: {
        kind: 'turn',
        turn: { end: kind && { type: 'turn/end', data: { reason: { kind } } } },
      },
      data: { turn: 1, seq: 12, closing: { finalNode: { seq: 5 }, blocks: [], time: 1 }, branchUnavailable: true },
      ...overrides,
    }
    const useAccess = action => action === 'session/fork'
    const forkAt = () => {}
    const props = {
      node, useAccess, forkAt, openFile() {}, renderSlot() { return null }, t: key => key,
      useChat: selector => selector({ marker: 'snapshot' }),
    }
    return { props, node, forkAt }
  }
  return {
    native, entry, slots, registrations, turnProps,
    wrapper: entry.component,
    dispose() { cleanups.reverse().forEach(fn => fn()) },
  }
}

test('启用中断回合的原生分支按钮, 不新增自定义按钮或槽位', () => {
  const harness = mount()
  assert.notEqual(harness.wrapper, harness.native)
  assert.equal(harness.registrations.filter(options => options.name === 'conversation.chat.turnTail').length, 0)
  const { props, node, forkAt } = harness.turnProps('interrupted')
  const view = harness.wrapper(props)
  assert.equal(view.type, harness.native)
  assert.equal(view.props.node.data.branchUnavailable, false)
  assert.equal(node.data.branchUnavailable, true)
  assert.equal(view.props.forkAt, forkAt)
  assert.equal(view.props.useAccess, props.useAccess)
  assert.equal(view.props.useChat(() => true), false)
  assert.equal(view.props.useChat(snapshot => snapshot.marker), 'snapshot')
})

test('正常结束和没有原生操作行的中断回合保持原样', () => {
  const harness = mount()
  for (const kind of ['completed', 'error']) {
    const { props } = harness.turnProps(kind)
    if (kind === 'error') {
      props.node.data.closing = null
    }
    const view = harness.wrapper(props)
    assert.equal(view.type, harness.native)
    assert.equal(view.props, props)
    assert.equal(props.node.data.branchUnavailable, true)
  }
  const running = harness.turnProps(undefined)
  assert.equal(harness.wrapper(running.props).props, running.props)
})

test('卸载后恢复原生 turn-tail 渲染器', () => {
  const harness = mount()
  assert.notEqual(harness.entry.component, harness.native)
  harness.dispose()
  assert.equal(harness.entry.component, harness.native)
})

test('/side 从当前回合最近的完整 step 分叉, 不复制运行中的工具调用', async () => {
  const entries = []
  function append(type, seq, surfaceOp) {
    entries.push({ type: 'event', event: { type, seq, surfaceOp } })
  }
  class Sessions {
    binding(id) {
      if (id === 'source') return { eventSource: { getSnapshot: () => ({ entries }) } }
    }
    async fork(options) {
      assert.equal(this, sessions)
      options.onCreated?.('child')
      return options
    }
  }
  const sessions = new Sessions()
  const ctx = new Context()
  ctx.reflect.provide('sessions', sessions, undefined)
  ctx.provide('slots', {
    subscribe: () => () => {},
    entries: () => [],
    entriesOfSlot: () => [],
  })
  const plugin = ctx.plugin(loadPlugin())
  await plugin
  const side = Object.freeze({ sessionId: 'source', origin: 'side', increaseTitle: true })
  append('step/end', 41)
  append('turn/end', 42)
  append('turn/start', 43)
  append('step/start', 44)
  append('user/message', 45, 'append')
  assert.equal((await sessions.fork(side)).atSeq, 45)
  append('step/end', 52)
  append('step/start', 53)
  append('tool/result', 58, 'append')
  append('step/end', 59)
  append('step/start', 60)
  append('tool/call', 63)
  entries.push({ type: 'transient', event: { type: 'assistant/live-chunk', seq: 63.5 } })
  let opened
  const call = { ...side, onCreated: id => { opened = id } }
  const result = await sessions.fork(call)
  assert.deepEqual({ ...result }, { ...call, atSeq: 59 })
  assert.equal(opened, 'child')
  assert.equal(call.atSeq, undefined)

  for (const request of [{ sessionId: 'source' }, { ...side, atSeq: 0 }, { ...side, sessionId: 'other' }]) {
    assert.equal(await sessions.fork(request), request)
  }
  append('step/end', 65)
  append('turn/end', 66)
  assert.equal(await sessions.fork(side), side)
  await plugin.dispose()
  assert.equal(Object.hasOwn(sessions, 'fork'), false)
  assert.equal(sessions.fork, Sessions.prototype.fork)
})
