/**
 * A `ContentSource` backed by a content-api reader (the git content-branch
 * reader in github mode, or the local FS reader). Compiles each non-draft
 * document to a renderable `Post`/`Page` so it can feed `reprojectFromBuild`.
 *
 * This is the CORRECT source for the in-app repair affordance: it reads
 * git-truth (every published + scheduled doc, including ones instant-published
 * since the last build), unlike the build source which only sees the last
 * `.velite`. A full reproject from the build source could drop posts published
 * after the last build; this avoids that footgun.
 *
 * Only `getAllPosts`/`getAllPages` are implemented (all `reprojectFromBuild`
 * needs); drafts are filtered before compiling (no wasted work, no public leak).
 */
import { buildPreviewPost } from '../content-draft-preview.ts'
import {
  BUILTIN_CONTENT_TYPES,
  resolveContentType,
  type ContentTypeDescriptor,
} from '../content-types.ts'
import { buildPreviewPage } from '../studio-publish.ts'
import type { ContentDocumentDetail } from '../content-api.ts'
import type { Page, Post } from '../../types/content.ts'
import type { ContentDoc, ContentSource } from './types.ts'

/**
 * The minimal reader surface this adapter needs (satisfied by the content API
 * service). The collection arg is typed as `string` so that once content-tree
 * is descriptor-driven (Task 9) any collection name flows through unchanged.
 * The reader implementation only knows 'posts'/'pages' today; for other names
 * it either returns [] or throws — callers treat unknown-name as [].
 */
export interface DocumentListReader {
  listDocuments(collection: string): Promise<ContentDocumentDetail[]>
}

export function createReaderContentSource(
  reader: DocumentListReader,
  contentTypes: readonly ContentTypeDescriptor[] = BUILTIN_CONTENT_TYPES
): ContentSource {
  /**
   * Generic collection fetch. Compiles each non-draft document to a renderable
   * Post/Page. For 'posts' and 'pages' the git reader resolves the collection
   * directory from content-tree; for other names it may return [] until Task 9
   * makes content-tree descriptor-driven.
   */
  async function getCollection(name: string): Promise<readonly ContentDoc[]> {
    // The reader throws for two reasons and they are NOT interchangeable:
    // an unknown collection (degrade to [] — a reader that does not carry this
    // type yet has genuinely nothing to contribute), and the
    // visibility:'internal' refusal, which must propagate. A bare catch here
    // turned the refusal into an empty collection, so reprojection recorded a
    // clean "0 documents" for a type it was actually forbidden to touch.
    // Matched on the message because the error carries no type; if
    // content-types.ts ever exports an UnknownContentTypeError, switch to
    // instanceof. Guarded by tests/lib/visibility-fail-closed.test.ts.
    const descriptor = contentTypes.find((type) => type.name === name)
    const base = descriptor ? resolveContentType(contentTypes, name).base : undefined
    let docs: ContentDocumentDetail[]
    try {
      docs = await reader.listDocuments(name)
    } catch (error) {
      if (error instanceof Error && /Unknown content type/.test(error.message)) {
        return []
      }
      throw error
    }
    const nonDrafts = docs.filter((d) => !d.draft)
    if (base === 'page') {
      return Promise.all(nonDrafts.map((d) => buildPreviewPage(d)))
    }
    // Article-base collections compile via buildPreviewPost.
    return Promise.all(nonDrafts.map((d) => buildPreviewPost(d)))
  }

  return {
    getCollection,
    /** @deprecated shim over getCollection('posts') */
    async getAllPosts(): Promise<readonly Post[]> {
      return getCollection('posts') as Promise<readonly Post[]>
    },
    /** @deprecated shim over getCollection('pages') */
    async getAllPages(): Promise<readonly Page[]> {
      return getCollection('pages') as Promise<readonly Page[]>
    },
  }
}
