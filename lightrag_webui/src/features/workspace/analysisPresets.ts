/**
 * The analysis panel's three preset prompts (质证提纲 / 资金流向 / 类似判例).
 *
 * Each preset sends its question to POST /query through the shared query
 * session; the workspace scope (LIGHTRAG-WORKSPACE header) is attached by the
 * SPA's request layer, exactly as for a typed question — a preset is a
 * shortcut into the composer, not a separate query path.
 */

export interface PresetPrompt {
  /** Stable id (React key + i18n key segment). */
  id: string
  /** The question the backend receives. */
  question: string
}

export const PRESET_PROMPTS: readonly PresetPrompt[] = [
  { id: 'cross_examination', question: '生成质证提纲' },
  { id: 'fund_flow', question: '梳理资金流向' },
  { id: 'similar_precedents', question: '检索类似判例' }
]
