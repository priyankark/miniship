import fs from 'node:fs'
import { join } from 'node:path'
import { inspect, optional } from './core.js'

// A receipt marks an upload, not a public store release. Only use uploads of this app.
export function changes(p, platform, appId) {
  const git = (...args) => inspect('git', args, p.root)
  const current = git('rev-parse', 'HEAD')
  const candidates = []
  if (appId && fs.existsSync(p.runs)) {
    for (const id of fs.readdirSync(p.runs)) {
      const dir = join(p.runs, id)
      const receipt = optional(join(dir, 'submission.json'))
      if (receipt.result !== 'uploaded' || receipt.appId !== appId) continue
      const b = optional(join(dir, 'build.json'))
      if (b.platform === platform && b.appId === appId && receipt.sha256 === b.sha256)
        candidates.push({ id, commit: b.commit, finished: receipt.finished, dirty: b.dirty })
    }
  }
  const last = candidates.sort((a, b) => String(b.finished).localeCompare(String(a.finished)))[0]
  const previous =
    last &&
    !last.dirty &&
    /^[0-9a-f]{40,64}$/.test(last.commit) &&
    git('merge-base', '--is-ancestor', last.commit, current || 'HEAD') !== null
      ? last.commit
      : null
  const scope = previous ? previous + '..HEAD' : 'HEAD'
  const subjects = current
    ? git('log', '--no-merges', '--format=%s', '-n', previous ? '40' : '1', scope)
    : null
  return {
    lastUpload: last?.id,
    base: previous || null,
    commit: current,
    notes: subjects ? subjects.split('\n') : [],
    files: previous ? git('diff', '--stat', scope) : null,
    local: git('status', '--short') || '',
  }
}
export function notes(c) {
  return [
    c.base
      ? 'Changes since uploaded build ' + c.lastUpload
      : 'Draft from latest commit (no comparable upload)',
    ...c.notes.map((s) => '- ' + s),
    c.files,
    c.local ? 'Uncommitted files\n' + c.local : '',
  ]
    .filter(Boolean)
    .join('\n')
}
