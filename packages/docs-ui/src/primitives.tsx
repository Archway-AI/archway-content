'use client'

import type { ComponentProps, ReactNode } from 'react'
import { Dialog, Collapsible as PrimitiveCollapsible } from 'radix-ui'
import { XIcon } from 'lucide-react'
import { cn } from './utils.js'
import { useDsPortalScope } from './useDsPortalScope.js'

export function Button({
  variant = 'default',
  size = 'default',
  className,
  ...props
}: ComponentProps<'button'> & { variant?: string; size?: string }) {
  return (
    <button
      data-slot="button"
      data-variant={variant}
      type="button"
      className={cn('ds-button', `ds-button--${variant}`, `ds-button--${size}`, className)}
      {...props}
    />
  )
}
export const Sheet = Dialog.Root
export const SheetTrigger = Dialog.Trigger
export const SheetTitle = Dialog.Title
export function SheetHeader({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="sheet-header" className={cn('ds-sheet__head', className)} {...props} />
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
        className={cn('ds-sheet', `ds-sheet--${side}`, className)}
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
export function Collapsible(props: ComponentProps<typeof PrimitiveCollapsible.Root>) {
  return <PrimitiveCollapsible.Root data-slot="collapsible" {...props} />
}
export function CollapsibleTrigger(props: ComponentProps<typeof PrimitiveCollapsible.Trigger>) {
  return <PrimitiveCollapsible.Trigger data-slot="collapsible-trigger" {...props} />
}
export function CollapsibleContent(props: ComponentProps<typeof PrimitiveCollapsible.Content>) {
  return <PrimitiveCollapsible.Content data-slot="collapsible-content" {...props} />
}
