import { useEffect, useMemo, useState, useCallback, useRef } from 'react'
import { useAuth } from '../../context/useAuth'
import { useOfficers } from '../../context/OfficersContext'

import api, { publicApi } from '../../api/axios'
import toast from 'react-hot-toast'

import OfficerCard from '../../components/OfficerCard'
import SortableList from '../../components/admin/SortableList'
import { resolveProfilePictureUrl } from '../../utils/profilePicture'
import { RESOURCES } from '../../utils/realtime'
import { useRealtimeContent, useRealtimeGuard } from '../../context/RealtimeContext'
import { OFFICER_GROUPS, positionsForGroup } from '../../utils/officerPositions'

import ConfirmModal from '../../components/common/ConfirmModal'

import { User, Plus, CheckCircle2 } from 'lucide-react'

const YEAR_LEVEL_OPTIONS = [
  { value: '1', label: '1st Year' },
  { value: '2', label: '2nd Year' },
  { value: '3', label: '3rd Year' },
  { value: '4', label: '4th Year' },
]

const STATUS_LABELS = {
  true: 'Active',
  false: 'Inactive',
}

const ROLE_OPTIONS = [
  { value: 'OFFICER', label: 'Officer' },
  // NOTE: backend uses role='ADMIN' for officer accounts in your current setup.
  // This dropdown is UI-only; it is kept conservative to avoid breaking changes.
]

const AdminOfficersAccounts = () => {
  const { user } = useAuth()
  const { refreshOfficers } = useOfficers()

  const [loading, setLoading] = useState(true)
  const [officers, setOfficers] = useState([])

  const [deleteOfficer, setDeleteOfficer] = useState(null)
  const [deleteBusy, setDeleteBusy] = useState(false)

  // CRUD modal (re-uses the same approach as AdminAdmins page, but displays Officers only)
  const [modalOpen, setModalOpen] = useState(false)
  const [editAdmin, setEditAdmin] = useState(null)

  const [form, setForm] = useState({
    email: '',
    username: '',
    password: '',
    confirmPassword: '',
    role: 'OFFICER',
    position: '',
    is_active: true,
    profile_picture: null,
    year_level: '',
    sex: '',
    department: '',
    academic_year: '',
  })

  const [saving, setSaving] = useState(false)

  const canEdit = useMemo(() => user?.can_manage_roles, [user])

  // Officers roster from the public endpoint - same data source as Leadership Board
  const officerRoster = useMemo(() => {
    const list = Array.isArray(officers) ? officers : []

    // Backend already filters by position and role, so we just map the data
    return list.map((o) => ({
      id: o.id,
      fullName: o.fullName || o.username || '—',
      position: o.position,
      office: o.office || '',
      academicYear: o.academicYear || '',
      username: o.username,
      avatarUrl: o.avatarUrl,
      isActive: o.isActive !== false,
    }))
  }, [officers])

  const [localOrderIds, setLocalOrderIds] = useState([])
  const [saved, setSaved] = useState(false)
  const savedTimerRef = useRef(null)

  useEffect(() => {
    if (officerRoster.length > 0) {
      setLocalOrderIds(officerRoster.map((o) => o.id))
    }
  }, [officers])

  const orderedOfficers = useMemo(() => {
    if (localOrderIds.length === 0) return officerRoster
    const map = new Map(officerRoster.map((o) => [o.id, o]))
    return localOrderIds.map((id) => map.get(id)).filter(Boolean)
  }, [officerRoster, localOrderIds])


  const loadRoster = useCallback(async () => {
    try {
      const res = await publicApi.get('/users/officers/roster/')
      setOfficers(res.data.results || [])
    } catch (err) {
      toast.error('Unable to load officer accounts.')
      setOfficers([])
    }
  }, [])

  const handleReorder = useCallback(async (orderedIds) => {
    setLocalOrderIds(orderedIds)
    if (savedTimerRef.current) clearTimeout(savedTimerRef.current)
    try {
      await api.post('/users/officers/reorder/', { ordered_ids: orderedIds })
      refreshOfficers()
      setSaved(true)
      savedTimerRef.current = setTimeout(() => setSaved(false), 2000)
    } catch {
      toast.error('Failed to save order.')
      setLocalOrderIds(officerRoster.map((o) => o.id))
    }
  }, [refreshOfficers, officerRoster])

  useEffect(() => {
    const load = async () => {
      setLoading(true)
      await loadRoster()
      setLoading(false)
    }

    if (user) load()
  }, [user, loadRoster])

  // Live updates when the roster or admin accounts change anywhere.
  useRealtimeContent([RESOURCES.OFFICERS, RESOURCES.ADMINS], () => {
    loadRoster()
  })

  useRealtimeGuard(modalOpen || deleteOfficer != null)

  const resetForm = () => {
    setForm({
      email: '',
      username: '',
      password: '',
      confirmPassword: '',
      role: 'OFFICER',
      position: '',
      is_active: true,
      profile_picture: null,
      year_level: '',
      sex: '',
      department: '',
      academic_year: '',
    })
    setEditAdmin(null)
  }

  const openCreateModal = () => {
    if (!canEdit) return
    resetForm()
    setModalOpen(true)
  }

  const openEditModal = async (officer) => {
    if (!canEdit) return
    try {
      // Fetch full admin details directly by ID
      const res = await api.get(`/users/admins/${officer.id}/`)
      const admin = res.data
      setEditAdmin(admin)
      setForm({
        email: admin.email || '',
        username: admin.username || '',
        password: '',
        confirmPassword: '',
        role: admin.role || 'OFFICER',
        position: admin.position || '',
        is_active: admin.is_active ?? true,
        profile_picture: null,
        year_level: admin.year_level || '',
        sex: admin.sex || '',
        department: admin.department || '',
        academic_year: admin.academic_year || '',
      })
      setModalOpen(true)
    } catch (err) {
      toast.error('Unable to load officer details.')
    }
  }

  const handleFormChange = (field, value) => {
    setForm((prev) => {
      const next = { ...prev, [field]: value }
      if (field === 'department') {
        const allowed = positionsForGroup(value)
        if (next.position && !allowed.includes(next.position)) {
          next.position = ''
        }
      }
      return next
    })
  }

  const validateForm = () => {
    if (!form.email || !form.username) {
      toast.error('Email and username are required.')
      return false
    }
    if (!editAdmin && !form.password) {
      toast.error('Password is required for new officer accounts.')
      return false
    }
    if (form.password && form.password.length < 8) {
      toast.error('Password must be at least 8 characters.')
      return false
    }
    if (form.password && form.password !== form.confirmPassword) {
      toast.error('Passwords do not match.')
      return false
    }
    return true
  }

  const handleSave = async () => {
    if (!validateForm()) return

    setSaving(true)
    try {
      // Important: do not change backend expectations.
      // In your current AdminAdmins implementation, officer accounts are created via /users/admins/ and use role='OFFICER' in UI,
      // but backend roster expects leadership via position.
      // We keep role + payload shape consistent.
      const payload = {
        email: form.email,
        username: form.username,
        role: form.role,
        position: form.position,
        sex: form.sex,
        is_active: Boolean(form.is_active),
      }

      if (form.password) payload.password = form.password
      if (form.year_level) payload.year_level = form.year_level
      if (form.department) payload.department = form.department
      if (form.academic_year) payload.academic_year = form.academic_year

      let res
      if (editAdmin) {
        if (form.profile_picture) {
          const formDataPayload = new FormData()
          Object.keys(payload).forEach((key) => formDataPayload.append(key, payload[key]))
          formDataPayload.append('profile_picture', form.profile_picture)

          res = await api.patch(`/users/admins/${editAdmin.id}/`, formDataPayload, {
            headers: { 'Content-Type': 'multipart/form-data' },
          })
        } else {
          res = await api.patch(`/users/admins/${editAdmin.id}/`, payload)
        }
      } else {
        // create
        res = await api.post('/users/admins/', payload)
      }

      if (res?.__queued) {
        toast.success('Saved offline — it will sync when you are back online.')
        setModalOpen(false)
        resetForm()
        return
      }

      // refresh
      refreshOfficers()
      const resOfficers = await publicApi.get('/users/officers/roster/')
      setOfficers(resOfficers.data.results || [])

      setModalOpen(false)
      resetForm()
      toast.success(editAdmin ? 'Officer account updated.' : 'Officer account created.')
    } catch (err) {
      toast.error(err?.response?.data?.detail || 'Unable to save officer account.')
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async () => {
    if (!deleteOfficer) return

    setDeleteBusy(true)
    try {
      await api.delete(`/users/admins/${deleteOfficer.id}/`)
      refreshOfficers()
      await loadRoster()
      setDeleteOfficer(null)
      toast.success('Officer account deleted.')
    } catch (err) {
      toast.error(err?.response?.data?.detail || 'Unable to delete officer account.')
    } finally {
      setDeleteBusy(false)
    }
  }

  if (loading) {
    return (
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {[...Array(8)].map((_, i) => (
          <div
            key={i}
            className="animate-pulse rounded-lg border border-slate-200 bg-slate-50 overflow-hidden"
          >
<div className="h-40 w-full bg-slate-200 sm:h-48" />
            <div className="p-6">
              <div className="h-5 bg-slate-200 rounded w-3/4" />
              <div className="mt-2 h-4 bg-slate-200 rounded w-1/2" />
              <div className="mt-2 h-3 bg-slate-200 rounded w-2/3" />
            </div>
          </div>
        ))}
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-xs uppercase tracking-[0.25em] text-slate-500">Admin</p>
            <div className="mt-2 flex items-center gap-3">
              <h1 className="text-2xl font-semibold text-slate-900 sm:text-3xl">Officers Roster (Accounts)</h1>
              <span className={`inline-flex items-center gap-1 text-sm font-medium text-emerald-600 transition-opacity duration-300 ${saved ? 'opacity-100' : 'opacity-0'}`}>
                <CheckCircle2 className="h-4 w-4" /> Saved
              </span>
            </div>
            <p className="mt-3 max-w-2xl text-sm leading-6 text-slate-600">
              Officers are displayed here. Only admins can create/update/delete accounts.
            </p>
          </div>

          {canEdit && (
            <button
              type="button"
              onClick={openCreateModal}
              className="rounded-full bg-sky-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-sky-700"
            >
              + Add Officer
            </button>
          )}
        </div>
      </div>

      <div className="rounded-3xl border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-200 px-6 py-5">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <div>
              <p className="text-sm text-slate-500">Total officers</p>
              <p className="mt-2 text-2xl font-semibold text-slate-900">{officerRoster.length}</p>
            </div>
            <div className="text-sm text-slate-600">
              {canEdit ? 'Only President can manage officers/admin accounts.' : 'You can view officer accounts only.'}
            </div>
          </div>
        </div>

        <div className="p-4 sm:p-6">
          {officerRoster.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-200 p-10 text-center text-slate-500">
              No officer accounts found.
            </div>
          ) : canEdit ? (
            <SortableList
              items={orderedOfficers}
              onReorder={handleReorder}
              disabled={!canEdit}
              className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4"
              renderItem={(o) => (
                <OfficerCard
                  officer={o}
                  canEdit={canEdit}
                  onEdit={() => openEditModal(o)}
                  onDelete={() => setDeleteOfficer(o)}
                />
              )}
            />
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
              {officerRoster.map((o) => (
                <OfficerCard
                  key={o.id}
                  officer={o}
                  canEdit={canEdit}
                  onEdit={() => openEditModal(o)}
                  onDelete={() => setDeleteOfficer(o)}
                />
              ))}
            </div>
          )}
        </div>
      </div>

      <ConfirmModal
        isOpen={Boolean(deleteOfficer)}
        title="Delete officer account?"
        description={`Delete ${deleteOfficer?.fullName || 'this account'} permanently?`}
        confirmText="Delete"
        cancelText="Cancel"
        variant="caution"
        busy={deleteBusy}
        onConfirm={handleDelete}
        onCancel={() => setDeleteOfficer(null)}
      />

      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div className="w-full max-w-2xl max-h-[90vh] overflow-hidden rounded-[2rem] border border-slate-200 bg-white shadow-2xl flex flex-col">
            <div className="border-b border-slate-200 px-6 py-5 flex-shrink-0">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="text-xs uppercase tracking-[0.2em] text-slate-500">{editAdmin ? 'Edit officer' : 'New officer'}</p>
                  <h2 className="text-xl font-semibold text-slate-900">{editAdmin ? 'Update officer details' : 'Create officer account'}</h2>
                </div>
              </div>
            </div>

            <div className="space-y-6 px-4 py-6 overflow-y-auto flex-1 sm:px-6">
              <label className="space-y-2 text-sm text-slate-700">
                <span>Profile Picture</span>
                <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
                  {editAdmin?.profile_picture && !form.profile_picture && (
                    <img
                      src={resolveProfilePictureUrl(editAdmin.profile_picture)}
                      alt="Current profile"
                      className="h-20 w-20 rounded-full object-cover"
                    />
                  )}
                  {form.profile_picture && (
                    <img
                      src={URL.createObjectURL(form.profile_picture)}
                      alt="New profile"
                      className="h-20 w-20 rounded-full object-cover"
                    />
                  )}
                  {!editAdmin?.profile_picture && !form.profile_picture && (
                    <div className="flex h-20 w-20 items-center justify-center rounded-full bg-gradient-to-br from-sky-500 to-sky-600 text-white">
                      <User size={32} />
                    </div>
                  )}
                  <input
                    type="file"
                    accept="image/*"
                    onChange={(e) => handleFormChange('profile_picture', e.target.files?.[0] || null)}
                    disabled={!canEdit}
                    className="w-full min-w-0 rounded-2xl border border-slate-300 bg-slate-50 px-4 py-3 text-sm text-slate-900 outline-none transition focus:border-sky-500 disabled:cursor-not-allowed disabled:opacity-50 disabled:bg-slate-100 sm:flex-1 file:mr-4 file:h-full file:rounded-full file:border-0 file:bg-sky-100 file:px-4 file:py-2 file:text-sm file:font-semibold file:text-sky-700 hover:file:bg-sky-200"
                  />
                </div>
              </label>

              <div className="grid gap-4 md:grid-cols-2">
                <label className="space-y-2 text-sm text-slate-700">
                  <span>Email</span>
                  <input
                    type="email"
                    value={form.email}
                    onChange={(e) => handleFormChange('email', e.target.value)}
                    disabled={!canEdit}
                    className="w-full rounded-2xl border border-slate-300 bg-slate-50 px-4 py-3 text-sm text-slate-900 outline-none transition focus:border-sky-500 disabled:cursor-not-allowed disabled:opacity-50 disabled:bg-slate-100"
                  />
                </label>
                <label className="space-y-2 text-sm text-slate-700">
                  <span>Username</span>
                  <input
                    type="text"
                    value={form.username}
                    onChange={(e) => handleFormChange('username', e.target.value)}
                    disabled={!canEdit}
                    className="w-full rounded-2xl border border-slate-300 bg-slate-50 px-4 py-3 text-sm text-slate-900 outline-none transition focus:border-sky-500 disabled:cursor-not-allowed disabled:opacity-50 disabled:bg-slate-100"
                  />
                </label>
              </div>

              <div className="grid gap-4 md:grid-cols-2">
                <label className="space-y-2 text-sm text-slate-700">
                  <span>Position</span>
                  <select
                    value={form.position}
                    onChange={(e) => handleFormChange('position', e.target.value)}
                    disabled={!canEdit || !form.department}
                    className="w-full rounded-2xl border border-slate-300 bg-slate-50 px-4 py-3 text-sm text-slate-900 outline-none transition focus:border-sky-500 disabled:cursor-not-allowed disabled:opacity-50 disabled:bg-slate-100"
                  >
                    <option value="">Choose Position</option>
                    {positionsForGroup(form.department).map((pos) => (
                      <option key={pos} value={pos}>
                        {pos}
                      </option>
                    ))}
                    {form.position &&
                      !positionsForGroup(form.department).includes(form.position) && (
                        <option value={form.position}>{form.position}</option>
                      )}
                  </select>
                </label>
                <label className="space-y-2 text-sm text-slate-700">
                  <span>Year Level</span>
                  <select
                    value={form.year_level}
                    onChange={(e) => handleFormChange('year_level', e.target.value)}
                    disabled={!canEdit}
                    className="w-full rounded-2xl border border-slate-300 bg-slate-50 px-4 py-3 text-sm text-slate-900 outline-none transition focus:border-sky-500 max-h-32 overflow-y-auto disabled:cursor-not-allowed disabled:opacity-50 disabled:bg-slate-100"
                  >
                    <option value="">Select year level</option>
                    {YEAR_LEVEL_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="grid gap-4 md:grid-cols-2">
                <label className="space-y-2 text-sm text-slate-700">
                  <span>Committee / Department</span>
                  <select
                    value={form.department}
                    onChange={(e) => handleFormChange('department', e.target.value)}
                    disabled={!canEdit}
                    className="w-full rounded-2xl border border-slate-300 bg-slate-50 px-4 py-3 text-sm text-slate-900 outline-none transition focus:border-sky-500 disabled:cursor-not-allowed disabled:opacity-50 disabled:bg-slate-100"
                  >
                    <option value="">Choose Department</option>
                    {OFFICER_GROUPS.map((group) => (
                      <option key={group.label} value={group.label}>
                        {group.label}
                      </option>
                    ))}
                    {form.department &&
                      !OFFICER_GROUPS.some((g) => g.label === form.department) && (
                        <option value={form.department}>{form.department}</option>
                      )}
                  </select>
                </label>
                <label className="space-y-2 text-sm text-slate-700">
                  <span>Academic Year</span>
                  <input
                    type="text"
                    value={form.academic_year}
                    onChange={(e) => handleFormChange('academic_year', e.target.value)}
                    placeholder="e.g., 2025-2026"
                    disabled={!canEdit}
                    className="w-full rounded-2xl border border-slate-300 bg-slate-50 px-4 py-3 text-sm text-slate-900 outline-none transition focus:border-sky-500 disabled:cursor-not-allowed disabled:opacity-50 disabled:bg-slate-100"
                  />
                </label>
              </div>
              <div className="grid gap-4 md:grid-cols-2">
                <label className="space-y-2 text-sm text-slate-700">
                  <span>Sex</span>
                  <select
                    value={form.sex}
                    onChange={(e) => handleFormChange('sex', e.target.value)}
                    disabled={!canEdit}
                    className="w-full rounded-2xl border border-slate-300 bg-slate-50 px-4 py-3 text-sm text-slate-900 outline-none transition focus:border-sky-500 disabled:cursor-not-allowed disabled:opacity-50 disabled:bg-slate-100"
                  >
                    <option value="">Not specified</option>
                    <option value="MALE">Male</option>
                    <option value="FEMALE">Female</option>
                  </select>
                </label>
              </div>
              <div className="grid gap-4 md:grid-cols-2">
                <label className="space-y-2 text-sm text-slate-700">
                  <span>Password</span>
                  <input
                    type="password"
                    value={form.password}
                    onChange={(e) => handleFormChange('password', e.target.value)}
                    placeholder={editAdmin ? 'Leave blank to keep the same password' : ''}
                    disabled={!canEdit}
                    className="w-full rounded-2xl border border-slate-300 bg-slate-50 px-4 py-3 text-sm text-slate-900 outline-none transition focus:border-sky-500 disabled:cursor-not-allowed disabled:opacity-50 disabled:bg-slate-100"
                  />
                </label>
                <label className="space-y-2 text-sm text-slate-700">
                  <span>Confirm password</span>
                  <input
                    type="password"
                    value={form.confirmPassword}
                    onChange={(e) => handleFormChange('confirmPassword', e.target.value)}
                    disabled={!canEdit}
                    className="w-full rounded-2xl border border-slate-300 bg-slate-50 px-4 py-3 text-sm text-slate-900 outline-none transition focus:border-sky-500 disabled:cursor-not-allowed disabled:opacity-50 disabled:bg-slate-100"
                  />
                </label>
              </div>

              <label className="flex items-center gap-3 rounded-2xl border border-slate-300 bg-slate-50 px-4 py-3 text-sm text-slate-700">
                <input
                  type="checkbox"
                    checked={form.is_active}
                    onChange={(e) => handleFormChange('is_active', e.target.checked)}
                    disabled={!canEdit}
                    className="h-4 w-4 rounded border-slate-300 text-sky-600 focus:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
                />
                <span>Active account</span>
              </label>
            </div>

            <div className="flex flex-col gap-3 border-t border-slate-200 bg-slate-50 px-6 py-5 sm:flex-row sm:justify-end flex-shrink-0">
              <button
                type="button"
                onClick={() => {
                  setModalOpen(false)
                  resetForm()
                }}
                className="rounded-full border border-slate-300 bg-white px-5 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSave}
                disabled={!canEdit || saving}
                className="rounded-full bg-sky-600 px-5 py-2 text-sm font-semibold text-white hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {saving ? 'Saving…' : editAdmin ? 'Save changes' : 'Create officer'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export default AdminOfficersAccounts

