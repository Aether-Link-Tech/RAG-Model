// Direct fetch against Anthropic's REST API. The official @anthropic-ai/sdk
// is designed for Node.js and ships ~150 KB of retry/transport/streaming
// machinery a content-script context doesn't need; this thin wrapper hits
// the same endpoint and keeps the bundle small.

export interface Message {
  role: 'user' | 'assistant'
  content: string
}

// Firefox Manifest V2 returns promises only from the browser namespace, so
// every awaited call goes through it when it exists.
const ext = globalThis.browser ?? chrome

const STORAGE_KEY = 'claude_api_key'
const API_URL = 'https://api.anthropic.com/v1/messages'
const API_VERSION = '2023-06-01'
// The provider retires models. One it no longer serves is refused, and the
// error says so and names this constant.
const DEFAULT_MODEL = 'claude-sonnet-5-5'
const DEFAULT_MAX_TOKENS = 1024

export async function getApiKey(): Promise<string | null> {
  const result = await ext.storage.local.get(STORAGE_KEY)

  return result[STORAGE_KEY] ?? null
}

export async function setApiKey(key: string): Promise<void> {
  await ext.storage.local.set({[STORAGE_KEY]: key})
}

export async function removeApiKey(): Promise<void> {
  await ext.storage.local.remove(STORAGE_KEY)
}

interface AnthropicResponse {
  content?: Array<{type: string; text?: string}>
  error?: {type: string; message: string}
}

function modelRefused(detail: string): Error {
  return new Error(
    `Anthropic refused the model "${DEFAULT_MODEL}" (${detail}). Change DEFAULT_MODEL in src/lib/client.ts to a model your key can use.`
  )
}

export async function sendMessage(
  apiKey: string,
  messages: Message[],
  systemPrompt?: string
): Promise<string> {
  const response = await fetch(API_URL, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': API_VERSION,
      // Required for browser-origin requests; opts in to direct access.
      'anthropic-dangerous-direct-browser-access': 'true'
    },
    body: JSON.stringify({
      model: DEFAULT_MODEL,
      max_tokens: DEFAULT_MAX_TOKENS,
      system: systemPrompt,
      messages: messages.map((m) => ({
        role: m.role,
        content: m.content
      }))
    })
  })

  const data = (await response.json()) as AnthropicResponse

  if (!response.ok) {
    const detail = data?.error?.message || response.statusText

    if (response.status === 404 || data?.error?.type === 'not_found_error') {
      throw modelRefused(detail)
    }

    throw new Error(`Anthropic API ${response.status}: ${detail}`)
  }

  const textBlock = data.content?.find((block) => block.type === 'text')

  return textBlock?.text ?? ''
}
