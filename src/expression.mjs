// 受限表达式求值器：只支持编排所需的最小语法，不使用 eval / Function。
// 支持：字面量（字符串、数字、布尔、null）、属性/下标访问、比较与逻辑运算、括号。
// 模板插值语法：${{ expression }}；条件与插值共用同一套作用域对象。

const cache = new Map()
const cacheLimit = 512

class ExpressionError extends Error {}

function fail(message) {
  throw new ExpressionError(message)
}

function tokenize(source) {
  const tokens = []
  let index = 0
  const text = String(source ?? '')
  while (index < text.length) {
    const char = text[index]
    if (/\s/u.test(char)) {
      index += 1
      continue
    }
    const two = text.slice(index, index + 2)
    if (['==', '!=', '>=', '<=', '&&', '||'].includes(two)) {
      tokens.push({ type: 'op', value: two })
      index += 2
      continue
    }
    if ('!<>'.includes(char)) {
      tokens.push({ type: 'op', value: char })
      index += 1
      continue
    }
    if ('().[],'.includes(char)) {
      tokens.push({ type: 'punct', value: char })
      index += 1
      continue
    }
    if (char === "'" || char === '"') {
      const quote = char
      let value = ''
      index += 1
      let closed = false
      while (index < text.length) {
        const current = text[index]
        if (current === '\\') {
          const next = text[index + 1]
          if (next === undefined) fail('字符串转义不完整')
          value += next === 'n' ? '\n' : next === 't' ? '\t' : next
          index += 2
          continue
        }
        if (current === quote) {
          closed = true
          index += 1
          break
        }
        value += current
        index += 1
      }
      if (!closed) fail('字符串缺少结束引号')
      tokens.push({ type: 'literal', value })
      continue
    }
    if (/[0-9]/u.test(char)) {
      let end = index + 1
      while (end < text.length && /[0-9.]/u.test(text[end])) end += 1
      const raw = text.slice(index, end)
      const value = Number(raw)
      if (!Number.isFinite(value)) fail(`无效的数字 ${raw}`)
      tokens.push({ type: 'literal', value })
      index = end
      continue
    }
    if (/[A-Za-z_\u00A0-\uFFFF]/u.test(char)) {
      let end = index + 1
      while (end < text.length && /[A-Za-z0-9_\-\u00A0-\uFFFF]/u.test(text[end])) end += 1
      const word = text.slice(index, end)
      if (word === 'true') tokens.push({ type: 'literal', value: true })
      else if (word === 'false') tokens.push({ type: 'literal', value: false })
      else if (word === 'null') tokens.push({ type: 'literal', value: null })
      else tokens.push({ type: 'identifier', value: word })
      index = end
      continue
    }
    fail(`不支持的字符「${char}」`)
  }
  return tokens
}

function parse(source) {
  const tokens = tokenize(source)
  let position = 0
  const peek = () => tokens[position]
  const take = () => tokens[position++]
  const match = (type, value) => {
    const token = peek()
    return token && token.type === type && (value === undefined || token.value === value)
  }
  const expect = (type, value) => {
    if (!match(type, value)) fail(`表达式语法错误：缺少 ${value ?? type}`)
    return take()
  }

  function parseOr() {
    let left = parseAnd()
    while (match('op', '||')) {
      take()
      const right = parseAnd()
      left = { kind: 'logical', op: '||', left, right }
    }
    return left
  }

  function parseAnd() {
    let left = parseUnary()
    while (match('op', '&&')) {
      take()
      const right = parseUnary()
      left = { kind: 'logical', op: '&&', left, right }
    }
    return left
  }

  function parseUnary() {
    if (match('op', '!')) {
      take()
      return { kind: 'not', argument: parseUnary() }
    }
    return parseComparison()
  }

  function parseComparison() {
    const left = parsePostfix()
    const token = peek()
    if (token && token.type === 'op' && ['==', '!=', '>', '<', '>=', '<='].includes(token.value)) {
      take()
      const right = parsePostfix()
      return { kind: 'compare', op: token.value, left, right }
    }
    return left
  }

  function parsePostfix() {
    let node = parsePrimary()
    for (;;) {
      if (match('punct', '.')) {
        take()
        const name = peek()
        if (!name || (name.type !== 'identifier' && name.type !== 'literal')) fail('「.」后需要属性名')
        take()
        node = { kind: 'member', object: node, property: String(name.value), computed: false }
        continue
      }
      if (match('punct', '[')) {
        take()
        const property = parseOr()
        expect('punct', ']')
        node = { kind: 'member', object: node, property, computed: true }
        continue
      }
      break
    }
    return node
  }

  function parsePrimary() {
    const token = peek()
    if (!token) fail('表达式不完整')
    if (token.type === 'literal') {
      take()
      return { kind: 'literal', value: token.value }
    }
    if (token.type === 'identifier') {
      take()
      return { kind: 'identifier', name: token.value }
    }
    if (match('punct', '(')) {
      take()
      const node = parseOr()
      expect('punct', ')')
      return node
    }
    fail(`表达式语法错误：意外的「${token.value}」`)
  }

  const tree = parseOr()
  if (position < tokens.length) fail(`表达式语法错误：多余的「${tokens[position].value}」`)
  return tree
}

function resolveMember(object, property) {
  if (object === null || object === undefined) return undefined
  if (typeof object !== 'object' && typeof object !== 'string') return undefined
  if (typeof object === 'string' && typeof property === 'number') return object[property]
  if (!Object.hasOwn(object, property)) return undefined
  return object[property]
}

function evaluateNode(node, scope) {
  switch (node.kind) {
    case 'literal':
      return node.value
    case 'identifier':
      if (scope && typeof scope === 'object' && Object.hasOwn(scope, node.name)) return scope[node.name]
      fail(`未知变量「${node.name}」`)
      break
    case 'member': {
      const object = evaluateNode(node.object, scope)
      const property = node.computed ? evaluateNode(node.property, scope) : node.property
      return resolveMember(object, property)
    }
    case 'not':
      return !evaluateNode(node.argument, scope)
    case 'logical': {
      const left = evaluateNode(node.left, scope)
      if (node.op === '&&') return left ? evaluateNode(node.right, scope) : left
      return left ? left : evaluateNode(node.right, scope)
    }
    case 'compare': {
      const left = evaluateNode(node.left, scope)
      const right = evaluateNode(node.right, scope)
      switch (node.op) {
        case '==':
          return left === right
        case '!=':
          return left !== right
        case '>':
          return Number(left) > Number(right)
        case '<':
          return Number(left) < Number(right)
        case '>=':
          return Number(left) >= Number(right)
        case '<=':
          return Number(left) <= Number(right)
      }
      break
    }
  }
  fail('无法求值表达式')
}

function compile(source) {
  const key = String(source ?? '')
  if (cache.has(key)) return cache.get(key)
  const tree = parse(key)
  if (cache.size >= cacheLimit) cache.delete(cache.keys().next().value)
  cache.set(key, tree)
  return tree
}

export function validateExpression(source) {
  try {
    compile(source)
    return { ok: true }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export function evaluateExpression(source, scope = {}) {
  const tree = compile(source)
  return evaluateNode(tree, scope)
}

export function evaluateCondition(source, scope = {}) {
  if (source === undefined || source === null) return true
  const text = String(source).trim()
  if (!text) return true
  return Boolean(evaluateExpression(text, scope))
}

const interpolationPattern = /\$\{\{([\s\S]*?)\}\}/gu

export function interpolate(template, scope = {}) {
  if (template === undefined || template === null) return template
  if (typeof template !== 'string') return template
  if (!template.includes('${{')) return template
  return template.replace(interpolationPattern, (_, expression) => {
    const value = evaluateExpression(expression, scope)
    if (value === undefined || value === null) return ''
    if (typeof value === 'object') return JSON.stringify(value)
    return String(value)
  })
}

// 整个字符串恰好是一个表达式时返回原始类型，否则返回插值后的字符串。
export function resolveValue(template, scope = {}) {
  if (typeof template !== 'string') return template
  const trimmed = template.trim()
  const full = /^\$\{\{([\s\S]*?)\}\}$/u.exec(trimmed)
  if (full && !trimmed.slice(2, -2).includes('${{')) {
    return evaluateExpression(full[1], scope)
  }
  return interpolate(template, scope)
}

export function expressionError(error) {
  return error instanceof ExpressionError ? error.message : error instanceof Error ? error.message : String(error)
}
