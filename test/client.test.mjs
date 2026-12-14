import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { Context } from '@deepseek-ai/cordis'

// 只捕获槽位交给按钮的操作, 不渲染界面.
const code = await readFile(new URL(import.meta.resolve('dsh-fork-inbox-guard/client')), 'utf8')
function loadPlugin() {
  let entry
  const loader = { load(module) { entry = module } }
  runInNewContext(code, { window: { __ModuleLoader__: loader } })
  return entry.factory(() => ({ createElement: (_, props) => props }))
}

function mount(uiWorkspace = {}) {
  let view
  loadPlugin().apply({
    uiWorkspace,
    effect() {},
    slots: {
      inject(name, install) { install() },
      register(options, component) {
        assert.equal(options.name, 'conversation.chat.turnTail')
        view = component
      },
    },
  })
  return (kind, { allowed = true, closing = null, unavailable = false, nodes = [] } = {}) => view({
    sessionId: 'source', seq: closing?.finalNode.seq ?? 12,
    turn: {
      turn: 1,
      end: kind && { type: 'turn/end', seq: 12, data: { reason: { kind } } },
      data: new Map([['turn-tail', { closing, branchUnavailable: unavailable }]]),
    },
    useAccess: action => allowed && action === 'session/fork',
    useChat: select => select({ locations: { getTurn: () => [...nodes.keys()] }, nodes: new Map(nodes.entries()) }),
  })
}

test('首轮中断没有最终文本也能分叉, 只打开成功创建的子会话', async () => {
  const opened = []
  const action = mount({
    async forkSession(source, _, { atSeq }) { return `${source}:${atSeq}` },
    openSession(id) { opened.push(id) },
  })
  await action('interrupted').fork()
  assert.deepEqual(opened, ['source:12'])
})

test('中止时按回合结束而非助手消息分叉, 失败不跳转', async () => {
  const calls = []
  const action = mount({
    async forkSession(source, _, { atSeq }) {
      calls.push(atSeq)
      throw new Error()
    },
    openSession(id) { calls.push(id) },
  })
  const closing = { finalNode: { seq: 5 } }
  await assert.rejects(action('aborted', { closing, unavailable: true }).fork())
  assert.deepEqual(calls, [12])
  assert.ok(action('error', { closing, nodes: [{ kind: 'tool', anchorSeq: 8 }, { kind: 'turn-tail', anchorSeq: 12 }] }))
})

test('正常结束, 尚未结束, 无权限和原生按钮可用时均不添加入口', () => {
  const action = mount()
  assert.equal(action('completed'), null)
  assert.equal(action(undefined), null)
  assert.equal(action('interrupted', { allowed: false }), null)
  assert.equal(action('aborted', { closing: { finalNode: { seq: 5 } } }), null)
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
  ctx.provide('slots', { inject() {} })
  ctx.provide('locale', { register: () => () => {} })
  ctx.provide('uiWorkspace', {})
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
