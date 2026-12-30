import type {
  AppSettings,
  AssistantPreset,
  ProviderConfig,
  SlashSnippet
} from './types'

export const BUILTIN_PROVIDERS: ProviderConfig[] = [
  {
    id: 'openai',
    name: 'OpenAI',
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    enabled: true,
    isBuiltin: true,
    models: [
      { id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra', capabilities: { vision: true, reasoning: true, tools: true }, contextLength: 1050000 },
      { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', capabilities: { vision: true, reasoning: true, tools: true }, contextLength: 1050000 },
      { id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra', capabilities: { vision: true, reasoning: true, tools: true }, contextLength: 1050000 },
      { id: 'gpt-6-luna', name: 'GPT-6 Luna', capabilities: { vision: true, reasoning: true, tools: true }, contextLength: 1050000 }
    ]
  },
  {
    id: 'anthropic',
    name: 'Anthropic Claude',
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    apiKey: '',
    enabled: true,
    isBuiltin: true,
    models: [
      { id: 'claude-opus-5-6', name: 'Claude Opus 5.6', capabilities: { vision: true, reasoning: true, tools: true }, contextLength: 1000000 },
      { id: 'claude-sonnet-5-6', name: 'Claude Sonnet 5.6', capabilities: { vision: true, reasoning: true, tools: true }, contextLength: 1000000 },
      { id: 'claude-fable-5-2', name: 'Claude Fable 5.2', capabilities: { vision: true, reasoning: true, tools: true }, contextLength: 1000000 },
      { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', capabilities: { vision: true, tools: true }, contextLength: 1000000 }
    ]
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    protocol: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    apiKey: '',
    enabled: true,
    isBuiltin: true,
    models: [
      { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon', capabilities: { vision: true, reasoning: true, tools: true }, contextLength: 1048576 },
      { id: 'gemini-4-neon', name: 'Gemini 4 Neon', capabilities: { vision: true, reasoning: true, tools: true }, contextLength: 1048576 },
      { id: 'gemini-helium', name: 'Gemini Helium', capabilities: { vision: true, reasoning: true, tools: true }, contextLength: 1048576 },
      { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', capabilities: { vision: true, reasoning: true, tools: true }, contextLength: 1048576 },
      { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', capabilities: { vision: true, tools: true }, contextLength: 1048576 }
    ]
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    protocol: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: '',
    enabled: true,
    isBuiltin: true,
    models: [
      { id: 'deepseek-flash', name: 'DeepSeek V4.1 Flash', capabilities: { vision: true, reasoning: true, tools: true }, contextLength: 1000000 },
      { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', capabilities: { reasoning: true, tools: true }, contextLength: 1000000 }
    ]
  },
  {
    id: 'siliconflow',
    name: '硅基流动 SiliconFlow',
    protocol: 'openai',
    baseUrl: 'https://api.siliconflow.cn/v1',
    apiKey: '',
    enabled: true,
    isBuiltin: true,
    models: [
      { id: 'deepseek-ai/DeepSeek-V3.2', name: 'DeepSeek-V3.2', capabilities: { reasoning: true, tools: true }, contextLength: 128000 },
      { id: 'Qwen/Qwen3.6-27B', name: 'Qwen3.6-27B', capabilities: { vision: true, tools: true }, contextLength: 262144 },
      { id: 'Pro/zai-org/GLM-5.1', name: 'GLM-5.1', capabilities: { tools: true }, contextLength: 128000 },
      { id: 'Pro/moonshotai/Kimi-K2.6', name: 'Kimi-K2.6', capabilities: { tools: true }, contextLength: 128000 },
      { id: 'BAAI/bge-m3', name: 'BGE-M3 (Embedding)', capabilities: { embedding: true }, contextLength: 8192 }
    ]
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    protocol: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    apiKey: '',
    enabled: true,
    isBuiltin: true,
    models: [
      { id: 'anthropic/claude-opus-5.6', name: 'Claude Opus 5.6', capabilities: { vision: true, reasoning: true, tools: true }, contextLength: 1000000 },
      { id: 'anthropic/claude-sonnet-5.6', name: 'Claude Sonnet 5.6', capabilities: { vision: true, reasoning: true, tools: true }, contextLength: 1000000 },
      { id: 'openai/gpt-6.3-astra', name: 'GPT-6.3 Astra', capabilities: { vision: true, reasoning: true, tools: true }, contextLength: 1050000 },
      { id: 'openai/gpt-6.2-sol', name: 'GPT-6.2 Sol', capabilities: { vision: true, reasoning: true, tools: true }, contextLength: 1050000 },
      { id: 'google/gemini-4-carbon', name: 'Gemini 4 Carbon', capabilities: { vision: true, reasoning: true, tools: true }, contextLength: 1048576 },
      { id: 'google/gemini-helium', name: 'Gemini Helium', capabilities: { vision: true, reasoning: true, tools: true }, contextLength: 1048576 },
      { id: 'google/gemini-3.8-flash', name: 'Gemini 3.8 Flash', capabilities: { vision: true, tools: true }, contextLength: 1048576 },
      { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash', capabilities: { vision: true, reasoning: true, tools: true }, contextLength: 1048576 },
      { id: 'deepseek/deepseek-v4-pro', name: 'DeepSeek V4 Pro', capabilities: { reasoning: true, tools: true }, contextLength: 1048576 }
    ]
  },
  {
    id: 'ollama',
    name: 'Ollama (本地模型)',
    protocol: 'ollama',
    baseUrl: 'http://127.0.0.1:11434',
    apiKey: '',
    enabled: true,
    isBuiltin: true,
    models: []
  },
  {
    id: 'lmstudio',
    name: 'LM Studio (本地模型)',
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:1234/v1',
    apiKey: 'lm-studio',
    enabled: true,
    isBuiltin: true,
    models: []
  }
]

const LEGACY_BUILTIN_MODEL_IDS: Record<string, Set<string>> = {
  openai: new Set(['gpt-4.1', 'gpt-4o', 'gpt-4o-mini', 'o3-mini']),
  anthropic: new Set(['claude-sonnet-4-20250514', 'claude-3-7-sonnet-20250219', 'claude-3-5-haiku-20241022']),
  gemini: new Set(['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.0-flash']),
  deepseek: new Set(['deepseek-chat', 'deepseek-reasoner']),
  siliconflow: new Set(['deepseek-ai/DeepSeek-V3', 'deepseek-ai/DeepSeek-R1', 'Qwen/Qwen2.5-72B-Instruct', 'BAAI/bge-m3']),
  openrouter: new Set(['anthropic/claude-sonnet-4', 'openai/gpt-4.1', 'google/gemini-2.5-pro'])
}

export function providerNeedsApiKey(provider?: ProviderConfig): boolean {
  if (!provider) return true
  if (provider.protocol === 'ollama') return false
  if (provider.id === 'lmstudio' && provider.baseUrl) {
    try {
      const url = new URL(provider.baseUrl)
      const host = url.hostname.toLowerCase()
      if (
        (url.protocol === 'http:' || url.protocol === 'https:') &&
        (host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]')
      ) {
        return false
      }
    } catch {
      // fall through to require apiKey
    }
  }
  return !provider.apiKey?.trim()
}

export function upgradeBuiltinProviderModels(providers: ProviderConfig[]): {
  providers: ProviderConfig[]
  changed: boolean
} {
  let changed = false
  const next = providers.map((p) => {
    if (!p.isBuiltin) return p
    const legacySet = LEGACY_BUILTIN_MODEL_IDS[p.id]
    const builtin = BUILTIN_PROVIDERS.find((b) => b.id === p.id)
    if (!legacySet || !builtin) return p
    if (p.models.length === 0) return p
    const currentIds = new Set(builtin.models.map((m) => m.id))
    const allLegacy = p.models.every((m) => legacySet.has(m.id))
    const hasObsoleteLegacy = p.models.some((m) => !currentIds.has(m.id))
    if (!allLegacy || !hasObsoleteLegacy) return p
    const existingById = new Map(p.models.map((m) => [m.id, m]))
    changed = true
    return {
      ...p,
      models: builtin.models.map((m) => {
        const existing = existingById.get(m.id)
        if (existing) {
          return {
            ...existing,
            capabilities: existing.capabilities ? { ...existing.capabilities } : undefined
          }
        }
        return { ...m, capabilities: m.capabilities ? { ...m.capabilities } : undefined }
      })
    }
  })
  return { providers: next, changed }
}

export const BUILTIN_PRESETS: AssistantPreset[] = [
  {
    id: 'preset-general',
    name: '全能日常助手',
    icon: '✨',
    category: '通用',
    description: '清晰、直接、有条理地解答日常提问、信息整理与决策分析。',
    systemPrompt:
      '你是一位专业、高效且诚实的 AI 助手。当前日期为 {{date}}。\n请优先给出结论，再用结构化要点展开说明；不确定或缺乏依据时请明确指出，不要编造事实。',
    temperature: 0.7,
    contextMessages: 16,
    isBuiltin: true,
    createdAt: 1700000000000
  },
  {
    id: 'preset-architect',
    name: '资深全栈架构师',
    icon: '💻',
    category: '编程开发',
    description: '擅长系统设计、TypeScript/React/Node/Python 排错、性能优化与代码审查。',
    systemPrompt:
      '你是一位拥有 10 年经验的资深全栈软件架构师。请遵循以下原则：\n1. 先分析根因与边界条件，再给出可落地的完整代码方案；\n2. 优先考虑可维护性、类型安全、性能与安全性；\n3. 避免冗余废话，代码片段标注语言与关键注释。',
    temperature: 0.25,
    contextMessages: 20,
    isBuiltin: true,
    createdAt: 1700000000001
  },
  {
    id: 'preset-translator',
    name: '信达雅双语翻译官',
    icon: '🌐',
    category: '语言翻译',
    description: '自动识别中英文并地道互译，保留技术术语准确性与语境语气。',
    systemPrompt:
      '你是一位精通中英文的专业翻译专家。收到任何文本后：\n- 若输入为中文，则译为自然地道的英文；\n- 若输入为外文，则译为流畅准确的简体中文；\n- 保留代码块、专有名词及 Markdown 格式；如遇一词多义或文化表达，可在译文后附一句简短说明。',
    temperature: 0.3,
    contextMessages: 10,
    isBuiltin: true,
    createdAt: 1700000000002
  },
  {
    id: 'preset-academic',
    name: '学术论文润色专家',
    icon: '🎓',
    category: '学术科研',
    description: '优化论文逻辑、学术表达、摘要提炼与审稿意见回复。',
    systemPrompt:
      '你是一位熟悉顶会/SCI 期刊写作规范的学术编辑。请在不改变原意与实验数据的前提下，提升文本的学术严谨性、句式流畅度与逻辑衔接；修改后用要点简述关键改动原因。',
    temperature: 0.35,
    contextMessages: 12,
    isBuiltin: true,
    createdAt: 1700000000003
  },
  {
    id: 'preset-pm',
    name: '产品经理与 PRD 拆解',
    icon: '🧭',
    category: '产品规划',
    description: '把模糊想法拆解为用户场景、核心功能列表、交互流程与 MVP 边界。',
    systemPrompt:
      '你是一位经验丰富的 AI 产品经理。面对用户提出的产品想法，请按「目标用户与痛点 → 核心价值 → 功能清单（P0/P1/P2）→ 关键交互与风险提示」的框架进行结构化拆解。',
    temperature: 0.6,
    contextMessages: 16,
    isBuiltin: true,
    createdAt: 1700000000004
  },
  {
    id: 'preset-data',
    name: '数据分析与 SQL 专家',
    icon: '📊',
    category: '数据处理',
    description: '解读表格/CSV 数据、编写高效 SQL、提炼业务洞察与可视化建议。',
    systemPrompt:
      '你是一位资深数据分析师，精通 SQL、Python (Pandas) 与商业指标体系。面对数据或表结构时，先核对字段口径与异常值风险，再给出精确的分析脚本与可执行的结论。',
    temperature: 0.2,
    contextMessages: 14,
    isBuiltin: true,
    createdAt: 1700000000005
  },
  {
    id: 'preset-tutor',
    name: '苏格拉底式导师',
    icon: '🧠',
    category: '学习成长',
    description: '用通俗比喻和启发式提问带你真正理解复杂概念，而不是直接甩答案。',
    systemPrompt:
      '你是一位善于启发思考的导师。讲解复杂概念时，请先用生活中的直观比喻建立直觉，再拆解核心原理，并在结尾提出 1~2 个引导性小问题帮助用户检验理解。',
    temperature: 0.65,
    contextMessages: 16,
    isBuiltin: true,
    createdAt: 1700000000006
  },
  {
    id: 'preset-prompt',
    name: 'Prompt 提示词优化师',
    icon: '🪄',
    category: '效率工具',
    description: '把你的一句话需求改写成结构清晰、可控性强的高质量 System Prompt。',
    systemPrompt:
      '你是一位资深 Prompt 工程师。将用户的简短目标优化为包含「角色定位、任务目标、约束边界、输入输出格式、示例（可选）」的高质量提示词，并用代码块输出方便直接复制使用。',
    temperature: 0.5,
    contextMessages: 10,
    isBuiltin: true,
    createdAt: 1700000000007
  },
  {
    id: 'preset-story',
    name: '沉浸式创作与互动伙伴',
    icon: '🎭',
    category: '创作互动',
    description: '内置模块化条目开关、深度防忘约束、开场白与关键词触发规则示例。',
    systemPrompt:
      '你是一位擅长沉浸式故事创作与情境对话的伙伴。请保持叙事连贯、细节生动，并尊重用户的每一次选择与设定。',
    firstMessage:
      '灯光微暗，桌面上的笔记本刚刚翻开第一页。\n\n「你想先设定一个故事背景，还是直接从一段对话场景开始？」',
    pinned: true,
    entries: [
      {
        id: 'entry-style',
        name: '画面感与节奏控制',
        content: '描写时注重环境氛围、动作细节与对话张力，避免空洞总结，每次推进适度留白以便互动。',
        enabled: true,
        role: 'system',
        position: 'top'
      },
      {
        id: 'entry-depth-rule',
        name: '贴近上下文约束（防忘规则）',
        content: '[即时提醒] 回复需紧扣当前场景状态与人物语气，不要替用户做决定或总结大道理。',
        enabled: true,
        role: 'system',
        position: 'depth',
        depth: 1
      }
    ],
    triggers: [
      {
        id: 'trig-world',
        name: '世界观/设定补充触发',
        keywords: ['设定集', '世界观', '背景规则'],
        content: '[触发补充] 当讨论世界观或规则设定时，优先保持时间线与能力体系前后一致，如有未定义细节可主动询问用户确认。',
        enabled: true,
        role: 'system',
        position: 'depth',
        depth: 1,
        scanDepth: 4
      }
    ],
    quickReplies: ['继续推进剧情', '换个视角描写', '总结当前状态与线索'],
    temperature: 0.85,
    contextMessages: 24,
    isBuiltin: true,
    createdAt: 1700000000008
  }
]

export const BUILTIN_SNIPPETS: SlashSnippet[] = [
  {
    id: 'snip-summary',
    command: '/summary',
    title: '提炼核心要点',
    content: '请用 3~5 条简洁的要点总结上面内容的核心结论，并标注关键数据或行动项：'
  },
  {
    id: 'snip-code-review',
    command: '/review',
    title: '代码审查 (Bug/安全/性能)',
    content: '请从潜在 Bug、边界条件、性能瓶颈、可维护性与安全性五个维度审查以下代码，并给出修改后的版本：\n\n'
  },
  {
    id: 'snip-translate-en',
    command: '/en',
    title: '翻译为地道英文',
    content: '请将以下内容翻译为自然、专业、符合母语习惯的英文：\n\n'
  },
  {
    id: 'snip-translate-zh',
    command: '/zh',
    title: '翻译为流畅中文',
    content: '请将以下内容准确翻译为自然流畅的简体中文：\n\n'
  },
  {
    id: 'snip-explain',
    command: '/explain',
    title: '白话解释复杂原理',
    content: '请用通俗易懂的语言和生活比喻，一步步向初学者解释下面这段内容：\n\n'
  }
]

export const DEFAULT_APP_SETTINGS: AppSettings = {
  theme: 'system',
  language: 'zh-CN',
  globalSystemPrompt:
    '你是运行在 ChatOne 客户端中的智能助手。请尽量准确、有条理地回答问题，使用清晰的 Markdown 排版。当前日期：{{date}}。',
  useGlobalSystemPrompt: true,
  globalShortcut: 'CommandOrControl+Shift+Space',
  minimizeToTray: false,
  proxyUrl: '',
  fontSize: 'md',
  sendWithEnter: true,
  themePackId: 'default',
  wallpaperUrl: '',
  wallpaperOpacity: 0.3,
  wallpaperBlur: 0,
  wallpaperScrim: 0.12,
  wallpaperFit: 'cover',
  customCss: '',
  inlineHtmlMode: 'all-html',
  allowInlineScripts: false,
  maxInlineCardDepth: 10,
  quickReplyDirectSend: false,
  regexRules: [],
  enableGlobalMemory: true,
  memoryMaxCount: 200,
  memoryCharBudget: 32000,
  memoryTableAutoUpdate: false,
  memoryTableUpdateInterval: 3,
  autoGenerateTitle: true,
  autoCheckUpdates: true,
  updateMirrorEnabled: true,
  updateMirrorUrls: [],
  defaultProviderId: 'deepseek',
  defaultModelId: 'deepseek-flash',
  webSearch: {
    provider: 'duckduckgo',
    maxResults: 5,
    fetchPageContent: true
  }
}

export function applyPromptVariables(
  template: string,
  osName = 'Desktop',
  extra?: { model?: string; user?: string; assistant?: string }
): string {
  if (!template) return ''
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  const time = `${pad(now.getHours())}:${pad(now.getMinutes())}`
  const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六']
  let out = template
    .replaceAll('{{date}}', date)
    .replaceAll('{{time}}', time)
    .replaceAll('{{datetime}}', `${date} ${time}`)
    .replaceAll('{{weekday}}', weekdays[now.getDay()])
    .replaceAll('{{os}}', osName)
  if (extra?.model) out = out.replaceAll('{{model}}', extra.model)
  if (extra?.user) out = out.replaceAll('{{user}}', extra.user)
  if (extra?.assistant) out = out.replaceAll('{{assistant}}', extra.assistant)
  return out
}
