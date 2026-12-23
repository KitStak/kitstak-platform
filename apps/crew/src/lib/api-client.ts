/**
 * Browser fetch helper for the /api/v1 JSON envelope. Throws ApiClientError with the server's
 * plain-language message so callers can toast it directly. The helper lives in
 * `@kitstak/contracts/api-client`, the same for every app.
 */
export { ApiClientError, apiGet, apiGetPage, apiPath, apiPost } from '@kitstak/contracts/api-client';
