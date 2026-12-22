import { posix } from 'node:path'

// Docker patterns are relative to the context, and the last match (including
// a match on a parent directory) wins. Remote builds use POSIX paths.
export function dockerIgnoreRules(contents) {
  const rules = []
  for (const line of contents.replace(/^\uFEFF/u, '').split(/\r?\n/u)) {
    if (line.startsWith('#') || !line.trim()) continue
    const negate = line.trimStart().startsWith('!')
    const value = (negate ? line.trim().slice(1) : line).trim()
    if (!value || value.includes('\0')) throw new Error('.dockerignore 中有无效规则')
    const pattern = posix.normalize(value).replace(/^\/|\/$/gu, '')
    if (!pattern || pattern === '.') continue
    if (rules.length >= 512 || pattern.length > 512) throw new Error('.dockerignore 规则过多或过长')
    rules.push({ negate, matches: compile(pattern) })
  }
  return rules
}

function compile(pattern) {
  if (!/[*?[\\]/u.test(pattern)) return (path) => path === pattern

  const tokens = []
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i]
    if (char === '*') {
      if (pattern[i + 1] !== '*') {
        tokens.push('segment')
      } else {
        i++
        if (pattern[i + 1] === '/') i++
        if (i === pattern.length - 1) tokens.push('rest')
        else if (tokens.length === 0 && !/[*?[\\]/u.test(pattern.slice(i + 1))) {
          const suffix = pattern.slice(2)
          const root = suffix.startsWith('/') ? suffix.slice(1) : suffix
          return (path) => path === root || path.endsWith(suffix)
        } else tokens.push('directories')
      }
    } else if (char === '?') {
      tokens.push((value) => value !== '/')
    } else if (char === '[') {
      let end = i + 1
      while (end < pattern.length && pattern[end] !== ']') {
        end += pattern[end] === '\\' ? 2 : 1
      }
      const body = pattern.slice(i + 1, end)
      if (end >= pattern.length || !body || body === '^') throw new Error('.dockerignore 中有无效字符范围')
      let range
      try {
        range = new RegExp('^[' + body.replace(/\\([^\\\]-])/gu, '$1') + ']$', 'u')
      } catch {
        throw new Error('.dockerignore 中有无效字符范围')
      }
      tokens.push((value) => range.test(value))
      i = end
    } else {
      const literal = char === '\\' ? pattern[++i] : char
      if (literal === undefined) throw new Error('.dockerignore 中有无效转义')
      tokens.push((value) => value === literal)
    }
  }
  // Walk possible offsets together to avoid exponential regex backtracking on
  // ignore files supplied by the repository.
  return (path) => {
    const chars = Array.from(path)
    let offsets = new Uint8Array(chars.length + 1)
    offsets[0] = 1
    for (const token of tokens) {
      const next = new Uint8Array(offsets.length)
      let active = false
      for (let i = 0; i < offsets.length; i++) {
        if (token === 'directories' || token === 'rest') {
          active ||= !!offsets[i]
          if (offsets[i] || (active && (token === 'rest' || chars[i - 1] === '/'))) next[i] = 1
        } else if (token === 'segment') {
          if (offsets[i] || (next[i - 1] && chars[i - 1] !== '/')) next[i] = 1
        } else if (i < chars.length && offsets[i] && token(chars[i])) next[i + 1] = 1
      }
      offsets = next
    }
    return !!offsets[chars.length]
  }
}
