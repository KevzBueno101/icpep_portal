import { useEffect, useState, useCallback, useRef, useMemo } from 'react'
import api from '../../api/axios'
import toast from 'react-hot-toast'
import ConfirmModal from '../../components/common/ConfirmModal'
import SortableList from '../../components/admin/SortableList'
import Skeleton from '../../components/Skeleton'
import { CheckCircle2 } from 'lucide-react'
import { RESOURCES } from '../../utils/realtime'
import { useRealtimeContent, useRealtimeGuard } from '../../context/RealtimeContext'

const CATEGORY_OPTIONS = [
  { value: 'founding', label: 'Founding' },
  { value: 'achievement', label: 'Achievement' },
  { value: 'recognition', label: 'Recognition' },
  { value: 'event', label: 'Event' },
  { value: 'community', label: 'Community' },
  { value: 'feature', label: 'Feature' },
]

const AdminAchievements = () => {
  const [milestones, setMilestones] = useState([])
  const [loading, setLoading] = useState(true)
  const [showForm, setShowForm] = useState(false)
  const [editingMilestone, setEditingMilestone] = useState(null)
  const [expandedMilestoneId, setExpandedMilestoneId] = useState(null)
  const [deletingMilestone, setDeletingMilestone] = useState(null)
  const [saving, setSaving] = useState(false)
  const [currentPage, setCurrentPage] = useState(1)
  const [searchQuery, setSearchQuery] = useState('')
  const [selectedCategory, setSelectedCategory] = useState('all')
  const itemsPerPage = 10

  const [formData, setFormData] = useState({
    title: '',
    headline: '',
    description: '',
    content: '',
    source: '',
    date: '',
    category: 'achievement',
  })

  const [imageFiles, setImageFiles] = useState([])
  const [uploadingImages, setUploadingImages] = useState(false)

  const [localOrderIds, setLocalOrderIds] = useState([])
  const [saved, setSaved] = useState(false)
  const savedTimerRef = useRef(null)

  const fetchMilestones = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setLoading(true)
    try {
      const res = await api.get('/milestones/admin/')
      setMilestones(res.data.results)
      if (!silent) setCurrentPage(1)
    } catch (err) {
      toast.error('Failed to load milestones.')
    } finally {
      if (!silent) setLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchMilestones()
  }, [fetchMilestones])

  // Live updates from any admin/tab.
  useRealtimeContent(RESOURCES.MILESTONES, () => {
    fetchMilestones({ silent: true })
  })

  useRealtimeGuard(showForm || editingMilestone != null || expandedMilestoneId != null || deletingMilestone != null)

  useEffect(() => {
    if (milestones.length > 0) {
      setLocalOrderIds(milestones.map((m) => m.id))
    }
  }, [milestones])

  const handleReorder = useCallback(async (orderedIds) => {
    setLocalOrderIds(orderedIds)
    if (savedTimerRef.current) clearTimeout(savedTimerRef.current)
    try {
      await api.post('/milestones/admin/reorder/', { ordered_ids: orderedIds })
      setSaved(true)
      savedTimerRef.current = setTimeout(() => setSaved(false), 2000)
    } catch {
      toast.error('Failed to save order.')
      setLocalOrderIds(milestones.map((m) => m.id))
    }
  }, [milestones])

  const handleCreate = () => {
    setEditingMilestone(null)
    setExpandedMilestoneId(null)
    setFormData({
      title: '',
      headline: '',
      description: '',
      content: '',
      source: '',
      date: '',
      category: 'achievement',
    })
    setImageFiles([])
    setShowForm(true)
  }

  const handleEdit = (milestone) => {
    setEditingMilestone(milestone)
    setExpandedMilestoneId(milestone.id)
    setShowForm(false)
    setFormData({
      title: milestone.title,
      headline: milestone.headline,
      description: milestone.description,
      content: milestone.content,
      source: milestone.source || '',
      date: milestone.date,
      category: milestone.category,
    })
    setImageFiles([])
  }

  const handleCancelEdit = () => {
    setEditingMilestone(null)
    setExpandedMilestoneId(null)
    setFormData({
      title: '',
      headline: '',
      description: '',
      content: '',
      source: '',
      date: '',
      category: 'achievement',
    })
    setImageFiles([])
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    setSaving(true)

    try {
      const payload = {
        ...formData,
        date: formData.date || new Date().toISOString().split('T')[0],
      }

      let res
      if (editingMilestone) {
        res = await api.patch(`/milestones/admin/${editingMilestone.id}/`, payload)
        toast.success('Milestone updated successfully.')
      } else {
        res = await api.post('/milestones/admin/', payload)
        toast.success('Milestone created successfully.')
      }

      if (res?.__queued) {
        toast.success('Milestone saved offline — it will sync when you are back online.')
        if (imageFiles.length > 0) {
          toast('Attached images were not included — please re-add them after syncing.', { icon: '⚠️' })
        }
        setShowForm(false)
        setExpandedMilestoneId(null)
        return
      }

      // Upload images if any
      if (imageFiles.length > 0) {
        await uploadImages(res.data.id, imageFiles)
      }

      setShowForm(false)
      setExpandedMilestoneId(null)
      fetchMilestones()
    } catch (err) {
      toast.error(err.response?.data?.detail || 'Failed to save milestone.')
    } finally {
      setSaving(false)
    }
  }

  const uploadImages = async (milestoneId, files) => {
    setUploadingImages(true)
    try {
      for (let i = 0; i < files.length; i++) {
        const formData = new FormData()
        formData.append('image', files[i])
        formData.append('order', i)
        await api.post(`/milestones/admin/${milestoneId}/images/`, formData, {
          headers: { 'Content-Type': 'multipart/form-data' },
        })
      }
      toast.success('Images uploaded successfully.')
    } catch (err) {
      toast.error('Failed to upload some images.')
    } finally {
      setUploadingImages(false)
    }
  }

  const handleDelete = async () => {
    if (!deletingMilestone) return

    try {
      await api.delete(`/milestones/admin/${deletingMilestone.id}/`)
      toast.success('Milestone deleted successfully.')
      setDeletingMilestone(null)
      fetchMilestones()
    } catch (err) {
      toast.error('Failed to delete milestone.')
    }
  }

  const handleDeleteImage = async (imageId) => {
    try {
      await api.delete(`/milestones/admin/images/${imageId}/`)
      toast.success('Image deleted.')
      fetchMilestones()
    } catch (err) {
      toast.error('Failed to delete image.')
    }
  }

  const filteredMilestones = milestones.filter((milestone) => {
    const matchesSearch =
      milestone.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
      milestone.headline.toLowerCase().includes(searchQuery.toLowerCase()) ||
      milestone.description.toLowerCase().includes(searchQuery.toLowerCase())
    const matchesCategory = selectedCategory === 'all' || milestone.category === selectedCategory
    return matchesSearch && matchesCategory
  })

  const totalPages = Math.ceil(filteredMilestones.length / itemsPerPage)
  const startIndex = (currentPage - 1) * itemsPerPage
  const endIndex = startIndex + itemsPerPage
  const displayedMilestones = filteredMilestones.slice(startIndex, endIndex)

  const orderedDisplayedMilestones = useMemo(() => {
    if (localOrderIds.length === 0) return displayedMilestones
    const map = new Map(displayedMilestones.map((m) => [m.id, m]))
    return localOrderIds.map((id) => map.get(id)).filter(Boolean)
  }, [displayedMilestones, localOrderIds])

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

  if (loading) {
    return (
      <div className="space-y-6 p-6">
        <Skeleton className="h-5 w-56 mb-2" />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {[1, 2, 3, 4, 5, 6].map((i) => (
            <div key={i} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <Skeleton className="h-32 w-full mb-4" />
              <Skeleton className="h-5 w-3/4 mb-2" />
              <Skeleton className="h-4 w-1/2 mb-3" />
              <Skeleton className="h-4 w-full mb-1" />
              <Skeleton className="h-4 w-5/6" />
            </div>
          ))}
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="text-sm uppercase tracking-[0.25em] text-slate-500">Admin</p>
          <div className="mt-2 flex items-center gap-3">
            <h2 className="text-2xl font-semibold text-slate-900">Achievements & Milestones</h2>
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
          + New Milestone
        </button>
      </div>

      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-1 flex-col gap-3 sm:flex-row">
          <input
            type="text"
            placeholder="Search achievements..."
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
            {CATEGORY_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
        <div className="text-sm text-slate-500">
          Showing {displayedMilestones.length} of {filteredMilestones.length} achievements
        </div>
      </div>

      {showForm && (
        <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
          <h3 className="text-lg font-semibold text-slate-900 mb-4">
            {editingMilestone ? 'Edit Milestone' : 'Create New Milestone'}
          </h3>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">Title *</label>
                <input
                  type="text"
                  required
                  value={formData.title}
                  onChange={(e) => setFormData({ ...formData, title: e.target.value })}
                  className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                  placeholder="Milestone title"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">Headline *</label>
                <input
                  type="text"
                  required
                  value={formData.headline}
                  onChange={(e) => setFormData({ ...formData, headline: e.target.value })}
                  className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                  placeholder="Short headline for timeline"
                />
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">Description *</label>
              <textarea
                required
                rows={2}
                value={formData.description}
                onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                placeholder="Short description for timeline card"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">Content (Blog) *</label>
              <textarea
                required
                rows={6}
                value={formData.content}
                onChange={(e) => setFormData({ ...formData, content: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                placeholder="Full content for detail page"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">Source URL</label>
              <input
                type="url"
                value={formData.source}
                onChange={(e) => setFormData({ ...formData, source: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                placeholder="https://example.com/source"
              />
              <p className="mt-1 text-xs text-slate-500">Optional link to the source of this milestone.</p>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">Date *</label>
                <input
                  type="date"
                  required
                  value={formData.date}
                  onChange={(e) => setFormData({ ...formData, date: e.target.value })}
                  className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">Category *</label>
                <select
                  required
                  value={formData.category}
                  onChange={(e) => setFormData({ ...formData, category: e.target.value })}
                  className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                >
                  {CATEGORY_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">Images</label>
              <input
                type="file"
                multiple
                accept="image/*"
                onChange={(e) => setImageFiles(Array.from(e.target.files))}
                className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
              />
              <p className="mt-1 text-xs text-slate-500">Upload multiple images (will be ordered by upload order)</p>
            </div>

            <div className="flex gap-3 pt-2">
              <button
                type="submit"
                disabled={saving || uploadingImages}
                className="rounded-full bg-sky-600 px-6 py-2.5 text-sm font-semibold text-white hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {saving ? 'Saving...' : uploadingImages ? 'Uploading images...' : editingMilestone ? 'Update' : 'Create'}
              </button>
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="rounded-full border border-slate-300 px-6 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}

      <div className="space-y-4">
        {filteredMilestones.length === 0 ? (
          <div className="rounded-3xl border border-dashed border-slate-200 bg-slate-50 p-8 text-center text-slate-500">
            {milestones.length === 0 ? 'No milestones yet. Create your first achievement!' : 'No achievements match your search or filter.'}
          </div>
        ) : (
          <SortableList
            items={orderedDisplayedMilestones}
            onReorder={handleReorder}
            className="space-y-4"
            renderItem={(milestone) => {
              const isCardEditing = milestone.id === expandedMilestoneId
              return (
                <div
                  className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm"
                >
                {isCardEditing ? (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between gap-4">
                      <div>
                        <h3 className="text-lg font-semibold text-slate-900">Edit Milestone</h3>
                        <p className="text-sm text-slate-500">Update this achievement inline.</p>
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
                          <label className="block text-sm font-medium text-slate-700 mb-1">Title *</label>
                          <input
                            type="text"
                            required
                            value={formData.title}
                            onChange={(e) => setFormData({ ...formData, title: e.target.value })}
                            className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                            placeholder="Milestone title"
                          />
                        </div>
                        <div>
                          <label className="block text-sm font-medium text-slate-700 mb-1">Headline *</label>
                          <input
                            type="text"
                            required
                            value={formData.headline}
                            onChange={(e) => setFormData({ ...formData, headline: e.target.value })}
                            className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                            placeholder="Short headline for timeline"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="block text-sm font-medium text-slate-700 mb-1">Description *</label>
                        <textarea
                          required
                          rows={2}
                          value={formData.description}
                          onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                          className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                          placeholder="Short description for timeline card"
                        />
                      </div>

                      <div>
                        <label className="block text-sm font-medium text-slate-700 mb-1">Content (Blog) *</label>
                        <textarea
                          required
                          rows={4}
                          value={formData.content}
                          onChange={(e) => setFormData({ ...formData, content: e.target.value })}
                          className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                          placeholder="Full content for detail page"
                        />
                      </div>

                      <div>
                        <label className="block text-sm font-medium text-slate-700 mb-1">Source URL</label>
                        <input
                          type="url"
                          value={formData.source}
                          onChange={(e) => setFormData({ ...formData, source: e.target.value })}
                          className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                          placeholder="https://example.com/source"
                        />
                        <p className="mt-1 text-xs text-slate-500">Optional link to the source of this milestone.</p>
                      </div>

                      <div className="grid gap-4 sm:grid-cols-2">
                        <div>
                          <label className="block text-sm font-medium text-slate-700 mb-1">Date *</label>
                          <input
                            type="date"
                            required
                            value={formData.date}
                            onChange={(e) => setFormData({ ...formData, date: e.target.value })}
                            className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                          />
                        </div>
                        <div>
                          <label className="block text-sm font-medium text-slate-700 mb-1">Category *</label>
                          <select
                            required
                            value={formData.category}
                            onChange={(e) => setFormData({ ...formData, category: e.target.value })}
                            className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                          >
                            {CATEGORY_OPTIONS.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>

                      <div>
                        <label className="block text-sm font-medium text-slate-700 mb-1">Images</label>
                        <input
                          type="file"
                          multiple
                          accept="image/*"
                          onChange={(e) => setImageFiles(Array.from(e.target.files))}
                          className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                        />
                        <p className="mt-1 text-xs text-slate-500">Upload multiple images (will be ordered by upload order)</p>
                      </div>

                      <div className="flex gap-3 pt-2">
                        <button
                          type="submit"
                          disabled={saving || uploadingImages}
                          className="rounded-full bg-sky-600 px-6 py-2.5 text-sm font-semibold text-white hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {saving ? 'Saving...' : uploadingImages ? 'Uploading images...' : 'Update'}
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
                  <>
                    <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                      <div className="flex-1">
                        <div className="flex items-center gap-2 mb-2">
                          <span className="rounded-full bg-sky-100 px-3 py-1 text-xs font-semibold text-sky-700">
                            {milestone.category}
                          </span>
                          <span className="text-xs text-slate-500">{milestone.date}</span>
                        </div>
                        <h3 className="text-lg font-semibold text-slate-900">{milestone.title}</h3>
                        <p className="mt-1 text-sm text-slate-600">{milestone.headline}</p>
                        <p className="mt-1 text-sm text-slate-500 line-clamp-2">{milestone.description}</p>
                        {milestone.source && (
                          <a
                            href={milestone.source}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="mt-2 inline-flex items-center gap-1 text-sm font-medium text-sky-600 hover:text-sky-700"
                          >
                            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                              <path strokeLinecap="round" strokeLinejoin="round" d="M13.19 8.688a4.5 4.5 0 011.242 7.244l-4.5 4.5a4.5 4.5 0 01-6.364-6.364l1.757-1.757m13.35-.622l1.757-1.757a4.5 4.5 0 00-6.364-6.364l-4.5 4.5a4.5 4.5 0 001.242 7.244" />
                            </svg>
                            Source
                          </a>
                        )}
                        {milestone.images && milestone.images.length > 0 && (
                          <div className="mt-3">
                            <p className="text-xs text-slate-500 mb-2">{milestone.images.length} image(s)</p>
                            <div className="grid grid-cols-3 gap-2">
                              {milestone.images.map((img) => (
                                <div key={img.id} className="relative group">
                                  <img
                                    src={img.image}
                                    alt={milestone.title}
                                    className="w-full h-20 object-cover rounded-lg"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteImage(img.id)}
                                    className="absolute top-1 right-1 bg-red-500 text-white rounded-full p-1 opacity-0 group-hover:opacity-100 transition-opacity"
                                    title="Delete image"
                                  >
                                    <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2.5}>
                                      <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                                    </svg>
                                  </button>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => handleEdit(milestone)}
                          className="rounded-full border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeletingMilestone(milestone)}
                          className="rounded-full border border-red-300 px-4 py-2 text-sm font-semibold text-red-700 hover:bg-red-50"
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                  </>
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
        isOpen={!!deletingMilestone}
        variant="caution"
        title="Delete milestone?"
        description="This action cannot be undone."
        confirmText="Delete"
        cancelText="Cancel"
        busy={false}
        onConfirm={handleDelete}
        onCancel={() => setDeletingMilestone(null)}
      />
    </div>
  )
}

export default AdminAchievements
