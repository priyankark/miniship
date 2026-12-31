import { readdirSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export async function stage({ root, work, platform, install, prebuild, run, pkg }) {
  const src = join(work, 'source')
  mkdirSync(src, { recursive: true })
  const skip = [
    '.git',
    '.expo',
    '.gradle',
    '.kotlin',
    '.cxx',
    '.DS_Store',
    'node_modules',
    '/ios/Pods',
    '/ios/build',
    '/ios/.xcode.env.local',
    '/android/build',
    '/android/app/build',
    '/android/local.properties',
    '*.xcarchive',
    '*.ipa',
    '*.aab',
    '*.apk',
    '*.p8',
    '*.p12',
    '*.jks',
    '*.mobileprovision',
    'credentials.json',
    'service-account*.json',
    '/dist',
    '/coverage',
    '/build',
    '/.next',
    platform === 'ios' ? '/android' : '/ios',
  ]
  // Custom Xcode DerivedData folders can hold gigabytes of stale native output.
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[a-z0-9_ .-]+$/i.test(entry.name)) continue
    const dir = join(root, entry.name)
    if (
      existsSync(join(dir, 'Build/Intermediates.noindex')) &&
      existsSync(join(dir, 'info.plist'))
    ) {
      skip.push('/' + entry.name)
    }
  }
  if (prebuild) skip.push('/' + platform)
  await run('rsync', [
    '-a',
    '--safe-links',
    '--include=debug.keystore',
    '--exclude=*.keystore',
    ...skip.map((x) => '--exclude=' + x),
    root + '/',
    src + '/',
  ])
  const has = (name) => existsSync(join(src, name))
  if (!install && existsSync(join(root, 'node_modules'))) {
    // Clone installed dependencies too. Native codegen writes inside node_modules.
    await run('rsync', [
      '-a',
      '--safe-links',
      '--exclude=**/android/build',
      '--exclude=.cxx',
      '--exclude=.gradle',
      '--exclude=.cache',
      join(root, 'node_modules') + '/',
      join(src, 'node_modules') + '/',
    ])
  } else {
    const [cmd, ...args] = has('pnpm-lock.yaml')
      ? ['pnpm', 'install', '--frozen-lockfile']
      : has('yarn.lock')
        ? [
            'yarn',
            'install',
            pkg.packageManager?.startsWith('yarn@1.') || !pkg.packageManager
              ? '--frozen-lockfile'
              : '--immutable',
          ]
        : has('bun.lock') || has('bun.lockb')
          ? ['bun', 'install', '--frozen-lockfile']
          : has('package-lock.json')
            ? ['npm', 'ci', '--include=dev', '--no-audit', '--no-fund']
            : []
    if (!cmd) throw Error('Install dependencies in the project or provide a lockfile.')
    await run(cmd, args, { cwd: src, env: { NODE_ENV: 'development' } })
  }
  return src
}
export async function workspace(options) {
  const { platform, run } = options
  const src = await stage(options)
  const has = (name) => existsSync(join(src, name))
  if (!has(platform)) {
    if (!has('node_modules/.bin/expo'))
      throw Error('Missing ' + platform + ' native directory and Expo CLI.')
    await run(
      join(src, 'node_modules/.bin/expo'),
      ['prebuild', '--platform', platform, '--no-install'],
      { cwd: src },
    )
  }
  const cwd = join(src, platform)
  if (platform === 'ios') {
    if (has('ios/Podfile')) await run('pod', ['install'], { cwd })
    const node = process.execPath.replaceAll("'", "'\\''")
    rmSync(join(cwd, '.xcode.env.local'), { force: true })
    writeFileSync(join(cwd, '.xcode.env.local'), "export NODE_BINARY='" + node + "'\n")
  }
  return cwd
}
