import { Suspense, lazy } from 'react'
import { useTranslation } from 'react-i18next'
import { BoxesIcon, Loader2Icon } from 'lucide-react'

// The interactive graph is the admin entry's viewer, loaded on demand so the
// workspace entry's first load stays free of sigma/graphology/mermaid (the
// same lazy source the graph page reuses — W2's single component source).
const GraphViewer = lazy(() => import('@/features/GraphViewer'))

/**
 * 本体管理 (W3): the case's knowledge-graph instance — the SAME graph viewer
 * component the graph page renders (W2's single component source), here in
 * v1 read-only form: browsing and inspection only.
 *
 * Graph editing stays on the graph page (relation create / entity edit /
 * merge); this page re-renders the same dataset read-only, which is what the
 * prototype's ontology-management tab shows. The badge below states the
 * read-only scope explicitly instead of a form that pretends to edit.
 */
export default function OntologyPage() {
  const { t } = useTranslation()

  return (
    <div className="flex h-full flex-col gap-2 p-4 md:p-6">
      <div className="flex items-center gap-2">
        <BoxesIcon className="size-4 shrink-0 text-primary" aria-hidden="true" />
        <p className="text-xs text-muted-foreground">{t('board.ontology.readOnly')}</p>
      </div>

      <div className="min-h-0 grow overflow-hidden rounded-xl border border-border bg-card">
        <Suspense
          fallback={
            <div className="flex h-full items-center justify-center">
              <Loader2Icon className="size-6 animate-spin text-muted-foreground" aria-hidden="true" />
            </div>
          }
        >
          <GraphViewer />
        </Suspense>
      </div>
    </div>
  )
}
