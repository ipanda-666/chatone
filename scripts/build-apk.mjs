import { execSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const rootDir = resolve('.')
const androidDir = join(rootDir, 'android')
const distDir = join(rootDir, 'dist')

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

const androidSdk = resolveAndroidSdk()
const javaHome = resolveJavaHome()

const env = {
  ...process.env,
  ANDROID_HOME: androidSdk,
  ANDROID_SDK_ROOT: androidSdk,
  ...(javaHome ? { JAVA_HOME: javaHome } : {})
}

console.log('[1/4] Building mobile web bundle...')
execSync('pnpm run build:mobile', { cwd: rootDir, stdio: 'inherit', env })

console.log('[2/4] Syncing Capacitor Android project...')
execSync('npx cap sync android', { cwd: rootDir, stdio: 'inherit', env })

const localPropsPath = join(androidDir, 'local.properties')
const escapedSdk = androidSdk.replace(/\\/g, '\\\\').replace(/:/g, '\\:')
writeFileSync(localPropsPath, `sdk.dir=${escapedSdk}\n`, 'utf8')

console.log('[3/4] Running Gradle assembleDebug...')
const gradlew = process.platform === 'win32' ? 'gradlew.bat' : './gradlew'
const gradleArgs = ['assembleDebug', '--no-daemon']
if (javaHome) {
  gradleArgs.push(`-Dorg.gradle.java.installations.paths=${javaHome}`)
}
execSync(`${gradlew} ${gradleArgs.map((a) => (a.includes(' ') ? `"${a}"` : a)).join(' ')}`, {
  cwd: androidDir,
  stdio: 'inherit',
  env
})

const apkSrc = join(androidDir, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk')
if (!existsSync(apkSrc)) {
  throw new Error(`Expected APK not found at ${apkSrc}`)
}

if (!existsSync(distDir)) {
  mkdirSync(distDir, { recursive: true })
}
const apkDest = join(distDir, 'ChatOne-1.0.0.apk')
copyFileSync(apkSrc, apkDest)
console.log(`[4/4] APK ready: ${apkDest}`)
