import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useIdentityEpochStore } from '@/lib/loginIdentity'
import { useQuerySettingsStore } from '@/stores/querySettings'
import WorkspaceQueryView from '../WorkspaceQueryView'
import {
  buildFilterPatch,
  type SearchFilterState
} from '../searchFilters'
import { PRESET_PROMPTS } from '../analysisPresets'

/**
 * 检索: the entry's existing query page, re-hosted as a board module so the
 * shell gets its module nav. A workspace-specific filter bar (source / doc /
 * element type / traceability) feeds the shared query session through the
 * querySettings store — the backend /query filter parameters already exist.
 */
export default function SearchPage() {
  const { t } = useTranslation()
  const identityEpoch = useIdentityEpochStore((state) => state.epoch)
  const updateQuerySettings = useQuerySettingsStore.use.updateQuerySettings()
  const [filters, setFilters] = useState<SearchFilterState>({
    source: 'all',
    docId: '',
    elementType: 'all',
    traceability: true
  })

  const apply = (next: SearchFilterState) => {
    setFilters(next)
    updateQuerySettings(buildFilterPatch(next))
  }

  const selectCls =
    'h-8 rounded-lg border border-border bg-background px-2 text-xs text-foreground'

  return (
    <div className="flex h-full flex-col gap-2 p-2 md:p-4">
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card px-3 py-2">
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
          {t('board.search.source')}
          <select
            className={selectCls}
            value={filters.source}
            onChange={(e) =>
              apply({ ...filters, source: e.target.value as SearchFilterState['source'] })
            }
          >
            <option value="all">{t('board.search.all')}</option>
            <option value="raw">RAW</option>
            <option value="markdown">Markdown</option>
            <option value="okf">OKF</option>
          </select>
        </label>
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
          {t('board.search.docId')}
          <input
            className={`${selectCls} w-44`}
            value={filters.docId}
            placeholder={t('board.search.docIdPlaceholder')}
            onChange={(e) => apply({ ...filters, docId: e.target.value })}
          />
        </label>
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
          {t('board.search.elementType')}
          <select
            className={selectCls}
            value={filters.elementType}
            onChange={(e) =>
              apply({ ...filters, elementType: e.target.value as SearchFilterState['elementType'] })
            }
          >
            <option value="all">{t('board.search.all')}</option>
            <option value="entity">{t('board.search.entity')}</option>
            <option value="relation">{t('board.search.relation')}</option>
            <option value="chunk">{t('board.search.chunk')}</option>
          </select>
        </label>
        <label className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground">
          <input
            type="checkbox"
            checked={filters.traceability}
            onChange={(e) => apply({ ...filters, traceability: e.target.checked })}
          />
          {t('board.search.traceability')}
        </label>
      </div>
      <div className="min-h-0 grow">
        <WorkspaceQueryView key={identityEpoch} presets={PRESET_PROMPTS} />
      </div>
    </div>
  )
}
