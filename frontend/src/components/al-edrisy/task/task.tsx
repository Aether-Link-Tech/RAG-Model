import * as React from 'react'
import { ChevronDown, FileCode, Search } from 'lucide-react'

import { cn } from '@/lib/utils'

const TaskContext = React.createContext<{
  open: boolean
  setOpen: (open: boolean) => void
  contentId: string
}>({
  open: true,
  setOpen: () => {},
  contentId: 'task-content',
})

export interface TaskProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Controlled expanded state. */
  open?: boolean
  /** Initial expanded state when uncontrolled. */
  defaultOpen?: boolean
  /** Callback fired when expanded state changes. */
  onOpenChange?: (open: boolean) => void
}

/**
 * Composable collapsible task group summarizing agent actions and touched files.
 */
function Task({
  open: controlledOpen,
  defaultOpen = true,
  onOpenChange,
  className,
  children,
  ...props
}: TaskProps) {
  const [internalOpen, setInternalOpen] = React.useState(defaultOpen)
  const contentId = React.useId()
  const open = controlledOpen ?? internalOpen

  const setOpen = React.useCallback(
    (next: boolean) => {
      if (controlledOpen === undefined) setInternalOpen(next)
      onOpenChange?.(next)
    },
    [controlledOpen, onOpenChange]
  )

  return (
    <TaskContext.Provider value={{ open, setOpen, contentId }}>
      <div
        data-slot="task"
        data-state={open ? 'open' : 'closed'}
        className={cn(
          'w-full rounded-xl border border-border bg-card text-card-foreground',
          className
        )}
        {...props}
      >
        {children}
      </div>
    </TaskContext.Provider>
  )
}

export interface TaskTriggerProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  /** Primary title describing the task run. */
  title: string
  /** Optional leading icon override. */
  icon?: React.ReactNode
}

/** Accessible disclosure trigger for a `Task` container. */
function TaskTrigger({
  title,
  icon,
  children,
  onClick,
  className,
  ...props
}: TaskTriggerProps) {
  const { open, setOpen, contentId } = React.useContext(TaskContext)

  return (
    <button
      type="button"
      data-slot="task-trigger"
      aria-expanded={open}
      aria-controls={contentId}
      onClick={(event) => {
        onClick?.(event)
        setOpen(!open)
      }}
      className={cn(
        'flex w-full items-center gap-2 rounded-xl px-3.5 py-2.5 text-start text-sm font-medium text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary motion-reduce:transition-none',
        className
      )}
      {...props}
    >
      {children ?? (
        <>
          {icon ?? <Search className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />}
          <span className="flex-1 truncate text-foreground">{title}</span>
          <ChevronDown
            aria-hidden="true"
            className={cn(
              'h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none',
              open && 'rotate-180'
            )}
          />
        </>
      )}
    </button>
  )
}

export interface TaskContentProps extends React.HTMLAttributes<HTMLDivElement> {}

/** Indented collapsible region listing `TaskItem` entries. */
function TaskContent({ className, children, ...props }: TaskContentProps) {
  const { open, contentId } = React.useContext(TaskContext)
  if (!open) return null

  return (
    <div
      id={contentId}
      data-slot="task-content"
      className={cn(
        'ms-5 space-y-2 border-s border-border py-2.5 pe-4 ps-4',
        className
      )}
      {...props}
    >
      {children}
    </div>
  )
}

export interface TaskItemProps extends React.HTMLAttributes<HTMLDivElement> {}

/** Single concise line describing an action performed during the task. */
function TaskItem({ className, children, ...props }: TaskItemProps) {
  return (
    <div
      data-slot="task-item"
      className={cn(
        'flex flex-wrap items-center gap-1.5 text-xs leading-relaxed text-muted-foreground',
        className
      )}
      {...props}
    >
      {children}
    </div>
  )
}

export interface TaskItemFileProps extends React.HTMLAttributes<HTMLSpanElement> {
  /** Optional custom icon displayed before the filename. */
  icon?: React.ReactNode
}

/** Monospaced inline badge representing a file inspected or modified by a task. */
function TaskItemFile({ icon, className, children, ...props }: TaskItemFileProps) {
  return (
    <span
      data-slot="task-item-file"
      dir="ltr"
      className={cn(
        'inline-flex items-center gap-1 rounded-md border border-border bg-muted/70 px-1.5 py-0.5 font-mono text-[11px] font-medium text-foreground',
        className
      )}
      {...props}
    >
      {icon ?? <FileCode className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden="true" />}
      <span>{children}</span>
    </span>
  )
}

export { Task, TaskContent, TaskItem, TaskItemFile, TaskTrigger }
