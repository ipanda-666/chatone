import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  ArrowUp,
  AtSign,
  BookOpen,
  Brain,
  Check,
  ChevronDown,
  ChevronUp,
  FileText,
  FolderOpen,
  Globe,
  Paperclip,
  Plug,
  Quote,
  Send,
  Slash,
  Square,
  StickyNote,
  X
} from 'lucide-react'
import type { AssistantPreset, Attachment, Conversation, FileTreeEntry, SlashSnippet } from '@shared/types'
import { useAppStore } from '@/store/useAppStore'
import { getBridge, isDesktopRuntime } from '@/lib/bridge'
import { cn, formatBytes, uid } from '@/lib/utils'

interface ComposerProps {
  conversation: Conversation
}

const LONG_PASTE_CHAR_THRESHOLD = 4000

const TURN_NOTE_QUICK_PILLS = [
  '简洁回答',
  '分步骤讲解',
  '多用例子',
  '保持角色口吻',
  '先给结论'
]

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = String(reader.result || '')
      const commaIdx = result.indexOf(',')
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result)
    }
    reader.onerror = () => reject(reader.error || new Error('读取文件失败'))
    reader.readAsDataURL(file)
  })
}

function formatFileParseError(fileName: string, err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  if (/symlink|symbolic link|符号链接/i.test(raw)) {
    return `${fileName}: 出于安全原因不支持读取符号链接文件`
  }
  if (/25\s*MB|too large|exceed|大小超过|过大/i.test(raw)) {
    return `${fileName}: 文件超过 25MB 大小限制`
  }
  return `${fileName}: ${raw}`
}

export const Composer: React.FC<ComposerProps> = ({ conversation }) => {
  const settings = useAppStore((s) => s.settings)
  const snippets = useAppStore((s) => s.snippets)
  const presets = useAppStore((s) => s.presets)
  const knowledgeBases = useAppStore((s) => s.knowledgeBases)
  const mcpServers = useAppStore((s) => s.mcpServers)
  const mcpStatuses = useAppStore((s) => s.mcpStatuses)
  const isStreaming = useAppStore((s) => Boolean(s.streamingByConv[conversation.id]))
  const workPanelOpen = useAppStore((s) => s.workPanelOpen)
  const quotedText = useAppStore((s) => s.quotedTextByConv[conversation.id] ?? null)
  const composerInsertRequest = useAppStore((s) => s.composerInsertRequest)
  const composerClearRequest = useAppStore((s) => s.composerClearRequest)

  const setWorkPanelOpen = useAppStore((s) => s.setWorkPanelOpen)
  const setQuotedText = useAppStore((s) => s.setQuotedText)
  const clearComposerInsert = useAppStore((s) => s.clearComposerInsert)
  const clearComposerClearRequest = useAppStore((s) => s.clearComposerClearRequest)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const updateConversationSettings = useAppStore((s) => s.updateConversationSettings)
  const applyPresetToConversation = useAppStore((s) => s.applyPresetToConversation)
  const sendMessage = useAppStore((s) => s.sendMessage)
  const stopStreaming = useAppStore((s) => s.stopStreaming)
  const turnNote = useAppStore((s) => s.turnNoteByConv[conversation.id] ?? '')
  const setTurnNote = useAppStore((s) => s.setTurnNote)

  const [text, setText] = useState('')
  const [caretPos, setCaretPos] = useState(0)
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const [workFiles, setWorkFiles] = useState<Array<{ name: string; path: string; size?: number }>>([])
  const [isDragging, setIsDragging] = useState(false)
  const [kbPopoverOpen, setKbPopoverOpen] = useState(false)
  const [mcpPopoverOpen, setMcpPopoverOpen] = useState(false)
  const [turnNoteOpen, setTurnNoteOpen] = useState(false)
  const [quickRepliesCollapsed, setQuickRepliesCollapsed] = useState(false)
  const [activeMenuIndex, setActiveMenuIndex] = useState(0)
  const [presetNotice, setPresetNotice] = useState<string | null>(null)
  const [composerError, setComposerError] = useState<string | null>(null)
  const [parsingFiles, setParsingFiles] = useState(false)
  const [isCompactScreen, setIsCompactScreen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 640 : false
  )
  const [longPasteUndo, setLongPasteUndo] = useState<{
    attachmentId: string
    text: string
    length: number
  } | null>(null)

  const draftsRef = useRef<Map<string, string>>(new Map())
  const attachmentsByConvRef = useRef<Map<string, Attachment[]>>(new Map())
  const prevConvIdRef = useRef<string>(conversation.id)
  const noticeTimerRef = useRef<number | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const kbPopoverRef = useRef<HTMLDivElement>(null)
  const mcpPopoverRef = useRef<HTMLDivElement>(null)
  const turnNoteRef = useRef<HTMLDivElement>(null)

  const convSettings = conversation.settings
  const selectedKbIds = convSettings.kbIds ?? []
  const selectedMcpIds = convSettings.mcpServerIds ?? []

  useEffect(() => {
    if (typeof window === 'undefined') return
    const onResize = () => setIsCompactScreen(window.innerWidth < 640)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useEffect(() => {
    const prevId = prevConvIdRef.current
    if (prevId !== conversation.id) {
      draftsRef.current.set(prevId, text)
      attachmentsByConvRef.current.set(prevId, attachments)
      prevConvIdRef.current = conversation.id
      const restored = draftsRef.current.get(conversation.id) ?? ''
      const restoredAtts = attachmentsByConvRef.current.get(conversation.id) ?? []
      setText(restored)
      setCaretPos(restored.length)
      setAttachments(restoredAtts)
      setTurnNoteOpen(false)
      setKbPopoverOpen(false)
      setMcpPopoverOpen(false)
      setLongPasteUndo(null)
      setComposerError(null)
      setParsingFiles(false)
    }
  }, [conversation.id])

  useEffect(() => {
    draftsRef.current.set(conversation.id, text)
  }, [conversation.id, text])

  useEffect(() => {
    attachmentsByConvRef.current.set(conversation.id, attachments)
  }, [conversation.id, attachments])

  useEffect(() => {
    const prune = (convs: Conversation[]) => {
      const aliveIds = new Set(convs.map((c) => c.id))
      for (const key of draftsRef.current.keys()) {
        if (!aliveIds.has(key)) draftsRef.current.delete(key)
      }
      for (const key of attachmentsByConvRef.current.keys()) {
        if (!aliveIds.has(key)) attachmentsByConvRef.current.delete(key)
      }
    }
    prune(useAppStore.getState().conversations)
    let prevConvs = useAppStore.getState().conversations
    return useAppStore.subscribe((state) => {
      if (state.conversations.length !== prevConvs.length) {
        prevConvs = state.conversations
        prune(state.conversations)
      } else {
        prevConvs = state.conversations
      }
    })
  }, [])

  useEffect(() => {
    if (!composerInsertRequest) return
    const insertVal = composerInsertRequest.text
    setText((prev) => (prev.trim() ? `${prev.trimEnd()}\n${insertVal}` : insertVal))
    clearComposerInsert()
    requestAnimationFrame(() => textareaRef.current?.focus())
  }, [composerInsertRequest, clearComposerInsert])

  useEffect(() => {
    if (!composerClearRequest) return
    const {
      conversationId: targetConvId,
      expectedText,
      expectedAttachmentIds
    } = composerClearRequest
    const currentDraft = draftsRef.current.get(targetConvId) ?? ''
    const currentAtts = attachmentsByConvRef.current.get(targetConvId) ?? []
    const textMatches =
      expectedText === undefined ||
      currentDraft === expectedText ||
      currentDraft.trim() === expectedText.trim() ||
      (expectedText.startsWith('> ') &&
        currentDraft.trim().length > 0 &&
        expectedText.endsWith(`\n\n${currentDraft.trim()}`))
    const attsMatch =
      expectedAttachmentIds === undefined ||
      (currentAtts.length === expectedAttachmentIds.length &&
        currentAtts.every((a, i) => a.id === expectedAttachmentIds[i]))
    if (textMatches && attsMatch) {
      draftsRef.current.set(targetConvId, '')
      attachmentsByConvRef.current.set(targetConvId, [])
      if (prevConvIdRef.current === targetConvId) {
        setText('')
        setCaretPos(0)
        setAttachments([])
        setLongPasteUndo(null)
        setTurnNoteOpen(false)
        setComposerError(null)
      }
    }
    clearComposerClearRequest()
  }, [composerClearRequest, clearComposerClearRequest])

  useEffect(() => {
    const dir = convSettings.workDir?.trim()
    if (!dir) {
      setWorkFiles([])
      return
    }
    let cancelled = false
    const flattenFiles = (entries: FileTreeEntry[], out: Array<{ name: string; path: string; size?: number }>) => {
      for (const e of entries) {
        if (out.length >= 200) break
        if (e.isDirectory && e.children) flattenFiles(e.children, out)
        else if (!e.isDirectory) out.push({ name: e.name, path: e.path, size: e.size })
      }
    }
    void getBridge()
      .listWorkspaceTree(dir)
      .then((tree) => {
        if (cancelled) return
        const flat: Array<{ name: string; path: string; size?: number }> = []
        flattenFiles(tree, flat)
        setWorkFiles(flat)
      })
      .catch(() => {
        if (!cancelled) setWorkFiles([])
      })
    return () => {
      cancelled = true
    }
  }, [convSettings.workDir])

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (kbPopoverRef.current && !kbPopoverRef.current.contains(e.target as Node)) {
        setKbPopoverOpen(false)
      }
      if (mcpPopoverRef.current && !mcpPopoverRef.current.contains(e.target as Node)) {
        setMcpPopoverOpen(false)
      }
      if (turnNoteRef.current && !turnNoteRef.current.contains(e.target as Node)) {
        setTurnNoteOpen(false)
      }
    }
    document.addEventListener('mousedown', onDocClick)
    return () => {
      document.removeEventListener('mousedown', onDocClick)
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current)
    }
  }, [])

  // Auto-resize textarea
  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`
  }, [text])

  // Slash command detection: matches `/query` at start or after whitespace before cursor without wiping existing input
  const slashMatch = useMemo(() => {
    const safeCaret = Math.min(Math.max(0, caretPos), text.length)
    const before = text.slice(0, safeCaret)
    const m = /(^|\s)\/([^\s/]*)$/.exec(before)
    if (!m) return null
    const start = m.index + m[1].length
    return {
      query: m[2].toLowerCase(),
      start,
      end: safeCaret
    }
  }, [text, caretPos])
  const slashQuery = slashMatch?.query ?? null

  const filteredSnippets = useMemo(() => {
    if (slashQuery === null) return []
    return snippets.filter(
      (s) =>
        s.command.toLowerCase().includes(`/${slashQuery}`) ||
        s.title.toLowerCase().includes(slashQuery)
    )
  }, [snippets, slashQuery])

  // @ preset & file detection: matches `@query` at start or after whitespace before cursor
  const atMatch = useMemo(() => {
    const safeCaret = Math.min(Math.max(0, caretPos), text.length)
    const before = text.slice(0, safeCaret)
    const m = /(^|\s)@([^\s@]*)$/.exec(before)
    if (!m) return null
    const start = m.index + m[1].length
    return {
      query: m[2].toLowerCase(),
      start,
      end: safeCaret
    }
  }, [text, caretPos])
  const atQuery = atMatch?.query ?? null

  const filteredPresets = useMemo(() => {
    if (atQuery === null) return []
    return [...presets]
      .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)))
      .filter(
        (p) =>
          p.name.toLowerCase().includes(atQuery) ||
          p.category.toLowerCase().includes(atQuery) ||
          p.description.toLowerCase().includes(atQuery)
      )
  }, [presets, atQuery])

  const filteredWorkFiles = useMemo(() => {
    if (atQuery === null || workFiles.length === 0) return []
    return workFiles
      .filter((f) => !atQuery || f.path.toLowerCase().includes(atQuery) || f.name.toLowerCase().includes(atQuery))
      .slice(0, 8)
  }, [workFiles, atQuery])

  type AtOption =
    | { kind: 'file'; file: { name: string; path: string; size?: number } }
    | { kind: 'preset'; preset: AssistantPreset }

  const atOptions = useMemo<AtOption[]>(() => {
    const list: AtOption[] = filteredWorkFiles.map((file) => ({ kind: 'file', file }))
    for (const preset of filteredPresets) {
      list.push({ kind: 'preset', preset })
    }
    return list
  }, [filteredWorkFiles, filteredPresets])

  const showSlashMenu = slashQuery !== null && filteredSnippets.length > 0
  const showAtMenu = !showSlashMenu && atQuery !== null && atOptions.length > 0

  useEffect(() => {
    setActiveMenuIndex(0)
  }, [slashQuery, atQuery])

  const stripAtToken = () => {
    if (!atMatch) return
    const next = text.slice(0, atMatch.start) + text.slice(atMatch.end)
    setText(next)
    setCaretPos(atMatch.start)
    requestAnimationFrame(() => {
      const el = textareaRef.current
      if (el) {
        el.focus()
        el.setSelectionRange(atMatch.start, atMatch.start)
      }
    })
  }

  const applySnippet = (snippet: SlashSnippet) => {
    if (slashMatch) {
      const next = text.slice(0, slashMatch.start) + snippet.content + text.slice(slashMatch.end)
      const nextCaret = slashMatch.start + snippet.content.length
      setText(next)
      setCaretPos(nextCaret)
      requestAnimationFrame(() => {
        const el = textareaRef.current
        if (el) {
          el.focus()
          el.setSelectionRange(nextCaret, nextCaret)
        }
      })
      return
    }
    setText((prev) => (prev.trim() ? `${prev.trimEnd()}\n${snippet.content}` : snippet.content))
    requestAnimationFrame(() => textareaRef.current?.focus())
  }

  const applyPreset = async (preset: AssistantPreset) => {
    const reqConvId = conversation.id
    setComposerError(null)
    try {
      stripAtToken()
      await applyPresetToConversation(reqConvId, preset, 'all')
      if (prevConvIdRef.current !== reqConvId) return
      setPresetNotice(`已应用预设：${preset.icon} ${preset.name}`)
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current)
      noticeTimerRef.current = window.setTimeout(() => setPresetNotice(null), 2200)
      textareaRef.current?.focus()
    } catch (err) {
      if (prevConvIdRef.current !== reqConvId) return
      setComposerError(err instanceof Error ? err.message : String(err))
    }
  }

  const applyWorkFile = async (relPath: string) => {
    const reqConvId = conversation.id
    const dir = convSettings.workDir?.trim()
    if (!dir) return
    setComposerError(null)
    stripAtToken()
    try {
      const res = await getBridge().readWorkspaceFile(dir, relPath)
      const att: Attachment = {
        id: uid(),
        name: res.path,
        type: 'file',
        mimeType: 'text/plain',
        size: res.size,
        extractedText: res.content
      }
      if (prevConvIdRef.current !== reqConvId) {
        const existing = attachmentsByConvRef.current.get(reqConvId) ?? []
        attachmentsByConvRef.current.set(reqConvId, [...existing, att])
        return
      }
      setAttachments((prev) => [...prev, att])
      setPresetNotice(`已引用工作区文件：${res.path}`)
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current)
      noticeTimerRef.current = window.setTimeout(() => setPresetNotice(null), 2200)
      textareaRef.current?.focus()
    } catch (err) {
      if (prevConvIdRef.current !== reqConvId) return
      setComposerError(formatFileParseError(relPath, err))
    }
  }

  const parseFiles = async (files: FileList | File[]) => {
    const arr = Array.from(files)
    if (arr.length === 0) return
    const reqConvId = conversation.id
    setParsingFiles(true)
    setComposerError(null)
    try {
      const bridge = getBridge()
      const parsed: Attachment[] = []
      const errors: string[] = []
      for (const file of arr) {
        try {
          const nativePath = isDesktopRuntime() ? bridge.getPathForFile(file) : ''
          if (nativePath && isDesktopRuntime()) {
            const att = await bridge.parseDroppedFile(nativePath)
            parsed.push(att)
          } else {
            const base64 = await fileToBase64(file)
            const att = await bridge.parsePastedFile(
              file.name || 'attachment',
              file.type || 'application/octet-stream',
              base64
            )
            parsed.push(att)
          }
        } catch (err) {
          errors.push(formatFileParseError(file.name || '附件', err))
        }
      }
      if (prevConvIdRef.current !== reqConvId) {
        if (parsed.length > 0) {
          const existing = attachmentsByConvRef.current.get(reqConvId) ?? []
          attachmentsByConvRef.current.set(reqConvId, [...existing, ...parsed])
        }
        return
      }
      if (parsed.length > 0) {
        setAttachments((prev) => [...prev, ...parsed])
      }
      if (errors.length > 0) {
        setComposerError(errors.join('；'))
      }
    } finally {
      if (prevConvIdRef.current === reqConvId) {
        setParsingFiles(false)
      }
    }
  }

  const handlePickAttachments = async () => {
    const reqConvId = conversation.id
    setParsingFiles(true)
    setComposerError(null)
    try {
      const picked = await getBridge().pickAndParseAttachments()
      if (!picked || picked.length === 0) return
      if (prevConvIdRef.current !== reqConvId) {
        const existing = attachmentsByConvRef.current.get(reqConvId) ?? []
        attachmentsByConvRef.current.set(reqConvId, [...existing, ...picked])
        return
      }
      setAttachments((prev) => [...prev, ...picked])
    } catch (err) {
      if (prevConvIdRef.current !== reqConvId) return
      setComposerError(formatFileParseError('附件', err))
    } finally {
      if (prevConvIdRef.current === reqConvId) {
        setParsingFiles(false)
      }
    }
  }

  const handlePaste = async (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files = e.clipboardData?.files
    if (files && files.length > 0) {
      e.preventDefault()
      await parseFiles(files)
      return
    }

    const pastedText = e.clipboardData?.getData('text/plain') || ''
    if (pastedText.length >= LONG_PASTE_CHAR_THRESHOLD) {
      e.preventDefault()
      const pasteIndex = attachments.filter((a) => a.name.startsWith('pasted-')).length + 1
      const id = uid()
      const byteSize = new TextEncoder().encode(pastedText).byteLength
      const att: Attachment = {
        id,
        name: `pasted-text-${pasteIndex}.txt`,
        type: 'file',
        mimeType: 'text/plain',
        size: byteSize,
        extractedText: pastedText
      }
      setAttachments((prev) => [...prev, att])
      setLongPasteUndo({
        attachmentId: id,
        text: pastedText,
        length: pastedText.length
      })
    }
  }

  const handleRevertLongPaste = () => {
    if (!longPasteUndo) return
    const { attachmentId, text: pasted } = longPasteUndo
    setAttachments((prev) => prev.filter((a) => a.id !== attachmentId))
    setText((prev) => {
      const el = textareaRef.current
      if (el && typeof el.selectionStart === 'number' && typeof el.selectionEnd === 'number') {
        const start = el.selectionStart
        const end = el.selectionEnd
        return prev.slice(0, start) + pasted + prev.slice(end)
      }
      return prev ? `${prev}\n${pasted}` : pasted
    })
    setLongPasteUndo(null)
    requestAnimationFrame(() => textareaRef.current?.focus())
  }

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    e.stopPropagation()
    setIsDragging(false)
    if (e.dataTransfer?.files?.length) {
      await parseFiles(e.dataTransfer.files)
    }
  }

  const handleSend = async () => {
    if (isStreaming || parsingFiles) return
    const trimmed = text.trim()
    if (!trimmed && attachments.length === 0) return

    setComposerError(null)
    const sentConvId = conversation.id
    const submittedText = text
    const submittedAttachments = [...attachments]
    const submittedLongPasteUndo = longPasteUndo
    const submittedTurnNote = turnNote.trim()
    const finalContent = quotedText
      ? `${quotedText
          .split('\n')
          .map((line) => `> ${line}`)
          .join('\n')}\n\n${trimmed}`
      : trimmed

    // Optimistically clear draft & attachments right away so typing a new message mid-send is never wiped
    draftsRef.current.set(sentConvId, '')
    attachmentsByConvRef.current.set(sentConvId, [])
    setText('')
    setCaretPos(0)
    setAttachments([])
    setLongPasteUndo(null)
    if (submittedTurnNote) {
      setTurnNoteOpen(false)
    }

    const restoreIfUntouched = () => {
      const curDraft = draftsRef.current.get(sentConvId) ?? ''
      const curAtts = attachmentsByConvRef.current.get(sentConvId) ?? []
      if (curDraft.length > 0 || curAtts.length > 0) return
      draftsRef.current.set(sentConvId, submittedText)
      attachmentsByConvRef.current.set(sentConvId, submittedAttachments)
      if (prevConvIdRef.current === sentConvId) {
        setText(submittedText)
        setCaretPos(submittedText.length)
        setAttachments(submittedAttachments)
        if (submittedLongPasteUndo) setLongPasteUndo(submittedLongPasteUndo)
      }
    }

    try {
      const res = await sendMessage(sentConvId, finalContent, submittedAttachments, {
        turnNote: submittedTurnNote || undefined,
        clearComposerOnSuccess: true
      })
      if (!res.ok) {
        restoreIfUntouched()
        if (!res.needsApiKey && prevConvIdRef.current === sentConvId) {
          setComposerError(res.error || '发送失败，请检查模型服务商配置与网络后重试')
        }
        return
      }
      if (
        submittedTurnNote &&
        (useAppStore.getState().turnNoteByConv[sentConvId]?.trim() ?? '') === submittedTurnNote
      ) {
        setTurnNote(sentConvId, '')
      }
      setQuotedText(null, sentConvId)
    } catch (err) {
      restoreIfUntouched()
      if (prevConvIdRef.current === sentConvId) {
        setComposerError(err instanceof Error ? err.message : String(err))
      }
    }
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return

    if (showSlashMenu) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setActiveMenuIndex((i) => (i + 1) % filteredSnippets.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setActiveMenuIndex((i) => (i - 1 + filteredSnippets.length) % filteredSnippets.length)
        return
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault()
        const target = filteredSnippets[activeMenuIndex]
        if (target) applySnippet(target)
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        if (slashMatch) {
          const next = text.slice(0, slashMatch.start) + text.slice(slashMatch.end)
          setText(next)
          setCaretPos(slashMatch.start)
        }
        return
      }
    }

    if (showAtMenu) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setActiveMenuIndex((i) => (i + 1) % atOptions.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setActiveMenuIndex((i) => (i - 1 + atOptions.length) % atOptions.length)
        return
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault()
        const target = atOptions[activeMenuIndex]
        if (target?.kind === 'file') void applyWorkFile(target.file.path)
        else if (target?.kind === 'preset') void applyPreset(target.preset)
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        stripAtToken()
        return
      }
    }

    if (e.key === 'Enter') {
      if (settings.sendWithEnter) {
        if (!e.shiftKey) {
          e.preventDefault()
          void handleSend()
        }
      } else if (e.ctrlKey || e.metaKey) {
        e.preventDefault()
        void handleSend()
      }
    }
  }

  const toggleKB = async (kbId: string) => {
    const next = selectedKbIds.includes(kbId)
      ? selectedKbIds.filter((id) => id !== kbId)
      : [...selectedKbIds, kbId]
    await updateConversationSettings(conversation.id, { kbIds: next })
  }

  const toggleMCP = async (serverId: string) => {
    const next = selectedMcpIds.includes(serverId)
      ? selectedMcpIds.filter((id) => id !== serverId)
      : [...selectedMcpIds, serverId]
    await updateConversationSettings(conversation.id, { mcpServerIds: next })
  }

  const canSend = (text.trim().length > 0 || attachments.length > 0) && !parsingFiles

  return (
    <div
      className="chatone-composer relative z-10 mx-auto w-full max-w-4xl px-4 pb-4 pt-2"
      onDragOver={(e) => {
        e.preventDefault()
        setIsDragging(true)
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node)) return
        setIsDragging(false)
      }}
      onDrop={(e) => void handleDrop(e)}
    >
      {/* Slash Snippet Autocomplete Menu */}
      {showSlashMenu && (
        <div className="absolute bottom-full left-4 right-4 mb-2 max-w-md rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 shadow-xl p-1.5 z-40">
          <div className="flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium text-zinc-400">
            <Slash className="h-3 w-3" />
            <span>快捷指令 (↑↓ 选择，Enter 插入)</span>
          </div>
          {filteredSnippets.map((snip, idx) => (
            <button
              key={snip.id}
              type="button"
              onClick={() => applySnippet(snip)}
              className={cn(
                'flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left text-xs transition-colors',
                idx === activeMenuIndex
                  ? 'bg-teal-500/12 text-teal-900 dark:bg-teal-500/20 dark:text-teal-100'
                  : 'text-[var(--text-primary)] hover:bg-[var(--bg-muted)]'
              )}
            >
              <span className="font-mono font-semibold text-teal-700 dark:text-teal-400">
                {snip.command}
              </span>
              <span className="truncate text-zinc-500 dark:text-zinc-400">{snip.title}</span>
            </button>
          ))}
        </div>
      )}

      {/* @ Preset & Work File Quick Picker */}
      {showAtMenu && (
        <div className="absolute bottom-full left-4 right-4 mb-2 max-w-md max-h-[min(18rem,45vh)] overflow-y-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-xl p-1.5 z-40">
          <div className="flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium text-[var(--text-muted)]">
            <AtSign className="h-3 w-3" />
            <span>
              {filteredWorkFiles.length > 0 ? '引用工作区文件或切换预设' : '快速切换助手预设'}
            </span>
          </div>
          {atOptions.map((opt, idx) =>
            opt.kind === 'file' ? (
              <button
                key={`file-${opt.file.path}`}
                type="button"
                onClick={() => void applyWorkFile(opt.file.path)}
                className={cn(
                  'flex w-full items-center justify-between gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs transition-colors',
                  idx === activeMenuIndex
                    ? 'chatone-accent-pill border'
                    : 'text-[var(--text-primary)] hover:bg-[var(--bg-muted)]'
                )}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <FileText className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
                  <span className="truncate font-mono text-[11px]">{opt.file.path}</span>
                </div>
                {typeof opt.file.size === 'number' && (
                  <span className="shrink-0 text-[10px] text-[var(--text-muted)]">
                    {formatBytes(opt.file.size)}
                  </span>
                )}
              </button>
            ) : (
              <button
                key={opt.preset.id}
                type="button"
                onClick={() => void applyPreset(opt.preset)}
                className={cn(
                  'flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs transition-colors',
                  idx === activeMenuIndex
                    ? 'chatone-accent-pill border'
                    : 'text-[var(--text-primary)] hover:bg-[var(--bg-muted)]'
                )}
              >
                <span className="text-base leading-none mt-0.5">{opt.preset.icon}</span>
                <div className="min-w-0 flex-1">
                  <div className="font-medium truncate">{opt.preset.name}</div>
                  <div className="text-[11px] text-[var(--text-muted)] truncate">
                    {opt.preset.description}
                  </div>
                </div>
              </button>
            )
          )}
        </div>
      )}

      {presetNotice && (
        <div className="mb-2 inline-flex items-center gap-1.5 rounded-full bg-teal-600/10 dark:bg-teal-400/15 border border-teal-600/25 dark:border-teal-400/30 px-3 py-1 text-xs text-teal-800 dark:text-teal-200">
          <Check className="h-3.5 w-3.5" />
          <span>{presetNotice}</span>
        </div>
      )}

      {longPasteUndo && (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-teal-600/25 dark:border-teal-400/30 bg-teal-600/[0.07] dark:bg-teal-400/10 px-3 py-1.5 text-xs text-teal-900 dark:text-teal-100">
          <span>
            已将 {longPasteUndo.length.toLocaleString()} 字长文本自动转为 <code className="font-mono">.txt</code> 附件
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleRevertLongPaste}
              className="rounded-lg border border-teal-600/30 dark:border-teal-400/30 bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] font-medium text-teal-800 dark:text-teal-200 hover:bg-teal-600/10"
            >
              改为文本粘贴
            </button>
            <button
              type="button"
              onClick={() => setLongPasteUndo(null)}
              className="rounded p-0.5 text-teal-700/70 hover:bg-teal-600/10 dark:text-teal-300/70"
              title="关闭提示"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {composerError && (
        <div className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-red-200 dark:border-red-500/30 bg-red-50/90 dark:bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300">
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="h-4 w-4 flex-shrink-0" />
            <span className="break-words">{composerError}</span>
          </div>
          <button
            type="button"
            onClick={() => setComposerError(null)}
            className="rounded p-0.5 hover:bg-red-100 dark:hover:bg-red-500/20"
            title="关闭提示"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Quick Replies Bar */}
      {convSettings.quickReplies && convSettings.quickReplies.length > 0 && (
        <div className="mb-2 space-y-1">
          <div className="flex items-center justify-between gap-2 px-1">
            <button
              type="button"
              onClick={() => setQuickRepliesCollapsed((v) => !v)}
              className="inline-flex items-center gap-1 text-[10px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            >
              {quickRepliesCollapsed ? (
                <ChevronDown className="h-3 w-3" />
              ) : (
                <ChevronUp className="h-3 w-3" />
              )}
              <span>快捷胶囊 ({convSettings.quickReplies.length})</span>
            </button>

            {!quickRepliesCollapsed && (
              <button
                type="button"
                onClick={() =>
                  void updateSettings({ quickReplyDirectSend: !settings.quickReplyDirectSend })
                }
                title="全局开关：切换点击快捷胶囊后的行为（对所有对话生效）"
                className={cn(
                  'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium transition-colors',
                  settings.quickReplyDirectSend
                    ? 'bg-teal-600/12 text-teal-800 dark:bg-teal-400/15 dark:text-teal-200'
                    : 'text-[var(--text-muted)] hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]'
                )}
              >
                <Send className="h-2.5 w-2.5" />
                <span>{settings.quickReplyDirectSend ? '点击直接发送（全局）' : '点击填入输入框（全局）'}</span>
              </button>
            )}
          </div>

          {!quickRepliesCollapsed && (
            <div className="flex max-w-full overflow-x-auto flex-nowrap items-center gap-1.5 pb-0.5">
              {convSettings.quickReplies.map((reply, idx) => (
                <button
                  key={`${idx}-${reply}`}
                  type="button"
                  onClick={() => {
                    if (settings.quickReplyDirectSend) {
                      if (isStreaming || parsingFiles) return
                      const sentConvId = conversation.id
                      const currentTurnNote = turnNote.trim()
                      void sendMessage(sentConvId, reply, [], {
                        turnNote: currentTurnNote || undefined
                      })
                        .then((res) => {
                          if (!res.ok) {
                            if (!res.needsApiKey && prevConvIdRef.current === sentConvId) {
                              setComposerError(res.error || '发送失败')
                            }
                            return
                          }
                          if (currentTurnNote) {
                            setTurnNote(sentConvId, '')
                            if (prevConvIdRef.current === sentConvId) {
                              setTurnNoteOpen(false)
                            }
                          }
                        })
                        .catch((err) => {
                          if (prevConvIdRef.current === sentConvId) {
                            setComposerError(err instanceof Error ? err.message : String(err))
                          }
                        })
                      return
                    }
                    setText((prev) => {
                      const next = prev.trim() ? `${prev.trimEnd()} ${reply}` : reply
                      setCaretPos(next.length)
                      return next
                    })
                    textareaRef.current?.focus()
                  }}
                  title={settings.quickReplyDirectSend ? '点击直接发送' : '点击填入输入框'}
                  className="shrink-0 whitespace-nowrap rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1 text-[11px] font-medium text-[var(--text-secondary)] shadow-2xs transition-colors hover:border-[var(--accent)]/50 hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]"
                >
                  {reply}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Active Burn-After-Send Turn Note Indicator */}
      {turnNote.trim() && (
        <div className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-amber-400/40 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-800 dark:text-amber-200">
          <div className="flex min-w-0 items-center gap-1.5">
            <StickyNote className="h-3.5 w-3.5 shrink-0" />
            <span className="font-medium shrink-0">本轮临时叮嘱（发送后自动清除）：</span>
            <span className="truncate">{turnNote.trim()}</span>
          </div>
          <button
            type="button"
            onClick={() => setTurnNote(conversation.id, '')}
            className="shrink-0 rounded p-0.5 hover:bg-amber-500/20"
            title="清除本轮叮嘱"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      <div
        className={cn(
          'chatone-composer-dock relative rounded-2xl transition-all',
          isDragging
            ? 'border-teal-600 ring-2 ring-teal-500/25'
            : 'focus-within:border-teal-600/60 dark:focus-within:border-teal-400/50 focus-within:ring-2 focus-within:ring-teal-500/10'
        )}
      >
        {isDragging && (
          <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-2xl bg-teal-50/90 dark:bg-teal-950/80 text-xs font-medium text-teal-800 dark:text-teal-200">
            松开鼠标即可添加文件或图片作为附件
          </div>
        )}

        {/* Quoted Text Bar */}
        {quotedText && (
          <div className="flex items-start justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 px-3.5 py-2 rounded-t-2xl">
            <div className="flex items-start gap-2 min-w-0 text-xs text-[var(--text-secondary)]">
              <Quote className="h-3.5 w-3.5 mt-0.5 flex-shrink-0 text-teal-600 dark:text-teal-400" />
              <span className="line-clamp-2 break-words">{quotedText}</span>
            </div>
            <button
              type="button"
              onClick={() => setQuotedText(null, conversation.id)}
              className="rounded p-0.5 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
              title="取消引用"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Attachment Preview Strip */}
        {attachments.length > 0 && (
          <div className="flex max-h-24 overflow-y-auto flex-wrap gap-2 border-b border-zinc-200/70 dark:border-white/[0.06] px-3.5 py-2">
            {attachments.map((att) => (
              <div
                key={att.id}
                className="group relative flex items-center gap-2 rounded-xl border border-zinc-200 dark:border-white/10 bg-zinc-50 dark:bg-white/[0.04] pr-7 pl-2 py-1.5 text-xs"
              >
                {att.type === 'image' && att.dataUrl ? (
                  <img
                    src={att.dataUrl}
                    alt={att.name}
                    className="h-8 w-8 rounded-md object-cover"
                  />
                ) : (
                  <FileText className="h-4 w-4 text-teal-600 dark:text-teal-400 flex-shrink-0" />
                )}
                <div className="min-w-0">
                  <div className="max-w-[140px] truncate font-medium text-zinc-700 dark:text-zinc-200">
                    {att.name}
                  </div>
                  <div className="text-[10px] text-zinc-400">{formatBytes(att.size)}</div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setAttachments((prev) => prev.filter((a) => a.id !== att.id))
                    if (longPasteUndo?.attachmentId === att.id) {
                      setLongPasteUndo(null)
                    }
                  }}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-full p-0.5 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-800 dark:hover:bg-white/10 dark:hover:text-zinc-100"
                  title="移除附件"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Textarea */}
        <textarea
          ref={textareaRef}
          rows={2}
          value={text}
          onChange={(e) => {
            const val = e.target.value
            draftsRef.current.set(conversation.id, val)
            setText(val)
            setCaretPos(e.target.selectionStart ?? val.length)
          }}
          onClick={(e) => setCaretPos(e.currentTarget.selectionStart ?? e.currentTarget.value.length)}
          onKeyUp={(e) => setCaretPos(e.currentTarget.selectionStart ?? e.currentTarget.value.length)}
          onKeyDown={handleKeyDown}
          onPaste={(e) => void handlePaste(e)}
          placeholder={
            isCompactScreen
              ? '输入消息... (/ 指令，@ 文件/预设)'
              : settings.sendWithEnter
                ? '输入消息... (Enter 发送，Shift+Enter 换行，/ 指令，@ 预设，支持粘贴或拖拽文件)'
                : '输入消息... (Ctrl+Enter 发送，/ 指令，@ 预设，支持粘贴或拖拽文件)'
          }
          className="w-full resize-none bg-transparent px-4 pt-3 pb-2 text-[14px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none max-h-[min(220px,28vh)]"
        />

        {/* Bottom Toolbar */}
        <div className="flex items-end justify-between gap-2 px-3 pb-2.5 pt-1">
          <div className="flex min-w-0 flex-wrap items-center gap-1">
            {/* Attach File */}
            <button
              type="button"
              onClick={() => void handlePickAttachments()}
              disabled={parsingFiles}
              title="上传文件或图片"
              className="flex shrink-0 items-center gap-1 rounded-lg px-2 py-1.5 text-xs text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 disabled:opacity-50 dark:text-zinc-400 dark:hover:bg-white/[0.06] dark:hover:text-zinc-200 transition-colors"
            >
              <Paperclip className="h-4 w-4" />
            </button>

            {/* Thinking Toggle */}
            <button
              type="button"
              onClick={() =>
                void updateConversationSettings(conversation.id, {
                  enableThinking: !convSettings.enableThinking
                })
              }
              title="开启/关闭深度思考 (Thinking)"
              className={cn(
                'flex shrink-0 whitespace-nowrap items-center gap-1 rounded-full px-2 @sm:px-2.5 py-1 text-xs font-medium transition-colors',
                convSettings.enableThinking
                  ? 'chatone-accent-pill border'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-muted)]'
              )}
            >
              <Brain className="h-3.5 w-3.5 shrink-0" />
              <span>思考</span>
            </button>

            {/* Web Search Toggle */}
            <button
              type="button"
              onClick={() =>
                void updateConversationSettings(conversation.id, {
                  enableSearch: !convSettings.enableSearch
                })
              }
              title="开启/关闭联网搜索"
              className={cn(
                'flex shrink-0 whitespace-nowrap items-center gap-1 rounded-lg px-2 @sm:px-2.5 py-1 text-xs font-medium transition-colors',
                convSettings.enableSearch
                  ? 'bg-sky-50 text-sky-700 ring-1 ring-sky-200 dark:bg-sky-500/15 dark:text-sky-300 dark:ring-sky-500/30'
                  : 'text-zinc-500 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-white/[0.06]'
              )}
            >
              <Globe className="h-3.5 w-3.5 shrink-0" />
              <span>联网</span>
            </button>

            {/* KB Multi-select Popover */}
            <div className="relative" ref={kbPopoverRef}>
              <button
                type="button"
                onClick={() => setKbPopoverOpen((v) => !v)}
                title="关联知识库"
                className={cn(
                  'flex shrink-0 whitespace-nowrap items-center gap-1 rounded-lg px-2 @sm:px-2.5 py-1 text-xs font-medium transition-colors',
                  selectedKbIds.length > 0
                    ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:ring-emerald-500/30'
                    : 'text-zinc-500 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-white/[0.06]'
                )}
              >
                <BookOpen className="h-3.5 w-3.5 shrink-0" />
                <span>知识库{selectedKbIds.length > 0 ? ` (${selectedKbIds.length})` : ''}</span>
              </button>

              {kbPopoverOpen && (
                <div className="max-md:fixed max-md:inset-x-3 max-md:bottom-36 md:absolute md:bottom-9 md:left-0 z-40 md:w-64 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 shadow-xl p-1.5">
                  <div className="px-2.5 py-1 text-[11px] font-medium text-zinc-400">
                    选择要检索的知识库
                  </div>
                  {knowledgeBases.length === 0 ? (
                    <div className="px-3 py-3 text-center text-xs text-zinc-400">
                      暂无知识库，请先在左侧「知识库」中创建
                    </div>
                  ) : (
                    <div className="max-h-56 overflow-y-auto space-y-0.5">
                      {knowledgeBases.map((kb) => {
                        const checked = selectedKbIds.includes(kb.id)
                        return (
                          <button
                            key={kb.id}
                            type="button"
                            onClick={() => void toggleKB(kb.id)}
                            className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs hover:bg-zinc-100 dark:hover:bg-zinc-800"
                          >
                            <div className="min-w-0">
                              <div className="truncate font-medium text-zinc-800 dark:text-zinc-100">
                                {kb.name}
                              </div>
                              <div className="text-[10px] text-zinc-400">
                                {kb.documents.length} 篇文档 · {kb.chunks.length} 分片
                              </div>
                            </div>
                            <span
                              className={cn(
                                'flex h-4 w-4 flex-shrink-0 items-center justify-center rounded border',
                                checked
                                  ? 'border-emerald-500 bg-emerald-500 text-white'
                                  : 'border-zinc-300 dark:border-zinc-600'
                              )}
                            >
                              {checked && <Check className="h-3 w-3" />}
                            </span>
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* MCP Multi-select Popover */}
            <div className="relative" ref={mcpPopoverRef}>
              <button
                type="button"
                onClick={() => setMcpPopoverOpen((v) => !v)}
                title="启用 MCP 工具服务"
                className={cn(
                  'flex shrink-0 whitespace-nowrap items-center gap-1 rounded-lg px-2 @sm:px-2.5 py-1 text-xs font-medium transition-colors',
                  selectedMcpIds.length > 0
                    ? 'bg-amber-50 text-amber-700 ring-1 ring-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:ring-amber-500/30'
                    : 'text-zinc-500 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-white/[0.06]'
                )}
              >
                <Plug className="h-3.5 w-3.5 shrink-0" />
                <span>MCP{selectedMcpIds.length > 0 ? ` (${selectedMcpIds.length})` : ''}</span>
              </button>

              {mcpPopoverOpen && (
                <div className="max-md:fixed max-md:inset-x-3 max-md:bottom-36 md:absolute md:bottom-9 md:left-0 z-40 md:w-64 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 shadow-xl p-1.5">
                  <div className="px-2.5 py-1 text-[11px] font-medium text-zinc-400">
                    选择本次对话可用的 MCP 服务
                  </div>
                  {mcpServers.length === 0 ? (
                    <div className="px-3 py-3 text-center text-xs text-zinc-400">
                      暂无 MCP 服务，请先在「MCP 工具」中配置
                    </div>
                  ) : (
                    <div className="max-h-56 overflow-y-auto space-y-0.5">
                      {mcpServers.map((srv) => {
                        const checked = selectedMcpIds.includes(srv.id)
                        const status = mcpStatuses[srv.id]
                        return (
                          <button
                            key={srv.id}
                            type="button"
                            onClick={() => void toggleMCP(srv.id)}
                            className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs hover:bg-zinc-100 dark:hover:bg-zinc-800"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span
                                className={cn(
                                  'h-2 w-2 rounded-full flex-shrink-0',
                                  status?.connected ? 'bg-emerald-500' : 'bg-zinc-300 dark:bg-zinc-600'
                                )}
                              />
                              <div className="min-w-0">
                                <div className="truncate font-medium text-zinc-800 dark:text-zinc-100">
                                  {srv.name}
                                </div>
                                <div className="text-[10px] text-zinc-400">
                                  {status?.connected
                                    ? `${status.tools.length} 个工具可用`
                                    : '未连接'}
                                </div>
                              </div>
                            </div>
                            <span
                              className={cn(
                                'flex h-4 w-4 flex-shrink-0 items-center justify-center rounded border',
                                checked
                                  ? 'border-teal-600 bg-teal-600 text-white'
                                  : 'border-zinc-300 dark:border-zinc-600'
                              )}
                            >
                              {checked && <Check className="h-3 w-3" />}
                            </span>
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Burn-after-send Turn Note Popover */}
            <div className="relative" ref={turnNoteRef}>
              <button
                type="button"
                onClick={() => setTurnNoteOpen((v) => !v)}
                title="本轮临时叮嘱（仅对下一条回复生效，发送后自动清除）"
                className={cn(
                  'flex shrink-0 whitespace-nowrap items-center gap-1 rounded-lg px-2 @sm:px-2.5 py-1 text-xs font-medium transition-colors',
                  turnNote.trim()
                    ? 'bg-amber-500/15 text-amber-700 ring-1 ring-amber-400/40 dark:text-amber-300'
                    : 'text-zinc-500 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-white/[0.06]'
                )}
              >
                <StickyNote className="h-3.5 w-3.5 shrink-0" />
                <span>叮嘱</span>
              </button>

              {turnNoteOpen && (
                <div className="max-md:fixed max-md:inset-x-3 max-md:bottom-36 md:absolute md:bottom-9 md:left-0 z-40 md:w-[19rem] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 shadow-xl space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[var(--text-primary)]">
                      本轮临时叮嘱（阅后即焚）
                    </span>
                    {turnNote.trim() && (
                      <button
                        type="button"
                        onClick={() => setTurnNote(conversation.id, '')}
                        className="text-[10px] text-[var(--text-muted)] hover:text-rose-600"
                      >
                        清空
                      </button>
                    )}
                  </div>
                  <p className="text-[10px] leading-relaxed text-[var(--text-muted)]">
                    仅附加在下一轮请求中，发送后自动清空，不污染历史记录与预设。
                  </p>
                  <div className="flex flex-wrap gap-1">
                    {TURN_NOTE_QUICK_PILLS.map((pill) => {
                      const active = turnNote.includes(pill)
                      return (
                        <button
                          key={pill}
                          type="button"
                          onClick={() => {
                            if (active) return
                            setTurnNote(
                              conversation.id,
                              turnNote.trim() ? `${turnNote.trim()}；${pill}` : pill
                            )
                          }}
                          className={cn(
                            'rounded-full border px-2 py-0.5 text-[10px] transition-colors',
                            active
                              ? 'border-amber-500/50 bg-amber-500/15 text-amber-800 dark:text-amber-200'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 text-[var(--text-secondary)] hover:border-amber-500/40'
                          )}
                        >
                          + {pill}
                        </button>
                      )
                    })}
                  </div>
                  <textarea
                    rows={2}
                    value={turnNote}
                    onChange={(e) => setTurnNote(conversation.id, e.target.value)}
                    placeholder="例如：这一轮只给方案对比，不要贴大段代码..."
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 px-2.5 py-1.5 text-xs outline-none focus:border-amber-500"
                  />
                </div>
              )}
            </div>

            {/* Work Folder Toggle */}
            <button
              type="button"
              onClick={() => setWorkPanelOpen(!workPanelOpen)}
              title="打开/关闭本地工作区面板"
              className={cn(
                'flex shrink-0 whitespace-nowrap items-center gap-1 rounded-full px-2 @sm:px-2.5 py-1 text-xs font-medium transition-colors',
                workPanelOpen || convSettings.workDir
                  ? 'bg-teal-600/12 text-teal-800 ring-1 ring-teal-600/25 dark:bg-teal-400/15 dark:text-teal-200 dark:ring-teal-400/30'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-muted)]'
              )}
            >
              <FolderOpen className="h-3.5 w-3.5 shrink-0" />
              <span>工作区</span>
            </button>
          </div>

          {/* Send / Stop Button */}
          <div className="flex shrink-0 items-center gap-2">
            {isStreaming ? (
              <button
                type="button"
                onClick={() => void stopStreaming(conversation.id)}
                title="停止生成"
                className="flex shrink-0 whitespace-nowrap h-8 items-center gap-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 px-3 text-xs font-medium text-white shadow-xs transition-colors"
              >
                <Square className="h-3 w-3 fill-current" />
                <span>停止</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={!canSend}
                onClick={() => void handleSend()}
                title="发送消息"
                className={cn(
                  'flex h-8 w-8 items-center justify-center rounded-xl transition-all',
                  canSend
                    ? 'chatone-btn-primary'
                    : 'bg-[var(--bg-muted)] text-stone-400 dark:text-zinc-600 cursor-not-allowed'
                )}
              >
                <ArrowUp className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
