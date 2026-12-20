import type { AxiosError } from 'axios'

/**
 * Extract the server's own error message from an axios failure; the
 * /config, /users and /permissions families all answer 4xx with
 * {"detail": "..."}. */
export const serverDetail = (error: unknown): string | null => {
  const axios = error as AxiosError<{ detail?: unknown }>
  const detail = axios.response?.data?.detail
  return typeof detail === 'string' && detail.length > 0 ? detail : null
}
