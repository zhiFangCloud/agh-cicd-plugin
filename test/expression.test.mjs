import assert from 'node:assert/strict'
import test from 'node:test'
import {
  evaluateCondition,
  evaluateExpression,
  interpolate,
  resolveValue,
  validateExpression,
} from '../src/expression.mjs'

const scope = {
  matrix: { os: 'linux', n: 2 },
  vars: { env: 'prod', 'with space': 'ok' },
  needs: { build: { outputs: { image: 'agh/app:1' } } },
}

test('求值支持逻辑、比较与属性访问', () => {
  assert.equal(evaluateCondition("matrix.os == 'linux' && vars.env == 'prod'", scope), true)
  assert.equal(evaluateCondition('matrix.n >= 2 || false', scope), true)
  assert.equal(evaluateCondition('!(matrix.n > 5) && matrix.os != "darwin"', scope), true)
  assert.equal(evaluateCondition("needs.build.outputs.image == 'agh/app:1'", scope), true)
  assert.equal(evaluateCondition("needs['build'].outputs['image'] != ''", scope), true)
  assert.equal(evaluateCondition("false || matrix.n == 2 && true", scope), true)
  assert.equal(evaluateCondition(undefined, scope), true)
  assert.equal(evaluateCondition('', scope), true)
  assert.equal(evaluateCondition('needs.missing.value', scope), false)
})

test('模板插值与整值解析', () => {
  assert.equal(interpolate('img=${{ needs.build.outputs.image }}-${{ matrix.os }}', scope), 'img=agh/app:1-linux')
  assert.equal(resolveValue('${{ matrix.n }}', scope), 2)
  assert.equal(typeof resolveValue('${{ matrix.n }}', scope), 'number')
  assert.equal(resolveValue('v${{ matrix.n }}', scope), 'v2')
  assert.equal(interpolate('no expression', scope), 'no expression')
})

test('未知顶层变量与非法语法报错', () => {
  assert.throws(() => evaluateExpression('unknown.x', {}), /未知变量/)
  assert.equal(validateExpression('a ==').ok, false)
  assert.equal(validateExpression('a === b').ok, false)
  assert.equal(validateExpression("a == 'x'").ok, true)
  assert.equal(validateExpression('a.b(c)').ok, false)
  assert.equal(evaluateExpression("vars['with space']", scope), 'ok')
})
