/**
 * `@vercel/blob` adapter for the runtime content `BlobStore`.
 *
 * Writes deterministic-pathname PUBLIC blobs (`addRandomSuffix: false`,
 * `allowOverwrite: true`) so a slug maps to a stable key, and reads them by
 * resolving the blob URL via `head(pathname)` then fetching it. Published blog
 * content is public, so public access is correct here.
 *
 * Conditional writes (`putTextIf`) use the SDK's `ifMatch` ETag check, or
 * `allowOverwrite: false` to create only when absent; `getTextVersioned` and
 * `getVersion` supply the ETag (see #681).
 *
 * `access: 'private'` is for everything that is NOT published content (reader
 * feedback, knowledge signals): writes are private, and reads go through the
 * SDK's authenticated `get`, never a URL anyone could fetch. It needs a Blob
 * store created as private.
 *
 * The `@vercel/blob` SDK is loaded via a DYNAMIC import inside the lazy client
 * loader, so importing this module costs nothing on the default (`build`) path —
 * the SDK only loads when a runtime store is actually constructed and used. The
 * client is injectable so the adapter's mapping logic is unit-tested with a fake
 * (no creds). See `tests/lib/content-vercel-blob-store.test.ts`.
 */
import { BlobVersionConflict, type BlobStore } from './blob-store.ts'

/** The subset of the `@vercel/blob` SDK this adapter uses. */
export interface VercelBlobClient {
  put(
    pathname: string,
    body: string,
    opts: {
      access: 'public' | 'private'
      addRandomSuffix: boolean
      allowOverwrite: boolean
      /** Write only when the blob's current ETag matches (needs `allowOverwrite`). */
      ifMatch?: string
      contentType?: string
      cacheControlMaxAge?: number
      token?: string
      storeId?: string
      oidcToken?: string
    }
  ): Promise<{ url: string }>
  head(
    pathname: string,
    opts?: { token?: string; storeId?: string; oidcToken?: string }
  ): Promise<{ url: string; downloadUrl?: string; etag?: string }>
  /**
   * Authenticated read; the only way to read a private blob, and the versioned
   * read for both: the body and its ETag come from the same response.
   */
  get?(
    pathname: string,
    opts: {
      access: 'public' | 'private'
      useCache?: boolean
      token?: string
      storeId?: string
      oidcToken?: string
    }
  ): Promise<{
    statusCode: number
    stream: ReadableStream<Uint8Array> | null
    blob?: { etag: string }
  } | null>
  list(opts: {
    prefix?: string
    cursor?: string
    token?: string
    storeId?: string
    oidcToken?: string
  }): Promise<{ blobs: Array<{ pathname: string }>; hasMore: boolean; cursor?: string }>
  del(
    pathname: string | string[],
    opts?: { token?: string; storeId?: string; oidcToken?: string }
  ): Promise<void>
}

export interface VercelBlobStoreOptions {
  /** Read-write token; defaults to `BLOB_READ_WRITE_TOKEN` (the SDK's own default). */
  token?: string
  /** Injectable SDK client (tests); defaults to a dynamic `@vercel/blob` import. */
  client?: VercelBlobClient
  /** Injectable fetch (tests); defaults to global `fetch`. */
  fetchImpl?: typeof fetch
  /** `public` (default, published content) or `private` (anything else). */
  access?: 'public' | 'private'
  /**
   * Authenticate with the deployment's Vercel OIDC token for this store
   * instead of a read-write token. The OIDC token is passed to the SDK
   * explicitly on every call, so the SDK never falls back to
   * `BLOB_READ_WRITE_TOKEN` (the public content store). With no OIDC token
   * available, a call throws before reaching the SDK.
   */
  storeId?: string
  /** OIDC token source for `storeId` mode (tests); defaults to `@vercel/oidc`. */
  oidcToken?: () => string | Promise<string>
}

async function defaultOidcToken(): Promise<string> {
  // Sync variant: reads the request's `x-vercel-oidc-token` header, else
  // VERCEL_OIDC_TOKEN. It never tries a CLI-credential refresh.
  const { getVercelOidcTokenSync } = await import('@vercel/oidc')
  return getVercelOidcTokenSync()
}

/**
 * An `ifMatch` put that lost. The SDK's `BlobPreconditionFailedError` does not
 * set `name` (it reads "Error"), and a bundler may mangle the class name, so the
 * SDK's fixed message is the stable signal.
 */
function isPreconditionFailed(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === 'BlobPreconditionFailedError' ||
      error.constructor?.name === 'BlobPreconditionFailedError' ||
      /precondition failed/i.test(error.message))
  )
}

/** Weak and strong forms of one ETag name the same version. */
function sameEtag(a: string | null, b: string): boolean {
  const strip = (tag: string) => tag.replace(/^W\//, '')
  return a !== null && strip(a) === strip(b)
}

/**
 * The SDK's `BlobNotFoundError` does not set `name` and reads "The requested
 * blob does not exist", so neither the name nor "not found" alone matches it.
 * A missing STORE ("This store does not exist.") is a configuration failure and
 * must never read as a missing blob.
 */
function isNotFound(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  if (
    error.constructor?.name === 'BlobStoreNotFoundError' ||
    /store does not exist/i.test(error.message)
  ) {
    return false
  }
  return (
    error.name === 'BlobNotFoundError' ||
    error.constructor?.name === 'BlobNotFoundError' ||
    /not\s*found|blob does not exist/i.test(error.message)
  )
}

export function createVercelBlobStore(options: VercelBlobStoreOptions = {}): BlobStore {
  const storeId = options.storeId
  const token = storeId ? undefined : (options.token ?? process.env.BLOB_READ_WRITE_TOKEN)
  const oidcSource = options.oidcToken ?? defaultOidcToken
  const authFor = async (): Promise<{ token?: string; storeId?: string; oidcToken?: string }> => {
    if (!storeId) return { token }
    let oidcToken: string
    try {
      oidcToken = (await oidcSource()).trim()
    } catch (error) {
      throw new Error(
        `No Vercel OIDC token for Blob store ${storeId}: ${error instanceof Error ? error.message : String(error)}`
      )
    }
    if (!oidcToken) throw new Error(`No Vercel OIDC token for Blob store ${storeId}`)
    return { storeId, oidcToken }
  }
  const fetchImpl = options.fetchImpl ?? fetch
  const access = options.access ?? 'public'

  let clientPromise: Promise<VercelBlobClient> | undefined
  const getClient = (): Promise<VercelBlobClient> =>
    options.client
      ? Promise.resolve(options.client)
      : (clientPromise ??= import('@vercel/blob').then((m) => m as unknown as VercelBlobClient))

  const putOptions = {
    access,
    addRandomSuffix: false,
    contentType: 'application/json',
    // Keep the CDN cache short so a re-publish to the same key is reflected
    // quickly; page output is ISR-cached, so Blob stays off the hot path.
    cacheControlMaxAge: 60,
  } as const

  const store: BlobStore = {
    async putText(key, value) {
      const auth = await authFor()
      const client = await getClient()
      await client.put(key, value, { ...putOptions, allowOverwrite: true, ...auth })
    },
    async getTextVersioned(key) {
      const auth = await authFor()
      const client = await getClient()
      if (access === 'private') {
        if (!client.get) throw new Error('private blob reads need the SDK get()')
        // `useCache: false` reads the origin, so the body and ETag of one
        // response are both current.
        const result = await client.get(key, { access: 'private', useCache: false, ...auth })
        if (!result) return null
        if (!result.stream || !result.blob?.etag) {
          throw new Error(
            `Blob read for ${key} returned no body or ETag (status ${result.statusCode})`
          )
        }
        return { text: await new Response(result.stream).text(), version: result.blob.etag }
      }
      // Public reads go through the CDN, which can lag an overwrite by up to 60s
      // and has no uncached mode. `head` answers from the origin, so its ETag is
      // current; the body is fetched at a URL keyed by that ETag, and kept only
      // when the response carries the same ETag. A lagging copy is a lost race,
      // never a stale body paired with a fresh version.
      let meta: { url: string; etag?: string }
      try {
        meta = await client.head(key, auth)
      } catch (error) {
        if (isNotFound(error)) return null
        throw error
      }
      if (!meta.etag) throw new Error(`Blob head for ${key} returned no ETag`)
      const url = new URL(meta.url)
      url.searchParams.set('v', meta.etag)
      const res = await fetchImpl(url.toString(), { cache: 'no-store' })
      // Deleted since the head, or a lagging copy: both mean read again.
      if (res.status === 404 || (res.ok && !sameEtag(res.headers.get('etag'), meta.etag))) {
        throw new BlobVersionConflict(key, `${key} changed while it was read; read again`)
      }
      if (!res.ok) throw new Error(`Blob read for ${key} failed with HTTP ${res.status}`)
      return { text: await res.text(), version: meta.etag }
    },
    async getVersion(key) {
      const auth = await authFor()
      const client = await getClient()
      try {
        const meta = await client.head(key, auth)
        if (!meta.etag) throw new Error(`Blob head for ${key} returned no ETag`)
        return meta.etag
      } catch (error) {
        if (isNotFound(error)) return null
        throw error
      }
    },
    async putTextIf(key, value, expected) {
      const auth = await authFor()
      const client = await getClient()
      const creating = expected === null
      try {
        await client.put(key, value, {
          ...putOptions,
          ...(creating ? { allowOverwrite: false } : { allowOverwrite: true, ifMatch: expected }),
          ...auth,
        })
      } catch (error) {
        if (isPreconditionFailed(error)) throw new BlobVersionConflict(key)
        if (creating) {
          // The SDK reports an existing-blob refusal as a generic BlobError with
          // server wording, and a create can land yet fail on its response. Ask
          // the origin: if the blob exists, this is a lost race even when the
          // bytes match ours — identical bytes do not prove this call wrote them,
          // and claiming success would leave the version unmoved for a concurrent
          // writer's conditional write. The caller re-reads and re-applies, which
          // is harmless if ours did land. Unknown → the original error.
          let found: string | null
          try {
            found = await store.getVersion!(key)
          } catch {
            throw error
          }
          if (found !== null) throw new BlobVersionConflict(key)
        } else {
          // An overwrite can also land and fail on its response. If the origin
          // moved off `expected`, the manifest may have changed: report a lost
          // race so the caller re-reads. Unmoved, absent or unknown → the error.
          let found: string | null
          try {
            found = await store.getVersion!(key)
          } catch {
            throw error
          }
          if (found !== null && !sameEtag(found, expected)) {
            throw new BlobVersionConflict(key, undefined, { cause: error })
          }
        }
        throw error
      }
    },
    async getText(key) {
      const auth = await authFor()
      const client = await getClient()
      if (access === 'private') {
        if (!client.get) throw new Error('private blob reads need the SDK get()')
        const result = await client.get(key, { access: 'private', useCache: false, ...auth })
        if (!result || !result.stream) return null
        return await new Response(result.stream).text()
      }
      let meta: { url: string; downloadUrl?: string }
      try {
        meta = await client.head(key, auth)
      } catch (error) {
        if (isNotFound(error)) return null
        throw error
      }
      const res = await fetchImpl(meta.downloadUrl ?? meta.url, { cache: 'no-store' })
      return res.ok ? await res.text() : null
    },
    async list(prefix) {
      const auth = await authFor()
      const client = await getClient()
      const keys: string[] = []
      let cursor: string | undefined
      do {
        const page = await client.list({ prefix, cursor, ...auth })
        for (const blob of page.blobs) keys.push(blob.pathname)
        cursor = page.hasMore ? page.cursor : undefined
      } while (cursor)
      return keys
    },
    async del(key) {
      const auth = await authFor()
      const client = await getClient()
      await client.del(key, auth)
    },
    async delMany(keys) {
      if (keys.length === 0) return
      const auth = await authFor()
      const client = await getClient()
      // The SDK takes an array; batches of 1000 stay well inside its limits.
      for (let i = 0; i < keys.length; i += 1000) {
        await client.del(keys.slice(i, i + 1000), auth)
      }
    },
  }
  return store
}
