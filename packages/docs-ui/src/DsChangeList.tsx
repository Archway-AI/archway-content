export type DsChangeKind = 'added' | 'changed' | 'fixed' | 'deprecated' | 'removed' | 'security'

export interface DsChange {
  kind: DsChangeKind
  summary: string
}

const TONE: Record<DsChangeKind, 'success' | 'info' | 'warning' | 'danger'> = {
  added: 'success',
  fixed: 'info',
  changed: 'info',
  deprecated: 'warning',
  removed: 'danger',
  security: 'danger',
}

export function DsChangeList({ changes }: { changes: DsChange[] }) {
  return (
    <ul className="ds-changes">
      {changes.map((change, i) => (
        <li key={`${change.kind}-${i}`} className="ds-change">
          <span className="ds-change__kind" data-ds-change={TONE[change.kind]}>
            {change.kind}
          </span>
          <span className="ds-change__summary">{change.summary}</span>
        </li>
      ))}
    </ul>
  )
}
