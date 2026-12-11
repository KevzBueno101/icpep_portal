import { useEffect, useMemo, useState, useCallback, useRef } from 'react'
import toast from 'react-hot-toast'
import api from '../../../api/axios'
import ConfirmModal from '../../../components/common/ConfirmModal'
import SortableList from '../../../components/admin/SortableList'
import { notifyAnnouncementDeleted, notifyAnnouncementUpdated } from '../../../utils/announcementEvents'
import { EVENTS } from '../../../utils/events'
import { RESOURCES } from '../../../utils/realtime'
import { useRealtimeContent, useRealtimeGuard } from '../../../context/RealtimeContext'
import CardSkeleton from '../../../components/skeletons/CardSkeleton'
import NewBadge from '../../../components/NewBadge'
import { formatCategory, getNewestAnnouncementId } from '../../../utils/announcementCategories'
import { CheckCircle2, GripVertical } from 'lucide-react'

const CATEGORY_OPTIONS = [
  { value: 'announcement', label: 'Announcement' },
  { value: 'achievement', label: 'Achievement' },
  { value: 'update', label: 'Update' },
  { value: 'opportunity', label: 'Opportunity' },
  { value: 'event', label: 'Event' },
  { value: 'news', label: 'News' },
  { value: 'opinion', label: 'Opinion' },
]

const emptyForm = {
  title: '',
  body: '',
  category: 'announcement',
  tags: '',
  author: '',
  pinned: false,
  is_published: true,
  members_only: false,
  event_date_start: '',
  event_date_end: '',
  event_time_start: '',
  event_time_end: '',
  location: '',
}

const AdminAnnouncement = () => {
  const [announcements, setAnnouncements] = useState([])
  const [loading, setLoading] = useState(true)

  const [saving, setSaving] = useState(false)

  const [localOrderIds, setLocalOrderIds] = useState([])
  const [saved, setSaved] = useState(false)
  const savedTimerRef = useRef(null)

  // Collapsible form
  const [showForm, setShowForm] = useState(false)
  const [editingAnnouncement, setEditingAnnouncement] = useState(null)
  const [expandedAnnouncementId, setExpandedAnnouncementId] = useState(null)

  const [deletingAnnouncement, setDeletingAnnouncement] = useState(null)
  const [deletingBusy, setDeletingBusy] = useState(false)

  const [emailBlastingAnnouncement, setEmailBlastingAnnouncement] = useState(null)
  const [emailBlastLoading, setEmailBlastLoading] = useState(false)

  const [formData, setFormData] = useState(emptyForm)

  // Image upload UI (client-side only; actual upload happens after save)
  const [selectedImages, setSelectedImages] = useState([]) // File[]
  const [imageUploading, setImageUploading] = useState(false)
  const [draggedImageIndex, setDraggedImageIndex] = useState(null)
  const [draggedExistingImageIndex, setDraggedExistingImageIndex] = useState(null)

  // Pagination, search, and filters
  const [currentPage, setCurrentPage] = useState(1)
  const [searchQuery, setSearchQuery] = useState('')
  const [selectedCategory, setSelectedCategory] = useState('all')
  const [selectedStatus, setSelectedStatus] = useState('all')
  const itemsPerPage = 10

  const isEditMode = !!editingAnnouncement

  const fetchAnnouncements = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setLoading(true)
    try {
      const res = await api.get('/announcements/admin/')
      setAnnouncements(res.data.results)
      if (!silent) setCurrentPage(1)
    } catch (err) {
      toast.error('Failed to load announcements.')
    } finally {
      if (!silent) setLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchAnnouncements()
  }, [fetchAnnouncements])

  // Real-time updates: reflect changes made from any tab/admin without a manual refresh.
  useRealtimeContent(RESOURCES.ANNOUNCEMENTS, () => {
    fetchAnnouncements({ silent: true })
  })

  // Defer live refreshes while the admin is editing or confirming a delete so
  // an incoming change never clobbers the open form/modal.
  useRealtimeGuard(showForm || isEditMode || deletingAnnouncement != null)

  useEffect(() => {
    if (announcements.length > 0) {
      setLocalOrderIds(announcements.map((a) => a.id))
    }
  }, [announcements])

  const handleReorder = useCallback(async (orderedIds) => {
    setLocalOrderIds(orderedIds)
    if (savedTimerRef.current) clearTimeout(savedTimerRef.current)
    try {
      await api.post('/announcements/admin/reorder/', { ordered_ids: orderedIds })
      setSaved(true)
      savedTimerRef.current = setTimeout(() => setSaved(false), 2000)
    } catch {
      toast.error('Failed to save order.')
      setLocalOrderIds(announcements.map((a) => a.id))
    }
  }, [announcements])

  const handleCreate = () => {
    setEditingAnnouncement(null)
    setExpandedAnnouncementId(null)
    setFormData(emptyForm)
    setSelectedImages([])
    setShowForm(true)
  }

  const handleEdit = (announcement) => {
    setEditingAnnouncement(announcement)
    setExpandedAnnouncementId(announcement.id)
    setShowForm(false)
    setFormData({
      title: announcement.title || '',
      body: announcement.body || '',
      category: announcement.category || 'announcement',
      tags: announcement.tags || '',
      author: announcement.author || '',
      pinned: !!announcement.pinned,
      is_published: announcement.is_published !== false,
      members_only: !!announcement.members_only,
      event_date_start: announcement.event_date_start || '',
      event_date_end: announcement.event_date_end || '',
      event_time_start: announcement.event_time_start || '',
      event_time_end: announcement.event_time_end || '',
      location: announcement.location || '',
    })
    setSelectedImages([])
  }

  const handleCancelEdit = () => {
    setShowForm(false)
    setEditingAnnouncement(null)
    setExpandedAnnouncementId(null)
    setFormData(emptyForm)
    setSelectedImages([])
  }

  const handleCloseForm = () => {
    setShowForm(false)
    setEditingAnnouncement(null)
    setFormData(emptyForm)
    setSelectedImages([])
  }

  const uploadImages = async (announcementId, files) => {
    if (!files?.length) return
    setImageUploading(true)
    try {
      // Upload in sequence to keep backend consistent
      let successCount = 0
      for (let index = 0; index < files.length; index++) {
        const file = files[index]
        try {
          const form = new FormData()
          form.append('image', file)
          form.append('order', index) // Use array index as order
          await api.post(`/announcements/admin/${announcementId}/images/`, form, {
            headers: { 'Content-Type': 'multipart/form-data' },
          })
          successCount++
        } catch (err) {
          console.error(`Failed to upload image ${file.name}:`, err)
          toast.error(`Failed to upload image: ${file.name}`)
        }
      }
      if (successCount > 0) {
        toast.success(`${successCount} image(s) uploaded successfully.`)
      }
    } finally {
      setImageUploading(false)
    }
  }

  const handleDragStart = (index) => {
    setDraggedImageIndex(index)
  }

  const handleDragOver = (e) => {
    e.preventDefault()
  }

  const handleDrop = (e, dropIndex) => {
    e.preventDefault()
    if (draggedImageIndex === null || draggedImageIndex === dropIndex) return

    const newImages = [...selectedImages]
    const [draggedImage] = newImages.splice(draggedImageIndex, 1)
    newImages.splice(dropIndex, 0, draggedImage)
    setSelectedImages(newImages)
    setDraggedImageIndex(null)
  }

  const handleDragEnd = () => {
    setDraggedImageIndex(null)
    setDraggedExistingImageIndex(null)
  }

  const handleDragStartExisting = (index) => {
    setDraggedExistingImageIndex(index)
  }

  const handleDragOverExisting = (e) => {
    e.preventDefault()
  }

  const handleDropExisting = async (e, dropIndex) => {
    e.preventDefault()
    if (draggedExistingImageIndex === null || draggedExistingImageIndex === dropIndex) return

    const newImages = [...existingImages]
    const [draggedImage] = newImages.splice(draggedExistingImageIndex, 1)
    newImages.splice(dropIndex, 0, draggedImage)

    // Update the order in the backend
    try {
      for (let i = 0; i < newImages.length; i++) {
        await api.patch(`/announcements/admin/images/${newImages[i].id}/`, { order: i })
      }
      toast.success('Image order updated.')
      
      // Force refresh to get updated data from backend
      await fetchAnnouncements({ silent: true })
      
      // Update local editing state with refreshed data
      const refreshedAnnouncement = announcements.find(a => a.id === editingAnnouncement?.id)
      if (refreshedAnnouncement) {
        setEditingAnnouncement(refreshedAnnouncement)
      }
    } catch (err) {
      console.error('Failed to update image order:', err)
      toast.error('Failed to update image order.')
    }

    setDraggedExistingImageIndex(null)
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    setSaving(true)

    try {
      const payload = {
        ...formData,
        author: formData.author.trim(),
        // Format time fields to include seconds (Django TimeField expects hh:mm:ss)
        event_time_start: formData.event_time_start ? `${formData.event_time_start}:00` : null,
        event_time_end: formData.event_time_end ? `${formData.event_time_end}:00` : null,
        // Ensure date fields are in YYYY-MM-DD format or null
        event_date_start: formData.event_date_start || null,
        event_date_end: formData.event_date_end || null,
      }

      if (editingAnnouncement) {
        const patchRes = await api.patch(`/announcements/admin/${editingAnnouncement.id}/`, payload)
        if (patchRes?.__queued) {
          toast.success('Changes saved offline — they will sync when you are back online.')
          setShowForm(false)
          setEditingAnnouncement(null)
          setFormData(emptyForm)
          setSelectedImages([])
          return
        }
        toast.success('Announcement updated.')
      } else {
        const res = await api.post('/announcements/admin/', payload)
        if (res?.__queued) {
          // Image uploads reference the new announcement's id, which does not
          // exist server-side yet — they cannot be queued safely.
          toast.success('Announcement saved offline — it will be created when you are back online.')
          if (selectedImages.length > 0) {
            toast('Attached images were not included — please re-add them after syncing.', { icon: '⚠️' })
          }
          setShowForm(false)
          setEditingAnnouncement(null)
          setFormData(emptyForm)
          setSelectedImages([])
          return
        }
        const created = res.data
        toast.success('Announcement created.')
        // Upload images for newly created announcement
        await uploadImages(created.id, selectedImages)
        notifyAnnouncementUpdated(created.id)
        window.dispatchEvent(new CustomEvent(EVENTS.ANNOUNCEMENTS_UPDATED))
        window.dispatchEvent(new CustomEvent(EVENTS.NEW_ANNOUNCEMENT, { detail: { title: created.title } }))
        // Show immediately (realtime), then reconcile silently.
        setAnnouncements((prev) => [created, ...prev.filter((a) => a.id !== created.id)])
        setShowForm(false)
        setEditingAnnouncement(null)
        setFormData(emptyForm)
        setSelectedImages([])
        fetchAnnouncements({ silent: true })
        return
      }

      // If edit mode, upload images after updating
      await uploadImages(editingAnnouncement.id, selectedImages)
      notifyAnnouncementUpdated(editingAnnouncement.id)
      window.dispatchEvent(new CustomEvent(EVENTS.ANNOUNCEMENTS_UPDATED))

      setShowForm(false)
      setExpandedAnnouncementId(null)
      setEditingAnnouncement(null)
      setFormData(emptyForm)
      setSelectedImages([])
      fetchAnnouncements({ silent: true })
    } catch (err) {
      toast.error(err.response?.data?.detail || 'Failed to save announcement.')
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async () => {
    if (!deletingAnnouncement || deletingBusy) return

    const deletedId = deletingAnnouncement.id
    setDeletingBusy(true)
    try {
      await api.delete(`/announcements/admin/${deletedId}/`)
      toast.success('Announcement deleted.')
      notifyAnnouncementDeleted(deletedId)
      window.dispatchEvent(new CustomEvent(EVENTS.ANNOUNCEMENTS_UPDATED))
      // Remove immediately (realtime), then reconcile silently.
      setAnnouncements((prev) => prev.filter((a) => a.id !== deletedId))
      setDeletingAnnouncement(null)
      fetchAnnouncements({ silent: true })
    } catch (err) {
      toast.error('Failed to delete announcement.')
    } finally {
      setDeletingBusy(false)
    }
  }

  const handleEmailBlast = async () => {
    if (!emailBlastingAnnouncement) return
    setEmailBlastLoading(true)
    try {
      const res = await api.post(`/announcements/admin/${emailBlastingAnnouncement.id}/email-blast/`)
      if (res?.__queued) {
        toast.success('Email blast saved offline — it will send when you are back online.')
        setEmailBlastingAnnouncement(null)
        return
      }
      const { sent, failed, queued, recipients } = res.data
      if (sent === 0) {
        toast.error(res.data.detail || `No emails were sent (${recipients ?? 0} recipients).`)
      } else if (queued > 0) {
        toast.success(`Email blast started: ${sent} sent, ${queued} queued for tomorrow (daily limit reached).`)
      } else {
        toast.success(`Email sent to ${sent} members${failed ? `, ${failed} failed` : ''}.`)
      }
      setEmailBlastingAnnouncement(null)
      fetchAnnouncements({ silent: true })
    } catch (err) {
      toast.error(err.response?.data?.detail || 'Failed to send email blast.')
      setEmailBlastingAnnouncement(null)
    } finally {
      setEmailBlastLoading(false)
    }
  }

  const handleTogglePinned = async (announcement) => {
    try {
      await api.patch(`/announcements/admin/${announcement.id}/`, {
        pinned: !announcement.pinned,
      })
      window.dispatchEvent(new CustomEvent(EVENTS.ANNOUNCEMENTS_UPDATED))
      fetchAnnouncements({ silent: true })
    } catch (err) {
      toast.error('Failed to update pinned status.')
    }
  }

  const existingImages = useMemo(() => {
    return editingAnnouncement?.images || []
  }, [editingAnnouncement])

  const handleRemoveExistingImage = async (imageId) => {
    try {
      await api.delete(`/announcements/admin/images/${imageId}/`)
      toast.success('Image removed.')
      setEditingAnnouncement((prev) => {
        if (!prev) return prev
        const updated = {
          ...prev,
          images: prev.images?.filter((img) => img.id !== imageId) || [],
        }
        notifyAnnouncementUpdated(updated.id)
        return updated
      })
      fetchAnnouncements({ silent: true })
    } catch (err) {
      toast.error('Failed to remove image.')
    }
  }

  const filteredAnnouncements = announcements.filter((announcement) => {
    const matchesSearch =
      announcement.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
      announcement.body.toLowerCase().includes(searchQuery.toLowerCase()) ||
      (announcement.author && announcement.author.toLowerCase().includes(searchQuery.toLowerCase()))
    const matchesCategory = selectedCategory === 'all' || announcement.category === selectedCategory
    const matchesStatus =
      selectedStatus === 'all' ||
      (selectedStatus === 'published' && announcement.is_published) ||
      (selectedStatus === 'draft' && !announcement.is_published) ||
      (selectedStatus === 'pinned' && announcement.pinned)
    return matchesSearch && matchesCategory && matchesStatus
  })

  const totalPages = Math.ceil(filteredAnnouncements.length / itemsPerPage)
  const startIndex = (currentPage - 1) * itemsPerPage
  const endIndex = startIndex + itemsPerPage
  const displayedAnnouncements = filteredAnnouncements.slice(startIndex, endIndex)
  const newestAnnouncementId = useMemo(() => getNewestAnnouncementId(announcements), [announcements])

  const orderedDisplayedAnnouncements = useMemo(() => {
    if (localOrderIds.length === 0) return displayedAnnouncements
    const map = new Map(displayedAnnouncements.map((a) => [a.id, a]))
    return localOrderIds.map((id) => map.get(id)).filter(Boolean)
  }, [displayedAnnouncements, localOrderIds])

  const handlePageChange = (page) => {
    setCurrentPage(page)
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const handleSearchChange = (e) => {
    setSearchQuery(e.target.value)
    setCurrentPage(1)
  }

  const handleCategoryChange = (e) => {
    setSelectedCategory(e.target.value)
    setCurrentPage(1)
  }

  const handleStatusChange = (e) => {
    setSelectedStatus(e.target.value)
    setCurrentPage(1)
  }

  if (loading) {
    return <CardSkeleton count={4} />
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="text-sm uppercase tracking-[0.25em] text-slate-500">Admin</p>
          <div className="mt-2 flex items-center gap-3">
            <h2 className="text-2xl font-semibold text-slate-900">Announcements</h2>
            <span className={`inline-flex items-center gap-1 text-sm font-medium text-emerald-600 transition-opacity duration-300 ${saved ? 'opacity-100' : 'opacity-0'}`}>
              <CheckCircle2 className="h-4 w-4" /> Saved
            </span>
          </div>
        </div>
        <button
          type="button"
          onClick={handleCreate}
          className="rounded-full bg-sky-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-sky-700"
        >
          + New Announcement
        </button>
      </div>

      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-1 flex-col gap-3 sm:flex-row">
          <input
            type="text"
            placeholder="Search announcements..."
            value={searchQuery}
            onChange={handleSearchChange}
            className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20 sm:w-64"
          />
          <select
            value={selectedCategory}
            onChange={handleCategoryChange}
            className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20 sm:w-48"
          >
            <option value="all">All Categories</option>
            {CATEGORY_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <select
            value={selectedStatus}
            onChange={handleStatusChange}
            className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20 sm:w-48"
          >
            <option value="all">All Status</option>
            <option value="published">Published</option>
            <option value="draft">Draft</option>
            <option value="pinned">Pinned</option>
          </select>
        </div>
        <div className="text-sm text-slate-500">
          Showing {displayedAnnouncements.length} of {filteredAnnouncements.length} announcements
        </div>
      </div>

      {showForm && (
        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="mb-4 flex items-start justify-between gap-4">
            <h3 className="text-lg font-semibold text-slate-900">
              {isEditMode ? 'Edit Announcement' : 'Create Announcement'}
            </h3>
            <button
              type="button"
              onClick={handleCloseForm}
              className="rounded-full border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
            >
              Close
            </button>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-sm font-medium text-slate-700">Title *</label>
                <input
                  type="text"
                  required
                  value={formData.title}
                  onChange={(e) => setFormData({ ...formData, title: e.target.value })}
                  className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                  placeholder="Announcement title"
                />
              </div>

              <div>
                <label className="mb-1 block text-sm font-medium text-slate-700">Category *</label>
                <select
                  required
                  value={formData.category}
                  onChange={(e) => setFormData({ ...formData, category: e.target.value })}
                  className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                >
                  {CATEGORY_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block text-sm font-medium text-slate-700">Tags (Optional)</label>
                <input
                  type="text"
                  value={formData.tags}
                  onChange={(e) => setFormData({ ...formData, tags: e.target.value })}
                  className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                  placeholder="e.g., urgent, scholarship, competition (comma-separated)"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700">Body *</label>
              <textarea
                required
                rows={6}
                value={formData.body}
                onChange={(e) => setFormData({ ...formData, body: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                placeholder="Write the announcement details"
              />
            </div>

            {/* Event Details (Optional) */}
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
              <h3 className="mb-4 text-sm font-semibold text-slate-700">Event Details (Optional)</h3>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-sm font-medium text-slate-700">Event Date Start</label>
                  <input
                    type="date"
                    value={formData.event_date_start}
                    onChange={(e) => setFormData({ ...formData, event_date_start: e.target.value })}
                    className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-slate-700">Event Date End</label>
                  <input
                    type="date"
                    value={formData.event_date_end}
                    onChange={(e) => setFormData({ ...formData, event_date_end: e.target.value })}
                    className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-slate-700">Event Time Start</label>
                  <input
                    type="time"
                    value={formData.event_time_start}
                    onChange={(e) => setFormData({ ...formData, event_time_start: e.target.value })}
                    className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-slate-700">Event Time End</label>
                  <input
                    type="time"
                    value={formData.event_time_end}
                    onChange={(e) => setFormData({ ...formData, event_time_end: e.target.value })}
                    className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-sm font-medium text-slate-700">Location</label>
                  <input
                    type="text"
                    value={formData.location}
                    onChange={(e) => setFormData({ ...formData, location: e.target.value })}
                    className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                    placeholder="e.g., ICpEP.SE Office, Main Building, Room 301"
                  />
                </div>
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-sm font-medium text-slate-700">Author</label>
                <input
                  type="text"
                  value={formData.author}
                  onChange={(e) => setFormData({ ...formData, author: e.target.value })}
                  className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                  placeholder="e.g., Juan Dela Cruz, President"
                />
              </div>

              <div className="flex items-center gap-5 pt-6">
                <label className="inline-flex items-center gap-2 text-sm font-medium text-slate-700">
                  <input
                    type="checkbox"
                    checked={formData.pinned}
                    onChange={(e) => setFormData({ ...formData, pinned: e.target.checked })}
                    className="h-4 w-4 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                  />
                  Pinned
                </label>
                <div className="flex flex-wrap items-center gap-4">
                  <span className="text-sm font-medium text-slate-700">Visibility:</span>
                  <label className="inline-flex items-center gap-2 text-sm font-medium text-slate-700">
                    <input
                      type="radio"
                      name="visibility-create"
                      checked={!formData.is_published}
                      onChange={() => setFormData({ ...formData, is_published: false, members_only: false })}
                      className="h-4 w-4 border-slate-300 text-sky-600 focus:ring-sky-500"
                    />
                    Draft
                  </label>
                  <label className="inline-flex items-center gap-2 text-sm font-medium text-slate-700">
                    <input
                      type="radio"
                      name="visibility-create"
                      checked={formData.is_published && !formData.members_only}
                      onChange={() => setFormData({ ...formData, is_published: true, members_only: false })}
                      className="h-4 w-4 border-slate-300 text-sky-600 focus:ring-sky-500"
                    />
                    Published
                  </label>
                  <label className="inline-flex items-center gap-2 text-sm font-medium text-slate-700">
                    <input
                      type="radio"
                      name="visibility-create"
                      checked={formData.is_published && formData.members_only}
                      onChange={() => setFormData({ ...formData, is_published: true, members_only: true })}
                      className="h-4 w-4 border-indigo-500 text-indigo-600 focus:ring-indigo-500"
                    />
                    Members Only
                  </label>
                </div>
              </div>
            </div>

            {/* Images upload */}
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-sm font-medium text-slate-700">
                  Upload images (optional)
                </label>
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  onChange={(e) => {
                    const files = Array.from(e.target.files || [])
                    setSelectedImages((prev) => [...prev, ...files])
                  }}
                  className="w-full cursor-pointer rounded-xl border border-slate-300 px-3 py-2 text-sm"
                />

                {selectedImages.length > 0 && (
                  <div className="mt-2 space-y-2 text-xs text-slate-500">
                    <div>{selectedImages.length} file(s) selected. Drag the grip icon to reorder (top is first).</div>
                    <div className="grid gap-2 text-slate-700">
                      {selectedImages.map((file, idx) => (
                        <div
                          key={`${file.name}-${file.size}-${idx}`}
                          draggable
                          onDragStart={() => handleDragStart(idx)}
                          onDragOver={handleDragOver}
                          onDrop={(e) => handleDrop(e, idx)}
                          onDragEnd={handleDragEnd}
                          className={`flex items-center justify-between gap-3 rounded-xl px-3 py-2 cursor-move ${
                            draggedImageIndex === idx ? 'bg-slate-200 ring-2 ring-sky-500' : 'bg-slate-50'
                          }`}
                        >
                          <div className="flex items-center gap-3">
                            <GripVertical className="w-4 h-4 text-slate-400" />
                            <span className="truncate">{file.name}</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => setSelectedImages((prev) => prev.filter((_, index) => index !== idx))}
                            className="rounded-full border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                          >
                            Remove
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {isEditMode && existingImages?.length > 0 && (
                <div>
                  <div className="mb-2 text-sm font-semibold text-slate-900">
                    Existing images (drag to reorder)
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {existingImages.map((img, idx) => (
                      <div
                        key={img.id}
                        draggable
                        onDragStart={() => handleDragStartExisting(idx)}
                        onDragOver={handleDragOverExisting}
                        onDrop={(e) => handleDropExisting(e, idx)}
                        className={`rounded-xl border p-2 cursor-move ${
                          draggedExistingImageIndex === idx ? 'border-sky-500 ring-2 ring-sky-500' : 'border-slate-200'
                        }`}
                      >
                        <div className="flex items-center gap-2 mb-2">
                          <GripVertical className="w-4 h-4 text-slate-400" />
                          <span className="text-xs text-slate-500">#{idx + 1}</span>
                        </div>
                        <img
                          src={img.image}
                          alt={formData.title || 'Announcement image'}
                          className="h-32 w-full rounded-lg object-cover"
                          loading="lazy"
                        />
                        <button
                          type="button"
                          onClick={() => handleRemoveExistingImage(img.id)}
                          className="mt-2 w-full rounded-full border border-red-300 px-3 py-2 text-sm font-semibold text-red-700 hover:bg-red-50"
                        >
                          Remove
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {imageUploading && (
                <div className="rounded-xl bg-slate-50 p-3 text-sm text-slate-600">
                  Uploading images...
                </div>
              )}
            </div>

            <div className="flex flex-col gap-3 pt-2 sm:flex-row sm:items-center sm:justify-between">
              <button
                type="submit"
                disabled={saving || imageUploading}
                className="rounded-full bg-sky-600 px-6 py-2.5 text-sm font-semibold text-white hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {saving ? 'Saving...' : isEditMode ? 'Update' : 'Create'}
              </button>
              <button
                type="button"
                onClick={handleCloseForm}
                className="rounded-full border border-slate-300 px-6 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}

      <div className="space-y-4">
        {filteredAnnouncements.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-slate-500">
            {announcements.length === 0 ? 'No announcements yet.' : 'No announcements match your search or filter.'}
          </div>
        ) : (
          <SortableList
            items={orderedDisplayedAnnouncements}
            onReorder={handleReorder}
            className="space-y-4"
            renderItem={(announcement) => {
              const isCardEditing = announcement.id === expandedAnnouncementId
              return (
                <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                  {isCardEditing ? (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between gap-4">
                      <div>
                        <h3 className="text-lg font-semibold text-slate-900">Edit Announcement</h3>
                        <p className="text-sm text-slate-500">Update this announcement inline.</p>
                      </div>
                      <button
                        type="button"
                        onClick={handleCancelEdit}
                        className="rounded-full border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        Cancel
                      </button>
                    </div>
                    <form onSubmit={handleSubmit} className="space-y-4">
                      <div className="grid gap-4 sm:grid-cols-2">
                        <div>
                          <label className="mb-1 block text-sm font-medium text-slate-700">Title *</label>
                          <input
                            type="text"
                            required
                            value={formData.title}
                            onChange={(e) => setFormData({ ...formData, title: e.target.value })}
                            className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                            placeholder="Announcement title"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-sm font-medium text-slate-700">Category *</label>
                          <select
                            required
                            value={formData.category}
                            onChange={(e) => setFormData({ ...formData, category: e.target.value })}
                            className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                          >
                            {CATEGORY_OPTIONS.map((option) => (
                              <option key={option.value} value={option.value}>
                                {option.label}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="mb-1 block text-sm font-medium text-slate-700">Tags (Optional)</label>
                          <input
                            type="text"
                            value={formData.tags}
                            onChange={(e) => setFormData({ ...formData, tags: e.target.value })}
                            className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                            placeholder="e.g., urgent, scholarship, competition (comma-separated)"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="mb-1 block text-sm font-medium text-slate-700">Body *</label>
                        <textarea
                          required
                          rows={5}
                          value={formData.body}
                          onChange={(e) => setFormData({ ...formData, body: e.target.value })}
                          className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                          placeholder="Write the announcement details"
                        />
                      </div>

                      {/* Event Details (Optional) */}
                      <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                        <h3 className="mb-4 text-sm font-semibold text-slate-700">Event Details (Optional)</h3>
                        <div className="grid gap-4 sm:grid-cols-2">
                          <div>
                            <label className="mb-1 block text-sm font-medium text-slate-700">Event Date Start</label>
                            <input
                              type="date"
                              value={formData.event_date_start}
                              onChange={(e) => setFormData({ ...formData, event_date_start: e.target.value })}
                              className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-sm font-medium text-slate-700">Event Date End</label>
                            <input
                              type="date"
                              value={formData.event_date_end}
                              onChange={(e) => setFormData({ ...formData, event_date_end: e.target.value })}
                              className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-sm font-medium text-slate-700">Event Time Start</label>
                            <input
                              type="time"
                              value={formData.event_time_start}
                              onChange={(e) => setFormData({ ...formData, event_time_start: e.target.value })}
                              className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-sm font-medium text-slate-700">Event Time End</label>
                            <input
                              type="time"
                              value={formData.event_time_end}
                              onChange={(e) => setFormData({ ...formData, event_time_end: e.target.value })}
                              className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                            />
                          </div>
                          <div className="sm:col-span-2">
                            <label className="mb-1 block text-sm font-medium text-slate-700">Location</label>
                            <input
                              type="text"
                              value={formData.location}
                              onChange={(e) => setFormData({ ...formData, location: e.target.value })}
                              className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                              placeholder="e.g., ICpEP.SE Office, Main Building, Room 301"
                            />
                          </div>
                        </div>
                      </div>

                      <div className="grid gap-4 sm:grid-cols-2">
                        <div>
                          <label className="mb-1 block text-sm font-medium text-slate-700">Author</label>
                          <input
                            type="text"
                            value={formData.author}
                            onChange={(e) => setFormData({ ...formData, author: e.target.value })}
                            className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                            placeholder="e.g., Juan Dela Cruz, President"
                          />
                        </div>
                        <div className="flex items-center gap-5 pt-6">
                          <label className="inline-flex items-center gap-2 text-sm font-medium text-slate-700">
                            <input
                              type="checkbox"
                              checked={formData.pinned}
                              onChange={(e) => setFormData({ ...formData, pinned: e.target.checked })}
                              className="h-4 w-4 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                            />
                            Pinned
                          </label>
                          <div className="flex flex-wrap items-center gap-4">
                            <span className="text-sm font-medium text-slate-700">Visibility:</span>
                            <label className="inline-flex items-center gap-2 text-sm font-medium text-slate-700">
                              <input
                                type="radio"
                                name={`visibility-edit-${editingAnnouncement?.id}`}
                                checked={!formData.is_published}
                                onChange={() => setFormData({ ...formData, is_published: false, members_only: false })}
                                className="h-4 w-4 border-slate-300 text-sky-600 focus:ring-sky-500"
                              />
                              Draft
                            </label>
                            <label className="inline-flex items-center gap-2 text-sm font-medium text-slate-700">
                              <input
                                type="radio"
                                name={`visibility-edit-${editingAnnouncement?.id}`}
                                checked={formData.is_published && !formData.members_only}
                                onChange={() => setFormData({ ...formData, is_published: true, members_only: false })}
                                className="h-4 w-4 border-slate-300 text-sky-600 focus:ring-sky-500"
                              />
                              Published
                            </label>
                            <label className="inline-flex items-center gap-2 text-sm font-medium text-slate-700">
                              <input
                                type="radio"
                                name={`visibility-edit-${editingAnnouncement?.id}`}
                                checked={formData.is_published && formData.members_only}
                                onChange={() => setFormData({ ...formData, is_published: true, members_only: true })}
                                className="h-4 w-4 border-indigo-500 text-indigo-600 focus:ring-indigo-500"
                              />
                              Members Only
                            </label>
                          </div>
                        </div>
                      </div>

                      <div className="space-y-3">
                        <div>
                          <label className="mb-1 block text-sm font-medium text-slate-700">
                            Upload images (optional)
                          </label>
                          <input
                            type="file"
                            accept="image/*"
                            multiple
                            onChange={(e) => {
                              const files = Array.from(e.target.files || [])
                              setSelectedImages((prev) => [...prev, ...files])
                            }}
                            className="w-full cursor-pointer rounded-xl border border-slate-300 px-3 py-2 text-sm"
                          />

                          {selectedImages.length > 0 && (
                            <div className="mt-2 space-y-2 text-xs text-slate-500">
                              <div>{selectedImages.length} file(s) selected. Drag the grip icon to reorder (top is first).</div>
                              <div className="grid gap-2 text-slate-700">
                                {selectedImages.map((file, idx) => (
                                  <div
                                    key={`${file.name}-${file.size}-${idx}`}
                                    draggable
                                    onDragStart={() => handleDragStart(idx)}
                                    onDragOver={handleDragOver}
                                    onDrop={(e) => handleDrop(e, idx)}
                                    className={`flex items-center justify-between gap-3 rounded-xl px-3 py-2 cursor-move ${
                                      draggedImageIndex === idx ? 'bg-slate-200 ring-2 ring-sky-500' : 'bg-slate-50'
                                    }`}
                                  >
                                    <div className="flex items-center gap-3">
                                      <GripVertical className="w-4 h-4 text-slate-400" />
                                      <span className="truncate">{file.name}</span>
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() => setSelectedImages((prev) => prev.filter((_, index) => index !== idx))}
                                      className="rounded-full border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                                    >
                                      Remove
                                    </button>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>

                        {isEditMode && existingImages?.length > 0 && (
                          <div>
                            <div className="mb-2 text-sm font-semibold text-slate-900">
                              Existing images (drag to reorder)
                            </div>
                            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                              {existingImages.map((img, idx) => (
                                <div
                                  key={img.id}
                                  draggable
                                  onDragStart={() => handleDragStartExisting(idx)}
                                  onDragOver={handleDragOverExisting}
                                  onDrop={(e) => handleDropExisting(e, idx)}
                                  onDragEnd={handleDragEnd}
                                  className={`rounded-xl border p-2 cursor-move ${
                                    draggedExistingImageIndex === idx ? 'border-sky-500 ring-2 ring-sky-500' : 'border-slate-200'
                                  }`}
                                >
                                  <div className="flex items-center gap-2 mb-2">
                                    <GripVertical className="w-4 h-4 text-slate-400" />
                                    <span className="text-xs text-slate-500">#{idx + 1}</span>
                                  </div>
                                  <img
                                    src={img.image}
                                    alt={formData.title || 'Announcement image'}
                                    className="h-32 w-full rounded-lg object-cover"
                                    loading="lazy"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => handleRemoveExistingImage(img.id)}
                                    className="mt-2 w-full rounded-full border border-red-300 px-3 py-2 text-sm font-semibold text-red-700 hover:bg-red-50"
                                  >
                                    Remove
                                  </button>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                        {imageUploading && (
                          <div className="rounded-xl bg-slate-50 p-3 text-sm text-slate-600">
                            Uploading images...
                          </div>
                        )}
                      </div>

                      <div className="flex flex-col gap-3 pt-2 sm:flex-row sm:items-center sm:justify-between">
                        <button
                          type="submit"
                          disabled={saving || imageUploading}
                          className="rounded-full bg-sky-600 px-6 py-2.5 text-sm font-semibold text-white hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {saving ? 'Saving...' : 'Update'}
                        </button>
                        <button
                          type="button"
                          onClick={handleCancelEdit}
                          className="rounded-full border border-slate-300 px-6 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  </div>
                ) : (
                  <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                    <div className="min-w-0 flex-1">
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded-full bg-sky-100 px-3 py-1 text-xs font-semibold text-sky-700">
                            {formatCategory(announcement.category)}
                          </span>
                          {announcement.pinned && (
                            <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-800">
                              Pinned
                            </span>
                          )}
                          {!announcement.is_published && (
                            <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-600">
                              Draft
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          {announcement.id === newestAnnouncementId && <NewBadge />}
                          <span className="text-xs text-slate-500">
                            {new Date(announcement.created_at).toLocaleDateString('en-US', {
                              year: 'numeric',
                              month: 'short',
                              day: 'numeric',
                            })}
                          </span>
                        </div>
                      </div>
                      <h3 className="text-lg font-semibold text-slate-900">{announcement.title}</h3>
                      <p className="mt-1 text-sm text-slate-500">
                        By {announcement.author && announcement.author.includes(',') ? (
                          <>
                            {announcement.author.split(',')[0].trim()}
                            {announcement.author.split(',')[1] && (
                              <>, <em className="opacity-80">{announcement.author.split(',')[1].trim()}</em></>
                            )}
                          </>
                        ) : (
                          announcement.author || 'Admin'
                        )}
                      </p>
                      <p className="mt-3 line-clamp-3 whitespace-pre-wrap text-sm leading-6 text-slate-600">
                        {announcement.body}
                      </p>
                    </div>

                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => handleTogglePinned(announcement)}
                        className="rounded-full border border-amber-300 px-4 py-2 text-sm font-semibold text-amber-800 hover:bg-amber-50"
                      >
                        {announcement.pinned ? 'Unpin' : 'Pin'}
                      </button>
                      {announcement.is_published && (
                        announcement.email_blast_sent_at ? (
                          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-300 bg-emerald-50 px-4 py-2 text-sm font-semibold text-emerald-700">
                            <CheckCircle2 className="h-4 w-4" />
                            Email sent
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setEmailBlastingAnnouncement(announcement)}
                            className="rounded-full border border-indigo-300 px-4 py-2 text-sm font-semibold text-indigo-700 hover:bg-indigo-50"
                          >
                            Send Email
                          </button>
                        )
                      )}
                      <button
                        type="button"
                        onClick={() => handleEdit(announcement)}
                        className="rounded-full border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeletingAnnouncement(announcement)}
                        className="rounded-full border border-red-300 px-4 py-2 text-sm font-semibold text-red-700 hover:bg-red-50"
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )
            }}
          />
        )}
      </div>

      {totalPages > 1 && (
        <div className="flex items-center justify-center gap-2">
          <button
            type="button"
            onClick={() => handlePageChange(currentPage - 1)}
            disabled={currentPage === 1}
            className="rounded-full border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Previous
          </button>
          <div className="flex gap-1">
            {Array.from({ length: totalPages }, (_, i) => i + 1).map((page) => (
              <button
                key={page}
                type="button"
                onClick={() => handlePageChange(page)}
                className={`h-10 w-10 rounded-full text-sm font-semibold ${
                  currentPage === page
                    ? 'bg-sky-600 text-white'
                    : 'border border-slate-300 text-slate-700 hover:bg-slate-50'
                }`}
              >
                {page}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => handlePageChange(currentPage + 1)}
            disabled={currentPage === totalPages}
            className="rounded-full border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Next
          </button>
        </div>
      )}

      <ConfirmModal
        isOpen={!!deletingAnnouncement}
        variant="caution"
        title="Delete announcement?"
        description="This action cannot be undone."
        confirmText="Delete"
        cancelText="Cancel"
        busy={deletingBusy}
        onConfirm={handleDelete}
        onCancel={() => setDeletingAnnouncement(null)}
      />

      <ConfirmModal
        isOpen={!!emailBlastingAnnouncement}
        variant="info"
        title="Send email to all approved members?"
        description={`This will email "${emailBlastingAnnouncement?.title}" to every approved member. This action can only be done once per announcement.`}
        confirmText={emailBlastLoading ? 'Sending...' : 'Send Email'}
        cancelText="Cancel"
        busy={emailBlastLoading}
        onConfirm={handleEmailBlast}
        onCancel={() => setEmailBlastingAnnouncement(null)}
      />
    </div>
  )
}

export default AdminAnnouncement

