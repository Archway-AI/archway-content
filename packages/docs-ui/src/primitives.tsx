'use client'

import type { ComponentProps, ReactNode } from 'react'
import { Dialog } from 'radix-ui'
import { XIcon } from 'lucide-react'
import { useDsPortalScope } from './useDsPortalScope.js'
export { Button } from './DsButton.js'
export { Collapsible, CollapsibleContent, CollapsibleTrigger } from './DsCollapsible.js'

function joinClasses(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ')
}

export function Sheet(props: ComponentProps<typeof Dialog.Root>) {
  return <Dialog.Root {...props} />
}
export function SheetTrigger(props: ComponentProps<typeof Dialog.Trigger>) {
  return <Dialog.Trigger {...props} />
}
export function SheetTitle(props: ComponentProps<typeof Dialog.Title>) {
  return <Dialog.Title {...props} />
}
export function SheetHeader({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div data-slot="sheet-header" className={joinClasses('ds-sheet__head', className)} {...props} />
  )
}
export function SheetContent({
  container,
  side = 'right',
  children,
  className,
  ...props
}: ComponentProps<typeof Dialog.Content> & {
  container?: ComponentProps<typeof Dialog.Portal>['container']
  side?: string
  children?: ReactNode
}) {
  const scope = useDsPortalScope(container)
  return (
    <Dialog.Portal container={scope.container}>
      <Dialog.Overlay data-slot="sheet-overlay" className="ds-sheet__overlay" />
      <Dialog.Content
        data-slot="sheet-content"
        aria-describedby={undefined}
        className={joinClasses('ds-sheet', `ds-sheet--${side}`, className)}
        {...props}
      >
        {children}
        <Dialog.Close className="ds-sheet__close">
          <XIcon size={16} />
          <span className="ds-sr-only">Close</span>
        </Dialog.Close>
      </Dialog.Content>
    </Dialog.Portal>
  )
}
