import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2Icon, SaveIcon, UsersIcon } from 'lucide-react'
import Button from '@/components/ui/Button'
import Input from '@/components/ui/Input'
import {
  createMember,
  getMembers,
  updateMember,
  type MemberResponse
} from '@/api/lightrag'
import { serverDetail } from './settingsShared'

/** The fixed role vocabulary shared by the members form and the matrix rows. */
const MEMBER_ROLES = ['管理员', '主办律师', '协办律师'] as const

/** GET /users list + POST /users create + PUT /users/{id} update. The role
 *  select offers the endpoint's vocabulary; an unknown role from elsewhere is
 *  rejected 400 by the server and shown as its own message. */
export function MembersTab() {
  const { t } = useTranslation()
  const [data, setData] = useState<MemberResponse[] | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)

  const [showAddForm, setShowAddForm] = useState(false)
  const [creating, setCreating] = useState(false)
  const [createFailed, setCreateFailed] = useState<string | null>(null)

  const [editingId, setEditingId] = useState<string | null>(null)
  const [updating, setUpdating] = useState(false)
  const [updateFailed, setUpdateFailed] = useState<string | null>(null)

  const [formName, setFormName] = useState('')
  const [formEmail, setFormEmail] = useState('')
  const [formRole, setFormRole] = useState<string>(MEMBER_ROLES[0])
  const [formCases, setFormCases] = useState('')
  const [editName, setEditName] = useState('')
  const [editEmail, setEditEmail] = useState('')
  const [editRole, setEditRole] = useState<string>(MEMBER_ROLES[0])
  const [editCases, setEditCases] = useState('')

  const roles = MEMBER_ROLES

  const load = useCallback((): void => {
    void getMembers()
      .then((loaded) => {
        setData(loaded)
        setLoadFailed(false)
      })
      .catch((error) => {
        console.error('Failed to load members:', error)
        setLoadFailed(true)
      })
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const splitCases = (raw: string): string[] =>
    raw
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0)

  const submitCreate = useCallback(async (): Promise<void> => {
    if (!formName.trim() || !formEmail.trim() || !formRole) return
    setCreating(true)
    setCreateFailed(null)
    try {
      await createMember({
        name: formName.trim(),
        email: formEmail.trim(),
        role: formRole,
        assigned_cases: splitCases(formCases)
      })
      setFormName('')
      setFormEmail('')
      setFormRole(MEMBER_ROLES[0])
      setFormCases('')
      setShowAddForm(false)
      load()
    } catch (error) {
      console.error('Failed to create the member:', error)
      setCreateFailed(serverDetail(error) ?? t('board.settings.members.createFailed'))
    } finally {
      setCreating(false)
    }
  }, [formName, formEmail, formRole, formCases, load, t])

  const startEdit = useCallback(
    (member: MemberResponse): void => {
      setEditingId(member.id)
      setEditName(member.name)
      setEditEmail(member.email)
      setEditRole(member.role)
      setEditCases(member.assigned_cases.join(', '))
      setUpdateFailed(null)
    },
    []
  )

  const cancelEdit = useCallback((): void => {
    setEditingId(null)
    setUpdateFailed(null)
  }, [])

  const submitUpdate = useCallback(async (): Promise<void> => {
    if (!editingId) return
    setUpdating(true)
    setUpdateFailed(null)
    try {
      await updateMember(editingId, {
        name: editName.trim(),
        email: editEmail.trim(),
        role: editRole,
        assigned_cases: splitCases(editCases)
      })
      setEditingId(null)
      load()
    } catch (error) {
      console.error('Failed to update the member:', error)
      setUpdateFailed(serverDetail(error) ?? t('board.settings.members.updateFailed'))
    } finally {
      setUpdating(false)
    }
  }, [editingId, editName, editEmail, editRole, editCases, load, t])

  if (loadFailed) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 py-10 text-center">
        <p className="text-sm text-destructive">{t('board.settings.members.loadFailed')}</p>
        <Button size="sm" variant="outline" onClick={load}>
          {t('board.settings.members.retry')}
        </Button>
      </div>
    )
  }

  if (!data) {
    return (
      <div className="flex items-center justify-center py-10">
        <Loader2Icon className="size-6 animate-spin text-muted-foreground" aria-hidden="true" />
      </div>
    )
  }

  const members = data
  const editTarget = editingId ? members.find((m) => m.id === editingId) : undefined

  return (
    <div className="flex flex-col gap-4 overflow-auto">
      <div className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3">
        <div className="flex flex-wrap items-center gap-2">
          <p className="min-w-0 flex-1 text-xs text-muted-foreground">
            {t('board.settings.members.description')}
            <span aria-hidden="true">·</span> {t('board.settings.members.formLabel')}
          </p>
          <Button size="sm" onClick={() => setShowAddForm((prev) => !prev)}>
            <UsersIcon className="size-4" aria-hidden="true" />
            {showAddForm
              ? t('board.settings.members.collapse')
              : t('board.settings.members.addMember')}
          </Button>
        </div>
        {showAddForm ? (
          <form
            className="flex flex-col gap-2 border-t border-border pt-3"
            onSubmit={(e) => {
              e.preventDefault()
              void submitCreate()
            }}
          >
            <div className="grid gap-2 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <label className="text-xs text-muted-foreground" htmlFor="member-name">
                  {t('board.settings.members.name')}
                </label>
                <Input
                  id="member-name"
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-xs text-muted-foreground" htmlFor="member-email">
                  {t('board.settings.members.email')}
                </label>
                <Input
                  id="member-email"
                  type="email"
                  value={formEmail}
                  onChange={(e) => setFormEmail(e.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-xs text-muted-foreground" htmlFor="member-role">
                  {t('board.settings.members.role')}
                </label>
                <select
                  id="member-role"
                  className="h-8 rounded-md border border-border bg-card px-2 text-xs"
                  value={formRole}
                  onChange={(e) => setFormRole(e.target.value)}
                >
                  {roles.map((role) => (
                    <option key={role} value={role}>
                      {role}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-xs text-muted-foreground" htmlFor="member-cases">
                  {t('board.settings.members.cases')}
                </label>
                <Input
                  id="member-cases"
                  placeholder={t('board.settings.members.casesPlaceholder')}
                  value={formCases}
                  onChange={(e) => setFormCases(e.target.value)}
                />
              </div>
            </div>
            {createFailed ? (
              <p className="text-xs text-destructive" role="alert">
                {createFailed}
              </p>
            ) : null}
            <div className="flex justify-end gap-2">
              <Button
                size="sm"
                variant="outline"
                type="button"
                onClick={() => setShowAddForm(false)}
                disabled={creating}
              >
                {t('board.settings.llm.cancel')}
              </Button>
              <Button size="sm" type="submit" disabled={creating}>
                {creating ? (
                  <Loader2Icon className="size-4 animate-spin" aria-hidden="true" />
                ) : (
                  <UsersIcon className="size-4" aria-hidden="true" />
                )}
                {creating ? t('board.settings.members.creating') : t('board.settings.members.create')}
              </Button>
            </div>
          </form>
        ) : null}
      </div>

      {members.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground">
          {t('board.settings.members.empty')}
        </p>
      ) : (
        <div className="flex flex-col gap-1 overflow-auto rounded-xl border border-border bg-card p-3">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-border text-xs text-muted-foreground">
                <th>{t('board.settings.members.name')}</th>
                <th>{t('board.settings.members.email')}</th>
                <th>{t('board.settings.members.role')}</th>
                <th>{t('board.settings.members.cases')}</th>
                <th>{t('board.settings.members.online')}</th>
                <th aria-label={t('board.settings.members.actions')} />
              </tr>
            </thead>
            <tbody>
              {members.map((member) =>
                editingId === member.id && editTarget ? (
                  <tr key={member.id} className="border-b border-border">
                    <td colSpan={5}>
                      <div className="flex flex-col gap-2 py-2">
                        <div className="grid gap-2 sm:grid-cols-2">
                          <div className="flex flex-col gap-1">
                            <label className="text-xs text-muted-foreground" htmlFor={`edit-name-${member.id}`}>
                              {t('board.settings.members.name')}
                            </label>
                            <Input
                              id={`edit-name-${member.id}`}
                              value={editName}
                              onChange={(e) => setEditName(e.target.value)}
                            />
                          </div>
                          <div className="flex flex-col gap-1">
                            <label className="text-xs text-muted-foreground" htmlFor={`edit-email-${member.id}`}>
                              {t('board.settings.members.email')}
                            </label>
                            <Input
                              id={`edit-email-${member.id}`}
                              type="email"
                              value={editEmail}
                              onChange={(e) => setEditEmail(e.target.value)}
                            />
                          </div>
                          <div className="flex flex-col gap-1">
                            <label className="text-xs text-muted-foreground" htmlFor={`edit-role-${member.id}`}>
                              {t('board.settings.members.role')}
                            </label>
                            <select
                              id={`edit-role-${member.id}`}
                              className="h-8 rounded-md border border-border bg-card px-2 text-xs"
                              value={editRole}
                              onChange={(e) => setEditRole(e.target.value)}
                            >
                              {roles.map((role) => (
                                <option key={role} value={role}>
                                  {role}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div className="flex flex-col gap-1">
                            <label className="text-xs text-muted-foreground" htmlFor={`edit-cases-${member.id}`}>
                              {t('board.settings.members.cases')}
                            </label>
                            <Input
                              id={`edit-cases-${member.id}`}
                              value={editCases}
                              onChange={(e) => setEditCases(e.target.value)}
                            />
                          </div>
                        </div>
                        {updateFailed ? (
                          <p className="text-xs text-destructive" role="alert">
                            {updateFailed}
                          </p>
                        ) : null}
                        <div className="flex justify-end gap-2">
                          <Button
                            size="sm"
                            variant="outline"
                            type="button"
                            onClick={cancelEdit}
                            disabled={updating}
                          >
                            {t('board.settings.llm.cancel')}
                          </Button>
                          <Button
                            size="sm"
                            type="button"
                            onClick={() => void submitUpdate()}
                            disabled={updating}
                          >
                            {updating ? (
                              <Loader2Icon className="size-4 animate-spin" aria-hidden="true" />
                            ) : (
                              <SaveIcon className="size-4" aria-hidden="true" />
                            )}
                            {updating
                              ? t('board.settings.members.updating')
                              : t('board.settings.members.update')}
                          </Button>
                        </div>
                      </div>
                    </td>
                    <td className="text-right">
                      <Button
                        size="sm"
                        variant="ghost"
                        type="button"
                        onClick={cancelEdit}
                        disabled={updating}
                      >
                        {t('board.settings.llm.cancel')}
                      </Button>
                    </td>
                  </tr>
                ) : (
                  <tr key={member.id} className="border-b border-border">
                    <td>{member.name}</td>
                    <td className="truncate">{member.email}</td>
                    <td>{member.role}</td>
                    <td className="truncate">
                      {member.assigned_cases.length > 0
                        ? member.assigned_cases.join(', ')
                        : t('board.settings.members.unassigned')}
                    </td>
                    <td>
                      {member.online ? (
                        <span className="text-emerald-600 dark:text-emerald-400">
                          {t('board.settings.members.onlineYes')}
                        </span>
                      ) : (
                        <span className="text-muted-foreground">
                          {t('board.settings.members.onlineNo')}
                        </span>
                      )}
                    </td>
                    <td className="text-right">
                      <Button
                        size="sm"
                        variant="ghost"
                        type="button"
                        onClick={() => startEdit(member)}
                      >
                        {t('board.settings.members.edit')}
                      </Button>
                    </td>
                  </tr>
                )
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
