import { lazy, Suspense, type ReactNode } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
import { Layout } from './components/Layout'
import { Spinner } from './components/ui'
import { useAuth } from './lib/auth'

const Agents = lazy(() => import('./pages/Agents').then((module) => ({ default: module.Agents })))
const Analytics = lazy(() => import('./pages/Analytics').then((module) => ({ default: module.Analytics })))
const Chat = lazy(() => import('./pages/Chat').then((module) => ({ default: module.Chat })))
const DepartmentOffice = lazy(() => import('./pages/DepartmentOffice').then((module) => ({ default: module.DepartmentOffice })))
const Discovery = lazy(() => import('./pages/Discovery').then((module) => ({ default: module.Discovery })))
const ExecutiveChat = lazy(() => import('./pages/ExecutiveChat').then((module) => ({ default: module.ExecutiveChat })))
const Login = lazy(() => import('./pages/Login').then((module) => ({ default: module.Login })))
const Memory = lazy(() => import('./pages/Memory').then((module) => ({ default: module.Memory })))
const Models = lazy(() => import('./pages/Models').then((module) => ({ default: module.Models })))
const Organization = lazy(() => import('./pages/Organization').then((module) => ({ default: module.Organization })))
const Overview = lazy(() => import('./pages/Overview').then((module) => ({ default: module.Overview })))
const Projects = lazy(() => import('./pages/Projects').then((module) => ({ default: module.Projects })))
const Providers = lazy(() => import('./pages/Providers').then((module) => ({ default: module.Providers })))
const Tokens = lazy(() => import('./pages/Tokens').then((module) => ({ default: module.Tokens })))
const Tools = lazy(() => import('./pages/Tools').then((module) => ({ default: module.Tools })))

function withPageFallback(element: ReactNode) {
  return (
    <Suspense fallback={
      <div className="flex min-h-[40vh] items-center justify-center">
        <Spinner className="size-6 text-muted" />
      </div>
    }>
      {element}
    </Suspense>
  )
}

export function App() {
  const { user, loading } = useAuth()

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Spinner className="size-6 text-muted" />
      </div>
    )
  }

  return (
    <Routes>
      <Route path="/login" element={user ? <Navigate to="/" replace /> : withPageFallback(<Login />)} />
      <Route element={user ? <Layout /> : <Navigate to="/login" replace />}>
        <Route index element={withPageFallback(<Overview />)} />
        <Route path="projects" element={withPageFallback(<Projects />)} />
        <Route path="tools" element={withPageFallback(<Tools />)} />
        <Route path="agents" element={withPageFallback(<Agents />)} />
        <Route path="organization" element={withPageFallback(<Organization />)} />
        <Route path="departments/:departmentId" element={withPageFallback(<DepartmentOffice />)} />
        <Route path="executive" element={withPageFallback(<ExecutiveChat />)} />
        <Route path="memory" element={withPageFallback(<Memory />)} />
        <Route path="models" element={withPageFallback(<Models />)} />
        <Route path="models/chat" element={withPageFallback(<Chat />)} />
        <Route path="providers" element={withPageFallback(<Providers />)} />
        <Route path="analytics" element={withPageFallback(<Analytics />)} />
        <Route path="discovery" element={withPageFallback(<Discovery />)} />
        <Route path="tokens" element={withPageFallback(<Tokens />)} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
