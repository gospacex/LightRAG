/**
 * localStorage keys split out of the legacy `settings-storage` envelope.
 *
 * Key shape is `lightrag:<ns>:<name>`. `<ns>` is FIXED to the empty string in
 * this phase — hence the double colon, kept on purpose so the key shape stays
 * uniform and unambiguous to parse. A follow-up (client-state partitioning)
 * will change `<ns>` from "always empty" to "derived from apiPrefix"; root
 * and direct-port deployments will then not change a single byte.
 *
 * Write-ownership contract (runtime, i.e. outside the one-time migration):
 * - query-settings-storage: written ONLY by the /webui entry.
 * - webui-retrieval-history: written ONLY by the /webui entry.
 * - workspace-retrieval-history: written ONLY by the /workspace entry.
 * - workspace-selection: written ONLY by the /webui entry (the header's
 *   WorkspaceSwitcher); the /workspace entry never reads or writes it — the
 *   workspace entry keeps serving the server's default workspace.
 * - ai-records: written ONLY by the /workspace entry's analysis page save
 *   action; the 资料 page's AI记录 tab reads it.
 * The one-time split migration is the single exception: whichever entry runs
 * it first may write ALL of these keys.
 */

export const STORAGE_NS = ''

export const storageKey = (name: string): string => `lightrag:${STORAGE_NS}:${name}`

export const QUERY_SETTINGS_STORAGE_KEY = storageKey('query-settings-storage')
export const WEBUI_RETRIEVAL_HISTORY_KEY = storageKey('webui-retrieval-history')
export const WORKSPACE_RETRIEVAL_HISTORY_KEY = storageKey('workspace-retrieval-history')
// Saved AI Q&A pairs (the 资料 page's AI记录 tab), written by the analysis
// page's save action. Read and written by both board entry pages.
export const AI_RECORDS_STORAGE_KEY = storageKey('ai-records')
// 当前选中的工作区；唯一写入方是管理端 SiteHeader 的 WorkspaceSwitcher
// （/workspace 入口不写它，不加载它）。
export const WORKSPACE_SELECTION_STORAGE_KEY = storageKey('workspace-selection')

export const LEGACY_SETTINGS_STORAGE_KEY = 'settings-storage'
