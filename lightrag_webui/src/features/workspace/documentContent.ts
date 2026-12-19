import { downloadDocument, getDocumentContent } from '@/api/lightrag'

/**
 * Document content seam for the board's data tabs (RAW / markdown / OKF).
 *
 * Real contract (no mock): RAW and markdown read GET /documents/{id}/content
 * (`raw` serves text/plain, `markdown` serves JSON); download fetches
 * GET /documents/{id}/download, the backend's FileResponse attachment, into
 * a blob so binary documents survive byte-exact. OKF has no backend endpoint
 * yet — the UI keeps the tab as a placeholder and never fetches through here.
 */
export type DocumentContentFormat = 'raw' | 'markdown' | 'okf'

/** True when a format's content can be read right now (OKF is UI-only). */
export const isFetchableFormat = (format: DocumentContentFormat): boolean =>
  format === 'raw' || format === 'markdown'

/**
 * One document's content for a tab. Rejects on the content endpoint's error
 * contract (empty id 400, bad format 422, unknown document 404, ambiguous raw
 * 409) with the server's message.
 */
export const fetchDocumentContent = async (
  docId: string,
  format: DocumentContentFormat
): Promise<string> => {
  if (!isFetchableFormat(format)) {
    throw new Error(`format "${format}" has no backend endpoint yet`)
  }
  return getDocumentContent(docId, format)
}

/** Trigger a browser download of the document's stored file; returns the
 * object URL so callers can revoke it when the panel unmounts. */
export const downloadDocumentContent = async (
  docId: string,
  filename: string
): Promise<string> => {
  const blob = await downloadDocument(docId)
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  return url
}
