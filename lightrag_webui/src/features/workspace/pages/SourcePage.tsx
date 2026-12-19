import CaseDocumentList from '../CaseDocumentList'

/**
 * 资料 (W4): the current case's material list — one card per document with its
 * processing status and the preview / download / delete card actions (F6).
 */
export default function SourcePage() {
  return (
    <div className="flex h-full flex-col gap-3 p-4 md:p-6">
      <CaseDocumentList />
    </div>
  )
}
