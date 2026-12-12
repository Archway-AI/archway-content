import type { AssetKind, AssetProvider, AssetRef } from '../types/content.ts'

export { isAssetProvider } from './asset-provider.ts'
export type { AssetRef } from '../types/content.ts'

export interface AssetInput {
  src?: string | null
  key?: string | null
  alt?: string | null
  width?: number
  height?: number
  provider?: AssetProvider
}

export interface AssetProviderRuntimeConfig {
  publicBaseUrl?: string
}

export interface AssetRuntimeConfig {
  providers?: Partial<Record<AssetProvider, AssetProviderRuntimeConfig>>
}

function isRemoteAsset(src: string): boolean {
  return /^https?:\/\//i.test(src)
}

function detectProvider(src: string): AssetProvider {
  if (!isRemoteAsset(src)) {
    return 'static'
  }

  if (src.includes('res.cloudinary.com')) {
    return 'cloudinary'
  }

  if (src.includes('amazonaws.com') || src.includes('.s3.')) {
    return 's3'
  }

  if (src.includes('storage.googleapis.com') || src.includes('googleapis.com/storage')) {
    return 'gcs'
  }

  if (src.includes('blob.vercel-storage.com')) {
    return 'vercel-blob'
  }

  return 'remote'
}

export function normalizeAsset(input?: AssetInput | null): AssetRef | undefined {
  const src = input?.src?.trim()
  const key = input?.key?.trim()

  if (!src && !key) {
    return undefined
  }

  const provider = input?.provider ?? (src ? detectProvider(src) : 'remote')
  const kind: AssetKind = src ? (isRemoteAsset(src) ? 'remote' : 'local') : 'remote'

  return {
    ...(src ? { src } : {}),
    ...(key ? { key } : {}),
    alt: input?.alt?.trim() || '',
    ...(input?.width ? { width: input.width } : {}),
    ...(input?.height ? { height: input.height } : {}),
    provider,
    kind,
  }
}

function buildRemoteAssetUrl(baseUrl: string, key: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/${key.replace(/^\/+/, '')}`
}

export function getDefaultAssetRuntimeConfig(): AssetRuntimeConfig {
  return {
    providers: {
      cloudinary: {
        publicBaseUrl: process.env.NEXT_PUBLIC_CLOUDINARY_BASE_URL,
      },
      s3: {
        publicBaseUrl: process.env.NEXT_PUBLIC_S3_PUBLIC_BASE_URL,
      },
      gcs: {
        publicBaseUrl: process.env.NEXT_PUBLIC_GCS_PUBLIC_BASE_URL,
      },
      'vercel-blob': {
        publicBaseUrl: process.env.NEXT_PUBLIC_VERCEL_BLOB_BASE_URL,
      },
      remote: {
        publicBaseUrl: process.env.NEXT_PUBLIC_REMOTE_MEDIA_BASE_URL,
      },
    },
  }
}

export function getAssetUrl(
  asset?: AssetRef,
  runtimeConfig: AssetRuntimeConfig = getDefaultAssetRuntimeConfig()
): string | undefined {
  if (!asset) {
    return undefined
  }

  if (asset.src) {
    return asset.src
  }

  if (!asset.key) {
    return undefined
  }

  const publicBaseUrl = runtimeConfig.providers?.[asset.provider]?.publicBaseUrl?.trim()

  if (!publicBaseUrl) {
    return undefined
  }

  return buildRemoteAssetUrl(publicBaseUrl, asset.key)
}

export function getAbsoluteAssetUrl(
  asset: AssetRef | undefined,
  siteUrl: string,
  runtimeConfig: AssetRuntimeConfig = getDefaultAssetRuntimeConfig()
): string | undefined {
  const assetUrl = getAssetUrl(asset, runtimeConfig)

  if (!asset || !assetUrl) {
    return undefined
  }

  if (asset.kind === 'remote') {
    return assetUrl
  }

  return new URL(assetUrl, siteUrl).toString()
}
