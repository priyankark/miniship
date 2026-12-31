import fs from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { homedir } from 'node:os'
import { randomBytes, X509Certificate } from 'node:crypto'
import { assert, files, one, json } from './core.js'

export function sdkTools() {
  const sdk =
    process.env.ANDROID_HOME ||
    process.env.ANDROID_SDK_ROOT ||
    join(homedir(), 'Library/Android/sdk')
  const base = join(sdk, 'build-tools')
  const v =
    fs.existsSync(base) &&
    fs
      .readdirSync(base)
      .filter((x) => /^\d+\.\d+\.\d+$/.test(x))
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
      .at(-1)
  assert(v, 'Install Android SDK build-tools and set ANDROID_HOME.')
  return { sdk, bin: join(base, v) }
}
export async function generateKey(path, alias, pass, run, preview = false) {
  assert(!fs.existsSync(path), 'Refusing to overwrite an existing keystore.')
  await run(
    'keytool',
    [
      '-genkeypair',
      '-keystore',
      path,
      '-storetype',
      'PKCS12',
      '-alias',
      alias,
      '-storepass:env',
      'MS_STORE',
      '-keyalg',
      'RSA',
      '-keysize',
      '3072',
      '-validity',
      '10000',
      '-dname',
      preview ? 'CN=MiniShip Preview' : 'CN=Android Upload',
    ],
    {
      env: { MS_STORE: pass },
      label: 'Generate ' + (preview ? 'temporary preview' : 'upload') + ' key',
    },
  )
  fs.chmodSync(path, 0o600)
}
export function keySettings(p) {
  const settings = p.settings.android || {}
  if (settings.credentialsFile) {
    const file = resolve(p.dir, settings.credentialsFile)
    const key = json(file).android?.keystore
    assert(
      key?.keystorePath && key.keyAlias && key.keystorePassword,
      'Invalid Android credentials file.',
    )
    return {
      path: resolve(dirname(file), key.keystorePath),
      alias: key.keyAlias,
      pass: key.keystorePassword,
      keyPass: key.keyPassword,
    }
  }
  return {
    path: resolve(p.dir, settings.keystore || 'upload.p12'),
    alias: settings.alias || 'upload',
    pass: process.env.MINISHIP_STORE_PASSWORD,
    keyPass: process.env.MINISHIP_KEY_PASSWORD,
  }
}
export async function androidKey(p, plan, work, run) {
  const settings = p.settings.android || {}
  let path, alias, pass, keyPass
  if (plan.preview) {
    path = join(work, 'preview.p12')
    alias = 'preview'
    pass = randomBytes(32).toString('hex')
    await generateKey(path, alias, pass, run, true)
  } else {
    ;({ path, alias, pass, keyPass } = keySettings(p))
    assert(
      fs.existsSync(path) && pass,
      'Configure your existing upload keystore in ' +
        p.config +
        ' and set MINISHIP_STORE_PASSWORD. Use --preview for a temporary key.',
    )
    assert(
      typeof alias === 'string' && alias.length > 0 && !/^-|[\r\n\0]/.test(alias),
      'Invalid key alias.',
    )
  }
  const env = { MS_STORE: pass, MS_KEY: keyPass || pass }
  const pem = await run(
    'keytool',
    ['-exportcert', '-rfc', '-alias', alias, '-keystore', path, '-storepass:env', 'MS_STORE'],
    { env, capture: true, label: 'Check signing certificate' },
  )
  const cert = new X509Certificate(pem)
  assert(!/Android Debug/i.test(cert.subject), 'Refusing Android debug certificate.')
  assert(Date.parse(cert.validTo) > Date.now(), 'Expired upload certificate.')
  const fingerprint = cert.fingerprint256.replaceAll(':', '').toLowerCase()
  if (!plan.preview && settings.sha256)
    assert(
      fingerprint === settings.sha256.replaceAll(':', '').toLowerCase(),
      'Upload certificate SHA-256 mismatch.',
    )
  return { path, alias, env, fingerprint }
}
export async function signAndroid(input, output, key, bin, run) {
  const { path, alias, env, fingerprint } = key
  const entries = await run('unzip', ['-Z1', input], {
    capture: true,
    label: 'Check unsigned archive',
  })
  assert(
    !/^META-INF\/[^/]+\.(RSA|DSA|EC|SF)$/im.test(entries),
    'Unexpected existing signature in release output.',
  )
  if (input.endsWith('.apk')) {
    const signer = join(bin, 'apksigner')
    await run(
      signer,
      [
        'sign',
        '--ks',
        path,
        '--ks-key-alias',
        alias,
        '--ks-pass',
        'env:MS_STORE',
        '--key-pass',
        'env:MS_KEY',
        '--out',
        output,
        input,
      ],
      { env },
    )
    const check = await run(signer, ['verify', '--print-certs', output], {
      capture: true,
      label: 'Verify APK signature',
    })
    assert(
      check.toLowerCase().includes('certificate sha-256 digest: ' + fingerprint),
      'APK signer mismatch.',
    )
  } else {
    await run(
      'jarsigner',
      [
        '-keystore',
        path,
        '-storepass:env',
        'MS_STORE',
        '-keypass:env',
        'MS_KEY',
        '-signedjar',
        output,
        input,
        alias,
      ],
      { env, label: 'Sign app bundle' },
    )
    await run(
      'jarsigner',
      ['-verify', '-strict', '-keystore', path, '-storepass:env', 'MS_STORE', output, alias],
      { env, label: 'Verify bundle signature and alias' },
    )
    const pem = await run('keytool', ['-printcert', '-rfc', '-jarfile', output], { capture: true })
    assert(
      new X509Certificate(pem).fingerprint256.replaceAll(':', '').toLowerCase() === fingerprint,
      'AAB signer mismatch.',
    )
  }
}
export async function android({ plan, run, cwd, number, out, key }) {
  const { bin, sdk } = sdkTools()
  const { format } = plan
  const apk = format === 'apk'
  const task = apk ? ':app:assembleRelease' : ':app:bundleRelease'
  await run(
    'sh',
    [
      'gradlew',
      '--console=plain',
      '--build-cache',
      '--max-workers=6',
      '--init-script',
      join(import.meta.dirname, 'android.gradle'),
      task,
    ],
    {
      cwd,
      label: 'Gradle ' + task,
      env: { ANDROID_HOME: sdk, MINISHIP_BUILD_NUMBER: number ? String(number) : '' },
    },
  )
  const build = join(cwd, 'app/build')
  const input = one(
    files(join(build, 'outputs', apk ? 'apk' : 'bundle'), '.' + format),
    'release ' + format,
  )
  const manifests = join(build, 'intermediates', apk ? 'packaged_manifests' : 'bundle_manifest')
  const xml = fs.readFileSync(
    one(
      files(manifests, 'AndroidManifest.xml').filter((f) => /\/release\//.test(f)),
      'release manifest',
    ),
    'utf8',
  )
  const appId = xml.match(/\bpackage="([^"]+)"/)?.[1]
  const version = xml.match(/android:versionCode="(\d+)"/)?.[1]
  assert(
    appId && version && !xml.includes('android:debuggable="true"'),
    'Invalid Android release manifest.',
  )
  assert(
    !plan.expected || appId === plan.expected,
    'Android package differs from expected ' + plan.expected,
  )
  assert(!number || String(number) === version, 'Gradle ignored versionCode override.')
  const artifact = 'app-release.' + format
  await signAndroid(input, join(out, artifact), key, bin, run)
  const mapping = join(build, 'outputs/mapping/release/mapping.txt')
  if (fs.existsSync(mapping)) fs.copyFileSync(mapping, join(out, 'mapping.txt'))
  return { artifact, appId, number: version, certificate: key.fingerprint }
}
