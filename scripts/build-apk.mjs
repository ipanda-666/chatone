import { execSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const rootDir = resolve('.')
const androidDir = join(rootDir, 'android')
const distDir = join(rootDir, 'dist')
const pkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8'))
const appVersion = String(process.env.CHATONE_VERSION_NAME || pkg.version || '1.0.0').trim().replace(/^v/i, '')
const isDebugMode = process.argv.includes('--debug')

function resolveAndroidSdk() {
  const candidates = []
  if (process.env.ANDROID_HOME) candidates.push(process.env.ANDROID_HOME)
  if (process.env.ANDROID_SDK_ROOT) candidates.push(process.env.ANDROID_SDK_ROOT)

  const localPropsPath = join(androidDir, 'local.properties')
  if (existsSync(localPropsPath)) {
    const raw = readFileSync(localPropsPath, 'utf8')
    const match = raw.match(/^sdk\.dir=(.+)$/m)
    if (match?.[1]) {
      candidates.push(match[1].trim().replace(/\\:/g, ':').replace(/\\\\/g, '\\'))
    }
  }

  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
    candidates.push(join(localAppData, 'Android', 'Sdk'))
  } else if (process.platform === 'darwin') {
    candidates.push(join(homedir(), 'Library', 'Android', 'sdk'))
  } else {
    candidates.push(join(homedir(), 'Android', 'Sdk'))
  }

  for (const dir of candidates) {
    if (dir && existsSync(dir)) return dir
  }
  throw new Error(
    'Android SDK not found. Set ANDROID_HOME / ANDROID_SDK_ROOT or install Android SDK in the standard platform path.'
  )
}

function getJdkMajorVersion(javaHomeDir) {
  try {
    const releaseFile = join(javaHomeDir, 'release')
    if (existsSync(releaseFile)) {
      const m = readFileSync(releaseFile, 'utf8').match(/^JAVA_VERSION="(\d+)/m)
      if (m?.[1]) return Number(m[1])
    }
  } catch {
    // ignore
  }
  const m = javaHomeDir.match(/jdk[-_]?(\d+)/i)
  return m?.[1] ? Number(m[1]) : 0
}

function resolveJavaHome() {
  const candidates = []
  if (process.env.JAVA_HOME && existsSync(process.env.JAVA_HOME)) {
    candidates.push(process.env.JAVA_HOME)
  }
  const roots =
    process.platform === 'win32'
      ? [
          'C:\\Program Files\\Microsoft',
          'C:\\Program Files\\Java',
          'C:\\Program Files\\Eclipse Adoptium',
          'C:\\Program Files\\Android\\Android Studio\\jbr'
        ]
      : process.platform === 'darwin'
        ? ['/Library/Java/JavaVirtualMachines']
        : ['/usr/lib/jvm']

  for (const root of roots) {
    if (!existsSync(root)) continue
    if (existsSync(join(root, 'release'))) {
      candidates.push(root)
      continue
    }
    try {
      for (const entry of readdirSync(root)) {
        const full = join(root, entry)
        const macHome = join(full, 'Contents', 'Home')
        if (existsSync(join(macHome, 'release'))) candidates.push(macHome)
        else if (existsSync(join(full, 'release'))) candidates.push(full)
      }
    } catch {
      // ignore
    }
  }

  const unique = Array.from(new Set(candidates))
  const jdk21Plus = unique.find((dir) => getJdkMajorVersion(dir) >= 21)
  return jdk21Plus || unique[0]
}

function resolveSigningEnv() {
  const envPath = process.env.ANDROID_KEYSTORE_PATH
  const envPass = process.env.ANDROID_KEYSTORE_PASSWORD
  const envAlias = process.env.ANDROID_KEY_ALIAS
  const envKeyPass = process.env.ANDROID_KEY_PASSWORD
  if (envPath && existsSync(envPath) && envPass && envAlias) {
    return {
      ANDROID_KEYSTORE_PATH: envPath,
      ANDROID_KEYSTORE_PASSWORD: envPass,
      ANDROID_KEY_ALIAS: envAlias,
      ANDROID_KEY_PASSWORD: envKeyPass || envPass
    }
  }

  // Look for external signing directory adjacent to the repository (never committed)
  const localInfoPath = resolve(rootDir, '..', 'chatone-signing', 'keystore-info.json')
  if (existsSync(localInfoPath)) {
    const info = JSON.parse(readFileSync(localInfoPath, 'utf8'))
    if (info.keystorePath && existsSync(info.keystorePath) && info.storePassword && info.alias) {
      return {
        ANDROID_KEYSTORE_PATH: info.keystorePath,
        ANDROID_KEYSTORE_PASSWORD: info.storePassword,
        ANDROID_KEY_ALIAS: info.alias,
        ANDROID_KEY_PASSWORD: info.keyPassword || info.storePassword
      }
    }
  }
  return null
}

const androidSdk = resolveAndroidSdk()
const javaHome = resolveJavaHome()
const signingEnv = isDebugMode ? null : resolveSigningEnv()

if (!isDebugMode && !signingEnv) {
  throw new Error(
    'Release keystore not found. Configure ANDROID_KEYSTORE_* env vars or place keystore-info.json in ../chatone-signing, or run with --debug.'
  )
}

const env = {
  ...process.env,
  ANDROID_HOME: androidSdk,
  ANDROID_SDK_ROOT: androidSdk,
  CHATONE_VERSION_NAME: appVersion,
  ...(javaHome ? { JAVA_HOME: javaHome } : {}),
  ...(signingEnv ?? {})
}

console.log('[1/4] Building mobile web bundle...')
execSync('pnpm run build:mobile', { cwd: rootDir, stdio: 'inherit', env })

console.log('[2/4] Syncing Capacitor Android project...')
execSync('pnpm exec cap sync android', { cwd: rootDir, stdio: 'inherit', env })

const localPropsPath = join(androidDir, 'local.properties')
const escapedSdk = androidSdk.replace(/\\/g, '\\\\').replace(/:/g, '\\:')
writeFileSync(localPropsPath, `sdk.dir=${escapedSdk}\n`, 'utf8')

const gradleTask = isDebugMode ? 'assembleDebug' : 'assembleRelease'
console.log(`[3/4] Running Gradle ${gradleTask} (v${appVersion})...`)
const gradlew = process.platform === 'win32' ? 'gradlew.bat' : './gradlew'
if (process.platform !== 'win32') {
  chmodSync(join(androidDir, 'gradlew'), 0o755)
}
const gradleArgs = [gradleTask, '--no-daemon']
if (javaHome) {
  gradleArgs.push(`-Dorg.gradle.java.installations.paths=${javaHome}`)
}
execSync(`${gradlew} ${gradleArgs.map((a) => (a.includes(' ') ? `"${a}"` : a)).join(' ')}`, {
  cwd: androidDir,
  stdio: 'inherit',
  env
})

const apkSrc = isDebugMode
  ? join(androidDir, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk')
  : join(androidDir, 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk')

if (!existsSync(apkSrc)) {
  throw new Error(`Expected APK not found at ${apkSrc}`)
}

if (!existsSync(distDir)) {
  mkdirSync(distDir, { recursive: true })
}
const apkName = isDebugMode ? `ChatOne-${appVersion}-debug.apk` : `ChatOne-${appVersion}.apk`
const apkDest = join(distDir, apkName)
copyFileSync(apkSrc, apkDest)
console.log(`[4/4] APK ready: ${apkDest}`)
