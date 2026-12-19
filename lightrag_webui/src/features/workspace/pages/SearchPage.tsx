import { useIdentityEpochStore } from '@/lib/loginIdentity'
import WorkspaceQueryView from '../WorkspaceQueryView'

/**
 * 检索: the entry's existing query page, re-hosted as a board module so the
 * shell gets its module nav. Keeping the query view inside THIS lazy chunk
 * keeps it out of the workspace entry's first-load closure — it was part of
 * the shell's static closure before the board restructure.
 */
export default function SearchPage() {
  // A cross-tab identity switch must drop this tab's live session, same rule
  // as before the board restructure.
  const identityEpoch = useIdentityEpochStore((state) => state.epoch)
  return (
    <div className="h-full p-2 md:p-4">
      <WorkspaceQueryView key={identityEpoch} />
    </div>
  )
}
