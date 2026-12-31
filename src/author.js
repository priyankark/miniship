import fs from 'node:fs'
import { join } from 'node:path'
import { assert, save } from './core.js'

export function parseStep(input) {
  const [op, ...parts] = input.trim().split(/\s+/)
  const value = parts.join(' ')
  assert(value, 'Enter an action and a value.')
  if (op === 'wait') {
    const ms = Number(value)
    assert(Number.isInteger(ms) && ms > 0 && ms <= 30000, 'Wait must be 1 to 30000 milliseconds.')
    return { wait: ms }
  }
  if (op === 'tap' && /^\d+(?:\.\d+)?% \d+(?:\.\d+)?%$/.test(value)) {
    const tap = parts.map((v) => parseFloat(v) / 100)
    assert(
      tap.every((n) => n > 0 && n < 1),
      'Use a point inside the screen.',
    )
    return { tap }
  }
  assert(['tap', 'see', 'capture'].includes(op), 'Use see, tap, wait or capture.')
  return { [op]: value }
}

export async function author(p, ask, actions) {
  const path = join(p.root, 'miniship.json')
  const existing = fs.existsSync(path) ? fs.readFileSync(path, 'utf8') : null
  const c = existing === null ? { journeys: [] } : actions.config(p)
  const title = await ask('Journey name (empty to cancel)')
  if (!title) return false
  const proposed =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 54) || 'journey'
  let id = proposed,
    n = 1
  while (c.journeys.some((j) => j.id === id)) id = proposed + '-' + ++n
  const goal = await ask('What should the user be able to do?')
  if (!goal) return false
  const j = { id, title, goal, steps: [] }
  console.log('  Try “see Play”, “tap Play”, “tap 50% 60%”, “wait 500” or “capture Results”.')
  console.log('  Use undo, cancel, or done to finish.')
  while (true) {
    const line = await ask('Step ' + (j.steps.length + 1))
    if (line === 'cancel') return false
    if (line === 'undo') {
      j.steps.pop()
      continue
    }
    if (line === 'done' && j.steps.length) break
    try {
      j.steps.push(parseStep(line))
    } catch (e) {
      console.log('  ' + e.message)
    }
  }
  console.log(actions.outline({ journeys: [j] }))
  if ((await ask('Save to miniship.json? [y/N]')) !== 'y') return false
  c.journeys.push(j)
  if (existing === null) fs.writeFileSync(path, JSON.stringify(c, null, 2) + '\n', { flag: 'wx' })
  else {
    assert(
      fs.readFileSync(path, 'utf8') === existing,
      'File changed. Reopen the editor before saving.',
    )
    save(path, c)
  }
  return true
}
