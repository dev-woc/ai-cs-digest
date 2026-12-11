/**
 * Thin client for the house model pool (CliProxyAPI gateway).
 *
 * Contract (see lib/summarize/README.md):
 *   POST {baseUrl}/v1/chat/completions
 *   Authorization: Bearer {apiKey}
 *   {"model": <pool id>, "messages": [...]} -> {"choices":[{"message":{"content": "..."}}]}
 */

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>

export const DEFAULT_MAX_TOKENS = 400
export const DEFAULT_TEMPERATURE = 0.2
export const REQUEST_TIMEOUT_MS = 30_000

export interface CallModelOptions {
  maxTokens?: number
  temperature?: number
  system?: string
  timeoutMs?: number
  fetchFn?: FetchFn
}

export interface GatewayConfig {
  baseUrl: string
  apiKey: string
}

interface ChatCompletionResponse {
  choices?: Array<{ message?: { content?: unknown } }>
}

/**
 * Calls one model and returns its summary text.
 *
 * Errors carry the HTTP status and endpoint only — never the API key, never the
 * `Authorization` header, never the request body.
 */
export async function callModel(
  cfg: GatewayConfig,
  model: string,
  prompt: string,
  opts: CallModelOptions = {},
): Promise<string> {
  const fetchFn = opts.fetchFn ?? (fetch as FetchFn)
  const url = `${cfg.baseUrl.replace(/\/+$/, '')}/v1/chat/completions`
  const res = await fetchFn(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      max_tokens: opts.maxTokens ?? DEFAULT_MAX_TOKENS,
      temperature: opts.temperature ?? DEFAULT_TEMPERATURE,
      messages: [
        { role: 'system', content: opts.system ?? '' },
        { role: 'user', content: prompt },
      ],
    }),
    signal: AbortSignal.timeout(opts.timeoutMs ?? REQUEST_TIMEOUT_MS),
  })

  if (!res.ok) {
    // Status + endpoint are safe to surface; the key is not.
    throw new Error(`HTTP ${res.status} from ${url}`)
  }

  let body: ChatCompletionResponse
  try {
    body = (await res.json()) as ChatCompletionResponse
  } catch {
    throw new Error(`unparseable JSON response from ${url}`)
  }

  const content = body?.choices?.[0]?.message?.content
  if (typeof content !== 'string' || content.trim() === '') {
    throw new Error(`model ${model} returned no summary text`)
  }
  return content
}
