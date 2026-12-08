import { request } from './http.ts'
import type { ReadingList, Reports } from './types.ts'

export type Gender = 'FEMALE' | 'MALE' | 'SELF_DESCRIBE' | 'PREFER_NOT_TO_SAY'
export type ApplicationStatus = 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED'

export interface DoctorSummary {
  id: string
  professionalName: string
  registrationNumber: string
  issuingCouncil: string
  qualification: string
}

export interface Assignment {
  id: string
  status: 'PENDING' | 'ACTIVE' | 'REJECTED' | 'CANCELLED' | 'EXPIRED' | 'ENDED' | 'REVOKED'
  requestedAt: string
  respondedAt: string | null
  endedAt: string | null
  canRespond: boolean
  canCancel: boolean
  canEnd: boolean
  doctor?: DoctorSummary
  patient?: { id: string; name: string; age: number | null; gender: Gender | null; genderDescription: string | null }
  patientDetailsAvailable: boolean
}

export interface DoctorApplicationInput {
  professionalName: string
  registrationNumber: string
  issuingCouncil: string
  qualification: string
  supportingDetails?: string
}

export interface Notification {
  id: string
  type: string
  referenceId: string | null
  readAt: string | null
  createdAt: string
}

/** Lists approved doctors; an empty query browses all of them. */
export function searchDoctors(query = '', signal?: AbortSignal) {
  return request<{ doctors: DoctorSummary[] }>('/doctors', { query: { query: query.trim() }, signal })
}

export function submitDoctorApplication(input: DoctorApplicationInput) {
  return request<{ application: { id: string; status: ApplicationStatus } }>('/doctor-applications', { method: 'POST', body: input })
}

export function getMyDoctorApplication() {
  return request<{ application: (DoctorApplicationInput & { id: string; status: ApplicationStatus; reviewedAt: string | null; lastSubmittedAt: string; canResubmitAt: string | null }) | null }>('/doctor-applications')
}

export function listAssignments() {
  return request<{ assignments: Assignment[] }>('/doctor-assignments')
}

export function createPatientRequest(doctorId: string) {
  return request<{ assignment: { id: string } }>('/doctor-assignments', { method: 'POST', body: { doctorId } })
}

export function createInvitation() {
  return request<{ invitation: { id: string; code: string; expiresAt: string } }>('/patient-invitations', { method: 'POST', body: {} })
}

export function revokeInvitation(id: string) {
  return request<null>(`/patient-invitations/${id}/revoke`, { method: 'POST', body: {} })
}

export function redeemInvitation(code: string) {
  return request<{ assignment: { id: string } }>('/doctor-assignments/from-invitation', { method: 'POST', body: { code } })
}

export function respondToAssignment(id: string, action: 'accept' | 'reject' | 'cancel' | 'end') {
  return request<null>(`/doctor-assignments/${id}/${action}`, { method: 'POST', body: action === 'end' ? {} : undefined })
}

export function getPatientReadings(patientId: string) {
  return request<{ patient: NonNullable<Assignment['patient']>; readings: ReadingList['readings']; pagination: ReadingList['pagination'] }>(
    `/doctor/patients/${patientId}/readings`,
    { query: { limit: 100 } },
  )
}

export function getPatientReports(patientId: string, date?: string) {
  return request<{ patient: NonNullable<Assignment['patient']> } & Reports>(
    `/doctor/patients/${patientId}/reports`,
    { query: { date } },
  )
}

export function adminApplications() {
  return request<{ applications: Array<DoctorApplicationInput & { id: string; userId: string; status: ApplicationStatus; user: { name: string; email: string } }> }>('/admin/doctor-applications')
}

export function adminDecideApplication(id: string, decision: 'approve' | 'reject') {
  return request<null>(`/admin/doctor-applications/${id}/${decision}`, { method: 'POST', body: {} })
}

export function adminDoctors() {
  return request<{ doctors: Array<{ id: string; name: string; email: string; doctorProfile: { status: 'ACTIVE' | 'SUSPENDED' }; doctorApplication: DoctorSummary }> }>('/admin/doctors')
}

export function adminSetDoctorStatus(id: string, action: 'suspend' | 'reinstate') {
  return request<null>(`/admin/doctors/${id}/${action}`, { method: 'POST', body: {} })
}

export function adminAssignments() {
  return request<{ assignments: Array<{ id: string; patientId: string; doctorId: string; doctor: { name: string }; status: Assignment['status']; requestedAt: string; endedAt: string | null }> }>('/admin/assignments')
}

export function adminRevokeAssignment(id: string) {
  return request<null>(`/admin/assignments/${id}/revoke`, { method: 'POST', body: {} })
}

export function adminAuditEvents() {
  return request<{ events: Array<{ id: string; action: string; targetType: string; targetId: string; actorId: string | null; createdAt: string }> }>('/admin/audit-events')
}

export function getNotifications() {
  return request<{ notifications: Notification[] }>('/notifications')
}

export function markNotificationRead(id: string) {
  return request<null>(`/notifications/${id}/read`, { method: 'PATCH', body: {} })
}
