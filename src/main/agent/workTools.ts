import { exec } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import type { FileTreeEntry } from '@shared/types'

const execAsync = promisify(exec)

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

function findNearestExistingAncestor(target: string): string | null {
  let curr = target
  while (!existsSync(curr)) {
    const parent = dirname(curr)
    if (parent === curr) return null
    curr = parent
  }
  return curr
}

export function resolveInsideWorkspace(workDir: string, inputPath = '.'): string {
  if (!workDir?.trim()) {
    throw new Error('未设置工作区目录 (workDir)')
  }

  const rootResolved = resolve(workDir)
  if (!existsSync(rootResolved) || !statSync(rootResolved).isDirectory()) {
    throw new Error(`工作区目录不存在或不是有效目录: ${workDir}`)
  }

  const rootReal = realpathSync(rootResolved)
  const raw = inputPath.trim() || '.'
  const targetResolved = isAbsolute(raw) ? resolve(raw) : resolve(rootResolved, raw)

  if (!isSubPath(rootResolved, targetResolved)) {
    throw new Error(`路径越界：${inputPath} 不在工作区目录内`)
  }

  if (existsSync(targetResolved)) {
    const targetReal = realpathSync(targetResolved)
    if (!isSubPath(rootReal, targetReal)) {
      throw new Error(`符号链接越界：${inputPath} 指向工作区外部`)
    }
  } else {
    const ancestor = findNearestExistingAncestor(dirname(targetResolved))
    if (!ancestor) {
      throw new Error(`无效路径：${inputPath}`)
    }
    const ancestorReal = realpathSync(ancestor)
    if (!isSubPath(rootReal, ancestorReal)) {
      throw new Error(`符号链接越界：${inputPath} 的父目录指向工作区外部`)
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
  if (!existsSync(rootResolved) || !statSync(rootResolved).isDirectory()) {
    return []
  }

  let count = 0

  const walk = (currentDir: string, depth: number): FileTreeEntry[] => {
    if (depth > maxDepth || count >= maxEntries) return []

    let dirents
    try {
      dirents = readdirSync(currentDir, { withFileTypes: true })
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
      if (d.isDirectory() && WORKSPACE_IGNORED_DIRS.has(d.name)) continue

      const fullPath = resolve(currentDir, d.name)
      const relPath = relative(rootResolved, fullPath).replace(/\\/g, '/')
      count += 1

      if (d.isDirectory()) {
        entries.push({
          name: d.name,
          path: relPath,
          isDirectory: true,
          children: walk(fullPath, depth + 1)
        })
      } else {
        let size: number | undefined
        try {
          size = statSync(fullPath).size
        } catch {
          size = undefined
        }
        entries.push({
          name: d.name,
          path: relPath,
          isDirectory: false,
          size
        })
      }
    }

    return entries
  }

  return walk(rootResolved, 0)
}

function handleListDir(workDir: string, rawPath?: string): string {
  const target = resolveInsideWorkspace(workDir, rawPath ?? '.')
  if (!existsSync(target) || !statSync(target).isDirectory()) {
    throw new Error(`目录不存在: ${rawPath ?? '.'}`)
  }

  const dirents = readdirSync(target, { withFileTypes: true })
    .filter((d) => !(d.isDirectory() && WORKSPACE_IGNORED_DIRS.has(d.name)))
    .sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1
      return a.name.localeCompare(b.name)
    })

  if (dirents.length === 0) {
    return '(空目录)'
  }

  return dirents
    .map((d) => {
      if (d.isDirectory()) return `[DIR]  ${d.name}/`
      let sizeStr = ''
      try {
        sizeStr = ` (${statSync(resolve(target, d.name)).size} B)`
      } catch {
        sizeStr = ''
      }
      return `[FILE] ${d.name}${sizeStr}`
    })
    .join('\n')
}

function handleReadFile(
  workDir: string,
  rawPath: string,
  startLine?: number,
  endLine?: number
): string {
  const target = resolveInsideWorkspace(workDir, rawPath)
  if (!existsSync(target) || statSync(target).isDirectory()) {
    throw new Error(`文件不存在: ${rawPath}`)
  }

  const content = readFileSync(target, 'utf8')
  const lines = content.split(/\r?\n/)

  const start = Math.max(1, Math.floor(startLine ?? 1))
  const end = Math.min(lines.length, Math.floor(endLine ?? lines.length))

  if (startLine !== undefined || endLine !== undefined) {
    const slice = lines.slice(start - 1, end)
    return slice.map((line, i) => `${start + i}: ${line}`).join('\n').slice(0, 100000)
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
  requestApproval?: AgentApprovalCallback
): Promise<string> {
  const target = resolveInsideWorkspace(workDir, rawPath)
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
    if (!approved) {
      throw new Error(`用户拒绝了文件写入请求: ${relPath}`)
    }
  }

  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, content, 'utf8')
  return `已成功写入 ${relPath} (${Buffer.byteLength(content, 'utf8')} 字节)`
}

function handleSearchFiles(
  workDir: string,
  query: string,
  rawPath?: string,
  maxResults = 30
): string {
  if (!query.trim()) {
    throw new Error('搜索关键词不能为空')
  }
  const startDir = resolveInsideWorkspace(workDir, rawPath ?? '.')
  const rootResolved = resolve(workDir)
  const limit = Math.max(1, Math.min(100, Math.floor(maxResults || 30)))
  const lowerQuery = query.toLowerCase()
  const matches: string[] = []

  const walk = (dir: string): void => {
    if (matches.length >= limit) return
    let dirents
    try {
      dirents = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const d of dirents) {
      if (matches.length >= limit) break
      if (d.isDirectory()) {
        if (!WORKSPACE_IGNORED_DIRS.has(d.name)) {
          walk(resolve(dir, d.name))
        }
        continue
      }

      const full = resolve(dir, d.name)
      let stat
      try {
        stat = statSync(full)
      } catch {
        continue
      }
      // Skip large or likely binary files (> 1MB)
      if (stat.size > 1024 * 1024) continue

      let text: string
      try {
        const buf = readFileSync(full)
        if (buf.includes(0)) continue
        text = buf.toString('utf8')
      } catch {
        continue
      }

      const rel = relative(rootResolved, full).replace(/\\/g, '/')
      const lines = text.split(/\r?\n/)
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].toLowerCase().includes(lowerQuery)) {
          matches.push(`${rel}:${i + 1}: ${lines[i].trim().slice(0, 240)}`)
          if (matches.length >= limit) break
        }
      }
    }
  }

  if (statSync(startDir).isDirectory()) {
    walk(startDir)
  } else {
    const text = readFileSync(startDir, 'utf8')
    const rel = relative(rootResolved, startDir).replace(/\\/g, '/')
    text.split(/\r?\n/).forEach((line, i) => {
      if (matches.length < limit && line.toLowerCase().includes(lowerQuery)) {
        matches.push(`${rel}:${i + 1}: ${line.trim().slice(0, 240)}`)
      }
    })
  }

  return matches.length > 0 ? matches.join('\n') : `未找到包含 "${query}" 的匹配项`
}

async function handleRunCommand(
  workDir: string,
  command: string,
  rawCwd: string | undefined,
  autoApprove: boolean,
  requestApproval?: AgentApprovalCallback
): Promise<string> {
  if (!command.trim()) {
    throw new Error('命令不能为空')
  }

  const cwd = resolveInsideWorkspace(workDir, rawCwd ?? '.')
  if (!existsSync(cwd) || !statSync(cwd).isDirectory()) {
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
    if (!approved) {
      throw new Error(`用户拒绝了命令执行请求: ${command}`)
    }
  }

  try {
    const { stdout, stderr } = await execAsync(command, {
      cwd,
      timeout: 30000,
      maxBuffer: 1024 * 1024 * 2,
      windowsHide: true
    })
    const out = [stdout?.trim() ? `[stdout]\n${stdout.trim()}` : '', stderr?.trim() ? `[stderr]\n${stderr.trim()}` : '']
      .filter(Boolean)
      .join('\n\n')
    return (out || '(命令执行成功，无输出)').slice(0, 60000)
  } catch (err: unknown) {
    const e = err as { code?: number; stdout?: string; stderr?: string; message?: string }
    const parts = [
      `退出码: ${e.code ?? 'error'}`,
      e.stdout?.trim() ? `[stdout]\n${e.stdout.trim()}` : '',
      e.stderr?.trim() ? `[stderr]\n${e.stderr.trim()}` : '',
      !e.stdout && !e.stderr && e.message ? e.message : ''
    ].filter(Boolean)
    throw new Error(parts.join('\n\n').slice(0, 60000))
  }
}

export async function executeWorkTool(
  toolName: string,
  args: Record<string, unknown>,
  opts: {
    workDir: string
    autoApproveAgent: boolean
    requestApproval?: AgentApprovalCallback
  }
): Promise<string> {
  switch (toolName) {
    case 'list_dir':
      return handleListDir(opts.workDir, typeof args.path === 'string' ? args.path : undefined)
    case 'read_file':
      return handleReadFile(
        opts.workDir,
        String(args.path ?? ''),
        typeof args.startLine === 'number' ? args.startLine : undefined,
        typeof args.endLine === 'number' ? args.endLine : undefined
      )
    case 'write_file':
      return handleWriteFile(
        opts.workDir,
        String(args.path ?? ''),
        String(args.content ?? ''),
        opts.autoApproveAgent,
        opts.requestApproval
      )
    case 'search_files':
      return handleSearchFiles(
        opts.workDir,
        String(args.query ?? ''),
        typeof args.path === 'string' ? args.path : undefined,
        typeof args.maxResults === 'number' ? args.maxResults : undefined
      )
    case 'run_command':
      return handleRunCommand(
        opts.workDir,
        String(args.command ?? ''),
        typeof args.cwd === 'string' ? args.cwd : undefined,
        opts.autoApproveAgent,
        opts.requestApproval
      )
    default:
      throw new Error(`未知的工作区工具: ${toolName}`)
  }
}
