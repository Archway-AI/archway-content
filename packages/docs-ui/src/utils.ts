import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'
import { utilityAliases } from './utility-aliases.js'

export function cn(...inputs: ClassValue[]) {
  const actual = new Map<string, string>()
  const semantics = clsx(inputs)
    .split(/\s+/)
    .filter(Boolean)
    .map((token) => {
      const semantic = utilityAliases[token] ?? token
      actual.set(semantic, token)
      return semantic
    })
  return twMerge(semantics.join(' '))
    .split(' ')
    .map((token) => actual.get(token) ?? token)
    .join(' ')
}
