import { useTranslation } from 'react-i18next'
import { WrenchIcon } from 'lucide-react'

interface ModulePlaceholderProps {
  /** Module description paragraph key, rendered above the panel. */
  descriptionKey: string
}

/**
 * The scaffold page for a board module whose content lands in a later wave
 * (graph interactions, ontology, settings). Rendering the frame now keeps the
 * shell's navigation honest about what exists while those pages are built —
 * the interface list's page map is the contract, and an unbuilt page must
 * be visibly unbuilt instead of silently redirecting.
 */
export default function ModulePlaceholder({ descriptionKey }: ModulePlaceholderProps) {
  const { t } = useTranslation()
  return (
    <div className="mx-auto flex max-w-xl animate-fade-in flex-col gap-3 p-6">
      <p className="text-sm leading-relaxed text-muted-foreground">{t(descriptionKey)}</p>
      <div className="flex items-center gap-2 rounded-xl border border-dashed border-border bg-card px-4 py-6 text-sm text-muted-foreground">
        <WrenchIcon className="size-4 text-primary" aria-hidden="true" />
        {t('board.module.comingSoon')}
      </div>
    </div>
  )
}
