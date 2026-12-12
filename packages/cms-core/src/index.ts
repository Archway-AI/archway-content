/**
 * `@archwayai/cms-core` — the design-free content core.
 *
 * This barrel surfaces the content TYPES (the most widely imported surface).
 * Value modules are imported via their stable subpaths so the dependency graph
 * a consumer pulls in stays explicit, e.g.:
 *
 *   import { createContentApiService } from '@archwayai/cms-core/content-api'
 *   import { createContentWriter }     from '@archwayai/cms-core/content-writer'
 *   import { gatePublish }             from '@archwayai/cms-core/studio-publish'
 *   import { buildContentCollections } from '@archwayai/cms-core/schema'
 *   import type { Post, Page }         from '@archwayai/cms-core'
 *
 * App/brand code (rendering, MDX components, studio UI, the `.velite` build
 * source, site config) stays in the consumer application.
 */
export type * from './types/content.ts'
