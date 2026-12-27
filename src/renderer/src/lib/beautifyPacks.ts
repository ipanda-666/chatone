import type { RegexRule } from '@shared/types'

export interface ThemePack {
  id: string
  name: string
  subtitle: string
  badge: string
  colorScheme: 'light' | 'dark' | 'auto'
  swatches: [string, string, string]
  css: string
}

export const THEME_PACKS: ThemePack[] = [
  {
    id: 'default',
    name: '默认雅致',
    subtitle: 'Editorial Studio 原生配色',
    badge: '默认',
    colorScheme: 'auto',
    swatches: ['#f6f4ef', '#0f766e', '#d97706'],
    css: ''
  },
  {
    id: 'gufeng',
    name: '水墨古风',
    subtitle: '宣纸暖调 · 朱砂点墨 · 书卷边框',
    badge: '古风',
    colorScheme: 'light',
    swatches: ['#f5efe2', '#8c2d19', '#3d5a45'],
    css: `/* ChatOne 内置主题：水墨古风 */
html, html.dark {
  --bg-app: #f4ede0;
  --bg-rail: #e7decb;
  --bg-sidebar: #ede4d2;
  --bg-surface: #fbf7ee;
  --bg-muted: #e9dfc9;
  --bg-elevated: #fcf9f2;
  --border-subtle: rgba(92, 68, 42, 0.16);
  --border-strong: rgba(92, 68, 42, 0.28);
  --text-primary: #2b2118;
  --text-secondary: #5c4b3b;
  --text-muted: #84705b;
  --accent: #8c2d19;
  --accent-hover: #732211;
  --accent-soft: rgba(140, 45, 25, 0.12);
}
.chatone-chat-view {
  background-image:
    radial-gradient(circle at 12% 16%, rgba(140, 45, 25, 0.05), transparent 42%),
    radial-gradient(circle at 86% 82%, rgba(61, 90, 69, 0.06), transparent 45%);
}
.chatone-msg-assistant {
  background: rgba(251, 247, 238, 0.88);
  border: 1px solid rgba(120, 92, 60, 0.22);
  border-left: 3px solid #8c2d19;
  border-radius: 14px;
  padding: 14px 16px;
  box-shadow: 0 3px 14px rgba(72, 52, 32, 0.06);
}
.chatone-msg-user {
  background: linear-gradient(135deg, #7c2d12, #991b1b) !important;
  color: #fdf8ef !important;
  border: 1px solid rgba(251, 191, 36, 0.28) !important;
  box-shadow: 0 4px 14px rgba(124, 45, 18, 0.18);
}
.chatone-composer-dock {
  background: rgba(252, 249, 242, 0.94);
  border: 1px solid rgba(120, 92, 60, 0.28);
  box-shadow: 0 10px 28px -10px rgba(72, 52, 32, 0.16);
}`
  },
  {
    id: 'cyber',
    name: '赛博霓虹',
    subtitle: '深空矩阵 · 霓虹光晕 · 未来终端',
    badge: '科幻',
    colorScheme: 'dark',
    swatches: ['#070b14', '#06b6d4', '#ec4899'],
    css: `/* ChatOne 内置主题：赛博霓虹 */
html, html.dark {
  color-scheme: dark;
  --bg-app: #070b14;
  --bg-rail: #050810;
  --bg-sidebar: #0b1120;
  --bg-surface: #0f172a;
  --bg-muted: #162036;
  --bg-elevated: #131c31;
  --border-subtle: rgba(34, 211, 238, 0.18);
  --border-strong: rgba(34, 211, 238, 0.36);
  --text-primary: #e2f1ff;
  --text-secondary: #94b3d8;
  --text-muted: #6482a8;
  --accent: #06b6d4;
  --accent-hover: #22d3ee;
  --accent-soft: rgba(6, 182, 212, 0.16);
}
.chatone-chat-view {
  background-image:
    radial-gradient(600px 260px at 20% 10%, rgba(6, 182, 212, 0.12), transparent 70%),
    radial-gradient(500px 260px at 85% 85%, rgba(236, 72, 153, 0.1), transparent 70%);
}
.chatone-msg-assistant {
  background: rgba(15, 23, 42, 0.82);
  border: 1px solid rgba(34, 211, 238, 0.24);
  border-radius: 14px;
  padding: 14px 16px;
  box-shadow: 0 0 18px rgba(6, 182, 212, 0.08);
}
.chatone-msg-user {
  background: linear-gradient(135deg, rgba(6, 182, 212, 0.24), rgba(236, 72, 153, 0.22)) !important;
  color: #ecfeff !important;
  border: 1px solid rgba(34, 211, 238, 0.48) !important;
  box-shadow: 0 0 16px rgba(6, 182, 212, 0.18);
}
.chatone-composer-dock {
  background: rgba(15, 23, 42, 0.88);
  border: 1px solid rgba(34, 211, 238, 0.32);
  box-shadow: 0 0 28px -8px rgba(6, 182, 212, 0.28);
  backdrop-filter: blur(14px);
}`
  },
  {
    id: 'fantasy',
    name: '西幻羊皮卷',
    subtitle: '古铜鎏金 · 翡翠秘典 · 史诗卷轴',
    badge: '西幻',
    colorScheme: 'dark',
    swatches: ['#1d1814', '#d4a048', '#2d6a4f'],
    css: `/* ChatOne 内置主题：西幻羊皮卷 */
html, html.dark {
  color-scheme: dark;
  --bg-app: #191410;
  --bg-rail: #120e0b;
  --bg-sidebar: #201a14;
  --bg-surface: #272019;
  --bg-muted: #322920;
  --bg-elevated: #2e251d;
  --border-subtle: rgba(212, 160, 72, 0.22);
  --border-strong: rgba(212, 160, 72, 0.4);
  --text-primary: #f5ebd6;
  --text-secondary: #cbb99a;
  --text-muted: #98866a;
  --accent: #d4a048;
  --accent-hover: #e5b864;
  --accent-soft: rgba(212, 160, 72, 0.16);
}
.chatone-chat-view {
  background-image:
    radial-gradient(520px 260px at 50% 8%, rgba(212, 160, 72, 0.1), transparent 72%),
    radial-gradient(400px 260px at 80% 90%, rgba(45, 106, 79, 0.1), transparent 70%);
}
.chatone-msg-assistant {
  background: rgba(39, 32, 25, 0.9);
  border: 1px solid rgba(212, 160, 72, 0.3);
  border-radius: 14px;
  padding: 14px 16px;
  box-shadow: inset 0 0 0 1px rgba(212, 160, 72, 0.08), 0 6px 20px rgba(0, 0, 0, 0.28);
}
.chatone-msg-user {
  background: linear-gradient(135deg, #2d5a43, #1f4534) !important;
  color: #f8f1e0 !important;
  border: 1px solid rgba(212, 160, 72, 0.45) !important;
}
.chatone-composer-dock {
  background: rgba(39, 32, 25, 0.94);
  border: 1px solid rgba(212, 160, 72, 0.36);
  box-shadow: 0 12px 30px -10px rgba(0, 0, 0, 0.55);
}`
  },
  {
    id: 'glass',
    name: '现代毛玻璃',
    subtitle: '通透磨砂 · 柔光悬浮 · 适配壁纸',
    badge: '通透',
    colorScheme: 'auto',
    swatches: ['#e8f0f2', '#0d9488', '#6366f1'],
    css: `/* ChatOne 内置主题：现代毛玻璃（搭配自定义壁纸效果尤佳） */
.chatone-chat-header,
.chatone-composer-dock {
  backdrop-filter: blur(18px) saturate(140%);
  -webkit-backdrop-filter: blur(18px) saturate(140%);
}
.chatone-msg-assistant {
  background: rgba(255, 255, 255, 0.72);
  backdrop-filter: blur(14px);
  border: 1px solid rgba(255, 255, 255, 0.55);
  border-radius: 16px;
  padding: 14px 16px;
  box-shadow: 0 6px 24px -8px rgba(15, 23, 42, 0.1);
}
.dark .chatone-msg-assistant {
  background: rgba(23, 27, 36, 0.72);
  border: 1px solid rgba(255, 255, 255, 0.1);
  box-shadow: 0 8px 28px -8px rgba(0, 0, 0, 0.45);
}
.chatone-msg-user {
  border-radius: 18px 4px 18px 18px !important;
  backdrop-filter: blur(12px);
}
.chatone-composer-dock {
  background: rgba(255, 255, 255, 0.78) !important;
  border-radius: 22px !important;
}
.dark .chatone-composer-dock {
  background: rgba(23, 27, 36, 0.78) !important;
}`
  },
  {
    id: 'noir',
    name: '深夜剧场',
    subtitle: '极简黑曜 · 暖琥珀聚光 · 护眼沉浸',
    badge: '沉浸',
    colorScheme: 'dark',
    swatches: ['#09090b', '#f59e0b', '#27272a'],
    css: `/* ChatOne 内置主题：深夜剧场 */
html, html.dark {
  color-scheme: dark;
  --bg-app: #09090b;
  --bg-rail: #050506;
  --bg-sidebar: #0e0e12;
  --bg-surface: #141419;
  --bg-muted: #1d1d24;
  --bg-elevated: #18181f;
  --border-subtle: rgba(245, 158, 11, 0.14);
  --border-strong: rgba(245, 158, 11, 0.28);
  --text-primary: #f4f4f5;
  --text-secondary: #a1a1aa;
  --text-muted: #71717a;
  --accent: #f59e0b;
  --accent-hover: #fbbf24;
  --accent-soft: rgba(245, 158, 11, 0.14);
}
.chatone-chat-view {
  background-image: radial-gradient(560px 260px at 50% 0%, rgba(245, 158, 11, 0.08), transparent 72%);
}
.chatone-msg-assistant {
  background: rgba(20, 20, 25, 0.85);
  border: 1px solid rgba(255, 255, 255, 0.07);
  border-radius: 14px;
  padding: 14px 16px;
}
.chatone-msg-user {
  background: rgba(245, 158, 11, 0.16) !important;
  color: #fef3c7 !important;
  border: 1px solid rgba(245, 158, 11, 0.34) !important;
}`
  }
]

export const STARTER_REGEX_CARDS: Array<{ label: string; desc: string; rule: Omit<RegexRule, 'id'> }> = [
  {
    label: '角色状态栏 [状态|...|...]',
    desc: '模型仅吐一行短标记，前端自动变为渐变双栏状态条',
    rule: {
      name: '状态栏标签卡片化',
      pattern: '\\[状态\\|([^\\]|<>]+)\\|([^\\]<>]+)\\]',
      flags: 'gs',
      enabled: true,
      replacement:
        '<style>.st-card{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 14px;border-radius:12px;background:linear-gradient(135deg,rgba(15,118,110,0.12),rgba(217,119,6,0.1));border:1px solid rgba(15,118,110,0.28);font-size:13px;}.st-tag{font-weight:700;color:var(--chatone-accent);}</style><div class="st-card"><span class="st-tag">$1</span><span>$2</span></div>'
    }
  },
  {
    label: '折叠内心戏 <think_box>...</think_box>',
    desc: '可点击展开/收起的心理活动或隐藏线索卡片',
    rule: {
      name: '折叠内心独白卡片',
      pattern: '<think_box>([\\s\\S]*?)<\\/think_box>',
      flags: 'gs',
      enabled: true,
      replacement:
        '<style>.tb-wrap{border-radius:12px;border:1px dashed var(--chatone-border);background:var(--chatone-muted);padding:10px 14px;font-size:13px;}.tb-sum{cursor:pointer;font-weight:600;color:var(--chatone-accent);user-select:none;}.tb-body{margin-top:8px;line-height:1.65;white-space:pre-wrap;opacity:0.92;}</style><details class="tb-wrap"><summary class="tb-sum">💭 点击展开内心独白 / 隐藏线索</summary><div class="tb-body">$1</div></details>'
    }
  },
  {
    label: '手机短信 [短信|发送者|内容]',
    desc: '把对话中的手机消息渲染成独立短信气泡卡',
    rule: {
      name: '手机短信气泡卡片',
      pattern: '\\[短信\\|([^\\]|<>]+)\\|([^\\]<>]+)\\]',
      flags: 'gs',
      enabled: true,
      replacement:
        '<style>.sms-box{border-radius:14px;border:1px solid var(--chatone-border);background:var(--chatone-surface);padding:10px 14px;box-shadow:0 4px 12px rgba(0,0,0,0.06);}.sms-hdr{font-size:11px;font-weight:700;color:var(--chatone-accent);margin-bottom:4px;}.sms-msg{font-size:13px;line-height:1.55;}</style><div class="sms-box"><div class="sms-hdr">📱 $1 发来消息</div><div class="sms-msg">$2</div></div>'
    }
  },
  {
    label: '手写信件 <letter>...</letter>',
    desc: '渲染成带火漆质感边框的暖色信笺卡片',
    rule: {
      name: '信笺书信卡片',
      pattern: '<letter>([\\s\\S]*?)<\\/letter>',
      flags: 'gs',
      enabled: true,
      replacement:
        '<style>.lt-paper{padding:16px 18px;border-radius:10px;background:linear-gradient(180deg,rgba(245,235,214,0.38),rgba(235,220,190,0.22));border:1px solid rgba(180,130,60,0.36);border-left:4px solid #b45309;font-size:13.5px;line-height:1.75;white-space:pre-wrap;}</style><div class="lt-paper">✉️ $1</div>'
    }
  },
  {
    label: '系统任务卡 <status>...</status>',
    desc: 'RPG 任务面板 / 赛博终端公告框',
    rule: {
      name: 'Status 标签渲染卡片',
      pattern: '<status>([\\s\\S]*?)<\\/status>',
      flags: 'gs',
      enabled: true,
      replacement:
        '<style>.sp-box{padding:12px 14px;border-radius:12px;border:1px solid var(--chatone-border);background:var(--chatone-surface);box-shadow:0 4px 14px rgba(0,0,0,0.06);font-size:13px;white-space:pre-wrap;}</style><div class="sp-box">$1</div>'
    }
  },
  {
    label: '互动选择面板 [选项|...|...]',
    desc: '把 [选项|选项A|选项B] 渲染为可点击发送的 H5 互动按钮栏',
    rule: {
      name: '互动选项按钮栏',
      pattern: '\\[选项\\|([^\\]|"\'<>]+)\\|([^\\]"\'<>]+)\\]',
      flags: 'gs',
      enabled: true,
      replacement:
        '<style>.ch-bar{display:flex;flex-wrap:wrap;gap:8px;padding:10px 12px;border-radius:12px;border:1px solid var(--chatone-border);background:var(--chatone-surface);}.ch-btn{cursor:pointer;border:1px solid var(--chatone-accent);background:var(--chatone-accent-soft);color:var(--chatone-accent);border-radius:999px;padding:6px 14px;font-size:12px;font-weight:600;transition:all .15s;}.ch-btn:hover{background:var(--chatone-accent);color:#fff;}</style><div class="ch-bar"><button class="ch-btn" data-chatone-send="$1">▸ $1</button><button class="ch-btn" data-chatone-send="$2">▸ $2</button></div>'
    }
  }
]

export const CHATONE_H5_CARD_CONTRACT = `【ChatOne 内联 H5 互动卡片开发规范】
当你的角色卡或助手预设需要输出 H5 状态栏、背包面板、折叠书信或可交互选择卡时，ChatOne 支持直接渲染以下格式（也可通过 \`\`\`card / \`\`\`html 或裸 HTML 块输出）：
1. 自动继承宿主主题 CSS 变量：
   - \`var(--chatone-accent)\` / \`var(--chatone-accent-soft)\`：当前皮肤强调色
   - \`var(--chatone-surface)\` / \`var(--chatone-muted)\`：表面背景与次级底色
   - \`var(--chatone-text)\` / \`var(--chatone-muted-text)\`：主文字与次级文字
   - \`var(--chatone-border)\`：细边框颜色
2. 零 JS 安全点击回传（任何模式下均有效）：
   - \`<button data-chatone-send="查看背包">查看背包</button>\`：点击后直接把指令作为用户消息发给 AI 继续剧情
   - \`<button data-chatone-fill="我想问关于...">填入草稿</button>\`：点击后把内容填入底部输入框供编辑
3. JS 沙箱交互 API（开启“允许内联交互脚本”后可用）：
   - \`window.chatone.send(text)\` / \`window.chatone.fill(text)\` / \`window.chatone.copy(text)\`
4. 排版提示：避免使用 \`height: 100vh\`，卡片容器高度会自动贴合内容自适应。`

export interface ChatOneThemePackage {
  format: 'chatone-theme-v1'
  name: string
  themePackId?: string
  wallpaperUrl?: string
  wallpaperOpacity?: number
  wallpaperBlur?: number
  wallpaperScrim?: number
  wallpaperFit?: 'cover' | 'contain'
  customCss?: string
  regexRules?: RegexRule[]
}

export function serializeThemePackage(input: Omit<ChatOneThemePackage, 'format'>): string {
  const pkg: ChatOneThemePackage = {
    format: 'chatone-theme-v1',
    ...input
  }
  return JSON.stringify(pkg, null, 2)
}

export function parseThemePackage(raw: string): Partial<ChatOneThemePackage> {
  const parsed = JSON.parse(raw) as Record<string, unknown>
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('主题包 JSON 格式无效')
  }
  const rules = Array.isArray(parsed.regexRules)
    ? parsed.regexRules.filter(
        (r): r is RegexRule =>
          Boolean(r) &&
          typeof r === 'object' &&
          !Array.isArray(r) &&
          typeof (r as RegexRule).pattern === 'string' &&
          typeof (r as RegexRule).replacement === 'string'
      )
    : undefined
  return {
    name: typeof parsed.name === 'string' ? parsed.name : '导入皮肤',
    themePackId: typeof parsed.themePackId === 'string' ? parsed.themePackId : 'default',
    wallpaperUrl: typeof parsed.wallpaperUrl === 'string' ? parsed.wallpaperUrl : '',
    wallpaperOpacity:
      typeof parsed.wallpaperOpacity === 'number' ? parsed.wallpaperOpacity : undefined,
    wallpaperBlur: typeof parsed.wallpaperBlur === 'number' ? parsed.wallpaperBlur : undefined,
    wallpaperScrim: typeof parsed.wallpaperScrim === 'number' ? parsed.wallpaperScrim : undefined,
    wallpaperFit:
      parsed.wallpaperFit === 'contain' || parsed.wallpaperFit === 'cover'
        ? parsed.wallpaperFit
        : undefined,
    customCss: typeof parsed.customCss === 'string' ? parsed.customCss : '',
    regexRules: rules
  }
}

export const CHATONE_STYLE_CONTRACT_PROMPT = `请帮我为桌面端 AI 客户端「ChatOne」编写一套自定义 CSS 主题美化代码。

【ChatOne 公开可美化 CSS 变量】（同时兼容亮色 html 与暗色 html.dark）：
- --bg-app: 整体页面底色
- --bg-rail: 最左侧导航窄栏底色
- --bg-sidebar: 对话列表侧栏底色
- --bg-surface: 卡片/输入区表面色
- --bg-muted: 次级填充色
- --border-subtle: 常规细边框色
- --text-primary: 主文字颜色
- --text-secondary: 次级文字颜色
- --accent: 主题强调色（按钮、高亮边框、图标）
- --accent-hover: 强调色悬停态

【ChatOne 公开语义化 DOM 类名】：
- .chatone-shell: 最外层整窗容器
- .chatone-rail: 最左侧导航窄栏
- .chatone-sidebar: 左侧对话历史列表面板
- .chatone-chat-view: 右侧主对话区容器
- .chatone-chat-header: 对话顶部模型栏
- .chatone-chat-scroll: 消息滚动区域
- .chatone-msg-user: 用户发送的气泡本体
- .chatone-msg-assistant: AI 回复的内容卡片容器
- .chatone-composer: 底部输入区域外层
- .chatone-composer-dock: 底部输入框悬浮卡片本体
- .chatone-prose: AI 回复正文排版区
- .chatone-btn-primary: 主按钮样式

【要求】：
1. 仅输出可直接粘贴使用的合法 CSS 代码（放在 \`\`\`css 代码块中），不要破坏布局宽高与滚动行为；
2. 保证文字与背景对比度清晰可读，兼顾呼吸感与圆角阴影；
3. 如果我开启了自定义壁纸，可适当给 .chatone-msg-assistant 和 .chatone-composer-dock 加半透明背景与 backdrop-filter: blur(...) 磨砂效果。`

export const CARD_OUTPUT_SYSTEM_HINT = `[展示卡片输出规范（省 Token 版）]
请勿直接输出冗长的 HTML/CSS 代码。需要展示状态、信件、短信、心理活动或互动选项时，请直接使用以下极简短标记（前端会自动渲染为精美可交互 H5 卡片）：
- 状态栏：[状态|标题或时间|具体属性与心情]
- 内心独白：<think_box>简短内心想法</think_box>
- 手机短信：[短信|发件人|短信内容]
- 书信：<letter>信件正文</letter>
- 系统公告：<status>任务或系统提示</status>
- 互动选项：[选项|选项A|选项B]`
