'use client'

import Link from 'next/link.js'
import { useId, useState } from 'react'
import { Button } from './primitives.js'
import type { DocsNavItem as DsNavItem } from '@archwayai/cms-core/docs-nav'

export function DsRelated({ items }: { items: DsNavItem[] }) {
  if (items.length === 0) return null
  return (
    <section className="ds-related" aria-labelledby="ds-related-h">
      <h2 id="ds-related-h" className="ds-related__title">
        Related
      </h2>
      <ul className="ds-related__list">
        {items.slice(0, 5).map((item) => (
          <li key={item.href}>
            <Link href={item.href}>{item.title}</Link>
          </li>
        ))}
      </ul>
    </section>
  )
}

export function DsPager({ prev, next }: { prev?: DsNavItem; next?: DsNavItem }) {
  if (!prev && !next) return null
  return (
    <nav className="ds-pager" aria-label="Previous and next page">
      {prev ? (
        <Link href={prev.href} className="ds-pager__link ds-unstyled" rel="prev">
          <span className="ds-meta">Previous</span>
          <span className="ds-pager__title">{prev.title}</span>
        </Link>
      ) : (
        <span />
      )}
      {next ? (
        <Link
          href={next.href}
          className="ds-pager__link ds-pager__link--next ds-unstyled"
          rel="next"
        >
          <span className="ds-meta">Next</span>
          <span className="ds-pager__title">{next.title}</span>
        </Link>
      ) : null}
    </nav>
  )
}

export interface DsFeedbackReason {
  value: string
  label: string
}

export interface DsFeedbackFollowUp {
  reason: string
  comment?: string
}

export function DsFeedback({
  pageId,
  onVote,
  reasons,
  onFollowUp,
}: {
  pageId: string

  onVote?: (vote: 'yes' | 'no', pageId: string) => void

  reasons?: readonly DsFeedbackReason[]

  onFollowUp?: (followUp: DsFeedbackFollowUp, pageId: string) => void
}) {
  const [step, setStep] = useState<'ask' | 'why' | 'done'>('ask')
  const [reason, setReason] = useState<string | null>(null)
  const [comment, setComment] = useState('')
  const commentId = useId()

  if (!onVote) return null
  const record = onVote
  const askWhy = Boolean(onFollowUp && reasons && reasons.length > 0)

  function vote(v: 'yes' | 'no') {
    record(v, pageId)
    setStep(v === 'no' && askWhy ? 'why' : 'done')
  }

  function sendFollowUp() {
    if (!reason || !onFollowUp) return
    const trimmed = comment.trim()
    onFollowUp({ reason, ...(trimmed ? { comment: trimmed } : {}) }, pageId)
    setStep('done')
  }

  if (step === 'done') {
    return (
      <div className="ds-feedback">
        <p className="ds-meta" role="status">
          Thanks.
        </p>
      </div>
    )
  }

  if (step === 'why') {
    return (
      <div className="ds-feedback ds-feedback--why">
        <fieldset className="ds-feedback__reasons">
          <legend className="ds-meta">What went wrong?</legend>
          {reasons?.map((r) => (
            <Button
              key={r.value}
              size="sm"
              variant={reason === r.value ? 'default' : 'outline'}
              aria-pressed={reason === r.value}
              onClick={() => setReason(r.value)}
            >
              {r.label}
            </Button>
          ))}
        </fieldset>
        <label htmlFor={commentId} className="ds-meta">
          Anything else? (optional)
        </label>
        <textarea
          id={commentId}
          className="ds-feedback__comment"
          rows={3}
          maxLength={1000}
          value={comment}
          onChange={(event) => setComment(event.target.value)}
        />
        <div className="ds-feedback__actions">
          <Button size="sm" onClick={sendFollowUp} disabled={!reason}>
            Send
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setStep('done')}>
            Skip
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div className="ds-feedback">
      <span className="ds-meta">Was this page helpful?</span>
      <Button size="sm" variant="outline" onClick={() => vote('yes')}>
        Yes
      </Button>
      <Button size="sm" variant="outline" onClick={() => vote('no')}>
        No
      </Button>
    </div>
  )
}
