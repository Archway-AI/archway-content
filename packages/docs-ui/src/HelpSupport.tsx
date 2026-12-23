import type { MouseEvent, ReactNode } from 'react'

export type HelpEscalateEvent = MouseEvent<HTMLAnchorElement | HTMLButtonElement>

interface HelpSupportBase {
  /** Text of the escalation control. */
  actionLabel?: ReactNode
  /** Copy above the action row. */
  lede?: ReactNode
  /** Extra control beside the primary action, e.g. a link to a status page. */
  secondary?: ReactNode
  /** Quiet trailing detail such as hours or expected response time. */
  meta?: ReactNode
  /** Open the link in a new tab (only applies with `href`). */
  external?: boolean
  /**
   * Set when `onEscalate` opens a dialog (messenger, support modal) so the
   * control announces `aria-haspopup="dialog"`.
   */
  opensDialog?: boolean
  className?: string
}

export type HelpSupportProps = HelpSupportBase &
  (
    | {
        /** Escalation link (mailto:, a contact page, a ticket form). */
        href: string
        /**
         * Runs before navigation. Call `event.preventDefault()` to handle it
         * in-page (e.g. open a messenger) and keep `href` as the fallback.
         */
        onEscalate?: (event: HelpEscalateEvent) => void
      }
    | { href?: undefined; onEscalate: (event: HelpEscalateEvent) => void }
  )

/**
 * The human escape route: a lede, one primary action and optional secondary
 * and meta slots. With `href` the action is a link (enhanced by `onEscalate`);
 * with only `onEscalate` it is a button.
 */
export function HelpSupport({
  actionLabel = 'Contact support',
  lede,
  secondary,
  meta,
  href,
  onEscalate,
  external,
  opensDialog,
  className,
}: HelpSupportProps) {
  const action =
    href !== undefined ? (
      <a
        className="ds-help-button"
        href={href}
        onClick={onEscalate}
        aria-haspopup={opensDialog && onEscalate ? 'dialog' : undefined}
        target={external ? '_blank' : undefined}
        rel={external ? 'noreferrer' : undefined}
      >
        {actionLabel}
      </a>
    ) : (
      <button
        type="button"
        className="ds-help-button ds-help-button--action"
        onClick={onEscalate}
        aria-haspopup={opensDialog ? 'dialog' : undefined}
      >
        {actionLabel}
      </button>
    )
  return (
    <div className={className ? `ds-help-support ${className}` : 'ds-help-support'}>
      {lede ? <p className="ds-help-support__lede">{lede}</p> : null}
      <div className="ds-help-support__row">
        {action}
        {secondary}
        {meta ? <span className="ds-help-meta">{meta}</span> : null}
      </div>
    </div>
  )
}
