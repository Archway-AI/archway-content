import Link from 'next/link.js'

export interface DsIntent {
  label: string
  href: string
}

export function DsIntentPills({ intents }: { intents: DsIntent[] }) {
  return (
    <ul className="ds-intents">
      {intents.map((intent) => (
        <li key={intent.href}>
          <Link href={intent.href} className="ds-intent ds-unstyled">
            {intent.label}
          </Link>
        </li>
      ))}
    </ul>
  )
}

export interface DsDecisionRow {
  intent: string
  destination: string
  href: string
  gloss?: string
}

export function DsDecisionTable({ rows, caption }: { rows: DsDecisionRow[]; caption?: string }) {
  return (
    <div className="ds-table-wrap">
      <table className="ds-decision">
        {caption ? <caption className="ds-meta">{caption}</caption> : null}
        <thead>
          <tr>
            <th scope="col">If you&rsquo;re thinking&hellip;</th>
            <th scope="col">Go here</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.href}>
              <td>&ldquo;{row.intent}&rdquo;</td>
              <td>
                <Link href={row.href}>{row.destination}</Link>
                {row.gloss ? <span className="ds-decision__gloss"> — {row.gloss}</span> : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
