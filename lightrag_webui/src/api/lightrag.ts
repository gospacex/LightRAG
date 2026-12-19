import axios, { AxiosError } from 'axios'
import {
  backendBaseUrl,
  documentFetchTimeoutMessage,
  healthCheckTimeout,
  pipelineStatusTimeout,
  popularLabelsDefaultLimit,
  searchLabelsDefaultLimit
} from '@/lib/constants'
import type { SupportedFileTypes } from '@/lib/fileTypes'
import { errorMessage } from '@/lib/utils'
import { decodeBase64Url } from '@/lib/base64url'
import { webuiAuthMode } from '@/lib/webuiAuthMode'
import { applyWebUIAuthStatus } from '@/stores/webuiAuth'
import { useAuthStore } from '@/stores/state'
import { applyAiContentNoticeFlag } from '@/stores/aiContentNotice'
import { getWorkspaceHeaderValue } from '@/stores/workspace'
import { navigationService } from '@/services/navigation'
import { AuthenticationRequiredError, isAuthenticationRequiredError } from '@/api/errors'

// Types
export type LightragNodeType = {
  id: string
  labels: string[]
  properties: Record<string, any>
}

export type LightragEdgeType = {
  id: string
  source: string
  target: string
  type: string
  properties: Record<string, any>
}

export type LightragGraphType = {
  nodes: LightragNodeType[]
  edges: LightragEdgeType[]
}

export type LightragQueueStatus = {
  available: boolean
  queue_name?: string
  max_async?: number
  max_queue_size?: number
  queued?: number
  running?: number
  in_flight?: number
  worker_count?: number
  initialized?: boolean
  submitted_total?: number
  completed_total?: number
  failed_total?: number
  cancelled_total?: number
  rejected_total?: number
}

export type LightragRoleLLMConfig = {
  binding?: string | null
  model?: string | null
  host?: string | null
  max_async?: number
  timeout?: number
  has_model_kwargs?: boolean
  metadata?: Record<string, any>
}

export type LightragStatus = {
  status: 'healthy'
  working_directory: string
  input_directory: string
  configuration: {
    llm_binding: string
    llm_binding_host: string
    llm_model: string
    embedding_binding: string
    embedding_binding_host: string
    embedding_model: string
    kv_storage: string
    doc_status_storage: string
    graph_storage: string
    vector_storage: string
    workspace?: string
    storage_workspaces?: {
      kv_storage?: string | null
      doc_status_storage?: string | null
      graph_storage?: string | null
      vector_storage?: string | null
    }
    max_graph_nodes?: string
    enable_rerank?: boolean
    rerank_binding?: string | null
    rerank_model?: string | null
    rerank_binding_host?: string | null
    rerank_max_async?: number
    rerank_timeout?: number
    summary_language: string
    force_llm_summary_on_merge: boolean
    max_parallel_insert: number
    max_async: number
    llm_timeout?: number
    embedding_func_max_async: number
    embedding_batch_num: number
    embedding_timeout?: number
    cosine_threshold: number
    min_rerank_score: number
    related_chunk_number: number
    role_llm_config?: Record<string, LightragRoleLLMConfig>
    vlm_process_enable?: boolean
    parser_routing?: string
    mineru?: {
      endpoint: string
      api_mode: 'official' | 'local' | null
      options: {
        language?: string
        enable_table?: boolean
        enable_formula?: boolean
        model_version?: string
        is_ocr?: boolean
        local_backend?: string
        local_parse_method?: string
        local_image_analysis?: boolean
      }
    }
    docling?: {
      endpoint: string
      options: {
        do_ocr?: boolean
        force_ocr?: boolean
        ocr_engine?: string
        ocr_lang?: string
        do_formula_enrichment?: boolean
      }
    }
  }
  update_status?: Record<string, any>
  core_version?: string
  api_version?: string
  webui_available?: boolean
  /** Whether /docs, /redoc and /openapi.json are served. Absent on older
   * backends, which always expose them (see apiDocsCapability in state.ts). */
  api_docs_available?: boolean
  auth_mode?: 'enabled' | 'disabled'
  server_mode?: 'uvicorn' | 'gunicorn'
  workers?: number
  pipeline_busy: boolean
  pipeline_active?: boolean
  pipeline_scanning?: boolean
  pipeline_destructive_busy?: boolean
  pipeline_pending_enqueues?: number
  llm_queue_status?: Record<string, LightragQueueStatus>
  embedding_queue_status?: LightragQueueStatus
  rerank_queue_status?: LightragQueueStatus
  keyed_locks?: {
    process_id: number
    cleanup_performed: {
      mp_cleaned: number
      async_cleaned: number
    }
    current_status: {
      total_mp_locks: number
      pending_mp_cleanup: number
      total_async_locks: number
      pending_async_cleanup: number
    }
  }
  webui_title?: string
  webui_description?: string
  /** Whether answers are labelled as AI-generated in the query UIs. */
  ai_content_notice_enabled?: boolean
}

/**
 * Specifies the retrieval mode:
 * - "naive": Performs a basic search without advanced techniques.
 * - "local": Focuses on context-dependent information.
 * - "global": Utilizes global knowledge.
 * - "hybrid": Combines local and global retrieval methods.
 * - "mix": Integrates knowledge graph and vector retrieval.
 * - "bypass": Bypasses knowledge retrieval and directly uses the LLM.
 */
export type QueryMode = 'naive' | 'local' | 'global' | 'hybrid' | 'mix' | 'bypass'

export type Message = {
  role: 'user' | 'assistant' | 'system'
  content: string
  thinkingContent?: string
  displayContent?: string
  thinkingTime?: number | null
  responseTime?: number | null
  firstTokenTime?: number | null
}

export type QueryRequest = {
  query: string
  /** Restrict retrieval to these document ids (backend /query filter). */
  doc_ids?: string[]
  /** Include chunk content in the returned context. */
  include_chunk_content?: boolean
  /** Specifies the retrieval mode. */
  mode: QueryMode
  /** If True, only returns the retrieved context without generating a response. */
  only_need_context?: boolean
  /** If True, only returns the generated prompt without producing a response. */
  only_need_prompt?: boolean
  /** Defines the response format. Examples: 'Multiple Paragraphs', 'Single Paragraph', 'Bullet Points'. */
  response_type?: string
  /** If True, enables streaming output for real-time responses. */
  stream?: boolean
  /** Number of top items to retrieve. Represents entities in 'local' mode and relationships in 'global' mode. */
  top_k?: number
  /** Maximum number of text chunks to retrieve and keep after reranking. */
  chunk_top_k?: number
  /** Maximum number of tokens allocated for entity context in unified token control system. */
  max_entity_tokens?: number
  /** Maximum number of tokens allocated for relationship context in unified token control system. */
  max_relation_tokens?: number
  /** Maximum total tokens budget for the entire query context (entities + relations + chunks + system prompt). */
  max_total_tokens?: number
  /**
   * Stores past conversation history to maintain context.
   * Format: [{"role": "user/assistant", "content": "message"}].
   */
  conversation_history?: Message[]
  /** Number of complete conversation turns (user-assistant pairs) to consider in the response context. */
  history_turns?: number
  /**
   * Additional instructions for the LLM, injected into the "Additional
   * Instructions" section of the answer prompt. Does not affect retrieval.
   * The server may prepend a global prefix; see disable_user_prompt_prefix.
   */
  user_prompt?: string
  /**
   * If true, the server-side global prompt prefix is not prepended to
   * user_prompt, leaving this client in full control of the final instruction
   * text. The prefix itself is server configuration and cannot be read or
   * replaced from here. Default: false.
   */
  disable_user_prompt_prefix?: boolean
  /** Enable reranking for retrieved text chunks. If True but no rerank model is configured, a warning will be issued. Default is True. */
  enable_rerank?: boolean
  /** If True, emits retrieval progress events and a final response-time metadata line (streaming only). Default: false. */
  include_progress?: boolean
  /**
   * Restrict retrieved chunks to one evidence source (the case-analysis page's
   * provenance filter): 'raw' (original material), 'markdown' (converted
   * text) or 'okf' (derived knowledge). Needs a retrieval mode; the server
   * rejects it with 'bypass'.
   */
  source_filter?: 'raw' | 'markdown' | 'okf'
  /** Restrict retrieved chunks to these types (the case-analysis page's
   * provenance filter): 'entity', 'relation' or 'chunk'; multiple values are
   * allowed. Absent, every type is retrieved. */
  chunk_type?: string[]
}

export type QueryResponse = {
  response: string
  response_time?: number
  /**
   * Whether the answering LLM actually wrote this response. False for text a
   * query path produced without calling it — the canned no-context reply and
   * the only_need_context / only_need_prompt debug output. Absent on servers
   * older than the field.
   */
  llm_generated?: boolean
}

export type EntityUpdateResponse = {
  status: string
  message: string
  data: Record<string, any>
  operation_summary?: {
    merged: boolean
    merge_status: 'success' | 'failed' | 'not_attempted'
    merge_error: string | null
    operation_status: 'success' | 'partial_success' | 'failure'
    target_entity: string | null
    final_entity?: string | null
    renamed?: boolean
  }
}

export type DocActionResponse = {
  status: 'success' | 'partial_success' | 'failure'
  message: string
  track_id?: string
}

export type RelationCreateResponse = {
  status: string
  message: string
  data: Record<string, any>
}

export type EntityMergeResponse = {
  merged_entity?: string
  deleted_entities?: string[]
  relationships_transferred?: number
}

export type ScanResponse = {
  status: 'scanning_started' | 'scanning_skipped_pipeline_busy'
  message: string
  track_id: string
}

export type ReprocessFailedResponse = {
  status: 'reprocessing_started'
  message: string
  track_id: string
}

export type DeleteDocResponse = {
  status: 'deletion_started' | 'busy' | 'not_allowed'
  message: string
  doc_id: string
}

export type DocStatus =
  | 'pending'
  | 'parsing'
  | 'analyzing'
  | 'processing'
  | 'preprocessed'
  | 'processed'
  | 'deleting'
  | 'failed'

export type DocStatusResponse = {
  id: string
  content_summary: string
  content_length: number
  status: DocStatus
  created_at: string
  updated_at: string
  track_id?: string
  chunks_count?: number
  error_msg?: string
  metadata?: Record<string, any>
  file_path: string
  file_size?: number
  markdown_done?: boolean
  okf_done?: boolean
}

export type TrackStatusResponse = {
  track_id: string
  documents: DocStatusResponse[]
  total_count: number
  status_summary: Record<string, number>
}

export type DocumentsRequest = {
  status_filter?: DocStatus | null
  status_filters?: DocStatus[] | null
  page: number
  page_size: number
  sort_field: 'created_at' | 'updated_at' | 'id' | 'file_path'
  sort_direction: 'asc' | 'desc'
}

export type PaginationInfo = {
  page: number
  page_size: number
  total_count: number
  total_pages: number
  has_next: boolean
  has_prev: boolean
}

export type PaginatedDocsResponse = {
  documents: DocStatusResponse[]
  pagination: PaginationInfo
  status_counts: Record<string, number>
}

export type AuthStatusResponse = {
  auth_configured: boolean
  api_key_configured?: boolean
  access_token?: string
  token_type?: string
  auth_mode?: 'enabled' | 'disabled'
  message?: string
  core_version?: string
  api_version?: string
  webui_title?: string
  webui_description?: string
  /** Whether answers are labelled as AI-generated in the query UIs. */
  ai_content_notice_enabled?: boolean
}

export type PipelineStatusResponse = {
  busy: boolean
  job_name: string
  job_start?: string
  docs: number
  batchs: number
  cur_batch: number
  cancellation_requested?: boolean
  latest_message: string
  history_messages?: string[]
  update_status?: Record<string, any>
}

export type LoginResponse = {
  access_token: string
  token_type: string
  auth_mode?: 'enabled' | 'disabled'  // Authentication mode identifier
  message?: string                    // Optional message
  core_version?: string
  api_version?: string
  webui_title?: string
  webui_description?: string
  /** Whether answers are labelled as AI-generated in the query UIs. */
  ai_content_notice_enabled?: boolean
}

export const InvalidApiKeyError = 'Invalid API Key'
export const RequireApiKeError = 'API Key required'

// Axios instance
const axiosInstance = axios.create({
  baseURL: backendBaseUrl,
  headers: {
    'Content-Type': 'application/json'
  }
})

// ========== Token Management ==========
// Prevent multiple requests from triggering token refresh simultaneously
let isRefreshingGuestToken = false;
let refreshTokenPromise: Promise<string> | null = null;

// Silent refresh for guest token
const silentRefreshGuestToken = async (): Promise<string> => {
  // If already refreshing, return the same Promise
  if (isRefreshingGuestToken && refreshTokenPromise) {
    return refreshTokenPromise;
  }

  isRefreshingGuestToken = true;
  refreshTokenPromise = (async () => {
    try {
      const status = await getAuthStatus();
      if (status.access_token && webuiAuthMode(status) === 'guest') {
        const newToken = status.access_token;
        // Update localStorage
        localStorage.setItem('LIGHTRAG-API-TOKEN', newToken);
        // Update auth state
        useAuthStore.getState().login(
          newToken,
          true,
          status.core_version,
          status.api_version,
          status.webui_title || null,
          status.webui_description || null
        );
        return newToken;
      } else {
        throw new Error('Failed to get guest token');
      }
    } finally {
      isRefreshingGuestToken = false;
      refreshTokenPromise = null;
    }
  })();

  return refreshTokenPromise;
};

// Supported WebUI requests carry only the current user or guest token.
axiosInstance.interceptors.request.use((config) => {
  // Never retain credentials from a legacy or retried request config.
  config.headers.delete('X-API-Key')
  config.headers.delete('Authorization')
  // Public discovery and login must not carry a stale session.
  if (config.headers['X-Skip-Interceptor']) {
    delete config.headers['X-Skip-Interceptor'];
    return config;
  }

  const token = localStorage.getItem('LIGHTRAG-API-TOKEN');

  // Always include token if it exists, regardless of path
  if (token) {
    config.headers['Authorization'] = `Bearer ${token}`
  }

  // The selected workspace (admin header switcher); empty means the backend
  // keeps serving its own default. Discovery and login returned early above
  // WITHOUT a session, so they must not carry a workspace either.
  const workspace = getWorkspaceHeaderValue()
  if (workspace) {
    config.headers['LIGHTRAG-WORKSPACE'] = workspace
  }

  return config
})

// Interceptor：handle token renewal and authentication errors
/**
 * An HTTP error surfaced by the response interceptor.
 *
 * The status is carried as a property, not only inside the message: callers
 * branch on it (e.g. the document list treats a 4xx as a permanent client
 * error that must not trip its circuit breaker), and a plain Error left them
 * unable to tell a 404 from a network failure.
 */
export type HttpRequestError = Error & { status?: number }

export const toHttpRequestError = (
  status: number,
  statusText: string,
  data: unknown,
  url?: string
): HttpRequestError => {
  const error = new Error(
    `${status} ${statusText}\n${JSON.stringify(data)}\n${url}`
  ) as HttpRequestError
  error.status = status
  return error
}

axiosInstance.interceptors.response.use(
  (response) => {
    // ========== Check for new token from backend ==========
    const newToken = response.headers['x-new-token'];
    if (newToken) {
      localStorage.setItem('LIGHTRAG-API-TOKEN', newToken);

      // Optional: log in development mode
      if (import.meta.env.DEV) {
        console.log('[Auth] Token auto-renewed by backend');
      }

      // Update auth state with renewal tracking.
      //
      // The payload MUST go through decodeBase64Url, like every other reader
      // of a JWT here (stores/state.ts, lib/loginIdentity.ts). Bare `atob`
      // rejects the `-`/`_` alphabet, and the catch below swallows that: the
      // renewed token is already in localStorage by then, so the session
      // would carry the NEW token while `lastTokenRenewal` and
      // `tokenExpiresAt` still described the OLD one.
      try {
        const decodedPayload = decodeBase64Url(newToken.split('.')[1] ?? '');
        const payload = decodedPayload === null ? {} : JSON.parse(decodedPayload);
        const authStore = useAuthStore.getState();
        if (authStore.isAuthenticated) {
          // Track token renewal time and expiration
          const renewalTime = Date.now();
          const expiresAt = payload.exp ? payload.exp * 1000 : 0;
          authStore.setTokenRenewal(renewalTime, expiresAt);

          // Update username (usually unchanged, but just in case)
          const newUsername = payload.sub;
          if (newUsername && newUsername !== authStore.username) {
            // Need to add setUsername method or just update via login
            // For now, we'll skip username update as it's rare
          }
        }
      } catch (error) {
        console.warn('[Auth] Failed to parse renewed token:', error);
      }
    }
    // ========== End of token renewal check ==========

    return response;
  },
  async (error: AxiosError) => {
    if (error.response) {
      // Discovery failures must not recursively refresh or rediscover themselves.
      if (error.config?.url === '/auth-status') throw error;
      if (error.response?.status === 401) {
        const originalRequest = error.config;

        // 1. For login API, throw error directly
        if (originalRequest?.url?.includes('/login')) {
          throw error;
        }

        // 2. Prevent infinite retry
        if (originalRequest && (originalRequest as any)._retry) {
          navigationService.navigateToUnauthenticated();
          return Promise.reject(new AuthenticationRequiredError());
        }

        // 3. Check if in guest mode
        const authStore = useAuthStore.getState();
        const currentToken = localStorage.getItem('LIGHTRAG-API-TOKEN');
        const isGuest = currentToken && authStore.isGuestMode;

        // 4. Guest mode: silent refresh and retry
        if (isGuest && originalRequest) {
          try {
            const newToken = await silentRefreshGuestToken();

            // Mark as retried to prevent infinite loop
            (originalRequest as any)._retry = true;

            // Update token in request headers
            originalRequest.headers['Authorization'] = `Bearer ${newToken}`;

            // Retry original request
            return axiosInstance(originalRequest);
          } catch (refreshError) {
            console.error('Failed to refresh guest token:', refreshError);
            // Refresh failed, navigate to login
            navigationService.navigateToUnauthenticated();
            return Promise.reject(
              new AuthenticationRequiredError('Failed to refresh authentication', {
                cause: refreshError,
              })
            );
          }
        }

        // 5. Non-guest mode: navigate to login page
        navigationService.navigateToUnauthenticated();
        return Promise.reject(new AuthenticationRequiredError());
      }
      if (error.response.status === 403) {
        await rediscoverOnKeyFailure(error.response.data);
      }
      throw toHttpRequestError(
        error.response.status,
        error.response.statusText,
        error.response.data,
        error.config?.url
      )
    }
    throw error
  }
)

// ========== Workspace endpoints ==========
/**
 * One row of GET /workspaces: the workspace, its document count, and whether
 * its pipeline is busy. `documents` / `pipeline_busy` are display metadata
 * only — never used to gate an action.
 */
export type WorkspaceInfo = {
  workspace: string
  documents: number
  pipeline_busy: boolean
}

export type WorkspacesResponse = {
  workspaces: WorkspaceInfo[]
  default: string
}

export type CreateWorkspaceResponse = {
  workspace: string
  created: boolean
  documents: number
}

/** List workspaces; refreshes the switcher's cache. */
export const getWorkspaces = async (): Promise<WorkspacesResponse> => {
  const response = await axiosInstance.get('/workspaces')
  const data = response.data
  // Backends with a per-workspace instance registry answer with plain names
  // (list[str]); older ones answer with { workspace, documents, ... } objects.
  // Normalize at the API boundary so every consumer keeps the WorkspaceInfo
  // contract. Real document counts come from /documents/paginated instead.
  const workspaces: WorkspaceInfo[] = (data.workspaces ?? []).map(
    (entry: string | WorkspaceInfo) =>
      typeof entry === 'string'
        ? { workspace: entry, documents: 0, pipeline_busy: false }
        : entry
  )
  return { workspaces, default: data.default || '' }
}

/**
 * Create a workspace. The backend is idempotent: an existing name returns
 * created:false instead of erroring; an invalid name rejects with 400.
 */
export const createWorkspace = async (workspace: string): Promise<CreateWorkspaceResponse> => {
  const response = await axiosInstance.post('/workspaces', { workspace })
  return response.data
}

/**
 * Document status counts for ONE workspace. POST /documents/paginated with
 * the smallest legal page: `status_counts` covers ALL documents, so it is the
 * whole reply the board needs regardless of the page size.
 *
 * The workspace comes from the CALLER, not the store: the board aggregates
 * counts for every case at once, while the request interceptor can only
 * inject the single currently-selected workspace. `X-Skip-Interceptor` (the
 * public-discovery escape hatch) skips the store-driven header, so this
 * request sets the auth token and the workspace itself. Token refresh is
 * skipped along with it: a rejected board surfaces as a fetch error, the
 * board retries on its next load.
 */
export const getDocumentStatusCounts = async (
  workspace: string
): Promise<Record<string, number>> => {
  const token = localStorage.getItem('LIGHTRAG-API-TOKEN')
  const response = await axiosInstance.post(
    '/documents/paginated',
    // The backend's DocumentsPaginatedRequest requires page_size >= 10.
    // status_counts covers ALL documents, so the smallest legal page still
    // returns the full per-status distribution the kanban board needs.
    { page: 1, page_size: 10, sort_field: 'created_at', sort_direction: 'desc' },
    {
      headers: {
        'X-Skip-Interceptor': 'true',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        'LIGHTRAG-WORKSPACE': workspace
      }
    }
  )
  return response.data.status_counts ?? {}
}

/**
 * Workspace-scoped board actions (same escape-hatch pattern as
 * getDocumentStatusCounts): the kanban drag targets ONE dragged case, not the
 * store-selected one, so each request skips the interceptor's entry-wide
 * workspace and sets the dragged case itself.
 */
const workspaceHeaders = (workspace: string): Record<string, string> => {
  const token = localStorage.getItem('LIGHTRAG-API-TOKEN')
  return {
    'X-Skip-Interceptor': 'true',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    'LIGHTRAG-WORKSPACE': workspace
  }
}

export const scanNewDocumentsForWorkspace = async (
  workspace: string
): Promise<ScanResponse> => {
  const response = await axiosInstance.post('/documents/scan', {}, { headers: workspaceHeaders(workspace) })
  return response.data
}

export const reprocessFailedForWorkspace = async (
  workspace: string
): Promise<ReprocessFailedResponse> => {
  const response = await axiosInstance.post('/documents/reprocess_failed', {}, { headers: workspaceHeaders(workspace) })
  return response.data
}

export const clearDocumentsForWorkspace = async (
  workspace: string
): Promise<DocActionResponse> => {
  const response = await axiosInstance.delete('/documents', { headers: workspaceHeaders(workspace) })
  return response.data
}

// ── Law-case-workbench: /config family (settings page) ──────────────────

export type ConfigField = {
  key: string
  value: string
  default: string
}

export type ConfigGroup = {
  group: 'embedding' | 'llm' | 'advanced'
  fields: ConfigField[]
}

export type ConfigResponse = {
  groups: ConfigGroup[]
}

export type ConnectionTestResult = {
  connected: boolean
  latency_ms: number
  model: string
  error: string
  /** Embedding probe only. */
  dimensions?: number
}

export type ConnectionTestResponse = {
  llm: ConnectionTestResult
  embedding: ConnectionTestResult
}

/** Read-only config display: fields driven by env.example, values from .env. */
export const getConfig = async (): Promise<ConfigResponse> => {
  const response = await axiosInstance.get('/config')
  return response.data
}

/** LLM + Embedding connectivity probe (status, latency, model, dimensions). */
export const testConnection = async (): Promise<ConnectionTestResponse> => {
  const response = await axiosInstance.post('/config/test')
  return response.data
}

export type ConfigSaveResponse = {
  success: boolean
  restart_required: boolean
  message: string
  updated_keys: string[]
}

/** Atomically write KEY=VALUE pairs to .env. No hot-reload: restart required. */
export const saveConfig = async (
  config: Record<string, string>
): Promise<ConfigSaveResponse> => {
  const response = await axiosInstance.post('/config/save', { config })
  return response.data
}

// ── Law-case-workbench: /ontology family (ontology page) ─────────────────

export type OntologyClassNode = {
  label: string
  count: number
  children: OntologyClassNode[]
}

export type OntologyClassesResponse = {
  class_tree: OntologyClassNode[]
  /** 'extracted' once an AI extraction has completed, else 'aggregated'. */
  source: 'extracted' | 'aggregated'
  entities_with_class?: number | null
  total_entities?: number
}

export type OntologyAlignment = {
  id: string
  concept_a: string
  concept_b: string
  similarity: number
  similarity_method: string
  created_at: number
}

export type OntologyAlignmentsResponse = {
  alignments: OntologyAlignment[]
  total: number
}

export type OntologyExtractionResponse = {
  status: string
  message: string
  data: { task_id: string; status: string }
}

export type OntologyConceptsResponse = {
  concepts: string[]
  total: number
}

export const getOntologyClasses = async (): Promise<OntologyClassesResponse> => {
  const response = await axiosInstance.get('/ontology/classes')
  return response.data
}

export const getOntologyAlignments = async (
  limit = 100
): Promise<OntologyAlignmentsResponse> => {
  const response = await axiosInstance.get(`/ontology/alignments?limit=${limit}`)
  return response.data
}

export const createOntologyAlignment = async (
  conceptA: string,
  conceptB: string
): Promise<{ status: string; message: string; data: OntologyAlignment }> => {
  const response = await axiosInstance.post('/ontology/alignments', {
    concept_a: conceptA,
    concept_b: conceptB
  })
  return response.data
}

export const triggerOntologyExtraction = async (
  force = false
): Promise<OntologyExtractionResponse> => {
  const response = await axiosInstance.post(`/ontology/extract${force ? '?force=true' : ''}`)
  return response.data
}

/** The ontology export artifact as a blob (browser-side download). */
export const exportOntology = async (): Promise<Blob> => {
  const response = await axiosInstance.get('/ontology/export', { responseType: 'blob' })
  return response.data
}

export const getOntologyConcepts = async (
  limit = 100
): Promise<OntologyConceptsResponse> => {
  const response = await axiosInstance.get(`/ontology/concepts?limit=${limit}`)
  return response.data
}

export const addOntologyConcept = async (
  name: string
): Promise<{ status: string; message: string; data: { name: string } }> => {
  const response = await axiosInstance.post('/ontology/concepts', { name })
  return response.data
}

// ── Law-case-workbench: case operations ──────────────────────────────────

export type TimelineEntry = {
  time: string
  event: string
  source: string
}

export type CaseTimelineResponse = {
  case_id: string
  timeline: TimelineEntry[]
}

/**
 * Run the LLM timeline extraction for one case. Synchronous on the server:
 * the whole extraction succeeds or answers 500 having stored nothing, so a
 * failure is always retryable — the next call re-runs from scratch.
 */
export const extractCaseTimeline = async (
  caseId: string
): Promise<CaseTimelineResponse> => {
  const response = await axiosInstance.post(`/cases/${encodeURIComponent(caseId)}/timeline`)
  return response.data
}

/** A registered case's record (GET /cases). The case id IS the workspace
 *  name: the backend's `CaseRecord.to_dict()` uses `workspace`, not
 *  `case_id`, and carries the human-set `status` (one of 待立案/调查中/
 *  审理中/已结案) plus mirror statistics. */
export type CaseRecord = {
  workspace: string
  title: string
  case_number: string
  status: string
  deadline: string
  lead_lawyer: string
  amount: string
  created_at: string
  updated_at: string
  uploaded_count: number
  ai_analysis_ratio: number
}

export type CasesResponse = { cases: CaseRecord[] }

export const getCases = async (): Promise<CasesResponse> => {
  const response = await axiosInstance.get('/cases')
  return response.data
}

export type CaseCreatePayload = {
  case_id: string
  title: string
  status?: string
}

/** Register a case at a status (POST /cases, 201). */
export const createCase = async (
  caseId: string,
  title: string,
  status?: string
): Promise<CaseRecord> => {
  const payload: CaseCreatePayload = { case_id: caseId, title }
  if (status) payload.status = status
  const response = await axiosInstance.post('/cases', payload)
  return response.data
}

/** Edit a registered case's human-set status (PUT /cases/{case_id}). */
export const updateCaseStatus = async (
  caseId: string,
  status: string
): Promise<CaseRecord> => {
  const response = await axiosInstance.put(`/cases/${encodeURIComponent(caseId)}`, { status })
  return response.data
}

/**
 * Persist a kanban lane move as the case's status. Idempotent: a workspace
 * that is not a registered case yet is created directly at the target
 * status, so a drag never needs a separate "create case" step.
 *
 * The server-default case (empty workspace name) has no /cases record —
 * the registry refuses the default workspace on purpose — so its lane is
 * client-side only (see features/workspace/caseLaneOverrides.ts).
 */
export const persistCaseLane = async (caseId: string, status: string): Promise<void> => {
  if (!caseId) return
  try {
    await updateCaseStatus(caseId, status)
  } catch (error) {
    // The response interceptor wraps AxiosError into HttpRequestError (with
    // `status`), except for /auth-status which rethrows the AxiosError.
    const httpStatus = axios.isAxiosError(error)
      ? error.response?.status
      : (error as HttpRequestError).status
    if (httpStatus === 404) {
      await createCase(caseId, caseId, status)
    } else {
      throw error
    }
  }
}

// ── Law-case-workbench: document extensions (source page) ────────────────

export type DocumentStats = {
  total: number
  markdown_converted: number
  okf_ready: number
  storage_usage: { documents: number; media: number }
}

export type OkfSummary = {
  doc_id: string
  okf_ready: boolean
  entity_count: number
  relation_count: number
  knowledge_chunk_count: number
  confidence: number
}

export const getDocumentStats = async (): Promise<DocumentStats> => {
  const response = await axiosInstance.get('/documents/stats')
  return response.data
}

export const getOkfSummary = async (docId: string): Promise<OkfSummary> => {
  const response = await axiosInstance.get(`/documents/${encodeURIComponent(docId)}/okf_summary`)
  return response.data
}

// API methods
export const queryGraphs = async (
  label: string,
  maxDepth: number,
  maxNodes: number
): Promise<LightragGraphType> => {
  const response = await axiosInstance.get(`/graphs?label=${encodeURIComponent(label)}&max_depth=${maxDepth}&max_nodes=${maxNodes}`)
  return response.data
}

export const getGraphLabels = async (): Promise<string[]> => {
  const response = await axiosInstance.get('/graph/label/list')
  return response.data
}

export const getPopularLabels = async (limit: number = popularLabelsDefaultLimit): Promise<string[]> => {
  const response = await axiosInstance.get(`/graph/label/popular?limit=${limit}`)
  return response.data
}

export const searchLabels = async (query: string, limit: number = searchLabelsDefaultLimit): Promise<string[]> => {
  const response = await axiosInstance.get(`/graph/label/search?q=${encodeURIComponent(query)}&limit=${limit}`)
  return response.data
}

export const checkHealth = async (): Promise<
  LightragStatus | { status: 'error'; message: string }
> => {
  try {
    // Explicit timeout: the axios instance sets none, so a backend whose
    // event loop is blocked would leave this request hanging and the health
    // state would neither succeed nor fail. Kept below healthCheckInterval
    // so probes cannot pile up.
    const response = await axiosInstance.get('/health', {
      timeout: healthCheckTimeout * 1000
    })
    return response.data
  } catch (error) {
    return {
      status: 'error',
      message: errorMessage(error)
    }
  }
}

/** Verify the current bearer on a protected route; /health is whitelisted. */
export const verifyCredentials = async (): Promise<void> => {
  await axiosInstance.get('/auth/verify')
}

export const getSupportedFileTypes = async (signal?: AbortSignal): Promise<SupportedFileTypes> => {
  const response = await axiosInstance.get('/documents/supported_file_types', { signal })
  return response.data
}

export const scanNewDocuments = async (): Promise<ScanResponse> => {
  const response = await axiosInstance.post('/documents/scan')
  return response.data
}

export const reprocessFailedDocuments = async (): Promise<ReprocessFailedResponse> => {
  const response = await axiosInstance.post('/documents/reprocess_failed')
  return response.data
}

export const queryText = async (
  request: QueryRequest,
  signal?: AbortSignal
): Promise<QueryResponse> => {
  const response = await axiosInstance.post('/query', request, { signal })
  return response.data
}

/**
 * True when an error originates from the user aborting the request (Stop
 * button) rather than a real failure. Used to suppress error rendering and any
 * auth-failure side effects (e.g. redirecting to login) on user cancellation.
 */
export const isUserAbortError = (
  signal: AbortSignal | undefined,
  error: unknown
): boolean => Boolean(signal?.aborted) || (error as Error)?.name === 'AbortError'

/**
 * Read an NDJSON (application/x-ndjson) stream from a fetch Response body
 * and dispatch each parsed line to ``onChunk`` / ``onError``.
 *
 * Extracted from ``queryTextStream`` so the normal path and the guest-token
 * retry path share the same parsing logic without duplication.
 */
async function _readNdjsonStream(
  response: Response,
  onChunk: (chunk: string) => void,
  onError: ((error: string) => void) | undefined,
  onResponseTime?: (seconds: number) => void,
  onProgress?: (event: string) => void,
  onLlmGenerated?: (llmGenerated: boolean) => void
): Promise<void> {
  if (!response.body) {
    throw new Error('Response body is null');
  }

  // One dispatcher for both readers below (the loop and the trailing buffer).
  // `llm_generated` is checked FIRST and separately: the server carries it on
  // the SAME line as a complete (non-streamed) response, and the caller must
  // know what the content is before the content arrives.
  const dispatch = (parsed: any): void => {
    if (typeof parsed.llm_generated === 'boolean') {
      onLlmGenerated?.(parsed.llm_generated);
    }
    if (parsed.response) {
      onChunk(parsed.response);
    } else if (parsed.error) {
      onError?.(parsed.error);
    } else if (parsed.response_time !== undefined && onResponseTime) {
      onResponseTime(parsed.response_time);
    } else if (parsed.progress && onProgress) {
      onProgress(parsed.progress);
    }
    // references-only lines are silently consumed —
    // the caller only cares about response chunks and errors.
  };

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });

      // Process complete lines (NDJSON)
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;

        try {
          dispatch(JSON.parse(trimmed));
        } catch {
          // Truncated or malformed JSON — log and skip the line so one
          // bad line does not kill the whole stream.
          console.warn('Failed to parse NDJSON line:', trimmed.substring(0, 120));
        }
      }
    }
  } finally {
    // Always release the reader lock, even on abort
    try {
      reader.releaseLock();
    } catch {
      // Already released or never acquired
    }
  }

  // Process any remaining data in the buffer after the stream ends
  if (buffer.trim()) {
    try {
      dispatch(JSON.parse(buffer));
    } catch {
      console.warn('Failed to parse final NDJSON buffer:', buffer.substring(0, 120));
      onError?.(
        'Response stream ended with incomplete data — the response may be truncated.'
      );
    }
  }
}

/**
 * Build auth headers for the streaming fetch request.
 */
function _buildStreamHeaders(): HeadersInit {
  const token = localStorage.getItem('LIGHTRAG-API-TOKEN');
  const workspace = getWorkspaceHeaderValue();
  const headers: HeadersInit = {
    'Content-Type': 'application/json',
    Accept: 'application/x-ndjson',
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  // Same selected workspace as the axios interceptor: native fetch bypasses
  // it, so the header is built here. Empty selection injects nothing.
  if (workspace) {
    headers['LIGHTRAG-WORKSPACE'] = workspace;
  }
  return headers;
}

/**
 * Classify a fetch error and produce a user-friendly message for
 * ``onError``, or ``null`` when the error should be silently swallowed
 * (e.g. user-initiated abort).
 */
function _classifyStreamError(
  error: unknown,
  signal: AbortSignal | undefined
): string | null {
  if (isUserAbortError(signal, error)) {
    return null; // Stop button — exit silently
  }

  const message = errorMessage(error);

  const statusCodeMatch = message.match(/^(\d{3})\s/);
  if (statusCodeMatch) {
    const statusCode = parseInt(statusCodeMatch[1], 10);
    switch (statusCode) {
      case 403:
        // Keep useful backend diagnostics; capability rediscovery happens
        // before classification, never by retrying with another credential.
        if (message.includes(InvalidApiKeyError)) {
          return `${InvalidApiKeyError} (403 Forbidden)`;
        }
        if (message.includes(RequireApiKeError)) {
          return `${RequireApiKeError} (403 Forbidden)`;
        }
        return 'You do not have permission to access this resource (403 Forbidden)';
      case 404:
        return 'The requested resource does not exist (404 Not Found)';
      case 429:
        return 'Too many requests, please try again later (429 Too Many Requests)';
      case 500:
      case 502:
      case 503:
      case 504:
        return `Server error, please try again later (${statusCode})`;
      default:
        return message;
    }
  }

  if (
    message.includes('NetworkError') ||
    message.includes('Failed to fetch') ||
    message.includes('Network request failed')
  ) {
    return 'Network connection error, please check your internet connection';
  }

  if (message.includes('Error parsing') || message.includes('SyntaxError')) {
    return 'Error processing response data';
  }

  return message;
}

/** Re-discover deployment capabilities, without retrying the failed request. */
async function rediscoverOnKeyFailure(data: unknown): Promise<void> {
  const detail = data && typeof data === 'object' ? (data as { detail?: unknown }).detail : null;
  if (detail === InvalidApiKeyError || detail === RequireApiKeError) {
    // The capability response, not a 403 by itself, selects the UI flow.
    try { await getAuthStatus(); } catch { /* Preserve the original request error. */ }
  }
}

/**
 * Format a non-ok streaming ``Response`` into the canonical error string that
 * ``_classifyStreamError`` understands (``"<status> <statusText>\n{...}\n<url>"``)
 * and throw it. Always throws — the return type is ``never``.
 *
 * Shared by the first response and the refreshed-retry response so that an
 * HTTP error (403/429/5xx, …) is classified identically on both paths.
 */
async function _throwStreamHttpError(response: Response): Promise<never> {
  let errorBody = 'Unknown error';
  try {
    errorBody = await response.text();
    if (response.status === 403) {
      try { await rediscoverOnKeyFailure(JSON.parse(errorBody)); } catch { /* Non-JSON error. */ }
    }
  } catch {
    /* ignore */
  }
  throw new Error(
    `${response.status} ${response.statusText}\n${JSON.stringify({ error: errorBody })}\n${backendBaseUrl}/query/stream`
  );
}

export const queryTextStream = async (
  request: QueryRequest,
  onChunk: (chunk: string) => void,
  onError?: (error: string) => void,
  signal?: AbortSignal,
  onResponseTime?: (seconds: number) => void,
  onProgress?: (event: string) => void,
  // Reports the server's verdict on whether the answering LLM wrote the
  // content of a complete (non-streamed) response line. Streamed chunks carry
  // no flag — they always come from the LLM.
  onLlmGenerated?: (llmGenerated: boolean) => void
) => {
  const headers = _buildStreamHeaders();

  try {
    const response = await fetch(`${backendBaseUrl}/query/stream`, {
      method: 'POST',
      headers,
      body: JSON.stringify(request),
      signal,
    });

    // The response whose body we ultimately read — replaced by the retry
    // response when a guest token is silently refreshed below.
    let activeResponse = response;

    if (!response.ok) {
      // --- 401 guest-token retry -------------------------------------------
      if (response.status === 401) {
        const currentToken = localStorage.getItem('LIGHTRAG-API-TOKEN');
        const isGuest =
          currentToken && useAuthStore.getState().isGuestMode;

        if (isGuest) {
          // Only the token refresh + retry fetch are guarded here: a failure
          // of the refresh itself (or a user abort) is an auth problem and
          // routes to login. The retried HTTP *response*, however, is handled
          // with the same logic as the first response below, so a 403/429/5xx
          // on retry is classified by the outer catch rather than mislabelled
          // as an auth-refresh failure.
          let retryResponse: Response;
          try {
            const newToken = await silentRefreshGuestToken();
            const retryHeaders: Record<string, string> = { ...(headers as Record<string, string>) };
            retryHeaders['Authorization'] = `Bearer ${newToken}`;

            retryResponse = await fetch(`${backendBaseUrl}/query/stream`, {
              method: 'POST',
              headers: retryHeaders,
              body: JSON.stringify(request),
              signal,
            });
          } catch (refreshError) {
            if (isUserAbortError(signal, refreshError)) {
              return;
            }
            console.error(
              'Failed to refresh guest token for streaming:',
              refreshError
            );
            navigationService.navigateToUnauthenticated();
            throw new AuthenticationRequiredError('Failed to refresh authentication', {
              cause: refreshError,
            });
          }

          if (!retryResponse.ok) {
            if (retryResponse.status === 401) {
              // Refreshed token still rejected → genuine auth failure
              navigationService.navigateToUnauthenticated();
              throw new AuthenticationRequiredError();
            }
            // Non-auth HTTP error on retry → classify like the first response
            await _throwStreamHttpError(retryResponse);
          }

          activeResponse = retryResponse;
        } else {
          // Non-guest 401 → login
          navigationService.navigateToUnauthenticated();
          throw new AuthenticationRequiredError();
        }
      } else {
        // --- Other HTTP errors ---------------------------------------------
        await _throwStreamHttpError(response);
      }
    }

    // --- Read the NDJSON stream (happy path or refreshed retry) ------------
    await _readNdjsonStream(
      activeResponse,
      onChunk,
      onError,
      onResponseTime,
      onProgress,
      onLlmGenerated
    );
  } catch (error) {
    // Auth termination is NOT an answer failure: navigation to the entry's
    // unauthenticated route already happened above. Rethrow the typed error
    // so the query session ends quietly instead of rendering it as an
    // assistant error via onError.
    if (isAuthenticationRequiredError(error)) {
      throw error;
    }
    const classified = _classifyStreamError(error, signal);
    if (classified === null) {
      return; // User abort — silent exit
    }
    console.error('Stream request error:', classified);
    onError?.(classified);
  }
};

export const insertText = async (text: string): Promise<DocActionResponse> => {
  const response = await axiosInstance.post('/documents/text', { text })
  return response.data
}

export const insertTexts = async (texts: string[]): Promise<DocActionResponse> => {
  const response = await axiosInstance.post('/documents/texts', { texts })
  return response.data
}

export const uploadDocument = async (
  file: File,
  onUploadProgress?: (percentCompleted: number) => void
): Promise<DocActionResponse> => {
  const formData = new FormData()
  formData.append('file', file)

  const response = await axiosInstance.post('/documents/upload', formData, {
    headers: {
      'Content-Type': 'multipart/form-data'
    },
    // prettier-ignore
    onUploadProgress:
      onUploadProgress !== undefined
        ? (progressEvent) => {
          const percentCompleted = Math.round((progressEvent.loaded * 100) / progressEvent.total!)
          onUploadProgress(percentCompleted)
        }
        : undefined
  })
  return response.data
}

export const batchUploadDocuments = async (
  files: File[],
  onUploadProgress?: (fileName: string, percentCompleted: number) => void
): Promise<DocActionResponse[]> => {
  return await Promise.all(
    files.map(async (file) => {
      return await uploadDocument(file, (percentCompleted) => {
        onUploadProgress?.(file.name, percentCompleted)
      })
    })
  )
}

/**
 * Clears every document from the RAG system.
 *
 * `clearLlmCache` folds what used to be a separate POST /documents/clear_cache
 * into this call, so dropping the cache runs inside the destructive pipeline
 * reservation this endpoint already takes. Off by default: the cache survives
 * a clear so re-adding the same documents reuses the extraction results
 * already paid for.
 */
export const clearDocuments = async (
  clearLlmCache: boolean = false
): Promise<DocActionResponse> => {
  const response = await axiosInstance.delete('/documents', {
    params: { clear_llm_cache: clearLlmCache }
  })
  return response.data
}

export const deleteDocuments = async (
  docIds: string[],
  deleteFile: boolean = false,
  deleteLLMCache: boolean = false
): Promise<DeleteDocResponse> => {
  const response = await axiosInstance.delete('/documents/delete_document', {
    data: { doc_ids: docIds, delete_file: deleteFile, delete_llm_cache: deleteLLMCache }
  })
  return response.data
}

export const getAuthStatus = async (): Promise<AuthStatusResponse> => {
  try {
    // Add a timeout to the request to prevent hanging
    const response = await axiosInstance.get('/auth-status', {
      timeout: 5000, // 5 second timeout
      headers: {
        'Accept': 'application/json',
        'X-Skip-Interceptor': 'true'
      }
    });

    const data = response.data;
    if (!data || typeof data !== 'object' || typeof data.auth_configured !== 'boolean') {
      throw new Error('Invalid authentication discovery response');
    }
    if (webuiAuthMode(data) === 'guest' &&
        (typeof data.access_token !== 'string' || !data.access_token.trim())) {
      throw new Error('Guest access requires a guest token');
    }
    applyAiContentNoticeFlag(data.ai_content_notice_enabled);
    applyWebUIAuthStatus(data);
    return data;
  } catch (error) {
    console.error('Failed to get auth status:', errorMessage(error));
    throw error;
  }
}

export const getPipelineStatus = async (): Promise<PipelineStatusResponse> => {
  const response = await axiosInstance.get('/documents/pipeline_status', {
    timeout: pipelineStatusTimeout * 1000
  })
  return response.data
}

export const cancelPipeline = async (): Promise<{
  status: 'cancellation_requested' | 'not_busy'
  message: string
}> => {
  const response = await axiosInstance.post('/documents/cancel_pipeline')
  return response.data
}

export const loginToServer = async (username: string, password: string): Promise<LoginResponse> => {
  const formData = new URLSearchParams();
  formData.append('username', username);
  formData.append('password', password);
  formData.append('grant_type', 'password');

  const response = await axiosInstance.post('/login', formData, {
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      // Login establishes a new identity; do not send a stale session token.
      'X-Skip-Interceptor': 'true'
    }
  });

  applyAiContentNoticeFlag(response.data?.ai_content_notice_enabled);

  return response.data;
}

/**
 * Updates an entity's properties in the knowledge graph
 * @param entityName The name of the entity to update
 * @param updatedData Dictionary containing updated attributes
 * @param allowRename Whether to allow renaming the entity (default: false)
 * @param allowMerge Whether to merge into an existing entity when renaming to a duplicate name
 * @returns Promise with the updated entity information
 */
export const updateEntity = async (
  entityName: string,
  updatedData: Record<string, any>,
  allowRename: boolean = false,
  allowMerge: boolean = false
): Promise<EntityUpdateResponse> => {
  const response = await axiosInstance.post('/graph/entity/edit', {
    entity_name: entityName,
    updated_data: updatedData,
    allow_rename: allowRename,
    allow_merge: allowMerge
  })
  return response.data
}

/**
 * Updates a relation's properties in the knowledge graph
 * @param sourceEntity The source entity name
 * @param targetEntity The target entity name
 * @param updatedData Dictionary containing updated attributes
 * @returns Promise with the updated relation information
 */
export const updateRelation = async (
  sourceEntity: string,
  targetEntity: string,
  updatedData: Record<string, any>
): Promise<DocActionResponse> => {
  const response = await axiosInstance.post('/graph/relation/edit', {
    source_id: sourceEntity,
    target_id: targetEntity,
    updated_data: updatedData
  })
  return response.data
}

/**
 * Creates a relation between two existing entities in the knowledge graph
 * @param sourceEntity The source entity name (must already exist)
 * @param targetEntity The target entity name (must already exist)
 * @param relationData Relation attributes such as description and keywords
 * @returns Promise with the relation creation result
 */
export const createRelation = async (
  sourceEntity: string,
  targetEntity: string,
  relationData: Record<string, any>
): Promise<RelationCreateResponse> => {
  const response = await axiosInstance.post('/graph/relation/create', {
    source_entity: sourceEntity,
    target_entity: targetEntity,
    relation_data: relationData
  })
  return response.data
}

/**
 * Merges multiple duplicate entities into a single target entity, transferring
 * all of their relationships. The merge is irreversible: the source entities
 * are deleted and their edges are rewired to the target.
 * @param sourceEntities Entity names to merge and delete
 * @param targetEntity The entity that receives all relationships
 * @returns Promise with the merge operation details
 */
export const mergeEntities = async (
  sourceEntities: string[],
  targetEntity: string
): Promise<EntityMergeResponse> => {
  const response = await axiosInstance.post('/graph/entities/merge', {
    entities_to_change: sourceEntities,
    entity_to_change_into: targetEntity
  })
  return response.data.data
}

/**
 * Checks if an entity name already exists in the knowledge graph
 * @param entityName The entity name to check
 * @returns Promise with boolean indicating if the entity exists
 */
export const checkEntityNameExists = async (entityName: string): Promise<boolean> => {
  try {
    const response = await axiosInstance.get(`/graph/entity/exists?name=${encodeURIComponent(entityName)}`)
    return response.data.exists
  } catch (error) {
    console.error('Error checking entity name:', error)
    return false
  }
}

/**
 * Creates a new relation between two EXISTING entities (POST /graph/relation/create).
 * The backend validates both entities exist, rejects duplicates, embeds the
 * relation and reports failures (missing entity, pipeline busy) as HTTP errors.
 * @param sourceEntity Name of the source entity (must already exist)
 * @param targetEntity Name of the target entity (must already exist)
 * @param relationData Relation properties: description, keywords, source_id
 *   (evidence chunks joined with <SEP>), weight (>= distinct source IDs), plus
 *   any custom properties
 * @returns Promise with the created relation (data: src_id/tgt_id/properties)
 */
export const createRelation = async (
  sourceEntity: string,
  targetEntity: string,
  relationData: Record<string, any>
): Promise<Record<string, any>> => {
  const response = await axiosInstance.post('/graph/relation/create', {
    source_entity: sourceEntity,
    target_entity: targetEntity,
    relation_data: relationData
  })
  return response.data
}

/** AI-clean a document's Markdown (POST /documents/{id}/markdown/clean). */
export const cleanDocumentMarkdown = async (
  docId: string
): Promise<{ status: string; fixes: number; data_points: number }> => {
  const response = await axiosInstance.post(`/documents/${encodeURIComponent(docId)}/markdown/clean`)
  return response.data
}

/** Trigger OKF graph-attribution generation for a document (POST .../okf/generate). */
export const generateDocumentOkf = async (
  docId: string
): Promise<{ status: string; task_id: string; doc_id: string }> => {
  const response = await axiosInstance.post(`/documents/${encodeURIComponent(docId)}/okf/generate`)
  return response.data
}

/** Case entity side panel: entities from the case workspace's graph. */
export const getCaseEntities = async (
  caseId: string
): Promise<{ case_id: string; entities: { name: string; entity_type: string; description: string }[] }> => {
  const response = await axiosInstance.get(`/cases/${encodeURIComponent(caseId)}/entities`)
  return response.data
}

/** Analysis-page evidence progress: mirror fields + graph coverage. */
export const getCaseEvidenceProgress = async (
  caseId: string
): Promise<{ uploaded_count: number; ai_analysis_ratio: number; graph_entity_count: number }> => {
  const response = await axiosInstance.get(`/cases/${encodeURIComponent(caseId)}/evidence-progress`)
  return response.data
}

/**
 * Runs a single natural-language graph operation via the AI assistant.
 * (POST /graph/assistant) Returns a structured operation result.
 */
export const runGraphAssistant = async (
  instruction: string,
  workspace?: string
): Promise<Record<string, any>> => {
  const response = await axiosInstance.post('/graph/assistant', {
    instruction,
    workspace: workspace ?? null
  })
  return response.data
}

/**
 * Creates a new entity node in the knowledge graph (POST /graph/entity/create).
 * @param entityName Unique name for the new entity
 * @param entityData Entity properties (e.g. description, entity_type)
 */
export const createEntity = async (
  entityName: string,
  entityData: Record<string, any>
): Promise<Record<string, any>> => {
  const response = await axiosInstance.post('/graph/entity/create', {
    entity_name: entityName,
    entity_data: entityData
  })
  return response.data
}

/**
 * Deletes an entity and all its relationships (DELETE /graph/entity/delete).
 * @param entityName Name of the entity to delete
 */
export const deleteEntity = async (entityName: string): Promise<Record<string, any>> => {
  const response = await axiosInstance.delete('/graph/entity/delete', {
    data: { entity_name: entityName }
  })
  return response.data
}

/**
 * Merges multiple entities into one, preserving every relationship
 * (POST /graph/entities/merge). The sources are deleted and their edges
 * are rewired to the target; the merge is irreversible — the UI confirms
 * before submitting.
 * @param entitiesToChange Entity names to merge away (>= 1)
 * @param entityToChangeInto Entity that receives all relationships
 * @returns Promise with the merge result (merged_entity, deleted_entities, relationships_transferred)
 */
export const mergeEntities = async (
  entitiesToChange: string[],
  entityToChangeInto: string
): Promise<Record<string, any>> => {
  const response = await axiosInstance.post('/graph/entities/merge', {
    entities_to_change: entitiesToChange,
    entity_to_change_into: entityToChangeInto
  })
  return response.data
}

/**
 * Get the processing status of documents by tracking ID
 * @param trackId The tracking ID returned from upload, text, or texts endpoints
 * @returns Promise with the track status response containing documents and summary
 */
export const getTrackStatus = async (trackId: string): Promise<TrackStatusResponse> => {
  const response = await axiosInstance.get(`/documents/track_status/${encodeURIComponent(trackId)}`)
  return response.data
}

/**
 * One document's stored content for a tab (RAW / markdown).
 *
 * The backend's content contract: an empty id answers 400, an unrecognized
 * format 422, an unknown document 404, and a `raw` request whose id matches
 * several documents 409 — every one of those surfaces here as a rejected
 * promise, never as a half-body.
 *
 * Response shapes per format: `raw` serves text/plain, `markdown` serves
 * JSON (the caller serializes). OKF has no endpoint yet — the UI keeps the
 * tab as a placeholder and never calls this with `okf`.
 */
export const getDocumentContent = async (docId: string, format: string): Promise<string> => {
  const response = await axiosInstance.get(
    `/documents/${encodeURIComponent(docId)}/content?format=${format}`
  )
  const data = response.data
  return typeof data === 'string' ? data : JSON.stringify(data, null, 2)
}

/** GET /documents/{id}/content?format=markdown — the stored text body plus
 *  the optimistic-concurrency token PUT expects. Unlike getDocumentContent,
 *  the JSON envelope is NOT stringified: the editor needs the raw text. */
export type DocumentMarkdown = {
  content: string
  format: 'markdown'
  doc_id: string
  updated_at: string | null
}

export const getDocumentMarkdown = async (docId: string): Promise<DocumentMarkdown> => {
  const response = await axiosInstance.get(
    `/documents/${encodeURIComponent(docId)}/content`,
    { params: { format: 'markdown' } }
  )
  const data = response.data
  // Guard the contract: a text/plain reply or a malformed envelope must not
  // become the editor's initial value (that would silently wipe the body).
  if (!data || typeof data !== 'object' || typeof data.content !== 'string') {
    throw new Error('Unexpected markdown content response')
  }
  return {
    content: data.content,
    format: 'markdown',
    doc_id: data.doc_id ?? docId,
    updated_at: typeof data.updated_at === 'string' ? data.updated_at : null
  }
}

/** PUT /documents/{id}/content — overwrite the stored text body (the md
 *  editing / data-cleaning write). `updatedAt` is the token returned by
 *  getDocumentMarkdown; a stale one is refused by the server with 409. */
export const saveDocumentContent = async (
  docId: string,
  content: string,
  updatedAt?: string | null
): Promise<DocumentMarkdown> => {
  const body: { content: string; updated_at?: string } = { content }
  if (updatedAt) body.updated_at = updatedAt
  const response = await axiosInstance.put(
    `/documents/${encodeURIComponent(docId)}/content`,
    body
  )
  const data = response.data
  if (!data || typeof data !== 'object' || typeof data.content !== 'string') {
    throw new Error('Unexpected markdown save response')
  }
  return {
    content: data.content,
    format: 'markdown',
    doc_id: data.doc_id ?? docId,
    updated_at: typeof data.updated_at === 'string' ? data.updated_at : null
  }
}

/**
 * The document's file as the backend freezes it (GET /documents/{id}/download,
 * a FileResponse with Content-Disposition: attachment). Binary-safe — the
 * blob carries whatever the storage held, so a raw file downloads byte-exact
 * even when the text endpoint would refuse it.
 */
export const downloadDocument = async (docId: string): Promise<Blob> => {
  const response = await axiosInstance.get(
    `/documents/${encodeURIComponent(docId)}/download`,
    { responseType: 'blob' }
  )
  return response.data as Blob
}

type InFlightPaginatedDocumentRequest = {
  controller: AbortController
  promise: Promise<PaginatedDocsResponse>
  subscriberCount: number
}

const getPaginatedDocumentsRequestKey = (request: DocumentsRequest): string =>
  JSON.stringify(request)

// Deduplicate in-flight paginated document requests with identical parameters.
// This prevents duplicate backend calls caused by overlapping timers/effects or
// React StrictMode double-mount behavior in development.
const inFlightPaginatedDocumentRequests = new Map<
  string,
  InFlightPaginatedDocumentRequest
>()

const releasePaginatedDocumentSubscriber = (
  requestKey: string,
  requestEntry: InFlightPaginatedDocumentRequest,
  abortIfLastSubscriber: boolean
): void => {
  requestEntry.subscriberCount = Math.max(0, requestEntry.subscriberCount - 1)

  if (requestEntry.subscriberCount !== 0) {
    return
  }

  if (inFlightPaginatedDocumentRequests.get(requestKey) === requestEntry) {
    inFlightPaginatedDocumentRequests.delete(requestKey)
  }

  if (abortIfLastSubscriber) {
    requestEntry.controller.abort()
  }
}

const subscribeToPaginatedDocumentsRequest = (
  request: DocumentsRequest
): {
  requestKey: string
  requestEntry: InFlightPaginatedDocumentRequest
  release: (abortIfLastSubscriber: boolean) => void
} => {
  const requestKey = getPaginatedDocumentsRequestKey(request)
  let requestEntry = inFlightPaginatedDocumentRequests.get(requestKey)

  if (!requestEntry) {
    const controller = new AbortController()
    requestEntry = {
      controller,
      subscriberCount: 0,
      promise: paginatedDocumentsPost(request, controller)
        .finally(() => {
          if (inFlightPaginatedDocumentRequests.get(requestKey) === requestEntry) {
            inFlightPaginatedDocumentRequests.delete(requestKey)
          }
        })
    }
    inFlightPaginatedDocumentRequests.set(requestKey, requestEntry)
  }

  requestEntry.subscriberCount += 1

  let released = false
  const release = (abortIfLastSubscriber: boolean): void => {
    if (released) {
      return
    }
    released = true
    releasePaginatedDocumentSubscriber(
      requestKey,
      requestEntry,
      abortIfLastSubscriber
    )
  }

  return {
    requestKey,
    requestEntry,
    release
  }
}

const defaultPaginatedDocumentsPost = async (
  request: DocumentsRequest,
  controller: AbortController
): Promise<PaginatedDocsResponse> => {
  const response = await axiosInstance.post('/documents/paginated', request, {
    signal: controller.signal
  })
  return response.data
}

let paginatedDocumentsPost = defaultPaginatedDocumentsPost

export const abortDocumentsPaginated = (request: DocumentsRequest): void => {
  const requestKey = getPaginatedDocumentsRequestKey(request)
  const inFlightRequest = inFlightPaginatedDocumentRequests.get(requestKey)

  if (!inFlightRequest) {
    return
  }

  inFlightPaginatedDocumentRequests.delete(requestKey)
  inFlightRequest.controller.abort()
}

export const __resetPaginatedDocumentRequestsForTests = (): void => {
  for (const { controller } of inFlightPaginatedDocumentRequests.values()) {
    controller.abort()
  }
  inFlightPaginatedDocumentRequests.clear()
  paginatedDocumentsPost = defaultPaginatedDocumentsPost
}

export const __setPaginatedDocumentsPostForTests = (
  post: typeof defaultPaginatedDocumentsPost
): void => {
  paginatedDocumentsPost = post
}

/**
 * Swap the axios adapter so a test can drive a response (or an HTTP failure)
 * through the real request/response interceptors. Pass undefined to restore.
 */
export const __setAxiosAdapterForTests = (adapter: any): void => {
  axiosInstance.defaults.adapter = adapter
}

/**
 * Get documents with pagination support
 * @param request The pagination request parameters
 * @returns Promise with paginated documents response
 */
export const getDocumentsPaginated = async (request: DocumentsRequest): Promise<PaginatedDocsResponse> => {
  const { requestEntry, release } = subscribeToPaginatedDocumentsRequest(request)

  try {
    return await requestEntry.promise
  } finally {
    release(false)
  }
}

export const getDocumentsPaginatedWithTimeout = (
  request: DocumentsRequest,
  timeoutMs: number = 30000,
  errorMsg: string = documentFetchTimeoutMessage
): Promise<PaginatedDocsResponse> => {
  const { requestEntry, release } = subscribeToPaginatedDocumentsRequest(request)

  return new Promise<PaginatedDocsResponse>((resolve, reject) => {
    let timedOut = false
    const timeoutId = setTimeout(() => {
      timedOut = true
      release(true)
      reject(new Error(errorMsg))
    }, timeoutMs)

    requestEntry.promise
      .then(response => {
        if (timedOut) {
          return
        }
        clearTimeout(timeoutId)
        release(false)
        resolve(response)
      })
      .catch(error => {
        if (timedOut) {
          return
        }
        clearTimeout(timeoutId)
        release(false)
        reject(error)
      })
  })
}

// ── law-case-workbench: new API types and functions ──────────────────

export type CaseStatus = '待立案' | '调查中' | '审理中' | '已结案'

export type CaseResponse = {
  workspace: string
  title: string
  case_number: string
  status: CaseStatus
  deadline: string
  lead_lawyer: string
  amount: string
  created_at: string
  updated_at: string
  uploaded_count: number
  ai_analysis_ratio: number
}

export type CaseStatsResponse = {
  total: number
  status_counts: Record<string, number>
}

export type CaseCreateRequest = {
  title: string
  case_number?: string
  status?: CaseStatus
  deadline?: string
  lead_lawyer?: string
  amount?: string
  workspace?: string
}

export type CaseUpdateRequest = {
  title?: string
  case_number?: string
  status?: CaseStatus
  deadline?: string
  lead_lawyer?: string
  amount?: string
}

export type DocumentStatsResponse = {
  total: number
  markdown_converted: number
  okf_ready: number
  storage_usage: Record<string, number>
}

export type OKFSummaryResponse = {
  doc_id: string
  okf_ready: boolean
  entity_count: number
  relation_count: number
  knowledge_chunk_count: number
  confidence: number
}

export type AlignmentResponse = {
  id: string
  concept_a: string
  concept_b: string
  similarity: number
}

export type AlignmentCreateRequest = {
  concept_a: string
  concept_b: string
}

export type ClassNode = {
  label: string
  count: number
  children: ClassNode[]
}

export type MemberResponse = {
  id: string
  name: string
  email: string
  role: string
  assigned_cases: string[]
  online: boolean
}

export type MemberCreateRequest = {
  name: string
  email: string
  role: string
  assigned_cases?: string[]
}

export type MemberUpdateRequest = {
  name?: string
  email?: string
  role?: string
  assigned_cases?: string[]
}

export type PermissionsResponse = {
  permissions: Record<string, Record<string, boolean>>
  roles: string[]
  features: string[]
}

export type ConfigGroup = {
  group: string
  fields: { key: string; value: string }[]
}

export type ConfigResponse = {
  groups: ConfigGroup[]
}

export type ConnectionTestResponse = {
  llm: Record<string, any>
  embedding: Record<string, any>
}

// ── Case API ─────────────────────────────────────────────────────────

export const getCases = async (status?: CaseStatus): Promise<CaseResponse[]> => {
  const params = status ? `?status=${encodeURIComponent(status)}` : ''
  const response = await axiosInstance.get(`/cases${params}`)
  return response.data
}

export const getCaseStats = async (): Promise<CaseStatsResponse> => {
  const response = await axiosInstance.get('/cases/stats')
  return response.data
}

export const createCase = async (body: CaseCreateRequest): Promise<CaseResponse> => {
  const response = await axiosInstance.post('/cases', body)
  return response.data
}

export const getCase = async (caseId: string): Promise<CaseResponse> => {
  const response = await axiosInstance.get(`/cases/${caseId}`)
  return response.data
}

export const updateCase = async (caseId: string, body: CaseUpdateRequest): Promise<CaseResponse> => {
  const response = await axiosInstance.put(`/cases/${caseId}`, body)
  return response.data
}

export const deleteCase = async (caseId: string): Promise<CaseResponse> => {
  const response = await axiosInstance.delete(`/cases/${caseId}`)
  return response.data
}

export const triggerTimeline = async (caseId: string): Promise<{ task_id: string; status: string }> => {
  const response = await axiosInstance.post(`/cases/${caseId}/timeline`)
  return response.data
}

// ── Document extension API ───────────────────────────────────────────

export const getDocumentStats = async (): Promise<DocumentStatsResponse> => {
  const response = await axiosInstance.get('/documents/stats')
  return response.data
}

export const getOKFSummary = async (docId: string): Promise<OKFSummaryResponse> => {
  const response = await axiosInstance.get(`/documents/${docId}/okf_summary`)
  return response.data
}

export const getDocumentPreview = async (docId: string): Promise<string> => {
  const response = await axiosInstance.get(`/documents/${docId}/preview`, { responseType: 'text' })
  return response.data
}

export const getDocumentMarkdown = async (docId: string): Promise<string> => {
  const response = await axiosInstance.get(`/documents/${docId}/markdown`, { responseType: 'text' })
  return response.data
}

export const getDocumentVersions = async (docId: string): Promise<{ doc_id: string; versions: { version: number; timestamp: string; content_summary: string }[] }> => {
  const response = await axiosInstance.get(`/documents/${docId}/versions`)
  return response.data
}

// ── Ontology API ─────────────────────────────────────────────────────

/** Derived ontology coverage stats (no independent storage). */
export type CoverageStats = {
  atomic_concepts: number
  alignments: number
  classified_entities: number
  total_entities: number
  coverage: number
}

/** GET /ontology/classes returns { classes, stats }; the tree is the classes field. */
export const getOntologyClasses = async (): Promise<ClassNode[]> => {
  const response = await axiosInstance.get<{ classes: ClassNode[]; stats: CoverageStats }>('/ontology/classes')
  return response.data.classes
}

/** Stat-card data derived on read by GET /ontology/classes. */
export const getOntologyCoverage = async (): Promise<CoverageStats> => {
  const response = await axiosInstance.get<{ classes: ClassNode[]; stats: CoverageStats }>('/ontology/classes')
  return response.data.stats
}

export const getAlignments = async (): Promise<AlignmentResponse[]> => {
  const response = await axiosInstance.get('/ontology/alignments')
  return response.data
}

export const createAlignment = async (body: AlignmentCreateRequest): Promise<AlignmentResponse> => {
  const response = await axiosInstance.post('/ontology/alignments', body)
  return response.data
}

export const triggerOntologyExtract = async (): Promise<{ task_id: string; status: string }> => {
  const response = await axiosInstance.post('/ontology/extract')
  return response.data
}

export const exportOntology = async (): Promise<string> => {
  const response = await axiosInstance.get('/ontology/export', { responseType: 'text' })
  return response.data
}

export const getConcepts = async (): Promise<string[]> => {
  const response = await axiosInstance.get('/ontology/concepts')
  return response.data
}

export const createConcept = async (name: string): Promise<{ name: string }> => {
  const response = await axiosInstance.post('/ontology/concepts', { name })
  return response.data
}

// ── Users & Permissions API ──────────────────────────────────────────

export const getUsers = async (): Promise<MemberResponse[]> => {
  const response = await axiosInstance.get('/users')
  return response.data
}

export const createUser = async (body: MemberCreateRequest): Promise<MemberResponse> => {
  const response = await axiosInstance.post('/users', body)
  return response.data
}

export const updateUser = async (userId: string, body: MemberUpdateRequest): Promise<MemberResponse> => {
  const response = await axiosInstance.put(`/users/${userId}`, body)
  return response.data
}

export const getPermissions = async (): Promise<PermissionsResponse> => {
  const response = await axiosInstance.get('/permissions')
  return response.data
}

export const updatePermissions = async (permissions: Record<string, Record<string, boolean>>): Promise<PermissionsResponse> => {
  const response = await axiosInstance.put('/permissions', { permissions })
  return response.data
}

// ── Config API ───────────────────────────────────────────────────────

export const getConfig = async (): Promise<ConfigResponse> => {
  const response = await axiosInstance.get('/config')
  return response.data
}

export const testConnection = async (): Promise<ConnectionTestResponse> => {
  const response = await axiosInstance.post('/config/test')
  return response.data
}

export const saveConfig = async (config: Record<string, string>): Promise<{ success: boolean; restart_required: boolean; message: string; updated_keys: string[] }> => {
  const response = await axiosInstance.post('/config/save', { config })
  return response.data
}

/** Restore .env to env.example defaults via the same atomic write path as save. */
export const resetConfig = async (): Promise<{ success: boolean; restart_required: boolean; message: string; updated_keys: string[] }> => {
  const response = await axiosInstance.post('/config/reset')
  return response.data
}
