import { useCallback, useState } from 'react'
import { useQuerySettingsStore } from '@/stores/querySettings'
import { useWorkspaceRetrievalHistoryStore } from '@/stores/workspaceRetrievalHistory'
import { useAiRecordsStore } from '@/stores/aiRecords'
import { useWorkspaceStore } from '@/stores/workspace'
import MessageList from '@/features/retrieval/MessageList'
import QueryComposer from '@/features/retrieval/QueryComposer'
import { useQuerySession } from '@/features/retrieval/useQuerySession'
import WorkspaceEmptyState from './WorkspaceEmptyState'
import type { PresetPrompt } from './analysisPresets'
import type { QuerySettings } from '@/stores/querySettings'
import type { MessageWithError } from '@/types/retrieval'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { prepareQueryInput, SUPPORTED_QUERY_MODES } from '@/features/retrieval/queryInput'
import type { QueryMode } from '@/api/lightrag'
import { workspaceQuerySettingsSnapshot } from './querySettingsSnapshot'

/**
 * The workspace (query-user) page. Composes the SAME shared query session,
 * message list and composer as the admin `RetrievalView`, with these
 * page-level differences (and only these):
 * - no QuerySettings sidebar; `/mode` prefix parsing matches `/webui`;
 * - the settings snapshot inherits the browser-shared `querySettings` saved
 *   by /webui, read-only, except the keys clamped by
 *   `workspaceQuerySettingsSnapshot` (the shared serializer knows nothing
 *   about that clamping);
 * - its history is the workspace entry's own store;
 * - the message area is always active (no admin tab lifecycle);
 * - optional preset prompt buttons (the analysis module passes the three
 *   质证提纲 / 资金流向 / 类似判例 presets; the admin page passes none);
 * - a 查询方式 dropdown above the composer: every option is a LightRAG
 *   /query mode, applied to the next submit unless the input carries an
 *   explicit `/mode` prefix (which takes precedence, as on /webui).
 */

/**
 * Modes offered by the dropdown. `bypass` is left out: it skips retrieval and
 * answers from the conversation alone, so nothing it says can be traced to
 * evidence. The `/bypass` prefix still works for anyone who deliberately
 * wants it.
 */
const ANALYSIS_QUERY_MODES: readonly QueryMode[] = ['naive', 'local', 'global', 'hybrid', 'mix']

export default function WorkspaceQueryView({
  presets
}: {
  presets?: readonly PresetPrompt[]
} = {}) {
  const { t } = useTranslation()

  // The dropdown's selection; starts from the inherited query settings. A
  // prefixed input overrides it for that submit only.
  const [mode, setMode] = useState<QueryMode>(() => {
    const inherited = workspaceQuerySettingsSnapshot(useQuerySettingsStore.getState().querySettings).mode
    return ANALYSIS_QUERY_MODES.includes(inherited) ? inherited : 'hybrid'
  })

  const getQuerySettingsSnapshot = useCallback(
    (): QuerySettings =>
      workspaceQuerySettingsSnapshot(useQuerySettingsStore.getState().querySettings),
    []
  )

  const session = useQuerySession({
    historyStore: useWorkspaceRetrievalHistoryStore,
    getQuerySettingsSnapshot
    // No onUserPromptUsed: the inherited user_prompt is not recorded into the
    // admin prompt-history from this entry (that would write settings-storage).
  })

  const currentWorkspace = useWorkspaceStore.use.workspace()

  // AI记录 save action: saving from either side of a Q&A pair stores the
  // pair as ONE record (question + answer + the case it was answered
  // under). MessageList only offers the button on complete pairs, so
  // question and answer are both present here.
  const handleSaveMessage = useCallback(
    (message: MessageWithError) => {
      const index = session.messages.findIndex((entry) => entry.id === message.id)
      const questionMessage = message.role === 'user' ? message : session.messages[index - 1]
      const answerMessage = message.role === 'user' ? session.messages[index + 1] : message
      if (!questionMessage || questionMessage.role !== 'user') return
      if (!answerMessage || answerMessage.role !== 'assistant') return
      const question = questionMessage.content ?? ''
      const answer = answerMessage.displayContent ?? answerMessage.content ?? ''
      if (!question.trim() || !answer.trim()) return
      const saved = useAiRecordsStore
        .getState()
        .saveRecord({ question, answer, case: currentWorkspace })
      if (saved) {
        toast.success(t('board.analysis.saved'))
      } else {
        toast.info(t('board.analysis.duplicate'))
      }
    },
    [session.messages, currentWorkspace, t]
  )

  const handleSend = useCallback(
    (input: string): string | null => {
      const prepared = prepareQueryInput(input, mode)
      if (!prepared.ok) {
        return t(`retrievePanel.retrieval.${prepared.error}`, {
          modes: SUPPORTED_QUERY_MODES.join(', ')
        })
      }
      void session.submitQuery(prepared.query, {
        modeOverride: prepared.modeOverride ?? mode,
        displayedInput: input
      })
      return null
    },
    [mode, session, t]
  )

  return (
    <div className="flex size-full flex-col gap-2 overflow-hidden px-2 pt-2 pb-2 md:gap-4 md:px-4 md:pb-4">
      {presets && presets.length > 0 && (
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t('board.analysis.presetsLabel')}>
          {presets.map((preset) => (
            <button
              key={preset.id}
              type="button"
              disabled={session.isLoading}
              onClick={() => void handleSend(preset.question)}
              className="rounded-lg border border-border bg-card px-3 py-1 text-xs text-foreground transition-colors hover:bg-accent disabled:opacity-50"
            >
              {t(`board.analysis.presets.${preset.id}`)}
            </button>
          ))}
        </div>
      )}
      <MessageList
        messages={session.messages}
        isLoading={session.isLoading}
        queryProgress={session.queryProgress}
        isActive={true}
        emptyState={<WorkspaceEmptyState />}
        onSaveMessage={handleSaveMessage}
      />
      {/* 查询方式: which LightRAG /query strategy answers the next question.
          Placed directly above the composer so it reads as part of the input. */}
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card/60 px-2 py-1.5">
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
          {t('retrievePanel.querySettings.queryMode')}
          <select
            className="h-7 rounded-md border border-border bg-background px-2 text-xs text-foreground"
            value={mode}
            disabled={session.isLoading}
            onChange={(event) => setMode(event.target.value as QueryMode)}
          >
            {ANALYSIS_QUERY_MODES.map((value) => (
              <option key={value} value={value}>
                {t(`retrievePanel.querySettings.queryModeOptions.${value}`)}
              </option>
            ))}
          </select>
        </label>
        <span className="min-w-0 text-xs text-muted-foreground">{t(`board.analysis.mode.hint.${mode}`)}</span>
      </div>
      <QueryComposer
        isLoading={session.isLoading}
        stopDisabled={session.stopDisabled}
        onSend={handleSend}
        onStop={session.handleStop}
        onClear={session.clearMessages}
        hasMessages={session.messages.length > 0}
      />
    </div>
  )
}
