import { spawn } from 'node:child_process'
import { lstatSync, realpathSync } from 'node:fs'
import { lstat, mkdir, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import type { FileTreeEntry } from '@shared/types'

const MAX_READ_FILE_BYTES = 5 * 1024 * 1024 // 5 MB
const MAX_SEARCH_FILE_BYTES = 1024 * 1024 // 1 MB

export const WORKSPACE_IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'out',
  'dist',
  '.next',
  '.nuxt',
  '__pycache__',
  '.venv'
])

export interface WorkToolDefinition {
  name: 'list_dir' | 'read_file' | 'write_file' | 'search_files' | 'run_command'
  description: string
  parameters: Record<string, unknown>
}

export const WORK_TOOL_DEFINITIONS: WorkToolDefinition[] = [
  {
    name: 'list_dir',
    description: '列出工作区指定目录下的文件和子目录（自动忽略 node_modules/.git/out/dist）。',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: '相对于工作区的目录路径，默认为工作区根目录 "."'
        }
      }
    }
  },
  {
    name: 'read_file',
    description: '读取工作区内文本文件的内容，支持按行号范围读取。',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: '相对于工作区的文件路径'
        },
        startLine: {
          type: 'number',
          description: '起始行号（从 1 开始，可选）'
        },
        endLine: {
          type: 'number',
          description: '结束行号（包含，可选）'
        }
      },
      required: ['path']
    }
  },
  {
    name: 'write_file',
    description: '向工作区内写入或覆盖文件内容（自动创建缺失的父目录）。',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: '相对于工作区的文件路径'
        },
        content: {
          type: 'string',
          description: '要写入的完整文本内容'
        }
      },
      required: ['path', 'content']
    }
  },
  {
    name: 'search_files',
    description: '在工作区文件内搜索指定关键词或文本片段，返回匹配的文件路径、行号与内容。',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: '要搜索的关键字或文本'
        },
        path: {
          type: 'string',
          description: '限定搜索的子目录（可选，默认为工作区根目录）'
        },
        maxResults: {
          type: 'number',
          description: '最多返回的结果条数（默认 30，最大 100）'
        }
      },
      required: ['query']
    }
  },
  {
    name: 'run_command',
    description: '在工作区目录下执行 Shell 命令（超时 30 秒），返回退出码、标准输出与标准错误。',
    parameters: {
      type: 'object',
      properties: {
        command: {
          type: 'string',
          description: '要执行的命令'
        },
        cwd: {
          type: 'string',
          description: '相对工作区的执行子目录（可选，默认为工作区根目录）'
        }
      },
      required: ['command']
    }
  }
]

export type AgentApprovalCallback = (req: {
  toolName: string
  commandOrPath: string
  description: string
}) => Promise<boolean>

function isSubPath(rootReal: string, targetReal: string): boolean {
  const rel = relative(rootReal, targetReal)
  if (rel === '') return true
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

async function statSafe(p: string) {
  try {
    return await stat(p)
  } catch {
    return null
  }
}

async function lstatSafeAsync(p: string) {
  try {
    return await lstat(p)
  } catch {
    return null
  }
}

export async function resolveInsideWorkspace(workDir: string, inputPath = '.'): Promise<string> {
  if (!workDir?.trim()) {
    throw new Error('未设置工作区目录 (workDir)')
  }

  const rootResolved = resolve(workDir)
  const rootSt = await statSafe(rootResolved)
  if (!rootSt || !rootSt.isDirectory()) {
    throw new Error(`工作区目录不存在或不是有效目录: ${workDir}`)
  }

  const rootReal = await realpath(rootResolved)
  const raw = inputPath.trim() || '.'
  const targetResolved = isAbsolute(raw) ? resolve(raw) : resolve(rootResolved, raw)

  if (!isSubPath(rootResolved, targetResolved)) {
    throw new Error(`路径越界：${inputPath} 不在工作区目录内`)
  }

  const relParts = relative(rootResolved, targetResolved)
    .split(sep)
    .filter((seg) => seg && seg !== '.')

  let curr = rootResolved
  for (const part of relParts) {
    curr = resolve(curr, part)
    const lst = await lstatSafeAsync(curr)
    if (!lst) break
    if (lst.isSymbolicLink()) {
      const targetSt = await statSafe(curr)
      if (!targetSt) {
        throw new Error(`安全拒绝：不允许访问悬空符号链接 "${inputPath}"`)
      }
      const real = await realpath(curr)
      if (!isSubPath(rootReal, real)) {
        throw new Error(`符号链接越界：${inputPath} 指向工作区外部`)
      }
    }
  }

  if (await statSafe(targetResolved)) {
    const targetReal = await realpath(targetResolved)
    if (!isSubPath(rootReal, targetReal)) {
      throw new Error(`符号链接越界：${inputPath} 指向工作区外部`)
    }
  }

  return targetResolved
}

export function resolveInsideWorkspaceSync(workDir: string, inputPath = '.'): string {
  if (!workDir?.trim()) {
    throw new Error('未设置工作区目录 (workDir)')
  }
  const rootResolved = resolve(workDir)
  const rootReal = realpathSync(rootResolved)
  const raw = inputPath.trim() || '.'
  const targetResolved = isAbsolute(raw) ? resolve(raw) : resolve(rootResolved, raw)
  if (!isSubPath(rootResolved, targetResolved)) {
    throw new Error(`路径越界：${inputPath} 不在工作区目录内`)
  }
  const relParts = relative(rootResolved, targetResolved)
    .split(sep)
    .filter((seg) => seg && seg !== '.')
  let curr = rootResolved
  for (const part of relParts) {
    curr = resolve(curr, part)
    let lst
    try {
      lst = lstatSync(curr)
    } catch {
      break
    }
    if (lst.isSymbolicLink()) {
      const real = realpathSync(curr)
      if (!isSubPath(rootReal, real)) {
        throw new Error(`符号链接越界：${inputPath} 指向工作区外部`)
      }
    }
  }
  return targetResolved
}

export async function listWorkspaceTree(
  dirPath: string,
  maxDepth = 4,
  maxEntries = 600
): Promise<FileTreeEntry[]> {
  const rootResolved = resolve(dirPath)
  const rootSt = await statSafe(rootResolved)
  if (!rootSt || !rootSt.isDirectory()) {
    return []
  }

  let count = 0

  const walk = async (currentDir: string, depth: number): Promise<FileTreeEntry[]> => {
    if (depth > maxDepth || count >= maxEntries) return []

    let dirents
    try {
      dirents = await readdir(currentDir, { withFileTypes: true })
    } catch {
      return []
    }

    dirents.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1
      return a.name.localeCompare(b.name)
    })

    const entries: FileTreeEntry[] = []
    for (const d of dirents) {
      if (count >= maxEntries) break
      if (d.isSymbolicLink()) continue
      if (d.isDirectory() && WORKSPACE_IGNORED_DIRS.has(d.name)) continue

      const fullPath = resolve(currentDir, d.name)
      const relPath = relative(rootResolved, fullPath).replace(/\\/g, '/')
      count += 1

      if (d.isDirectory()) {
        entries.push({
          name: d.name,
          path: relPath,
          isDirectory: true,
          children: await walk(fullPath, depth + 1)
        })
      } else {
        const st = await statSafe(fullPath)
        entries.push({
          name: d.name,
          path: relPath,
          isDirectory: false,
          size: st?.size
        })
      }
    }

    return entries
  }

  return walk(rootResolved, 0)
}

export async function readWorkspaceFileSnippet(
  workDir: string,
  relPath: string,
  maxChars = 60000
): Promise<{ name: string; path: string; content: string; size: number; truncated: boolean }> {
  const target = await resolveInsideWorkspace(workDir, relPath)
  const st = await statSafe(target)
  if (!st || st.isDirectory()) {
    throw new Error(`文件不存在: ${relPath}`)
  }
  if (st.size > MAX_READ_FILE_BYTES) {
    throw new Error(`文件过大 (${(st.size / 1024 / 1024).toFixed(2)} MB)，无法直接引用`)
  }
  const buf = await readFile(target)
  if (buf.subarray(0, 4096).includes(0)) {
    throw new Error(`文件 "${relPath}" 为二进制文件，无法作为文本引用`)
  }
  const raw = buf.toString('utf8')
  const truncated = raw.length > maxChars
  const content = truncated ? `${raw.slice(0, maxChars)}\n\n...[已截断，总长度 ${raw.length} 字符]` : raw
  const normalizedRel = relative(resolve(workDir), target).replace(/\\/g, '/')
  const parts = normalizedRel.split('/')
  return {
    name: parts[parts.length - 1] || relPath,
    path: normalizedRel,
    content,
    size: st.size,
    truncated
  }
}

async function handleListDir(
  workDir: string,
  rawPath?: string,
  signal?: AbortSignal
): Promise<string> {
  if (signal?.aborted) throw new Error('已取消目录读取')
  const target = await resolveInsideWorkspace(workDir, rawPath ?? '.')
  if (signal?.aborted) throw new Error('已取消目录读取')
  const st = await statSafe(target)
  if (!st || !st.isDirectory()) {
    throw new Error(`目录不存在: ${rawPath ?? '.'}`)
  }

  const dirents = (await readdir(target, { withFileTypes: true }))
    .filter((d) => !d.isSymbolicLink() && !(d.isDirectory() && WORKSPACE_IGNORED_DIRS.has(d.name)))
    .sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1
      return a.name.localeCompare(b.name)
    })

  if (dirents.length === 0) {
    return '(空目录)'
  }

  const lines: string[] = []
  for (const d of dirents) {
    if (signal?.aborted) throw new Error('已取消目录读取')
    if (d.isDirectory()) {
      lines.push(`[DIR]  ${d.name}/`)
    } else {
      const fst = await statSafe(resolve(target, d.name))
      lines.push(`[FILE] ${d.name}${fst ? ` (${fst.size} B)` : ''}`)
    }
  }
  return lines.join('\n')
}

async function handleReadFile(
  workDir: string,
  rawPath: string,
  startLine?: number,
  endLine?: number,
  signal?: AbortSignal
): Promise<string> {
  if (signal?.aborted) throw new Error('已取消文件读取')
  const target = await resolveInsideWorkspace(workDir, rawPath)
  if (signal?.aborted) throw new Error('已取消文件读取')
  const st = await statSafe(target)
  if (!st || st.isDirectory()) {
    throw new Error(`文件不存在: ${rawPath}`)
  }

  if (st.size > MAX_READ_FILE_BYTES) {
    throw new Error(`文件过大 (${(st.size / 1024 / 1024).toFixed(2)} MB)，单次最多读取 5 MB 文本文件`)
  }

  const buf = await readFile(target)
  if (signal?.aborted) throw new Error('已取消文件读取')
  if (buf.subarray(0, 4096).includes(0)) {
    throw new Error(`文件 "${rawPath}" 为二进制文件，无法作为文本读取`)
  }

  const content = buf.toString('utf8')
  const lines = content.split(/\r?\n/)

  const hasRange = startLine !== undefined || endLine !== undefined
  if (hasRange) {
    const start = Number.isFinite(startLine) ? Math.max(1, Math.floor(startLine!)) : 1
    const end = Number.isFinite(endLine)
      ? Math.min(lines.length, Math.floor(endLine!))
      : lines.length
    if (end < start) return '(行号范围为空)'
    const out: string[] = []
    for (let i = start - 1; i < end; i++) {
      if (i % 500 === 0 && signal?.aborted) throw new Error('已取消文件读取')
      out.push(`${i + 1}: ${lines[i]}`)
    }
    return out.join('\n').slice(0, 100000)
  }

  if (content.length > 100000) {
    return `${content.slice(0, 100000)}\n\n...[文件内容过长，已截断，总长度 ${content.length} 字符]`
  }
  return content
}

async function handleWriteFile(
  workDir: string,
  rawPath: string,
  content: string,
  autoApprove: boolean,
  requestApproval?: AgentApprovalCallback,
  signal?: AbortSignal
): Promise<string> {
  if (signal?.aborted) throw new Error('已取消文件写入')
  const target = await resolveInsideWorkspace(workDir, rawPath)
  const relPath = relative(resolve(workDir), target).replace(/\\/g, '/') || rawPath

  if (!autoApprove) {
    if (!requestApproval) {
      throw new Error(`需要用户批准才能写入文件: ${relPath}`)
    }
    const approved = await requestApproval({
      toolName: 'write_file',
      commandOrPath: relPath,
      description: `写入工作区文件 "${relPath}" (${content.length} 字符)`
    })
    if (signal?.aborted) {
      throw new Error('操作已取消，中止文件写入')
    }
    if (!approved) {
      throw new Error(`用户拒绝了文件写入请求: ${relPath}`)
    }
  }

  const verifiedTarget = await resolveInsideWorkspace(workDir, rawPath)
  await mkdir(dirname(verifiedTarget), { recursive: true })
  await writeFile(verifiedTarget, content, 'utf8')
  return `已成功写入 ${relPath} (${Buffer.byteLength(content, 'utf8')} 字节)`
}

async function handleSearchFiles(
  workDir: string,
  query: string,
  rawPath?: string,
  maxResults = 30,
  signal?: AbortSignal
): Promise<string> {
  if (signal?.aborted) throw new Error('已取消文件搜索')
  if (!query.trim()) {
    throw new Error('搜索关键词不能为空')
  }
  const startDir = await resolveInsideWorkspace(workDir, rawPath ?? '.')
  if (signal?.aborted) throw new Error('已取消文件搜索')
  const rootResolved = resolve(workDir)
  const limit = Number.isFinite(maxResults)
    ? Math.max(1, Math.min(100, Math.floor(maxResults)))
    : 30
  const lowerQuery = query.toLowerCase()
  const matches: string[] = []

  const scanFile = async (full: string): Promise<void> => {
    if (signal?.aborted) throw new Error('已取消文件搜索')
    const st = await statSafe(full)
    if (!st || !st.isFile() || st.size > MAX_SEARCH_FILE_BYTES) return
    let text: string
    try {
      const buf = await readFile(full)
      if (signal?.aborted) throw new Error('已取消文件搜索')
      if (buf.subarray(0, 4096).includes(0)) return
      text = buf.toString('utf8')
    } catch (err) {
      if (signal?.aborted) throw err
      return
    }
    const rel = relative(rootResolved, full).replace(/\\/g, '/')
    const lines = text.split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      if (i % 500 === 0 && signal?.aborted) throw new Error('已取消文件搜索')
      if (lines[i].toLowerCase().includes(lowerQuery)) {
        matches.push(`${rel}:${i + 1}: ${lines[i].trim().slice(0, 240)}`)
        if (matches.length >= limit) break
      }
    }
  }

  const walk = async (dir: string): Promise<void> => {
    if (signal?.aborted) throw new Error('已取消文件搜索')
    if (matches.length >= limit) return
    let dirents
    try {
      dirents = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const d of dirents) {
      if (signal?.aborted) throw new Error('已取消文件搜索')
      if (matches.length >= limit) break
      if (d.isSymbolicLink()) continue
      if (d.isDirectory()) {
        if (!WORKSPACE_IGNORED_DIRS.has(d.name)) {
          await walk(resolve(dir, d.name))
        }
        continue
      }
      await scanFile(resolve(dir, d.name))
    }
  }

  const startSt = await statSafe(startDir)
  if (startSt?.isDirectory()) {
    await walk(startDir)
  } else {
    await scanFile(startDir)
  }

  return matches.length > 0 ? matches.join('\n') : `未找到包含 "${query}" 的匹配项`
}

function decodeProcessOutput(chunks: Buffer[], truncated = false): string {
  if (chunks.length === 0) return ''
  const buf = Buffer.concat(chunks)
  if (truncated) {
    // Truncating at a fixed byte cap can split a multi-byte UTF-8 sequence at the tail
    return new TextDecoder('utf-8', { fatal: false }).decode(buf)
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf)
  } catch {
    if (process.platform === 'win32') {
      try {
        return new TextDecoder('gb18030').decode(buf)
      } catch {
        // fallback below
      }
    }
    return buf.toString('utf8')
  }
}

function killProcessTree(pid: number): void {
  if (!pid || pid <= 0) return
  try {
    if (process.platform === 'win32') {
      const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore'
      })
      killer.on('error', () => {})
    } else {
      process.kill(-pid, 'SIGKILL')
    }
  } catch {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // ignore
    }
  }
}

async function handleRunCommand(
  workDir: string,
  command: string,
  rawCwd: string | undefined,
  autoApprove: boolean,
  requestApproval?: AgentApprovalCallback,
  signal?: AbortSignal
): Promise<string> {
  if (signal?.aborted) throw new Error('已取消命令执行')
  if (!command.trim()) {
    throw new Error('命令不能为空')
  }

  const cwd = await resolveInsideWorkspace(workDir, rawCwd ?? '.')
  if (signal?.aborted) throw new Error('已取消命令执行')
  const cwdSt = await statSafe(cwd)
  if (!cwdSt || !cwdSt.isDirectory()) {
    throw new Error(`命令执行目录不存在: ${rawCwd ?? '.'}`)
  }

  const relCwd = relative(resolve(workDir), cwd).replace(/\\/g, '/') || '.'

  if (!autoApprove) {
    if (!requestApproval) {
      throw new Error(`需要用户批准才能执行命令: ${command}`)
    }
    const approved = await requestApproval({
      toolName: 'run_command',
      commandOrPath: command,
      description: `在工作区 "${relCwd}" 执行命令: ${command}`
    })
    if (signal?.aborted) {
      throw new Error('操作已取消，中止命令执行')
    }
    if (!approved) {
      throw new Error(`用户拒绝了命令执行请求: ${command}`)
    }
  }

  const verifiedCwd = await resolveInsideWorkspace(workDir, rawCwd ?? '.')
  if (signal?.aborted) throw new Error('已取消命令执行')

  return new Promise<string>((resolvePromise, rejectPromise) => {
    const child = spawn(command, {
      cwd: verifiedCwd,
      shell: true,
      windowsHide: true,
      detached: process.platform !== 'win32'
    })

    const maxBytes = 1024 * 1024 * 2
    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    let stdoutBytes = 0
    let stderrBytes = 0
    let stdoutTruncated = false
    let stderrTruncated = false
    let settled = false
    let timedOut = false
    let aborted = false

    const cleanup = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }

    const onAbort = () => {
      if (settled) return
      aborted = true
      if (child.pid) killProcessTree(child.pid)
    }

    const timer = setTimeout(() => {
      if (settled) return
      timedOut = true
      if (child.pid) killProcessTree(child.pid)
    }, 30000)

    signal?.addEventListener('abort', onAbort, { once: true })

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdoutBytes < maxBytes) {
        const remaining = maxBytes - stdoutBytes
        if (chunk.byteLength > remaining) {
          stdoutChunks.push(chunk.subarray(0, remaining))
          stdoutBytes = maxBytes
          stdoutTruncated = true
        } else {
          stdoutChunks.push(chunk)
          stdoutBytes += chunk.byteLength
        }
      } else {
        stdoutTruncated = true
      }
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderrBytes < maxBytes) {
        const remaining = maxBytes - stderrBytes
        if (chunk.byteLength > remaining) {
          stderrChunks.push(chunk.subarray(0, remaining))
          stderrBytes = maxBytes
          stderrTruncated = true
        } else {
          stderrChunks.push(chunk)
          stderrBytes += chunk.byteLength
        }
      } else {
        stderrTruncated = true
      }
    })

    child.on('error', (err) => {
      if (settled) return
      settled = true
      cleanup()
      rejectPromise(new Error(`命令启动失败: ${err.message}`))
    })

    child.on('close', (code) => {
      if (settled) return
      settled = true
      cleanup()
      const stdout = decodeProcessOutput(stdoutChunks, stdoutTruncated)
      const stderr = decodeProcessOutput(stderrChunks, stderrTruncated)
      if (aborted) {
        rejectPromise(new Error('命令执行被用户中止'))
        return
      }
      if (timedOut) {
        rejectPromise(new Error(`命令执行超时 (30s)\n${stdout.trim()}\n${stderr.trim()}`.slice(0, 60000)))
        return
      }
      const out = [
        stdout.trim() ? `[stdout]\n${stdout.trim()}` : '',
        stderr.trim() ? `[stderr]\n${stderr.trim()}` : ''
      ]
        .filter(Boolean)
        .join('\n\n')
      if (code === 0) {
        resolvePromise((out || '(命令执行成功，无输出)').slice(0, 60000))
      } else {
        rejectPromise(new Error(`退出码: ${code ?? 'error'}\n\n${out}`.slice(0, 60000)))
      }
    })
  })
}

export async function executeWorkTool(
  toolName: string,
  args: Record<string, unknown>,
  opts: {
    workDir: string
    autoApproveAgent: boolean
    requestApproval?: AgentApprovalCallback
    signal?: AbortSignal
  }
): Promise<string> {
  if (typeof opts.workDir !== 'string' || !opts.workDir.trim() || opts.workDir.includes('\0')) {
    throw new Error('未设置有效的工作区目录 (workDir)')
  }
  const rootSt = await statSafe(resolve(opts.workDir))
  if (!rootSt || !rootSt.isDirectory()) {
    throw new Error(`工作区目录不存在或不是有效目录: ${opts.workDir}`)
  }

  const autoApprove = opts.autoApproveAgent === true

  switch (toolName) {
    case 'list_dir':
      return handleListDir(
        opts.workDir,
        typeof args.path === 'string' ? args.path : undefined,
        opts.signal
      )
    case 'read_file': {
      if (typeof args.path !== 'string' || !args.path.trim()) {
        throw new Error('read_file 参数错误：缺少有效的 path 字符串')
      }
      return handleReadFile(
        opts.workDir,
        args.path,
        typeof args.startLine === 'number' ? args.startLine : undefined,
        typeof args.endLine === 'number' ? args.endLine : undefined,
        opts.signal
      )
    }
    case 'write_file': {
      if (typeof args.path !== 'string' || !args.path.trim()) {
        throw new Error('write_file 参数错误：缺少有效的 path 字符串')
      }
      if (typeof args.content !== 'string') {
        throw new Error('write_file 参数错误：content 必须是字符串')
      }
      return handleWriteFile(
        opts.workDir,
        args.path,
        args.content,
        autoApprove,
        opts.requestApproval,
        opts.signal
      )
    }
    case 'search_files': {
      if (typeof args.query !== 'string' || !args.query.trim()) {
        throw new Error('search_files 参数错误：缺少有效的 query 字符串')
      }
      return handleSearchFiles(
        opts.workDir,
        args.query,
        typeof args.path === 'string' ? args.path : undefined,
        typeof args.maxResults === 'number' ? args.maxResults : undefined,
        opts.signal
      )
    }
    case 'run_command': {
      if (typeof args.command !== 'string' || !args.command.trim()) {
        throw new Error('run_command 参数错误：缺少有效的 command 字符串')
      }
      return handleRunCommand(
        opts.workDir,
        args.command,
        typeof args.cwd === 'string' ? args.cwd : undefined,
        autoApprove,
        opts.requestApproval,
        opts.signal
      )
    }
    default:
      throw new Error(`未知的工作区工具: ${toolName}`)
  }
}
