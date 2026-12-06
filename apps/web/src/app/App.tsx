import React, { lazy, Suspense, useEffect, useState } from 'react'
import { BrowserRouter as Router, Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { Toaster } from 'react-hot-toast'

import Login from '@features/auth/LoginPage'
import Signup from '@features/auth/SignupPage'
import ForgotPassword from '@features/auth/ForgotPasswordPage'
import ResetPassword from '@features/auth/ResetPasswordPage'
import VerifyEmail from '@features/auth/VerifyEmailPage'
import UserProvider from './providers/UserContext'
import FxRatesProvider from './providers/FxRatesContext'
import WorkspaceProvider from './providers/WorkspaceContext'
import ProtectedRoute from './routes/ProtectedRoute'
import GuestRoute from './routes/GuestRoute'
import { CloudOnlyPage, CloudOnlyRoute } from './routes/CloudOnlyRoute'
import DashboardLayout from './layouts/DashboardLayout'
import { useUser } from './providers/useUser'
import LoadingState from '@ui/LoadingState'
import Landing from '@features/landing/LandingPage'
import DesktopWelcomePage from '@features/app-mode/DesktopWelcomePage'
import { POST_MODE_PATH_KEY } from '@features/app-mode/appModeActions'
import AppLockGate from '@platform/security/AppLockGate'
import MobileBackButtonMount from './MobileBackButtonMount'
import EncryptedBackupSettings from '@features/settings/components/EncryptedBackupSettings'
import { LOCAL_WORKSPACE_ID } from '@lib/localProfile'
import LocalDbRecoveryGate from './LocalDbRecoveryGate'
import LegalGate from '@features/legal/components/LegalGate'
import UpdatePrompt from '@platform/pwa/UpdatePrompt'
import OfflineBanner from '@platform/pwa/OfflineBanner'
import DesktopUpdatePrompt from '@platform/desktop/DesktopUpdatePrompt'
import { resolveRuntimeShell } from '@lib/runtimeShell'
import { isTauriRuntime } from '@lib/isTauri'
import { isLocalOnlyMode } from '@lib/appMode'
import { LEGAL_DOCUMENTS } from '@/legal'

// Sprint 13.8: dashboard pages are route-level code-split (previously all 25 were static
// imports, so every visitor downloaded the entire dashboard - including Reports/recharts and
// every planning page - just to see the login screen or landing page).
const Home = lazy(() => import('@features/dashboard/HomePage'))
const Transactions = lazy(() => import('@features/transactions/TransactionsPage'))
const ImportTransactions = lazy(() => import('@features/import/ImportTransactionsPage'))
const Saver = lazy(() => import('@features/saver/SaverPage'))
const Pushover = lazy(() => import('@features/saver/PushoverPage'))
const Accounts = lazy(() => import('@features/accounts/AccountsPage'))
const Categories = lazy(() => import('@features/categories/CategoriesPage'))
const CategorizationRules = lazy(() => import('@features/categories/CategorizationRulesPage'))
const Tags = lazy(() => import('@features/tags/TagsPage'))
const Budgets = lazy(() => import('@features/budgets/BudgetsPage'))
const SavingsGoals = lazy(() => import('@features/savings-goals/SavingsGoalsPage'))
const Recurring = lazy(() => import('@features/recurring/RecurringPage'))
const Reports = lazy(() => import('@features/reports/ReportsPage'))
const Analytics = lazy(() => import('@features/analytics/AnalyticsPage'))
const Workspaces = lazy(() => import('@features/workspaces/WorkspacesPage'))
const Forecast = lazy(() => import('@features/forecast/ForecastPage'))
const CalendarPage = lazy(() => import('@features/calendar/CalendarPage'))
const Subscriptions = lazy(() => import('@features/subscriptions/SubscriptionsPage'))
const DebtPayoff = lazy(() => import('@features/debts/DebtPayoffPage'))
const Download = lazy(() => import('@features/download/DownloadPage'))
const LegalPage = lazy(() => import('@features/legal/LegalPage'))

export const AppRoutes = () => {
    return (
        <Routes>
            <Route path="/" element={<HomeRoute />} />
            <Route
                path="/login"
                element={
                    <CloudOnlyRoute>
                        <GuestRoute><Login /></GuestRoute>
                    </CloudOnlyRoute>
                }
            />
            <Route
                path="/signup"
                element={
                    <CloudOnlyRoute>
                        <GuestRoute><Signup /></GuestRoute>
                    </CloudOnlyRoute>
                }
            />
            <Route path="/forgot-password" element={<CloudOnlyRoute><ForgotPassword /></CloudOnlyRoute>} />
            <Route path="/reset-password" element={<CloudOnlyRoute><ResetPassword /></CloudOnlyRoute>} />
            <Route path="/verify-email" element={<CloudOnlyRoute><VerifyEmail /></CloudOnlyRoute>} />
            <Route
                path="/download"
                element={
                    isTauriRuntime() ? (
                        <Navigate to="/" replace />
                    ) : (
                        <Suspense fallback={<LoadingState message="Loading..." />}>
                            <Download />
                        </Suspense>
                    )
                }
            />

            <Route
                element={
                    <ProtectedRoute>
                        <LocalDbRecoveryGate>
                            <AppLockGate
                                setupRestoreSlot={
                                    <EncryptedBackupSettings
                                        restoreOnly
                                        resolveTargetWorkspaceId={(payload) =>
                                            payload.scope.workspaceId ? LOCAL_WORKSPACE_ID : null
                                        }
                                    />
                                }
                            >
                                <LegalGate>
                                    <WorkspaceProvider>
                                        <DashboardLayout />
                                    </WorkspaceProvider>
                                </LegalGate>
                            </AppLockGate>
                        </LocalDbRecoveryGate>
                    </ProtectedRoute>
                }
            >
                <Route path="/dashboard" element={<Home />} />
                <Route path="/transactions" element={<Transactions />} />
                <Route path="/transactions/import" element={<ImportTransactions />} />
                <Route path="/income" element={<Budgets addIncome />} />
                <Route path="/expense" element={<Navigate to="/transactions?type=expense" replace />} />
                <Route path="/saver" element={<CloudOnlyPage feature="Saver"><Saver /></CloudOnlyPage>} />
                <Route path="/pushover" element={<CloudOnlyPage feature="Pushover"><Pushover /></CloudOnlyPage>} />
                <Route path="/accounts" element={<Accounts />} />
                <Route path="/categories" element={<Categories />} />
                <Route path="/categories/rules" element={<CategorizationRules />} />
                <Route path="/tags" element={<Tags />} />
                <Route path="/budgets" element={<Budgets />} />
                <Route path="/savings-goals" element={<SavingsGoals />} />
                <Route path="/recurring" element={<Recurring />} />
                <Route path="/reports" element={<Reports />} />
                <Route path="/analytics" element={<Analytics />} />
                <Route path="/workspaces" element={<CloudOnlyPage feature="Workspaces"><Workspaces /></CloudOnlyPage>} />
                <Route path="/forecast" element={<Forecast />} />
                <Route path="/calendar" element={<CalendarPage />} />
                <Route path="/subscriptions" element={<Subscriptions />} />
                <Route path="/debts" element={<DebtPayoff />} />
            </Route>

            {/* Public legal pages (M0c). Generated from the document registry so a route can
                never go missing when a document is added, and declared before the catch-all
                below - which would otherwise redirect them all to "/". */}
            {LEGAL_DOCUMENTS.map((doc) => (
                <Route
                    key={doc.slug}
                    path={doc.path}
                    element={
                        <Suspense fallback={<LoadingState message="Loading..." />}>
                            <LegalPage document={doc} />
                        </Suspense>
                    }
                />
            ))}

            <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
    )
}

/**
 * Issue #41 §2.7: consumes the one-shot path stored by `chooseSignIn`. Runs only in cloud mode,
 * only before sign-in, and deletes the key before navigating so a later reload never repeats it.
 */
const PostModeRedirect = () => {
    const { isAuthenticated, isInitializing } = useUser()
    const location = useLocation()
    const [target, setTarget] = useState<string | null>(null)

    useEffect(() => {
        if (isInitializing || isAuthenticated || isLocalOnlyMode()) return
        let next: string | null = null
        try {
            next = sessionStorage.getItem(POST_MODE_PATH_KEY)
            if (next) sessionStorage.removeItem(POST_MODE_PATH_KEY)
        } catch {
            next = null
        }
        if (next) setTarget(next)
    }, [isInitializing, isAuthenticated])

    if (!target || location.pathname === target) return null
    return <Navigate to={target} replace />
}

const App = () => {
    return (
        <UserProvider>
            <FxRatesProvider>
                <Router>
                    <OfflineBanner />
                    <PostModeRedirect />
                    <MobileBackButtonMount />
                    <AppRoutes />
                    {/* Issue #50: a mobile Tauri shell renders neither updater - the PWA prompt is a
                        browser concern and the desktop updater plugin cannot run on Android/iOS. */}
                    {(() => {
                        const shell = resolveRuntimeShell()
                        if (shell === 'desktop') return <DesktopUpdatePrompt />
                        return shell === 'web' ? <UpdatePrompt /> : null
                    })()}
                    <Toaster
                        position="top-right"
                        toastOptions={{
                            className: 'text-sm',
                            style: {
                                background: '#223530',
                                color: '#f5f1e4',
                                border: '1px solid #334c42',
                            },
                            success: {
                                iconTheme: { primary: '#d4af37', secondary: '#0e1512' },
                            },
                            error: {
                                iconTheme: { primary: '#fb7185', secondary: '#0e1512' },
                            },
                        }}
                    />
                </Router>
            </FxRatesProvider>
        </UserProvider>
    )
}

export const HomeRoute = () => {
    const { isAuthenticated, isInitializing } = useUser()

    if (isInitializing) {
        return (
            <div className="min-h-screen bg-page flex items-center justify-center">
                <LoadingState message="Loading..." />
            </div>
        )
    }

    if (isAuthenticated) {
        return <Navigate to="/dashboard" replace />
    }

    // Issue #41: the desktop shell never shows the marketing site. Web keeps `<Landing />`.
    if (isTauriRuntime()) {
        return <DesktopWelcomePage />
    }

    return <Landing />
}

export default App
