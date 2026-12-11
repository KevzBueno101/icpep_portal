import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { useEffect } from 'react'
import { Toaster } from 'react-hot-toast'
import NetworkStatus from './components/NetworkStatus'
import { AuthProvider } from './context/AuthContext'
import { RefreshProvider } from './context/RefreshContext'
import { RealtimeProvider } from './context/RealtimeContext'
import { ThemeProvider } from './context/ThemeContext'
import ProtectedRoute from './routes/ProtectedRoute'
import AdminProtectedRoute from './routes/AdminProtectedRoute'
import Login from './pages/auth/Login'
import Register from './pages/auth/Register'
import MembershipPending from './pages/auth/MembershipPending'
import ForgotPassword from './pages/auth/ForgotPassword'
import ResetPassword from './pages/auth/ResetPassword'
import AdminLogin from './pages/auth/AdminLogin'
import AdminDashboard from './pages/admin/AdminDashboard'
import Landing from './pages/landing/Landing'
import MilestoneDetail from './pages/landing/MilestoneDetail'
import AnnouncementDetail from './pages/landing/AnnouncementDetail'
import AdminLayout from './layouts/AdminLayout'

import AdminMembership from './pages/admin/placeholder/AdminMembership'
import AdminAdmins from './pages/admin/placeholder/AdminAdmins'
import AdminAchievements from './pages/admin/AdminAchievements'
import AdminAnnouncement from './pages/admin/placeholder/AdminAnnouncement'
import AdminProfile from './pages/admin/AdminProfile'
import EditAdminProfile from './pages/admin/EditAdminProfile'
import OfficerIdCardPage from './pages/admin/OfficerIdCardPage'
import AdminOfficersAccounts from './pages/admin/AdminOfficersAccounts'
import AdminAbout from './pages/admin/AdminAbout'
import CertificatesPage from './pages/admin/CertificatesPage'
import VerifyCertificate from './pages/public/VerifyCertificate'


import AdminLogs from './pages/admin/placeholder/AdminLogs'
import AdminMembershipVerify from './pages/admin/AdminMembershipVerify'


import { MemberProvider } from './context/MemberContext'
import { OfficersProvider } from './context/OfficersContext'

import MemberLayout from './layouts/MemberLayout'

import MemberDashboard from './pages/member/MemberDashboard'
import MemberAnnouncements from './pages/member/MemberAnnouncements'
import MemberIdCard from './pages/member/MemberIdCard'
import MemberAbout from './pages/member/MemberAbout'
import MemberProfile from './pages/member/MemberProfile'
import PWAInstallPrompt from './components/PWAInstallPrompt'
import UpdateNotice from './components/UpdateNotice'
import VersionUpdateModal from './components/VersionUpdateModal'
import NewAnnouncementToast from './components/NewAnnouncementToast'
import FeedbackButton from './components/FeedbackButton'
import ReportBugButton from './components/ReportBugButton'
import ScrollToTopButton from './components/ScrollToTopButton'
import { initSyncQueue } from './api/syncQueue'


function App() {
  useEffect(() => {
    initSyncQueue()
  }, [])

  return (


    <BrowserRouter>
      <ThemeProvider>
      <AuthProvider>
      <RefreshProvider>
        <RealtimeProvider>
        <div className="min-h-screen w-full overflow-x-hidden">
        <Toaster
          position="top-right"
          toastOptions={{ style: { background: '#0f0f18', color: '#e5e7eb', border: '1px solid #1f2937' } }}
        />
        <PWAInstallPrompt />
        <UpdateNotice />
        <VersionUpdateModal />
        <NewAnnouncementToast />
        <ReportBugButton />
        <FeedbackButton />
        <ScrollToTopButton />
        <NetworkStatus />
        <Routes>
          {/* Public */}
          <Route path="/" element={<Navigate to="/landing" replace />} />
          <Route path="/landing" element={<Landing />} />
          <Route path="/milestone/:id" element={<MilestoneDetail />} />
          <Route path="/announcement/:id" element={<AnnouncementDetail />} />
          <Route path="/login" element={<Login />} />
          <Route path="/register" element={<Register />} />
          <Route path="/forgot-password" element={<ForgotPassword />} />
          <Route path="/reset-password/:uidb64/:token" element={<ResetPassword />} />
          <Route path="/membership-pending" element={<MembershipPending />} />
          <Route path="/verify/:code" element={<VerifyCertificate />} />

          {/* Hidden admin login — no links point here */}
          <Route path="/admin-portal/login" element={<AdminLogin />} />

          {/* Member protected routes */}
          <Route
            path="/member/*"
            element={
              <ProtectedRoute>
                <MemberProvider>
                  <OfficersProvider>
                    <MemberLayout>
                      <Routes>
                        <Route path="dashboard" element={<MemberDashboard />} />
                        <Route path="announcements" element={<MemberAnnouncements />} />
                        <Route path="id" element={<MemberIdCard />} />
                        <Route path="about" element={<MemberAbout />} />
                        <Route path="profile" element={<MemberProfile />} />
                      </Routes>
                    </MemberLayout>
                  </OfficersProvider>
                </MemberProvider>
              </ProtectedRoute>
            }
          />

          {/* Backward-compat: legacy member dashboard */}
          <Route path="/dashboard" element={<Navigate to="/member/dashboard" replace />} />

          {/* Admin protected routes */}
          <Route
            path="/admin/dashboard"
            element={
              <AdminProtectedRoute>
                <OfficersProvider>
                  <AdminLayout>
                    <AdminDashboard />
                  </AdminLayout>
                </OfficersProvider>
              </AdminProtectedRoute>
            }
          />

          <Route
            path="/admin/membership"
            element={
              <AdminProtectedRoute requiresMembership>
                <AdminLayout>
                  <AdminMembership />
                </AdminLayout>
              </AdminProtectedRoute>
            }
          />
          <Route
            path="/admin/certificates"
            element={
              <AdminProtectedRoute>
                <AdminLayout>
                  <CertificatesPage />
                </AdminLayout>
              </AdminProtectedRoute>
            }
          />
          <Route
            path="/admin/membership/:id/verify"
            element={
              <AdminProtectedRoute requiresMembership>
                <AdminLayout>
                  <AdminMembershipVerify />
                </AdminLayout>
              </AdminProtectedRoute>
            }
          />

          <Route
            path="/admin/admins"
            element={
              <AdminProtectedRoute>
                <OfficersProvider>
                  <AdminLayout>
                    <AdminAdmins />
                  </AdminLayout>
                </OfficersProvider>
              </AdminProtectedRoute>
            }
          />
          <Route
            path="/admin/officers-accounts"
            element={
              <AdminProtectedRoute>
                <OfficersProvider>
                  <AdminLayout>
                    <AdminOfficersAccounts />
                  </AdminLayout>
                </OfficersProvider>
              </AdminProtectedRoute>
            }
          />

          <Route
            path="/admin/achievements"
            element={
              <AdminProtectedRoute>
                <AdminLayout>
                  <AdminAchievements />
                </AdminLayout>
              </AdminProtectedRoute>
            }
          />
          <Route
            path="/admin/announcement"
            element={
              <AdminProtectedRoute>
                <AdminLayout>
                  <AdminAnnouncement />
                </AdminLayout>
              </AdminProtectedRoute>
            }
          />
          <Route
            path="/admin/about"
            element={
              <AdminProtectedRoute>
                <AdminLayout>
                  <AdminAbout />
                </AdminLayout>
              </AdminProtectedRoute>
            }
          />
          <Route
            path="/admin/profile"
            element={
              <AdminProtectedRoute>
                <AdminLayout>
                  <AdminProfile />
                </AdminLayout>
              </AdminProtectedRoute>
            }
          />
          <Route
            path="/admin/edit-profile"
            element={
              <AdminProtectedRoute>
                <AdminLayout>
                  <EditAdminProfile />
                </AdminLayout>
              </AdminProtectedRoute>
            }
          />

          <Route
            path="/admin/officer-id"
            element={
              <AdminProtectedRoute>
                <AdminLayout>
                  <OfficerIdCardPage />
                </AdminLayout>
              </AdminProtectedRoute>
            }
          />

          <Route
            path="/admin/logs"
            element={
              <AdminProtectedRoute>
                <AdminLayout>
                  <AdminLogs />
                </AdminLayout>
              </AdminProtectedRoute>
            }
          />

          {/* Default admin landing */}
          <Route path="/admin" element={<Navigate to="/admin/dashboard" replace />} />

          {/* Catch-all */}
          <Route path="*" element={<Navigate to="/login" replace />} />
        </Routes>
        </div>
        </RealtimeProvider>
      </RefreshProvider>
      </AuthProvider>
      </ThemeProvider>
    </BrowserRouter>
  )
}

export default App
