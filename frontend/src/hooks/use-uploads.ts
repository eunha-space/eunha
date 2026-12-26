import { useCallback, useEffect, useRef, useState } from 'react'

import type { mastodon } from '../masto.ts'
import { getCachedInstance, getInstance, uploadMedia } from '../api.ts'
import { errorMessage } from '@/lib/utils.ts'
import { t } from '@/i18n.tsx'

/** A file chosen for a post, on its way to the server or stopped there. */
export interface Upload {
  key: number
  file: File
  /** The picture itself, from the device. */
  preview: string | null
  /** How much of it has gone, 0 to 1. */
  sent: number
  /** Why it did not get there, for it to be sent again or left out. */
  error: string | null
}

type Attachments = mastodon.v1.MediaAttachment[]

/**
 * Sends the files chosen in a composer, each by itself, so that one that fails
 * takes none of the others with it and can be sent again. `setAttachments`
 * takes them as they arrive, in the order they were chosen. `refuse` is told
 * of the files the server would not take for their size.
 */
export function useUploads(
  token: string,
  setAttachments: (fn: (now: Attachments) => Attachments) => void,
  refuse: (reason: string) => void,
) {
  const [uploads, setUploads] = useState<Upload[]>([])
  const latest = useRef(uploads)
  latest.current = uploads
  const next = useRef(1)
  // Which file each attachment was, to put a later one after it.
  const order = useRef(new Map<string, number>())
  const under = useRef(new Map<number, AbortController>())

  const change = (key: number, to: Partial<Upload>) =>
    setUploads((now) => now.map((upload) => (upload.key === key ? { ...upload, ...to } : upload)))

  const drop = (key: number) => {
    const upload = latest.current.find((one) => one.key === key)
    if (upload?.preview) URL.revokeObjectURL(upload.preview)
    setUploads((now) => now.filter((one) => one.key !== key))
  }

  const send = async ({ key, file }: Upload) => {
    const control = new AbortController()
    under.current.set(key, control)
    try {
      const media = await uploadMedia(file, token, {
        onProgress: (sent) => change(key, { sent }),
        signal: control.signal,
      })
      if (control.signal.aborted) return
      order.current.set(media.id, key)
      setAttachments((now) => {
        const at = now.findIndex((one) => (order.current.get(one.id) ?? 0) > key)
        return at < 0 ? [...now, media] : [...now.slice(0, at), media, ...now.slice(at)]
      })
      drop(key)
    } catch (error) {
      if (!control.signal.aborted) change(key, { error: errorMessage(error) })
    } finally {
      if (under.current.get(key) === control) under.current.delete(key)
    }
  }

  const add = async (files: File[]) => {
    const limits = (getCachedInstance() ?? (await getInstance().catch(() => null)))?.configuration?.mediaAttachments
    const fit = files.filter((file) => {
      const limit = file.type.startsWith('image/') ? limits?.imageSizeLimit : limits?.videoSizeLimit
      if (limit === undefined || file.size <= limit) return true
      refuse(t(
        { id: 'eunha.compose.file_too_large', defaultMessage: '{name} exceeds the {size} MiB upload limit.' },
        { name: file.name, size: limit / 1024 ** 2 },
      ))
      return false
    })
    const added = fit.map((file): Upload => ({
      key: next.current++,
      file,
      preview: file.type.startsWith('image/') ? URL.createObjectURL(file) : null,
      sent: 0,
      error: null,
    }))
    setUploads((now) => [...now, ...added])
    for (const upload of added) void send(upload)
  }

  const retry = (upload: Upload) => {
    change(upload.key, { sent: 0, error: null })
    void send(upload)
  }

  const cancel = (upload: Upload) => {
    under.current.get(upload.key)?.abort()
    drop(upload.key)
  }

  /** Stops them all, for a composer that is emptied. */
  const clear = useCallback(() => {
    for (const control of under.current.values()) control.abort()
    under.current.clear()
    for (const { preview } of latest.current) if (preview) URL.revokeObjectURL(preview)
    setUploads([])
  }, [])
  useEffect(() => clear, [clear])

  return { uploads, add, retry, cancel }
}
