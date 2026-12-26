import type {PageContext} from '../content/scripts'

export interface IncludedPage extends PageContext {
  tabId: number
  // Set only on Safari, where the sidebar is a tab of its own.
  sidebarTabId?: number
}

// Firefox Manifest V2 returns promises only from the browser namespace, so
// every awaited call goes through it when it exists.
const ext = globalThis.browser ?? chrome

interface ContextResponse {
  ok: boolean
  page?: IncludedPage
  error?: string
}

export async function getActiveTabContext(): Promise<IncludedPage | null> {
  try {
    const response = (await ext.runtime.sendMessage({
      type: 'getActiveTabContext'
    })) as ContextResponse | undefined
    if (!response?.ok || !response.page) return null

    return response.page
  } catch {
    return null
  }
}

// Calls onLeave when the tab goes to another URL or the user picks another tab.
// Returns a function that stops watching.
export function watchPageLeave(page: IncludedPage, onLeave: () => void) {
  const handleUpdated = (tabId: number, changes: {url?: string}) => {
    if (tabId === page.tabId && changes.url) onLeave()
  }

  const handleActivated = ({tabId}: {tabId: number}) => {
    if (tabId !== page.tabId && tabId !== page.sidebarTabId) onLeave()
  }

  chrome.tabs.onUpdated.addListener(handleUpdated)
  chrome.tabs.onActivated.addListener(handleActivated)

  return () => {
    chrome.tabs.onUpdated.removeListener(handleUpdated)
    chrome.tabs.onActivated.removeListener(handleActivated)
  }
}

export function buildSystemPrompt(
  context: PageContext,
  productName: string
): string {
  return [
    `You are ${productName}, embedded as a browser sidebar assistant.`,
    `The user is currently viewing this page:`,
    `Title: ${context.title || '(no title)'}`,
    `URL: ${context.url}`,
    ``,
    `Page content (truncated):`,
    context.text || '(no extractable text)',
    ``,
    `Use this page context when relevant. If the user asks about "this page", refer to the content above.`
  ].join('\n')
}
