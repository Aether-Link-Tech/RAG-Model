import {useState, useRef, useEffect} from 'react'
import {ArrowUp, AudioLines, Loader2, Mic, Plus, Square} from 'lucide-react'
import {useVoiceRecorder} from '../hooks/useVoiceRecorder'

interface ChatInputProps {
  onSend: (message: string) => void
  onUploadFile?: (file: File) => void
  onStartLiveVoice?: () => void
  disabled?: boolean
}

export default function ChatInput({onSend, onUploadFile, onStartLiveVoice, disabled}: ChatInputProps) {
  const [input, setInput] = useState('')
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const {
    status: recStatus,
    elapsedSeconds,
    error: recError,
    isSupported: recSupported,
    startRecording,
    stopRecording,
    clearError,
  } = useVoiceRecorder({
    onTranscribed: (text) => {
      if (text) {
        setInput((prev) => (prev.trim() ? `${prev.trim()} ${text}` : text))
        textareaRef.current?.focus()
      }
    },
  })

  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto'
      textareaRef.current.style.height =
        Math.min(textareaRef.current.scrollHeight, 120) + 'px'
    }
  }, [input])

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    const trimmed = input.trim()

    if (trimmed && !disabled) {
      onSend(trimmed)
      setInput('')
    }
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      handleSubmit(e)
    }
  }

  const hasText = input.trim().length > 0

  return (
    <div className="px-3 pb-3 pt-1">
      {recError && (
        <div className="mb-1.5 flex items-center justify-between gap-2 px-2 text-[11px] text-red-500">
          <span>{recError}</span>
          <button type="button" onClick={clearError} className="underline">Dismiss</button>
        </div>
      )}
      <form
        onSubmit={handleSubmit}
        className="flex items-end gap-1 rounded-3xl border border-border bg-muted/40 px-2 py-1.5 shadow-xs focus-within:border-ring/60"
      >
        {onUploadFile && (
          <>
            <input
              ref={fileRef}
              type="file"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0]
                if (f) onUploadFile(f)
                e.target.value = ''
              }}
            />
            <button
              type="button"
              disabled={disabled}
              onClick={() => fileRef.current?.click()}
              title="Upload file to collection"
              className="flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
            >
              <Plus className="size-4" />
            </button>
          </>
        )}
        <textarea
          ref={textareaRef}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Message AetherLink..."
          disabled={disabled}
          rows={1}
          className="max-h-[120px] min-h-[32px] flex-1 resize-none overflow-hidden bg-transparent px-2 py-1.5 text-sm leading-5 text-foreground placeholder:text-muted-foreground focus:outline-none disabled:opacity-50"
        />
        {recSupported && (
          <button
            type="button"
            disabled={disabled || recStatus === 'transcribing'}
            onClick={() => (recStatus === 'recording' ? stopRecording() : startRecording())}
            title={
              recStatus === 'recording'
                ? `Stop recording (${elapsedSeconds}s)`
                : recStatus === 'transcribing'
                  ? 'Transcribing...'
                  : 'Speech to text'
            }
            className={`flex size-8 shrink-0 items-center justify-center rounded-full transition-colors disabled:opacity-50 ${
              recStatus === 'recording'
                ? 'bg-red-500 text-white hover:bg-red-600'
                : 'text-muted-foreground hover:bg-muted hover:text-foreground'
            }`}
          >
            {recStatus === 'transcribing' ? (
              <Loader2 className="size-4 animate-spin" />
            ) : recStatus === 'recording' ? (
              <Square className="size-3.5 fill-current" />
            ) : (
              <Mic className="size-4" />
            )}
          </button>
        )}
        {hasText || !onStartLiveVoice ? (
          <button
            type="submit"
            disabled={disabled || !hasText}
            aria-label="Send message"
            className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-35"
          >
            <ArrowUp className="size-4" />
          </button>
        ) : (
          <button
            type="button"
            disabled={disabled || recStatus === 'recording'}
            onClick={onStartLiveVoice}
            title="Start Live Voice chat"
            className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-35"
          >
            <AudioLines className="size-4" />
          </button>
        )}
      </form>
    </div>
  )
}
