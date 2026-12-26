import {lazy, Suspense, useState} from 'react'
import {Check, Copy, Volume2} from 'lucide-react'
import type {Message} from '../lib/client'
import logoUrl from '../images/icon-32.png'

const ReactMarkdown = lazy(() => import('react-markdown'))

interface ChatMessageProps {
  message: Message
  onSpeak?: (text: string) => void
}

export default function ChatMessage({message, onSpeak}: ChatMessageProps) {
  const isUser = message.role === 'user'
  const [copied, setCopied] = useState(false)

  function handleCopy() {
    navigator.clipboard.writeText(message.content).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }

  if (isUser) {
    return (
      <div className="flex justify-end px-3 py-1.5">
        <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-primary px-3.5 py-2 text-sm leading-relaxed text-primary-foreground shadow-xs">
          <p className="whitespace-pre-wrap break-words">{message.content}</p>
        </div>
      </div>
    )
  }

  return (
    <div className="group flex flex-col gap-1.5 px-3 py-2.5">
      <div className="flex items-start gap-2.5">
        <img
          src={logoUrl}
          alt="AetherLink"
          className="mt-0.5 size-6 shrink-0 rounded-full border border-border/60 bg-background object-contain p-0.5"
        />
        <div className="min-w-0 flex-1 text-sm leading-relaxed text-foreground">
          <div className="prose prose-sm dark:prose-invert max-w-none break-words [&>*:first-child]:mt-0 [&>*:last-child]:mb-0 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:border [&_pre]:border-border [&_pre]:bg-muted/70 [&_pre]:p-2.5 [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:text-xs [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_ul]:my-1.5 [&_ul]:list-disc [&_ul]:pl-4 [&_ol]:my-1.5 [&_ol]:list-decimal [&_ol]:pl-4 [&_li]:my-0.5 [&_p]:my-1.5">
            <Suspense
              fallback={
                <p className="whitespace-pre-wrap">{message.content}</p>
              }
            >
              <ReactMarkdown>{message.content}</ReactMarkdown>
            </Suspense>
          </div>
          <div className="mt-1.5 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
            <button
              type="button"
              onClick={handleCopy}
              title="Copy response"
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              {copied ? <Check className="size-3.5 text-emerald-500" /> : <Copy className="size-3.5" />}
            </button>
            {onSpeak && (
              <button
                type="button"
                onClick={() => onSpeak(message.content)}
                title="Read aloud"
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <Volume2 className="size-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
