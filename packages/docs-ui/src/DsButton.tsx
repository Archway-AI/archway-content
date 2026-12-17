'use client'

import type { ComponentProps } from 'react'

export function Button({
  variant = 'default',
  size = 'default',
  className,
  ...props
}: ComponentProps<'button'> & { variant?: string; size?: string }) {
  const classes = ['ds-button', `ds-button--${variant}`, `ds-button--${size}`, className]
    .filter(Boolean)
    .join(' ')
  return (
    <button
      data-slot="button"
      data-variant={variant}
      type="button"
      className={classes}
      {...props}
    />
  )
}
