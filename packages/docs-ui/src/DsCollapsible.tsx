'use client'

import type { ComponentProps } from 'react'
import { Collapsible as PrimitiveCollapsible } from 'radix-ui'

export function Collapsible(props: ComponentProps<typeof PrimitiveCollapsible.Root>) {
  return <PrimitiveCollapsible.Root data-slot="collapsible" {...props} />
}
export function CollapsibleTrigger(props: ComponentProps<typeof PrimitiveCollapsible.Trigger>) {
  return <PrimitiveCollapsible.Trigger data-slot="collapsible-trigger" {...props} />
}
export function CollapsibleContent(props: ComponentProps<typeof PrimitiveCollapsible.Content>) {
  return <PrimitiveCollapsible.Content data-slot="collapsible-content" {...props} />
}
