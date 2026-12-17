import { lazy } from 'react'
import { BrowserRouter, Route, Routes } from 'react-router-dom'
import Layout from './components/Layout'
import ProtectedRoute from './components/ProtectedRoute'
import { ROUTE_CHUNKS } from './components/routeChunks'
import ThemeProvider from './components/shell/ThemeProvider'
import ToastProvider from './components/ToastProvider'
import { ConfirmProvider } from './components/feedback/confirm'
import { AuthProvider } from './contexts/AuthContext'
import LoginPage from './pages/LoginPage'
import NotFoundPage from './pages/NotFoundPage'
import LandingRedirect from './prefs/LandingRedirect'
import SessionPrefs from './prefs/SessionPrefs'
import DetailPanelProvider from './components/details/DetailPanelProvider'

// Route-level splitting (Plans 3-5 deferred it here): echarts + each page leave the entry
// chunk; Login and the 404 stay eager (first paint must not wait on a chunk). The import
// thunks live in routeChunks.ts so hover/idle prefetch (Layout) resolves the SAME modules
// lazy() mounts.
const OverviewPage = lazy(ROUTE_CHUNKS['/'])
const MonthlyUpdatePage = lazy(ROUTE_CHUNKS['/update'])
const NetWorthPage = lazy(ROUTE_CHUNKS['/net-worth'])
const SpendingPage = lazy(ROUTE_CHUNKS['/spending'])
const PortfolioPage = lazy(ROUTE_CHUNKS['/portfolio'])
const CreditCardsPage = lazy(ROUTE_CHUNKS['/credit-cards'])
const TaxesPage = lazy(ROUTE_CHUNKS['/taxes'])
const EsppPage = lazy(ROUTE_CHUNKS['/espp'])
const PaycheckPage = lazy(ROUTE_CHUNKS['/paycheck'])
const CompPage = lazy(ROUTE_CHUNKS['/comp'])
const CalendarPage = lazy(ROUTE_CHUNKS['/calendar'])
const ProjectionPage = lazy(ROUTE_CHUNKS['/projection'])
const ConnectionsPage = lazy(ROUTE_CHUNKS['/connections'])
const SettingsPage = lazy(ROUTE_CHUNKS['/settings'])
const GuidePage = lazy(ROUTE_CHUNKS['/guide'])

export default function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <SessionPrefs />
        <ToastProvider>
          <BrowserRouter>
            {/* The one in-app confirm (2026-09-25 polish spec §6.3): inside the toasts, so a question and
                the Undo that may follow it share one layer, and inside the router, so a question's body
                may hold a router Link — outside it, rendering one throws above every error boundary and
                blanks the app. */}
            <ConfirmProvider>
              <Routes>
                <Route path="/login" element={<LoginPage />} />
                <Route element={<ProtectedRoute />}>
                  {/* Detail history belongs to the signed-in shell. Unmount the whole
                      stack on logout, including evidence opened from another panel. */}
                  {/* backClosesDialogs: the browser's Back closes the top dialog (2026-12-09 dialog
                      polish spec §4.3, D36). Only this provider, the BrowserRouter's, opts in. */}
                  <Route element={<DetailPanelProvider backClosesDialogs><Layout /></DetailPanelProvider>}>
                    <Route
                      path="/"
                      element={
                        <LandingRedirect>
                          <OverviewPage />
                        </LandingRedirect>
                      }
                    />
                    <Route path="/update" element={<MonthlyUpdatePage />} />
                    <Route path="/net-worth" element={<NetWorthPage />} />
                    <Route path="/spending" element={<SpendingPage />} />
                    <Route path="/portfolio" element={<PortfolioPage />} />
                    <Route path="/credit-cards" element={<CreditCardsPage />} />
                    <Route path="/taxes" element={<TaxesPage />} />
                    <Route path="/espp" element={<EsppPage />} />
                    <Route path="/paycheck" element={<PaycheckPage />} />
                    <Route path="/comp" element={<CompPage />} />
                    <Route path="/calendar" element={<CalendarPage />} />
                    <Route path="/projection" element={<ProjectionPage />} />
                    <Route path="/connections" element={<ConnectionsPage />} />
                    <Route path="/settings" element={<SettingsPage />} />
                    <Route path="/guide" element={<GuidePage />} />
                    <Route path="*" element={<NotFoundPage />} />
                  </Route>
                </Route>
              </Routes>
            </ConfirmProvider>
          </BrowserRouter>
        </ToastProvider>
      </AuthProvider>
    </ThemeProvider>
  )
}
