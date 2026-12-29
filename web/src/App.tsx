import { Navigate, Route, Routes } from 'react-router-dom'
import { Layout } from './components/Layout'
import { Spinner } from './components/ui'
import { useAuth } from './lib/auth'
import { Agents } from './pages/Agents'
import { Analytics } from './pages/Analytics'
import { Chat } from './pages/Chat'
import { Discovery } from './pages/Discovery'
import { DepartmentOffice } from './pages/DepartmentOffice'
import { ExecutiveChat } from './pages/ExecutiveChat'
import { Login } from './pages/Login'
import { Memory } from './pages/Memory'
import { Models } from './pages/Models'
import { Overview } from './pages/Overview'
import { Organization } from './pages/Organization'
import { Projects } from './pages/Projects'
import { Providers } from './pages/Providers'
import { Tokens } from './pages/Tokens'
import { Tools } from './pages/Tools'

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
      <Route path="/login" element={user ? <Navigate to="/" replace /> : <Login />} />
      <Route element={user ? <Layout /> : <Navigate to="/login" replace />}>
        <Route index element={<Overview />} />
        <Route path="projects" element={<Projects />} />
        <Route path="tools" element={<Tools />} />
        <Route path="agents" element={<Agents />} />
        <Route path="organization" element={<Organization />} />
        <Route path="departments/:departmentId" element={<DepartmentOffice />} />
        <Route path="executive" element={<ExecutiveChat />} />
        <Route path="memory" element={<Memory />} />
        <Route path="models" element={<Models />} />
        <Route path="models/chat" element={<Chat />} />
        <Route path="providers" element={<Providers />} />
        <Route path="analytics" element={<Analytics />} />
        <Route path="discovery" element={<Discovery />} />
        <Route path="tokens" element={<Tokens />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
