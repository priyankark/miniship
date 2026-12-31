import fs from 'node:fs'
import { join, basename } from 'node:path'
import { arch } from 'node:os'
import { assert, inspect, one, save } from './core.js'

export function exportOptions(teamID, method) {
  return {
    method,
    teamID,
    signingStyle: 'automatic',
    destination: 'export',
    manageAppVersionAndBuildNumber: false,
    uploadSymbols: true,
  }
}
const readPlist = (path, key) => inspect('plutil', ['-extract', key, 'raw', '-o', '-', path])
function metadata(app, plan, number) {
  const info = join(app, 'Info.plist')
  const appId = readPlist(info, 'CFBundleIdentifier')
  const actual = readPlist(info, 'CFBundleVersion')
  const sdk = Number(readPlist(info, 'DTSDKName')?.match(/(\d+)/)?.[1])
  if (
    sdk >= 27 &&
    !inspect('plutil', [
      '-extract',
      'UIApplicationSceneManifest.UISceneConfigurations',
      'json',
      '-o',
      '-',
      info,
    ])
  ) {
    console.warn(
      'Warning: no UIScene configurations in Info.plist. Verify dynamic scene support before distribution. See Apple TN3187.',
    )
  }
  assert(appId && actual, 'Cannot identify iOS app.')
  assert(
    !plan.expected || plan.expected === appId,
    'Bundle ID differs from expected ' + plan.expected,
  )
  assert(!number || String(number) === actual, 'Xcode ignored CFBundleVersion override.')
  return { appId, number: actual }
}
export async function verifyArchive(archive, team, expected, number, run) {
  const products = join(archive, 'Products', 'Applications')
  const app = join(
    products,
    one(
      fs.readdirSync(products).filter((x) => x.endsWith('.app')),
      'archived app',
    ),
  )
  const data = metadata(app, { expected }, number)
  const version = readPlist(join(app, 'Info.plist'), 'CFBundleShortVersionString')
  assert(version, 'Missing iOS marketing version.')
  await run('codesign', ['--verify', '--deep', '--strict', app], {
    label: 'Verify archive signature',
  })
  const details = inspect('sh', ['-c', 'codesign -dvvv "$1" 2>&1', 'sh', app])
  assert(details?.split('\n').includes('TeamIdentifier=' + team), 'Unexpected archive team.')
  return { ...data, version, team }
}
export async function ios({ p, plan, cwd, run, out, work, number, provision }) {
  const sim = plan.format === 'app'
  const entries = fs.readdirSync(cwd)
  const workspaces = entries.filter((x) => x.endsWith('.xcworkspace'))
  const project = workspaces.length
    ? one(workspaces, 'workspace')
    : one(
        entries.filter((x) => x.endsWith('.xcodeproj')),
        'Xcode project',
      )
  const scheme = plan.scheme || project.replace(/\.(xcworkspace|xcodeproj)$/, '')
  const team = p.settings.ios?.teamId
  const derived = join(work, 'derived')
  const args = [
    workspaces.length ? '-workspace' : '-project',
    project,
    '-scheme',
    scheme,
    '-configuration',
    'Release',
    '-destination',
    sim ? 'generic/platform=iOS Simulator' : 'generic/platform=iOS',
    '-derivedDataPath',
    derived,
    '-jobs',
    '6',
  ]
  const auth = provision ? ['-allowProvisioningUpdates'] : []
  if (number) {
    args.push('CURRENT_PROJECT_VERSION=' + number)
    // Expo often writes literal versions instead of $(CURRENT_PROJECT_VERSION).
    for (const dir of entries) {
      const path = join(cwd, dir, 'Info.plist')
      if (
        ['Pods', 'build'].includes(dir) ||
        !fs.existsSync(path) ||
        !readPlist(path, 'CFBundleVersion')
      )
        continue
      assert(
        fs.realpathSync(path).startsWith(cwd + '/'),
        'Refusing to edit an external Info.plist.',
      )
      await run('plutil', ['-replace', 'CFBundleVersion', '-string', String(number), path])
    }
  }
  if (sim) {
    await run(
      'xcodebuild',
      [
        ...args,
        'CODE_SIGNING_ALLOWED=NO',
        'ARCHS=' + (arch() === 'arm64' ? 'arm64' : 'x86_64'),
        'build',
      ],
      { cwd, label: 'Build iOS simulator Release' },
    )
    const products = join(derived, 'Build/Products/Release-iphonesimulator')
    const app = join(
      products,
      one(
        fs.readdirSync(products).filter((x) => x.endsWith('.app')),
        'simulator app',
      ),
    )
    const data = metadata(app, plan, number)
    const artifact = 'simulator.app.zip'
    await run('ditto', ['-c', '-k', '--keepParent', app, join(out, artifact)], {
      label: 'Package ' + basename(app),
    })
    return { ...data, artifact }
  }
  assert(/^[A-Z0-9]{10}$/.test(team || ''), 'Set ios.teamId in ' + p.config)
  const archive = join(out, 'app.xcarchive')
  await run(
    'xcodebuild',
    [...args, ...auth, 'DEVELOPMENT_TEAM=' + team, '-archivePath', archive, 'archive'],
    { cwd, label: 'Archive iOS device Release' },
  )
  if (plan.format === 'xcarchive.zip') {
    const data = await verifyArchive(archive, team, plan.expected, number, run)
    const artifact = 'app.xcarchive.zip'
    await run('ditto', ['-c', '-k', '--keepParent', archive, join(out, artifact)], {
      label: 'Package TestFlight archive',
    })
    fs.rmSync(archive, { recursive: true })
    return { ...data, artifact }
  }
  const options = join(work, 'ExportOptions.plist')
  save(options, exportOptions(team, plan.method))
  await run('plutil', ['-convert', 'xml1', options])
  const exported = join(work, 'export')
  await run(
    'xcodebuild',
    [
      '-exportArchive',
      '-archivePath',
      archive,
      '-exportPath',
      exported,
      '-exportOptionsPlist',
      options,
      ...auth,
    ],
    { cwd, label: 'Export signed IPA locally' },
  )
  const ipa = join(
    exported,
    one(
      fs.readdirSync(exported).filter((x) => x.endsWith('.ipa')),
      'IPA',
    ),
  )
  const verify = join(work, 'verify')
  await run('ditto', ['-x', '-k', ipa, verify])
  const payload = join(verify, 'Payload')
  const app = join(
    payload,
    one(
      fs.readdirSync(payload).filter((x) => x.endsWith('.app')),
      'exported app',
    ),
  )
  const data = metadata(app, plan, number)
  await run('codesign', ['--verify', '--deep', '--strict', app], { label: 'Verify IPA signature' })
  const details = inspect('sh', ['-c', 'codesign -dvvv "$1" 2>&1', 'sh', app])
  assert(
    details?.includes('TeamIdentifier=' + team) &&
      /Authority=(Apple Distribution|iPhone Distribution):/.test(details),
    'Unexpected signing team or distribution identity.',
  )
  const artifact = 'app.ipa'
  fs.copyFileSync(ipa, join(out, artifact))
  return { ...data, artifact, team }
}
