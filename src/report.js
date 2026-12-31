import fs from 'node:fs'
import { author } from './author.js'
import { submit } from './submit.js'
import { lock, project } from './core.js'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { spawnSync } from 'node:child_process'

const esc = (s) =>
  String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
const css = `
:root{font:16px -apple-system,BlinkMacSystemFont,system-ui;color:#203137;background:#f6f6f2;line-height:1.45}
*{box-sizing:border-box}body{margin:0 auto;padding:32px 5%;max-width:1260px}
header,article,nav{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
header{font-weight:800;font-size:20px;border-bottom:1px solid #d3d9d4;padding-bottom:18px}
.tag{font:700 12px ui-monospace,monospace;text-transform:uppercase;letter-spacing:.09em;background:#e2e7ec;border-radius:6px;padding:7px 11px}
.passed{color:#116551;background:#d6f1e1}.failed{color:#ae341a;background:#ffe4dc}.changed{color:#8c5203;background:#ffedb7}
h1{font-size:clamp(26px,4vw,48px);letter-spacing:-.045em;margin:24px 0 2px}
h2{letter-spacing:-.02em;font-size:24px;margin:28px 0 4px}
p{margin:4px 0 18px;color:#596a70}code,pre{font:13px/1.6 ui-monospace,monospace;white-space:pre-wrap;overflow-wrap:anywhere}
article{background:white;padding:12px 16px;border:1px solid #e1e5e3;border-radius:10px;margin-bottom:4px}
article div{flex:1;font-size:14px}small{color:#627178;font-variant-numeric:tabular-nums}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(220px,100%),1fr));gap:16px;align-items:start}
figure{padding:14px 14px 18px;background:#122c34;color:#f3f7f1;border-radius:18px;margin:0}
img{display:block;width:100%;max-width:360px;border-radius:9px;margin:0 auto 14px}
figure a{color:inherit;text-decoration:none}figure small{display:block;color:#c3d6ce;margin:6px 0}
nav{font-size:13px;margin-top:12px;justify-content:start}nav a{border-bottom:1px solid #8cb7ae}
pre{padding:15px;border-radius:12px}footer{padding-top:25px;color:#627178;font-size:13px}
`
export function writeReport(r) {
  const rows = r.steps
  const images = rows
    .filter((v) => v.preview)
    .map(
      (s) =>
        '<figure><a href="' +
        esc(s.image) +
        '"><img src="' +
        esc(s.preview) +
        '" alt="' +
        esc(s.label) +
        '"></a><b>' +
        esc(s.caption || 'Last screen') +
        '</b><small>' +
        esc(s.title) +
        ' · ' +
        (s.change !== undefined ? s.change + '% changed' : s.newImage ? 'No baseline' : 'Failure') +
        '</small><nav><a href="' +
        esc(s.image) +
        '">Full size</a>' +
        (s.diff
          ? '<a href="' + esc(s.before) + '">Before</a><a href="' + esc(s.diff) + '">Difference</a>'
          : '') +
        '</nav></figure>',
    )
    .join('')
  const state = (s) => '<span class="tag ' + esc(s) + '">' + esc(s) + '</span>'
  let prev,
    steps = ''
  for (const s of rows) {
    if (s.journey !== prev) {
      steps += s.title
        ? '<h2>' + esc(s.title) + '</h2><p>' + esc(s.goal) + '</p>'
        : '<h2>Release</h2>'
      prev = s.journey
    }
    steps +=
      '<article>' +
      state(s.status) +
      '<div>' +
      esc(s.label) +
      '</div><small>' +
      esc(s.ms) +
      ' ms</small></article>'
  }
  const report =
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src \'self\' file:; style-src \'unsafe-inline\'"><title>MiniShip · ' +
    esc(r.appId || r.platform) +
    '</title><style>' +
    css +
    '</style><header>MiniShip &nbsp; / &nbsp; Journey review ' +
    state(r.status) +
    '</header><h1>' +
    esc(r.appId || r.platform) +
    '</h1><p>' +
    esc(r.platform) +
    ' · ' +
    esc(r.profile) +
    ' · ' +
    esc(r.started) +
    ' · ' +
    rows.filter((v) => v.status === 'passed').length +
    ' of ' +
    rows.length +
    ' steps passed</p>' +
    (r.error ? '<pre class="failed">' + esc(r.error) + '</pre>' : '') +
    '<div class="grid">' +
    images +
    '</div>' +
    steps +
    (r.changes
      ? '<h2>Release notes</h2><p>Private draft from Git · <a href="release-notes.txt">Review changes</a></p>'
      : '') +
    (r.rehearsal
      ? '<h2>Android rehearsal</h2><p>Signed with a disposable key. Upload disabled.</p><code>' +
        esc(r.artifact) +
        '</code>'
      : '') +
    (r.submit
      ? '<h2>' +
        esc(r.destination) +
        ' · build ' +
        esc(r.number) +
        '</h2><p>Ready for offline submission preview</p><code>' +
        esc(r.submit) +
        '</code>'
      : '') +
    '<footer>Preview ' +
    esc(r.preview) +
    ' · ' +
    esc(r.commit?.slice(0, 10)) +
    '<br>Private run ' +
    esc(r.id) +
    '</footer>'
  fs.writeFileSync(r.report, report)
}

export function openReview(p, id) {
  if (!/^[\w-]+$/.test(id)) throw Error('Choose a review ID.')
  const file = join(p.dir, 'reviews', id, 'index.html')
  if (!fs.existsSync(file)) throw Error('No review at ' + file)
  const result = spawnSync('open', [file])
  if (result.status !== 0) throw Error('Open this file manually · ' + file)
}

export async function terminal(p, o, actions) {
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  const ask = async (msg) => (await rl.question('  ' + msg + '  › ')).trim()
  const bold = (s) => '\x1b[1m' + s + '\x1b[0m'
  let platform = o.platform || 'ios',
    serial = o.serial || '',
    last,
    selected
  try {
    console.log('\n  ' + bold('MiniShip') + '   /   ' + p.pkg.name + '\n')
    if (!fs.existsSync(join(p.root, 'miniship.json'))) {
      console.log('  Write your first journey. No simulator is needed to describe it.')
      if (!(await author(p, ask, actions))) return
    }
    while (true) {
      try {
        const c = actions.config(p)
        console.log(bold(actions.outline(c)))
        console.log(
          '\n  ' +
            bold(platform) +
            '   ' +
            (serial || 'default simulator') +
            '   ·   ' +
            (o.profile || 'production'),
        )
        if (last) console.log('  Last run  ' + last.status + '  ' + last.id)
        console.log(
          '  [' +
            (c.journeys.length === 1 ? '1' : '1–' + c.journeys.length) +
            '] Run one    [a] Test all    [d] Device    [n] New journey    [e] Edit',
        )
        console.log(
          '  [r] Retry preview    [v] View report    [b] Accept images    [s] Prepare release    [q] Quit',
        )
        if (last?.submit && last.status === 'passed')
          console.log('  [u] Review upload · ' + last.destination)
        const input = await ask('Choose')
        if (input === 'n') {
          await author(p, ask, actions)
          continue
        }
        if (input === 'u' && last?.submit && last.status === 'passed') {
          const current = project(p.root)
          const unlock = lock(current.dir)
          try {
            await submit(current, last.release, {})
            const confirm = await ask('Type the exact app ID to upload, or press Enter to cancel')
            if (confirm) await submit(current, last.release, { confirm })
          } finally {
            unlock()
          }
          continue
        }
        if (input === 'q') break
        if (input === 'e') {
          spawnSync('open', ['-t', join(p.root, 'miniship.json')])
          continue
        }
        if (input === 'd') {
          const next = await ask('Platform [ios/android]')
          if (!['ios', 'android'].includes(next)) continue
          platform = next
          serial = await ask(
            platform === 'ios'
              ? 'Simulator UDID (empty for one booted device)'
              : 'Emulator serial (e.g. emulator-5554)',
          )
          last = null
          continue
        }
        if (input === 'v') {
          openReview(p, (last || actions.review(p)).id)
          continue
        }
        if (input === 'b' && last) {
          if ((await ask('Replace local baselines for these images? [y/N]')) === 'y')
            actions.accept(p, last.id)
          continue
        }
        const options = { ...o, platform, serial }
        if (input === 's') {
          const n = await ask('Release build number (empty for profile default)')
          if (n) options.number = n
          if ((await ask('Build and sign locally after all checks pass? No upload. [y/N]')) !== 'y')
            continue
          selected = undefined
        } else if (input === 'r' && last?.preview) options.build = last.preview
        else if (input === 'a') selected = undefined
        else if (c.journeys[Number(input) - 1]) selected = c.journeys[Number(input) - 1].id
        else continue
        last = await actions.runFlow(
          p,
          input === 's' ? 'ship' : 'check',
          input === 's' ? platform : selected,
          options,
        )
      } catch (e) {
        console.error(e.message)
        if ((await ask('Fix the file and press Enter to reload, or q to quit')) === 'q') break
      }
    }
  } finally {
    rl.close()
  }
}
