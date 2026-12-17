'use client'

import type { ReactNode, RefObject } from 'react'
import { Dialog } from 'radix-ui'
import { XIcon } from 'lucide-react'
import { useDsPortalScope } from './useDsPortalScope.js'

export interface DsMobileNavDrawerProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  openerRef?: RefObject<HTMLButtonElement | null>
  container?: HTMLElement | null
  siteName: string
  logo?: ReactNode
  children: ReactNode
}

export function DsMobileNavDrawer({
  open,
  onOpenChange,
  openerRef,
  container,
  siteName,
  logo,
  children,
}: DsMobileNavDrawerProps) {
  const scope = useDsPortalScope(container)

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal container={scope.container}>
        <Dialog.Overlay data-slot="sheet-overlay" className="ds-sheet__overlay" />
        <Dialog.Content
          data-slot="sheet-content"
          aria-describedby={undefined}
          className="ds-sheet ds-sheet--right ds-surface ds-mobilenav"
          onCloseAutoFocus={(event) => {
            const opener = openerRef?.current
            if (opener && opener.isConnected) {
              event.preventDefault()
              opener.focus()
            }
          }}
          onPointerDownOutside={(event) => {
            if (
              event.target instanceof Element &&
              event.target.closest('[data-ds-search-pending]')
            ) {
              event.preventDefault()
            }
          }}
          onInteractOutside={(event) => {
            if (
              event.target instanceof Element &&
              event.target.closest('[data-ds-search-pending]')
            ) {
              event.preventDefault()
            }
          }}
          onFocusOutside={(event) => {
            if (
              event.target instanceof Element &&
              event.target.closest('[data-ds-search-pending]')
            ) {
              event.preventDefault()
            }
          }}
          onEscapeKeyDown={(event) => {
            if (document.querySelector('[data-ds-search-pending]')) {
              event.preventDefault()
            }
          }}
        >
          <div data-slot="sheet-header" className="ds-sheet__head ds-mobilenav__head">
            <Dialog.Title className="ds-mobilenav__brand">
              {logo}
              <span>{siteName}</span>
            </Dialog.Title>
          </div>
          {children}
          <Dialog.Close className="ds-sheet__close">
            <XIcon size={16} />
            <span className="ds-sr-only">Close</span>
          </Dialog.Close>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
