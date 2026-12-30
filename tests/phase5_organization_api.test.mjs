import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { createServer } from 'node:net'
import { createServer as createHttpServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

async function freePort() {
  const server = createServer()
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  await new Promise((resolve) => server.close(resolve))
  return port
}


function startHeldMockUpstream() {
  let nextHold = null
  const server = createHttpServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const request = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
    const hold = nextHold
    if (hold) {
      nextHold = null
      hold.enteredResolve()
      await hold.released
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      id: 'chatcmpl-joint-concurrency',
      object: 'chat.completion',
      model: request.model || 'mock-joint-model',
      choices: [{
        index: 0,
        message: { role: 'assistant', content: 'Resultado controlado para la prueba de concurrencia.' },
        finish_reason: 'stop',
      }],
      usage: { prompt_tokens: 20, completion_tokens: 12, total_tokens: 32 },
    }))
  })

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      server,
      port: server.address().port,
      holdNext() {
        let enteredResolve
        let releaseResolve
        const entered = new Promise((r) => { enteredResolve = r })
        const released = new Promise((r) => { releaseResolve = r })
        nextHold = { enteredResolve, released }
        return { entered, release: releaseResolve }
      },
    }))
  })
}

async function waitForHealth(url, child, getLogs) {
  for (let i = 0; i < 60; i++) {
    try {
      const response = await fetch(url)
      if (response.ok) return response.json()
    } catch { /* server is starting */ }
    if (child.exitCode !== null) throw new Error(`NEXORA exited during startup:\n${getLogs()}`)
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`NEXORA startup timeout:\n${getLogs()}`)
}

async function stopServer(child) {
  if (!child || child.exitCode !== null) return
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch { /* ignore */ }
      resolve()
    }, 3000)
    child.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
    child.kill('SIGTERM')
  })
}

test('organization API initializes and protects the executive reporting hierarchy', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexora-org-api-'))
  const port = await freePort()
  const child = spawn('node', ['server/src/index.js'], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(port), NEXORA_DATA: dataDir, NODE_ENV: 'test' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let logs = ''
  child.stdout.on('data', (chunk) => { logs += chunk.toString() })
  child.stderr.on('data', (chunk) => { logs += chunk.toString() })
  const baseUrl = `http://127.0.0.1:${port}`
  let mockUpstream = null

  try {
    const health = await waitForHealth(`${baseUrl}/api/health`, child, () => logs)
    assert.equal(health.agents, 13)

    const register = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'director@nexora.test', password: 'password123' }),
    })
    assert.equal(register.status, 201)
    const cookie = (register.headers.get('set-cookie') || '').split(';')[0]
    const headers = { cookie, 'content-type': 'application/json' }

    const empty = await fetch(`${baseUrl}/api/organization/structure`, { headers })
    assert.equal(empty.status, 200)
    assert.equal((await empty.json()).departments.length, 0)

    const initialized = await fetch(`${baseUrl}/api/organization/initialize`, { method: 'POST', headers })
    assert.equal(initialized.status, 201)
    const structure = await initialized.json()

    const invalidExecutiveRequest = await fetch(`${baseUrl}/api/executive/delegate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ objective: '   ', allowedAgentIds: ['coder'] }),
    })
    assert.equal(invalidExecutiveRequest.status, 400)
    assert.equal((await invalidExecutiveRequest.json()).error.type, 'invalid_delegation_request')

    const invalidExecutiveChat = await fetch(`${baseUrl}/api/executive/chat`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ message: '   ' }),
    })
    assert.equal(invalidExecutiveChat.status, 400)
    assert.equal((await invalidExecutiveChat.json()).error.type, 'invalid_message')

    const statusProjectResponse = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'Seguimiento ejecutivo', objective: 'Validar el panel de seguimiento' }),
    })
    assert.equal(statusProjectResponse.status, 201)
    const statusProject = (await statusProjectResponse.json()).project
    const ownStatus = await fetch(`${baseUrl}/api/executive/projects/${statusProject.id}/status`, { headers })
    assert.equal(ownStatus.status, 200)
    const ownSnapshot = await ownStatus.json()
    assert.equal(ownSnapshot.project.id, statusProject.id)
    assert.deepEqual(ownSnapshot.tasks, [])
    assert.equal(ownSnapshot.execution, null)

    const recoveryTaskResponse = await fetch(`${baseUrl}/api/projects/${statusProject.id}/tasks`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ title: 'Tarea con fallo', description: 'Instrucciones originales' }),
    })
    assert.equal(recoveryTaskResponse.status, 201)
    const recoveryTask = (await recoveryTaskResponse.json()).task
    const recoveryProposalResponse = await fetch(`${baseUrl}/api/executive/projects/${statusProject.id}/recovery-proposals`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        task_id: recoveryTask.id,
        diagnosis: 'Las instrucciones originales no especifican el resultado esperado.',
        proposed_title: 'Tarea corregida',
        proposed_description: 'Entregar el resultado y adjuntar evidencia verificable.',
        acceptance_criteria: 'La tarea finaliza y contiene evidencia comprobable.',
      }),
    })
    assert.equal(recoveryProposalResponse.status, 201)
    const recoveryProposal = (await recoveryProposalResponse.json()).proposal
    assert.equal(recoveryProposal.status, 'pending_approval')
    assert.equal(recoveryProposal.approval_required, undefined)

    const appliedRecovery = await fetch(`${baseUrl}/api/executive/recovery-proposals/${recoveryProposal.id}/decision`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ decision: 'approve', reason: 'Aprobado por el propietario para prueba.' }),
    })
    assert.equal(appliedRecovery.status, 200)
    const appliedRecoveryJson = await appliedRecovery.json()
    assert.equal(appliedRecoveryJson.status, 'applied')
    assert.equal(appliedRecoveryJson.task.title, 'Tarea corregida')
    assert.equal(appliedRecoveryJson.task.description, 'Entregar el resultado y adjuntar evidencia verificable.\n\nCRITERIOS DE ACEPTACIÓN:\nLa tarea finaliza y contiene evidencia comprobable.')
    assert.match(appliedRecoveryJson.task.description, /CRITERIOS DE ACEPTACIÓN:/)
    assert.match(appliedRecoveryJson.task.description, /La tarea finaliza y contiene evidencia comprobable\./)
    assert.equal(appliedRecoveryJson.task.status, 'pending')

    const recoveryList = await fetch(`${baseUrl}/api/executive/projects/${statusProject.id}/recovery-proposals`, { headers })
    assert.equal(recoveryList.status, 200)
    assert.equal((await recoveryList.json()).proposals[0].status, 'applied')
    assert.equal(structure.departments.length, 7)
    const byCode = new Map(structure.departments.map((department) => [department.code, department]))
    const directorDept = byCode.get('direccion-general')
    const researchDept = byCode.get('investigacion-innovacion')
    assert.ok(directorDept)
    assert.ok(researchDept)
    assert.equal(researchDept.parent_department_id, directorDept.id)

    const director = directorDept.assignments.find((assignment) => assignment.agent_id === 'general_director_operativo')
    const coordinator = directorDept.assignments.find((assignment) => assignment.agent_id === 'coordinator')
    const researchLead = researchDept.assignments.find((assignment) => assignment.is_department_head === 1)
    assert.ok(director)
    assert.ok(coordinator)
    assert.notEqual(director.agent_id, coordinator.agent_id)
    assert.equal(coordinator.reports_to_assignment_id, director.id)
    assert.equal(researchLead.agent_id, 'researcher')
    assert.equal(researchLead.reports_to_assignment_id, director.id)
    assert.match(researchLead.mission, /Investigación técnica y de mercado/)
    assert.match(researchLead.instructions, /director\/a del departamento/)
    assert.deepEqual(researchLead.responsibilities, [
      'Investigación técnica y de mercado, benchmarking e innovación.',
      'Dirigir y coordinar el equipo departamental',
      'Entregar informes verificables a Dirección General Operativa',
    ])
    assert.equal(researchLead.delegation_policy.allow_cross_department, false)

    const directorProfileUpdate = await fetch(`${baseUrl}/api/organization/assignments/${researchLead.id}/director-profile`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({
        mission: 'Detectar necesidades reales y validar oportunidades de producto.',
        instructions: 'Investigá mercado, competencia, demanda y rentabilidad; elevá propuestas fundamentadas.',
        responsibilities: ['Investigación de mercado', 'Validación de demanda', 'Análisis de rentabilidad'],
        delegation_policy: { approval_mode: 'owner_approval', allow_cross_department: true, max_specialists: 3 },
      }),
    })
    assert.equal(directorProfileUpdate.status, 200)
    const updatedResearchLead = (await directorProfileUpdate.json()).departments
      .find((department) => department.id === researchDept.id)
      .assignments.find((assignment) => assignment.id === researchLead.id)
    assert.equal(updatedResearchLead.mission, 'Detectar necesidades reales y validar oportunidades de producto.')
    assert.deepEqual(updatedResearchLead.responsibilities, ['Investigación de mercado', 'Validación de demanda', 'Análisis de rentabilidad'])
    assert.equal(updatedResearchLead.delegation_policy.allow_cross_department, false)
    assert.equal(updatedResearchLead.delegation_policy.max_specialists, 3)

    const notDirector = byCode.get('tecnologia-producto').assignments.find((assignment) => assignment.agent_id === 'coder')
    const invalidDirectorProfile = await fetch(`${baseUrl}/api/organization/assignments/${notDirector.id}/director-profile`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ mission: 'No corresponde', instructions: 'No corresponde', responsibilities: ['No corresponde'] }),
    })
    assert.equal(invalidDirectorProfile.status, 409)
    assert.equal((await invalidDirectorProfile.json()).error.type, 'department_director_required')

    const disableHeadWithActiveTeam = await fetch(`${baseUrl}/api/organization/assignments/${researchLead.id}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ enabled: false }),
    })
    assert.equal(disableHeadWithActiveTeam.status, 409)
    assert.equal((await disableHeadWithActiveTeam.json()).error.type, 'assignment_has_reports')

    const researchOfficeResponse = await fetch(`${baseUrl}/api/organization/departments/${researchDept.id}/office`, { headers })
    assert.equal(researchOfficeResponse.status, 200)
    const researchOffice = await researchOfficeResponse.json()
    assert.equal(researchOffice.director.agent_id, 'researcher')
    assert.equal(researchOffice.director.assignment_id, researchLead.id)
    assert.equal(Object.hasOwn(researchOffice.director, 'instructions'), false)
    assert.equal(Object.hasOwn(researchOffice.director, 'delegation_policy'), false)
    assert.equal(researchOffice.team.some((member) => member.agent_id === 'architect'), true)
    assert.equal(researchOffice.team.some((member) => member.agent_id === 'coordinator'), false)
    assert.equal(researchOffice.conversation_id, null)
    assert.deepEqual(researchOffice.messages, [])
    assert.deepEqual(researchOffice.memories, [])

    const privateMemoryResponse = await fetch(`${baseUrl}/api/organization/departments/${researchDept.id}/memories`, {
      method: 'POST', headers,
      body: JSON.stringify({ category: 'decision', visibility: 'private', title: 'Prioridad de investigación', content: 'Validar demanda antes de proponer desarrollo.' }),
    })
    assert.equal(privateMemoryResponse.status, 201)
    const privateMemory = (await privateMemoryResponse.json()).memory
    assert.equal(privateMemory.visibility, 'private')
    assert.equal(privateMemory.director_assignment_id, researchLead.id)

    const sharedMemoryResponse = await fetch(`${baseUrl}/api/organization/departments/${researchDept.id}/memories`, {
      method: 'POST', headers,
      body: JSON.stringify({ category: 'strategy', visibility: 'shared_dgo', title: 'Informe a Dirección', content: 'La investigación debe validar demanda y competencia.' }),
    })
    assert.equal(sharedMemoryResponse.status, 201)
    const sharedMemory = (await sharedMemoryResponse.json()).memory
    assert.equal(sharedMemory.visibility, 'shared_dgo')

    const refreshedResearchOffice = await fetch(`${baseUrl}/api/organization/departments/${researchDept.id}/office`, { headers })
    const researchMemories = (await refreshedResearchOffice.json()).memories
    assert.equal(researchMemories.length, 2)
    assert.equal(researchMemories.some((item) => item.id === privateMemory.id), true)
    assert.equal(researchMemories.some((item) => item.id === sharedMemory.id), true)

    const otherDepartmentMemories = await fetch(`${baseUrl}/api/organization/departments/${byCode.get('comercial').id}/office`, { headers })
    assert.equal((await otherDepartmentMemories.json()).memories.length, 0)

    const archivedMemoryResponse = await fetch(`${baseUrl}/api/organization/departments/${researchDept.id}/memories/${privateMemory.id}/archive`, {
      method: 'POST', headers,
    })
    assert.equal(archivedMemoryResponse.status, 200)
    const afterArchive = await (await fetch(`${baseUrl}/api/organization/departments/${researchDept.id}/office`, { headers })).json()
    assert.equal(afterArchive.memories.some((item) => item.id === privateMemory.id), false)
    assert.equal(afterArchive.memories.some((item) => item.id === sharedMemory.id), true)

    const departmentPlanResponse = await fetch(`${baseUrl}/api/organization/departments/${researchDept.id}/plans`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        objective: 'Investigar una oportunidad de aplicación Android para conductores.',
        allowedAgentIds: ['planner', 'coder', 'general_director_operativo', 'coordinator'],
      }),
    })
    assert.equal(departmentPlanResponse.status, 201)
    const departmentPlan = await departmentPlanResponse.json()
    assert.equal(departmentPlan.approval_required, true)
    assert.equal(departmentPlan.execution_started, false)
    assert.ok(departmentPlan.project?.id)
    const departmentPlansResponse = await fetch(`${baseUrl}/api/organization/departments/${researchDept.id}/plans`, { headers })
    assert.equal(departmentPlansResponse.status, 200)
    const departmentPlans = await departmentPlansResponse.json()
    const savedDepartmentPlan = departmentPlans.plans.find((plan) => plan.id === departmentPlan.project.id)
    assert.ok(savedDepartmentPlan)
    assert.equal(savedDepartmentPlan.director_assignment_id, researchLead.id)

    assert.deepEqual(researchOffice.reports, [])
    const reportWrongScope = await fetch(`${baseUrl}/api/organization/departments/${researchDept.id}/reports`, {
      method: 'POST', headers,
      body: JSON.stringify({
        source_project_id: statusProject.id,
        category: 'progress', priority: 'normal',
        title: 'Informe fuera de alcance', summary: 'No debe vincular un proyecto ejecutivo general.',
      }),
    })
    assert.equal(reportWrongScope.status, 404)
    assert.equal((await reportWrongScope.json()).error.type, 'department_report_project_not_found')

    const reportDraftResponse = await fetch(`${baseUrl}/api/organization/departments/${researchDept.id}/reports`, {
      method: 'POST', headers,
      body: JSON.stringify({
        source_project_id: departmentPlan.project.id,
        category: 'progress', priority: 'high',
        title: 'Investigación de oportunidad Android',
        summary: 'El equipo inició la validación de demanda y competencia.',
        details: 'El plan permanece en borrador y todavía no tiene ejecución aprobada.',
      }),
    })
    assert.equal(reportDraftResponse.status, 201)
    const reportDraft = (await reportDraftResponse.json()).report
    assert.equal(reportDraft.status, 'draft')
    assert.equal(reportDraft.department_id, researchDept.id)
    assert.equal(reportDraft.director_assignment_id, researchLead.id)

    const reportsBeforePublish = await fetch(`${baseUrl}/api/executive/reports`, { headers })
    assert.equal(reportsBeforePublish.status, 200)
    assert.equal((await reportsBeforePublish.json()).reports.some((item) => item.id === reportDraft.id), false)

    const publishedReportResponse = await fetch(`${baseUrl}/api/organization/departments/${researchDept.id}/reports/${reportDraft.id}/publish`, {
      method: 'POST', headers,
    })
    assert.equal(publishedReportResponse.status, 200)
    const publishedReport = (await publishedReportResponse.json()).report
    assert.equal(publishedReport.status, 'published')
    assert.ok(publishedReport.published_at)

    const reportsAfterPublish = await fetch(`${baseUrl}/api/executive/reports`, { headers })
    assert.equal(reportsAfterPublish.status, 200)
    const executiveReports = (await reportsAfterPublish.json()).reports
    assert.equal(executiveReports.some((item) => item.id === reportDraft.id), true)
    assert.equal(executiveReports.find((item) => item.id === reportDraft.id).department_name, 'Investigación e Innovación')

    const refreshedOfficeReports = await fetch(`${baseUrl}/api/organization/departments/${researchDept.id}/office`, { headers })
    assert.equal((await refreshedOfficeReports.json()).reports[0].status, 'published')

    const technologyDept = byCode.get('tecnologia-producto')
    assert.ok(technologyDept)
    const selfCollaborationRequest = await fetch(`${baseUrl}/api/organization/departments/${researchDept.id}/collaboration-requests`, {
      method: 'POST', headers,
      body: JSON.stringify({
        target_department_id: researchDept.id,
        title: 'Solicitud a sí mismo',
        justification: 'No corresponde.',
        requested_scope: 'No corresponde.',
      }),
    })
    assert.equal(selfCollaborationRequest.status, 400)

    const collaborationResponse = await fetch(`${baseUrl}/api/organization/departments/${researchDept.id}/collaboration-requests`, {
      method: 'POST', headers,
      body: JSON.stringify({
        target_department_id: technologyDept.id,
        title: 'Validación técnica de una oportunidad Android',
        justification: 'Investigación detectó una necesidad recurrente y requiere estimación de viabilidad.',
        requested_scope: 'Solicitamos una evaluación técnica inicial, riesgos, arquitectura aproximada y estimación de esfuerzo. No se solicita iniciar desarrollo.',
      }),
    })
    assert.equal(collaborationResponse.status, 201)
    const collaboration = (await collaborationResponse.json()).request
    assert.equal(collaboration.status, 'pending')
    assert.equal(collaboration.source_department_id, researchDept.id)
    assert.equal(collaboration.target_department_id, technologyDept.id)

    const prematureReceiverResponse = await fetch(`${baseUrl}/api/organization/departments/${technologyDept.id}/received-collaboration-requests/${collaboration.id}/response`, {
      method: 'POST', headers,
      body: JSON.stringify({ decision: 'accept' }),
    })
    assert.equal(prematureReceiverResponse.status, 409)
    assert.equal((await prematureReceiverResponse.json()).error.type, 'collaboration_response_not_actionable')

    const dgoInboxBefore = await fetch(`${baseUrl}/api/executive/collaboration-requests`, { headers })
    assert.equal(dgoInboxBefore.status, 200)
    const pendingRequests = (await dgoInboxBefore.json()).requests
    assert.equal(pendingRequests.some((item) => item.id === collaboration.id && item.status === 'pending'), true)

    const approvedCollaborationResponse = await fetch(`${baseUrl}/api/executive/collaboration-requests/${collaboration.id}/decision`, {
      method: 'POST', headers,
      body: JSON.stringify({ decision: 'approve', decision_note: 'Autorizada solo para evaluación técnica; no iniciar desarrollo.' }),
    })
    assert.equal(approvedCollaborationResponse.status, 200)
    const approvedCollaboration = (await approvedCollaborationResponse.json()).request
    assert.equal(approvedCollaboration.status, 'approved')
    assert.match(approvedCollaboration.decision_note, /no iniciar desarrollo/)

    const technologyOfficeBeforeResponse = await fetch(`${baseUrl}/api/organization/departments/${technologyDept.id}/office`, { headers })
    assert.equal(technologyOfficeBeforeResponse.status, 200)
    const receivedBeforeResponse = (await technologyOfficeBeforeResponse.json()).received_collaboration_requests
    assert.equal(receivedBeforeResponse.some((item) => item.id === collaboration.id && item.receiver_decision === null), true)

    const receiverAcceptResponse = await fetch(`${baseUrl}/api/organization/departments/${technologyDept.id}/received-collaboration-requests/${collaboration.id}/response`, {
      method: 'POST', headers,
      body: JSON.stringify({ decision: 'accept', note: 'Aceptamos realizar solo la evaluación técnica inicial.' }),
    })
    assert.equal(receiverAcceptResponse.status, 200)
    const receiverAcceptance = (await receiverAcceptResponse.json()).response
    assert.equal(receiverAcceptance.decision, 'accepted')

    const duplicateReceiverResponse = await fetch(`${baseUrl}/api/organization/departments/${technologyDept.id}/received-collaboration-requests/${collaboration.id}/response`, {
      method: 'POST', headers,
      body: JSON.stringify({ decision: 'reject' }),
    })
    assert.equal(duplicateReceiverResponse.status, 409)

    const dgoInboxAfterAcceptance = await fetch(`${baseUrl}/api/executive/collaboration-requests`, { headers })
    const acceptedInDgo = (await dgoInboxAfterAcceptance.json()).requests.find((item) => item.id === collaboration.id)
    assert.equal(acceptedInDgo.receiver_decision, 'accepted')
    assert.match(acceptedInDgo.receiver_note, /evaluación técnica/)

    const collaborationResearchOffice = await fetch(`${baseUrl}/api/organization/departments/${researchDept.id}/office`, { headers })
    const refreshedCollaborationRequests = (await collaborationResearchOffice.json()).collaboration_requests
    assert.equal(refreshedCollaborationRequests.find((item) => item.id === collaboration.id).status, 'approved')


    const jointProjectResponse = await fetch(`${baseUrl}/api/organization/departments/${researchDept.id}/collaboration-requests/${collaboration.id}/project`, {
      method: 'POST', headers,
      body: JSON.stringify({ name: 'Evaluación de oportunidad Android', objective: 'Validar técnica y comercialmente la oportunidad detectada.' }),
    })
    assert.equal(jointProjectResponse.status, 201)
    const jointProject = (await jointProjectResponse.json()).collaboration_project
    assert.equal(jointProject.status, 'draft')
    assert.equal(jointProject.request_status, 'approved')
    assert.equal(jointProject.receiver_decision, 'accepted')

    const jointPlan = {
      title: 'Evaluación técnica y comercial',
      objective: 'Determinar viabilidad y oportunidad.',
      scope: 'Investigación y Tecnología realizan una evaluación sin iniciar desarrollo.',
      deliverables: ['Informe de demanda', 'Evaluación técnica'],
      acceptance_criteria: ['Demanda documentada', 'Riesgos técnicos identificados'],
      milestones: [{ name: 'Diagnóstico', order: 1 }],
      estimated_budget: { currency: 'ARS', amount: 0 },
      risks: ['Información de mercado incompleta'],
    }
    const savedJointPlan = await fetch(`${baseUrl}/api/organization/departments/${researchDept.id}/collaboration-projects/${jointProject.id}/plan`, {
      method: 'PATCH', headers, body: JSON.stringify({ plan: jointPlan }),
    })
    assert.equal(savedJointPlan.status, 200)
    assert.equal((await savedJointPlan.json()).collaboration_project.plan_version, 2)

    const sourceApproval = await fetch(`${baseUrl}/api/organization/departments/${researchDept.id}/collaboration-projects/${jointProject.id}/approve`, {
      method: 'POST', headers, body: JSON.stringify({ decision: 'approved', note: 'Alcance aceptado por origen.' }),
    })
    assert.equal(sourceApproval.status, 200, JSON.stringify(await sourceApproval.clone().json()))
    assert.equal((await sourceApproval.json()).collaboration_project.status, 'source_approved')

    const duplicateSourceDecision = await fetch(`${baseUrl}/api/organization/departments/${researchDept.id}/collaboration-projects/${jointProject.id}/approve`, {
      method: 'POST', headers, body: JSON.stringify({ decision: 'rejected', note: 'Intento de reemplazar una decisión ya registrada.' }),
    })
    assert.equal(duplicateSourceDecision.status, 409)
    assert.equal((await duplicateSourceDecision.json()).error.type, 'collaboration_approval_conflict')

    const targetApproval = await fetch(`${baseUrl}/api/organization/departments/${technologyDept.id}/collaboration-projects/${jointProject.id}/approve`, {
      method: 'POST', headers, body: JSON.stringify({ decision: 'approved', note: 'Capacidad técnica confirmada.' }),
    })
    assert.equal(targetApproval.status, 200, JSON.stringify(await targetApproval.clone().json()))
    assert.equal((await targetApproval.json()).collaboration_project.status, 'target_approved')

    const dgoApproval = await fetch(`${baseUrl}/api/executive/collaboration-projects/${jointProject.id}/approve`, {
      method: 'POST', headers, body: JSON.stringify({ decision: 'approved', note: 'Autorizado para comenzar cuando se habilite la ejecución supervisada.' }),
    })
    assert.equal(dgoApproval.status, 200, JSON.stringify(await dgoApproval.clone().json()))
    const dgoApprovedProject = (await dgoApproval.json()).collaboration_project
    assert.equal(dgoApprovedProject.status, 'ready')
    assert.equal(dgoApprovedProject.approvals.length, 3)
    const approvalDb = new DatabaseSync(join(dataDir, 'nexora.db'))
    assert.equal(
      approvalDb.prepare('SELECT plan_status FROM projects WHERE id = ?').get(jointProject.project_id).plan_status,
      'approved',
      'DGO approval must open the coordinator execution gate',
    )
    const runWithoutTasks = await fetch(`${baseUrl}/api/executive/collaboration-projects/${jointProject.id}/run`, {
      method: 'POST', headers,
    })
    assert.equal(runWithoutTasks.status, 409)
    assert.equal((await runWithoutTasks.json()).error.type, 'collaboration_project_no_tasks')

    const technologySpecialist = technologyDept.assignments.find((assignment) => !assignment.is_department_head)
    assert.ok(technologySpecialist)
    const jointTaskResponse = await fetch(`${baseUrl}/api/organization/departments/${technologyDept.id}/collaboration-projects/${jointProject.id}/tasks`, {
      method: 'POST', headers,
      body: JSON.stringify({
        title: 'Evaluar arquitectura inicial',
        description: 'Identificar componentes y riesgos técnicos de la oportunidad.',
        assigned_agent_id: technologySpecialist.agent_id,
        priority: 'high',
      }),
    })
    assert.equal(jointTaskResponse.status, 201)
    const jointTask = (await jointTaskResponse.json()).task
    assert.equal(jointTask.assigned_agent_id, technologySpecialist.agent_id)

    // Deterministic concurrency regression: hold the real specialist response,
    // revoke one of the three approvals, then ensure the coordinator rejects the
    // response before persisting an artifact or completing the task.
    mockUpstream = await startHeldMockUpstream()
    approvalDb.exec(`
      UPDATE providers SET enabled = 0 WHERE source = 'builtin';
      INSERT INTO providers (id, name, base_url, needs_key, keyless_chat, enabled, source, cost_tier, rpm)
      VALUES ('mock-joint-free', 'Mock Joint Concurrency', 'http://127.0.0.1:${mockUpstream.port}/v1', 0, 1, 1, 'custom', 'free', 120);
      INSERT INTO models (provider_id, model_id, label, context_length, supports_tools, supports_reasoning, supports_json, cost_tier)
      VALUES ('mock-joint-free', 'mock-joint-model', 'Mock Joint Model', 64000, 1, 1, 1, 'free');
    `)
    const heldResponse = mockUpstream.holdNext()
    const concurrentRunResponse = await fetch(`${baseUrl}/api/executive/collaboration-projects/${jointProject.id}/run`, {
      method: 'POST', headers,
    })
    assert.equal(concurrentRunResponse.status, 202, JSON.stringify(await concurrentRunResponse.clone().json()))
    const concurrentRun = (await concurrentRunResponse.json()).execution
    await heldResponse.entered

    const jointMapping = approvalDb.prepare(
      'SELECT organization_id FROM department_collaboration_project_tasks WHERE task_id = ?',
    ).get(jointTask.id)
    const revokedApproval = approvalDb.prepare(`
      UPDATE department_collaboration_project_approvals SET decision = 'rejected'
      WHERE organization_id = ? AND collaboration_project_id = ? AND stage = 'source'
        AND plan_version = ? AND decision = 'approved'
    `).run(jointMapping.organization_id, jointProject.id, dgoApprovedProject.plan_version)
    assert.equal(revokedApproval.changes, 1, 'a required approval must be revoked while the specialist response is held')
    heldResponse.release()

    let concurrentExecution
    const concurrentDeadline = Date.now() + 15000
    while (Date.now() < concurrentDeadline) {
      const statusResponse = await fetch(`${baseUrl}/api/executions/${concurrentRun.id}`, { headers })
      assert.equal(statusResponse.status, 200)
      concurrentExecution = (await statusResponse.json()).execution
      if (!['queued', 'planning', 'running', 'consolidating'].includes(concurrentExecution.status)) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.ok(concurrentExecution)
    assert.ok(!['queued', 'planning', 'running', 'consolidating'].includes(concurrentExecution.status), 'concurrent execution must reach a terminal state')
    const rejectedTask = approvalDb.prepare('SELECT status, error FROM tasks WHERE id = ?').get(jointTask.id)
    assert.equal(rejectedTask.status, 'failed')
    assert.match(rejectedTask.error, /La aprobación o asignación departamental cambió mientras el especialista ejecutaba la tarea; el resultado no se publicará\./)
    assert.equal(
      approvalDb.prepare('SELECT COUNT(*) AS count FROM artifacts WHERE task_id = ?').get(jointTask.id).count,
      0,
      'a response produced under revoked authorization must not be published as an artifact',
    )
    const rejectedStep = approvalDb.prepare(
      'SELECT status, error FROM execution_steps WHERE execution_id = ? AND task_id = ?',
    ).get(concurrentRun.id, jointTask.id)
    assert.equal(rejectedStep.status, 'failed')
    assert.match(rejectedStep.error, /La aprobación o asignación departamental cambió mientras el especialista ejecutaba la tarea; el resultado no se publicará\./)
    // Restore the fixture after proving revocation; later scenarios require all approvals.
    approvalDb.prepare(`
      UPDATE department_collaboration_project_approvals SET decision = 'approved'
      WHERE organization_id = ? AND collaboration_project_id = ? AND stage = 'source'
        AND plan_version = ? AND decision = 'rejected'
    `).run(jointMapping.organization_id, jointProject.id, dgoApprovedProject.plan_version)
    
    const genericJointProjectMutation = await fetch(`${baseUrl}/api/projects/${jointProject.project_id}`, {
      method: 'PATCH', headers, body: JSON.stringify({ name: 'Intento de bypass del proyecto conjunto' }),
    })
    assert.equal(genericJointProjectMutation.status, 409)
    assert.equal((await genericJointProjectMutation.json()).error.type, 'department_project_workflow_pending')

    const genericJointProjectDeletion = await fetch(`${baseUrl}/api/projects/${jointProject.project_id}`, {
      method: 'DELETE', headers,
    })
    assert.equal(genericJointProjectDeletion.status, 409)
    assert.equal((await genericJointProjectDeletion.json()).error.type, 'department_project_workflow_pending')

    // Joint project ownership can differ from the DGO operator who owns its supervised execution.
    const secondaryRegister = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'research-director@nexora.test', password: 'password123' }),
    })
    assert.equal(secondaryRegister.status, 201)
    const secondaryUser = await secondaryRegister.json()
    const executiveUserId = approvalDb.prepare("SELECT id FROM users WHERE email = 'director@nexora.test'").get().id
    approvalDb.prepare('UPDATE projects SET user_id = ? WHERE id = ?').run(secondaryUser.user.id, jointProject.project_id)
    approvalDb.prepare("UPDATE tasks SET status = 'paused' WHERE id = ?").run(jointTask.id)
    const pausedExecutionId = 'joint-paused-execution'
    const pausedAt = Date.now()
    approvalDb.prepare(`
      INSERT INTO executions (
        id, project_id, task_id, user_id, coordinator_agent_id, mode, status,
        parent_execution_id, started_at, finished_at, created_at, updated_at
      ) VALUES (?, ?, NULL, ?, 'coordinator', 'project_run', 'paused', NULL, ?, ?, ?, ?)
    `).run(pausedExecutionId, jointProject.project_id, executiveUserId, pausedAt, pausedAt, pausedAt, pausedAt)
    const jointResumeResponse = await fetch(`${baseUrl}/api/executive/collaboration-projects/${jointProject.id}/executions/${pausedExecutionId}/resume`, {
      method: 'POST', headers,
    })
    assert.equal(jointResumeResponse.status, 202, JSON.stringify(await jointResumeResponse.clone().json()))
    const resumedExecution = (await jointResumeResponse.json()).execution
    assert.ok(resumedExecution)
    // Resume is asynchronous: wait until its worker releases the project before fixture mutations.
    let resumedState
    const resumeDeadline = Date.now() + 15000
    while (Date.now() < resumeDeadline) {
      const statusResponse = await fetch(`${baseUrl}/api/executions/${resumedExecution.id}`, { headers })
      assert.equal(statusResponse.status, 200)
      resumedState = (await statusResponse.json()).execution
      if (!['queued', 'planning', 'running', 'consolidating', 'paused'].includes(resumedState.status)) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.ok(resumedState && !['queued', 'planning', 'running', 'consolidating', 'paused'].includes(resumedState.status),
      'resumed execution must reach a terminal state before mutating its project')

    const projectStatusBeforePlanLock = approvalDb.prepare('SELECT status FROM projects WHERE id = ?').get(jointProject.project_id).status
    approvalDb.prepare("UPDATE projects SET status = 'running' WHERE id = ?").run(jointProject.project_id)
    const planEditDuringExecution = await fetch(`${baseUrl}/api/organization/departments/${researchDept.id}/collaboration-projects/${jointProject.id}/plan`, {
      method: 'PATCH', headers,
      body: JSON.stringify({ plan: { ...jointPlan, scope: 'No debe poder modificarse durante la ejecución.' } }),
    })
    assert.equal(planEditDuringExecution.status, 409)
    approvalDb.prepare('UPDATE projects SET status = ? WHERE id = ?').run(projectStatusBeforePlanLock, jointProject.project_id)

    approvalDb.prepare('UPDATE agents SET enabled = 0 WHERE id = ?').run(technologySpecialist.agent_id)
    const runWithDisabledAgent = await fetch(`${baseUrl}/api/executive/collaboration-projects/${jointProject.id}/run`, {
      method: 'POST', headers,
    })
    assert.equal(runWithDisabledAgent.status, 409)
    assert.equal((await runWithDisabledAgent.json()).error.type, 'collaboration_task_assignment_invalid')
    approvalDb.prepare('UPDATE agents SET enabled = 1 WHERE id = ?').run(technologySpecialist.agent_id)

    // A task created under an older plan version must not pass the execution gate.
    const collaborationTaskMapping = approvalDb.prepare(
      'SELECT plan_version FROM department_collaboration_project_tasks WHERE task_id = ?',
    ).get(jointTask.id)
    assert.equal(collaborationTaskMapping.plan_version, 2)
    approvalDb.prepare(
      'UPDATE department_collaboration_project_tasks SET plan_version = 0 WHERE task_id = ?',
    ).run(jointTask.id)
    const stalePlanTaskRun = await fetch(`${baseUrl}/api/executive/collaboration-projects/${jointProject.id}/run`, {
      method: 'POST', headers,
    })
    assert.equal(stalePlanTaskRun.status, 409)
    assert.equal((await stalePlanTaskRun.json()).error.type, 'collaboration_task_assignment_invalid')
    approvalDb.prepare(
      'UPDATE department_collaboration_project_tasks SET plan_version = ? WHERE task_id = ?',
    ).run(2, jointTask.id)

    // A collaborative task must not become an ordinary task if its authorization
    // mapping is removed. The project-level execution gate must reject the gap.
    const mappingBeforeRemoval = approvalDb.prepare(
      'SELECT * FROM department_collaboration_project_tasks WHERE task_id = ?',
    ).get(jointTask.id)
    assert.ok(mappingBeforeRemoval)
    approvalDb.prepare(
      'DELETE FROM department_collaboration_project_tasks WHERE task_id = ?',
    ).run(jointTask.id)
    const runWithMissingCollaborationMapping = await fetch(`${baseUrl}/api/executive/collaboration-projects/${jointProject.id}/run`, {
      method: 'POST', headers,
    })
    assert.equal(runWithMissingCollaborationMapping.status, 409)
    assert.equal((await runWithMissingCollaborationMapping.json()).error.type, 'collaboration_task_assignment_invalid')
    approvalDb.prepare(`
      INSERT INTO department_collaboration_project_tasks (
        id, organization_id, collaboration_project_id, task_id, department_id,
        director_assignment_id, created_at, plan_version
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      mappingBeforeRemoval.id,
      mappingBeforeRemoval.organization_id,
      mappingBeforeRemoval.collaboration_project_id,
      mappingBeforeRemoval.task_id,
      mappingBeforeRemoval.department_id,
      mappingBeforeRemoval.director_assignment_id,
      mappingBeforeRemoval.created_at,
      mappingBeforeRemoval.plan_version,
    )

    // Project-level tool calls cannot bypass the task-scoped workflow by omitting task_id.
    const jointProjectRecord = approvalDb.prepare(
      'SELECT project_id FROM department_collaboration_projects WHERE id = ?',
    ).get(jointProject.id)
    assert.ok(jointProjectRecord?.project_id)
    const secondaryCookie = (secondaryRegister.headers.get('set-cookie') || '').split(';')[0]
    const secondaryHeaders = { cookie: secondaryCookie, 'content-type': 'application/json' }

    // Custom workspaces must remain isolated between projects, including nested paths.
    const isolatedWorkspacePath = join(dataDir, 'workspaces', 'custom-workspace-isolation-test')
    const firstWorkspaceProject = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST', headers,
      body: JSON.stringify({
        name: 'Workspace aislado A',
        objective: 'Verificar aislamiento de workspace.',
        workspace_path: isolatedWorkspacePath,
      }),
    })
    assert.equal(firstWorkspaceProject.status, 201)
    const overlappingWorkspaceProject = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST', headers: secondaryHeaders,
      body: JSON.stringify({
        name: 'Workspace solapado B',
        objective: 'No debe compartir el workspace de otro proyecto.',
        workspace_path: join(isolatedWorkspacePath, 'nested'),
      }),
    })
    assert.equal(overlappingWorkspaceProject.status, 409)
    assert.equal((await overlappingWorkspaceProject.json()).error.type, 'workspace_project_isolation_required')

    // A symlink alias must not bypass isolation between different owners.
    mkdirSync(isolatedWorkspacePath, { recursive: true })
    const symlinkWorkspacePath = join(dataDir, 'workspaces', 'custom-workspace-isolation-alias')
    symlinkSync(isolatedWorkspacePath, symlinkWorkspacePath, 'dir')
    const symlinkWorkspaceProject = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST', headers: secondaryHeaders,
      body: JSON.stringify({
        name: 'Workspace por symlink',
        objective: 'El alias no debe permitir compartir un workspace ajeno.',
        workspace_path: symlinkWorkspacePath,
      }),
    })
    assert.equal(symlinkWorkspaceProject.status, 409)
    assert.equal((await symlinkWorkspaceProject.json()).error.type, 'workspace_project_isolation_required')

    const attackerProjectResponse = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST', headers: secondaryHeaders,
      body: JSON.stringify({ name: 'Proyecto atacante', objective: 'Probar el aislamiento por proyecto.' }),
    })
    assert.equal(attackerProjectResponse.status, 201)
    const attackerProject = (await attackerProjectResponse.json()).project
    const ownedProjectWorkspaceOverride = await fetch(`${baseUrl}/api/tools/execute`, {
      method: 'POST', headers: secondaryHeaders,
      body: JSON.stringify({
        project_id: attackerProject.id,
        workspace_path: isolatedWorkspacePath,
        tool_name: 'list_files',
        args: { path: '.' },
      }),
    })
    assert.equal(ownedProjectWorkspaceOverride.status, 409)
    assert.equal((await ownedProjectWorkspaceOverride.json()).error.type, 'workspace_project_path_mismatch')

    const foreignWorkspaceProjectPatch = await fetch(`${baseUrl}/api/projects/${attackerProject.id}`, {
      method: 'PATCH', headers: secondaryHeaders,
      body: JSON.stringify({ workspace_path: isolatedWorkspacePath }),
    })
    assert.equal(foreignWorkspaceProjectPatch.status, 409)
    assert.equal((await foreignWorkspaceProjectPatch.json()).error.type, 'workspace_project_isolation_required')
    const directJointProjectToolCall = await fetch(`${baseUrl}/api/tools/execute`, {
      method: 'POST',
      headers: secondaryHeaders,
      body: JSON.stringify({
        project_id: jointProjectRecord.project_id,
        tool_name: 'list_files',
        args: { path: '.' },
      }),
    })
    assert.equal(directJointProjectToolCall.status, 409)
    assert.equal((await directJointProjectToolCall.json()).error.type, 'collaboration_scope_invalid')

    // Explicit workspace paths without an owned project must not expose another
    // user's project directory through the shared workspaces root.
    const directForeignWorkspaceCall = await fetch(`${baseUrl}/api/tools/execute`, {
      method: 'POST',
      headers: secondaryHeaders,
      body: JSON.stringify({
        workspace_path: join(dataDir, 'workspaces', jointProject.project_id),
        tool_name: 'list_files',
        args: { path: '.' },
      }),
    })
    assert.equal(directForeignWorkspaceCall.status, 400)
    assert.equal((await directForeignWorkspaceCall.json()).error.type, 'workspace_project_required')

    // A director change after all approvals must invalidate the execution gate,
    // even when the changed department has no currently mapped task.
    const technologyDirectorAssignment = approvalDb.prepare(
      'SELECT da.id FROM department_agent_assignments da JOIN department_collaboration_projects cp ON cp.target_department_id = da.department_id AND cp.organization_id = da.organization_id WHERE cp.id = ? AND da.enabled = 1 AND da.is_department_head = 1',
    ).get(jointProject.id)
    assert.ok(technologyDirectorAssignment)
    approvalDb.prepare('UPDATE department_agent_assignments SET enabled = 0 WHERE id = ?').run(technologyDirectorAssignment.id)
    const runAfterDirectorChange = await fetch(`${baseUrl}/api/executive/collaboration-projects/${jointProject.id}/run`, {
      method: 'POST', headers,
    })
    assert.equal(runAfterDirectorChange.status, 409)
    assert.equal((await runAfterDirectorChange.json()).error.type, 'collaboration_director_assignment_invalid')
    approvalDb.prepare('UPDATE department_agent_assignments SET enabled = 1 WHERE id = ?').run(technologyDirectorAssignment.id)

    const genericJointTaskMutation = await fetch(`${baseUrl}/api/tasks/${jointTask.id}`, {
      method: 'PATCH', headers, body: JSON.stringify({ title: 'Intento de bypass' }),
    })
    assert.equal(genericJointTaskMutation.status, 409)
    assert.equal((await genericJointTaskMutation.json()).error.type, 'department_project_workflow_pending')



    const editedJointPlan = await fetch(`${baseUrl}/api/organization/departments/${researchDept.id}/collaboration-projects/${jointProject.id}/plan`, {
      method: 'PATCH', headers,
      body: JSON.stringify({ plan: { ...jointPlan, scope: 'Alcance revisado: solo diagnóstico documental.' } }),
    })
    assert.equal(editedJointPlan.status, 409)
    assert.equal((await editedJointPlan.json()).error.type, 'collaboration_plan_invalid')
    approvalDb.close()

    const secondCollaborationResponse = await fetch(`${baseUrl}/api/organization/departments/${researchDept.id}/collaboration-requests`, {
      method: 'POST', headers,
      body: JSON.stringify({
        target_department_id: technologyDept.id,
        title: 'Segunda solicitud para probar rechazo',
        justification: 'Se requiere una segunda evaluación.',
        requested_scope: 'Revisión breve de riesgos.',
      }),
    })
    assert.equal(secondCollaborationResponse.status, 201)
    const secondCollaboration = (await secondCollaborationResponse.json()).request
    const approvedSecondCollaboration = await fetch(`${baseUrl}/api/executive/collaboration-requests/${secondCollaboration.id}/decision`, {
      method: 'POST', headers,
      body: JSON.stringify({ decision: 'approve', decision_note: 'Autorizada para revisión de arquitectura.' }),
    })
    assert.equal(approvedSecondCollaboration.status, 200)
    const receiverRejectResponse = await fetch(`${baseUrl}/api/organization/departments/${technologyDept.id}/received-collaboration-requests/${secondCollaboration.id}/response`, {
      method: 'POST', headers,
      body: JSON.stringify({ decision: 'reject', note: 'El equipo no tiene capacidad disponible este mes.' }),
    })
    assert.equal(receiverRejectResponse.status, 200)
    assert.equal((await receiverRejectResponse.json()).response.decision, 'rejected')

    const invalidDecision = await fetch(`${baseUrl}/api/executive/collaboration-requests/${collaboration.id}/decision`, {
      method: 'POST', headers,
      body: JSON.stringify({ decision: 'approve' }),
    })
    assert.equal(invalidDecision.status, 409)
    assert.equal((await invalidDecision.json()).error.type, 'collaboration_request_not_actionable')


    const rawDepartmentDb = new DatabaseSync(join(dataDir, 'nexora.db'))
    const ownerId = rawDepartmentDb.prepare("SELECT id FROM users WHERE email = 'director@nexora.test'").get().id
    const existingTaskCount = rawDepartmentDb.prepare('SELECT COUNT(*) AS count FROM tasks WHERE project_id = ?').get(departmentPlan.project.id).count
    if (!existingTaskCount) {
      rawDepartmentDb.prepare(`
        INSERT INTO tasks (id, project_id, user_id, seq, title, description, assigned_agent_id, priority, status, created_at, updated_at)
        VALUES (?, ?, ?, 1, 'Investigar oportunidad', 'Validar demanda y competencia.', 'architect', 'normal', 'pending', ?, ?)
      `).run('department-scope-valid-task', departmentPlan.project.id, ownerId, Date.now(), Date.now())
    }
    rawDepartmentDb.prepare(`
      INSERT INTO tasks (id, project_id, user_id, seq, title, description, assigned_agent_id, priority, status, created_at, updated_at)
      VALUES (?, ?, ?, 99, 'Agente fuera del área', 'No debe aprobarse.', 'coordinator', 'normal', 'pending', ?, ?)
    `).run('department-scope-invalid-task', departmentPlan.project.id, ownerId, Date.now(), Date.now())
    rawDepartmentDb.close()

    const rejectedDepartmentApproval = await fetch(`${baseUrl}/api/organization/departments/${researchDept.id}/plans/${departmentPlan.project.id}/approve`, { method: 'POST', headers })
    assert.equal(rejectedDepartmentApproval.status, 409)
    assert.equal((await rejectedDepartmentApproval.json()).error.type, 'department_project_agent_out_of_scope')

    const cleanupDb = new DatabaseSync(join(dataDir, 'nexora.db'))
    cleanupDb.prepare("DELETE FROM tasks WHERE id = 'department-scope-invalid-task'").run()
    cleanupDb.close()

    const departmentApproval = await fetch(`${baseUrl}/api/organization/departments/${researchDept.id}/plans/${departmentPlan.project.id}/approve`, { method: 'POST', headers })
    assert.equal(departmentApproval.status, 200)
    assert.equal((await departmentApproval.json()).approval_required, false)

    const departmentRun = await fetch(`${baseUrl}/api/organization/departments/${researchDept.id}/plans/${departmentPlan.project.id}/run`, {
      method: 'POST', headers, body: JSON.stringify({ retry_failed: true }),
    })
    assert.equal(departmentRun.status, 201)
    assert.equal((await departmentRun.json()).execution_started, true)

    const bypassApproval = await fetch(`${baseUrl}/api/projects/${departmentPlan.project.id}/approve`, { method: 'POST', headers })
    assert.equal(bypassApproval.status, 409)
    assert.equal((await bypassApproval.json()).error.type, 'department_project_workflow_pending')
    const bypassPlanRegeneration = await fetch(`${baseUrl}/api/projects/${departmentPlan.project.id}/plan`, { method: 'POST', headers })
    assert.equal(bypassPlanRegeneration.status, 409)
    const bypassExecution = await fetch(`${baseUrl}/api/projects/${departmentPlan.project.id}/run`, { method: 'POST', headers })
    assert.equal(bypassExecution.status, 409)
    const bypassTaskCreation = await fetch(`${baseUrl}/api/projects/${departmentPlan.project.id}/tasks`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ title: 'Tarea fuera de circuito', description: 'No debe poder agregarse.' }),
    })
    assert.equal(bypassTaskCreation.status, 409)

    const invalidDepartmentMessage = await fetch(`${baseUrl}/api/organization/departments/${researchDept.id}/chat`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ message: '   ' }),
    })
    assert.equal(invalidDepartmentMessage.status, 400)
    assert.equal((await invalidDepartmentMessage.json()).error.type, 'invalid_message')

    const researchOfficeSnapshot = await fetch(`${baseUrl}/api/organization/departments/${researchDept.id}/office`, { headers })
    assert.equal(researchOfficeSnapshot.status, 200)
    const researchOfficeData = await researchOfficeSnapshot.json()
    assert.deepEqual(researchOfficeData.memory_proposals, [])
    const extractWithoutConversation = await fetch(`${baseUrl}/api/organization/departments/${researchDept.id}/memory-proposals/extract`, {
      method: 'POST', headers,
    })
    assert.equal(extractWithoutConversation.status, 409)
    assert.equal((await extractWithoutConversation.json()).error.type, 'department_conversation_empty')
    const invalidMemoryReview = await fetch(`${baseUrl}/api/organization/departments/${researchDept.id}/memory-proposals/not-a-proposal/review`, {
      method: 'POST', headers, body: JSON.stringify({ decision: 'approve' }),
    })
    assert.equal(invalidMemoryReview.status, 404)

    const executiveOffice = await fetch(`${baseUrl}/api/organization/departments/${directorDept.id}/office`, { headers })
    assert.equal(executiveOffice.status, 404)
    assert.equal((await executiveOffice.json()).error.type, 'department_director_not_found')

    const repeatedInit = await fetch(`${baseUrl}/api/organization/initialize`, { method: 'POST', headers })
    assert.equal(repeatedInit.status, 409)

    const cycle = await fetch(`${baseUrl}/api/organization/departments/${directorDept.id}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ parent_department_id: researchDept.id }),
    })
    assert.equal(cycle.status, 400)
    assert.equal((await cycle.json()).error.type, 'department_cycle')

    const createdDepartment = await fetch(`${baseUrl}/api/organization/departments`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ code: 'ventas-digitales', name: 'Ventas Digitales', parent_department_id: directorDept.id }),
    })
    assert.equal(createdDepartment.status, 201)
    const updatedStructure = await createdDepartment.json()
    const salesDepartment = updatedStructure.departments.find((department) => department.code === 'ventas-digitales')
    assert.ok(salesDepartment)

    const plannerAssignment = await fetch(`${baseUrl}/api/organization/assignments`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        department_id: salesDepartment.id,
        agent_id: 'planner',
        assignment_title: 'Planificador de ventas digitales',
        reports_to_assignment_id: director.id,
      }),
    })
    assert.equal(plannerAssignment.status, 201)

    const crossDepartmentManager = await fetch(`${baseUrl}/api/organization/assignments`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        department_id: salesDepartment.id,
        agent_id: 'planner',
        assignment_title: 'Asignación con superior ajeno',
        reports_to_assignment_id: researchLead.id,
      }),
    })
    assert.equal(crossDepartmentManager.status, 400)
    assert.equal((await crossDepartmentManager.json()).error.type, 'invalid_reporting_line')

    const headWithoutExecutiveManager = await fetch(`${baseUrl}/api/organization/assignments`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        department_id: salesDepartment.id,
        agent_id: 'reporting',
        assignment_title: 'Responsable sin línea ejecutiva',
        is_department_head: true,
        reports_to_assignment_id: researchLead.id,
      }),
    })
    assert.equal(headWithoutExecutiveManager.status, 400)
    assert.equal((await headWithoutExecutiveManager.json()).error.type, 'invalid_reporting_line')

    const otherRegister = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'other-org@nexora.test', password: 'password123' }),
    })
    assert.equal(otherRegister.status, 201)
    const otherUser = await otherRegister.json()
    const otherCookie = (otherRegister.headers.get('set-cookie') || '').split(';')[0]
    const rawDb = new DatabaseSync(join(dataDir, 'nexora.db'))
    rawDb.exec('PRAGMA busy_timeout = 5000')
    rawDb.prepare("INSERT INTO organizations (id, name, created_at, updated_at) VALUES ('org-isolated', 'Other Org', 1, 1)").run()
    rawDb.prepare("UPDATE users SET organization_id = 'org-isolated', role = 'owner' WHERE id = ?").run(otherUser.user.id)
    rawDb.close()

    const crossOrgExecutionStatus = await fetch(`${baseUrl}/api/executive/projects/${statusProject.id}/status`, {
      headers: { cookie: otherCookie, 'content-type': 'application/json' },
    })
    assert.equal(crossOrgExecutionStatus.status, 404)
    assert.equal((await crossOrgExecutionStatus.json()).error.type, 'project_not_found')

    const crossOrgDepartmentOffice = await fetch(`${baseUrl}/api/organization/departments/${researchDept.id}/office`, {
      headers: { cookie: otherCookie, 'content-type': 'application/json' },
    })
    assert.equal(crossOrgDepartmentOffice.status, 404)

    const crossOrgRecoveryList = await fetch(`${baseUrl}/api/executive/projects/${statusProject.id}/recovery-proposals`, {
      headers: { cookie: otherCookie, 'content-type': 'application/json' },
    })
    assert.equal(crossOrgRecoveryList.status, 404)

    const crossOrgRecoveryDecision = await fetch(`${baseUrl}/api/executive/recovery-proposals/${recoveryProposal.id}/decision`, {
      method: 'POST',
      headers: { cookie: otherCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ decision: 'approve' }),
    })
    assert.equal(crossOrgRecoveryDecision.status, 404)

    const orgUsers = await fetch(`${baseUrl}/api/auth/users`, { headers })
    assert.equal(orgUsers.status, 200)
    const orgUsersJson = await orgUsers.json()
    assert.equal(orgUsersJson.users.some((entry) => entry.id === otherUser.user.id), false)

    const crossOrgRoleChange = await fetch(`${baseUrl}/api/auth/users/${otherUser.user.id}/role`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ role: 'viewer' }),
    })
    assert.equal(crossOrgRoleChange.status, 404)

    const crossOrgDisable = await fetch(`${baseUrl}/api/auth/users/${otherUser.user.id}/status`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ status: 'disabled' }),
    })
    assert.equal(crossOrgDisable.status, 404)

    const directorDelete = await fetch(`${baseUrl}/api/organization/assignments/${director.id}`, {
      method: 'DELETE',
      headers,
    })
    assert.equal(directorDelete.status, 409)
  } finally {
    if (mockUpstream?.server) await new Promise((resolve) => mockUpstream.server.close(resolve))
    await stopServer(child)
    rmSync(dataDir, { recursive: true, force: true })
  }
})
