export const ASSET_PROVIDERS = [
  'static',
  'cloudinary',
  's3',
  'gcs',
  'vercel-blob',
  'remote',
] as const
export type AssetProvider = (typeof ASSET_PROVIDERS)[number]
export function isAssetProvider(value: unknown): value is AssetProvider {
  return ASSET_PROVIDERS.some((provider) => provider === value)
}
