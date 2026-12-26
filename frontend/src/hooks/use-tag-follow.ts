import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { getTag, setTagFollow } from '../api.ts'
import { kept } from '@/lib/kept.ts'
import { t } from '@/i18n.tsx'

const follows = kept<boolean>(100)

export function useTagFollow(name: string, token: string) {
  const id = name.toLowerCase()
  const [following, setFollowing] = useState(() => follows.get(id))
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!token || !name) return
    let active = true
    getTag(name, token).then((tag) => {
      follows.set(id, tag.following ?? false)
      if (active) setFollowing(tag.following ?? false)
    }).catch(() => {
      if (active) toast.error(t({ id: 'eunha.tag_follow.could_not_load_hashtag', defaultMessage: 'Could not load hashtag' }))
    })
    return () => { active = false }
  }, [name, id, token])

  const toggle = async () => {
    if (following === undefined || busy) return
    setBusy(true)
    try {
      const tag = await setTagFollow(name, token, !following)
      follows.set(id, tag.following ?? false)
      setFollowing(tag.following ?? false)
    } catch {
      toast.error(t({ id: 'eunha.tag_follow.could_not_update_hashtag_follow', defaultMessage: 'Could not update hashtag follow' }))
    } finally {
      setBusy(false)
    }
  }

  // Until it is known, a button for it has nothing to say.
  return { following, known: following !== undefined, disabled: busy || following === undefined, toggle }
}
