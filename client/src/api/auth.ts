import { request } from './http.ts'
import type { AuthResult, User } from './types.ts'

export function register(input: {
  name: string
  email: string
  password: string
}): Promise<AuthResult> {
  return request<AuthResult>('/auth/register', {
    method: 'POST',
    body: input,
    authenticated: false,
  })
}

export function login(input: {
  email: string
  password: string
}): Promise<AuthResult> {
  return request<AuthResult>('/auth/login', {
    method: 'POST',
    body: input,
    authenticated: false,
  })
}

export async function getMe(signal?: AbortSignal): Promise<User> {
  const data = await request<{ user: User }>('/auth/me', { signal })
  return data.user
}

export function updatePatientProfile(input: {
  gender?: 'FEMALE' | 'MALE' | 'SELF_DESCRIBE' | 'PREFER_NOT_TO_SAY' | null
  genderDescription?: string | null
  dateOfBirth?: string | null
}): Promise<{ profile: Pick<User, 'gender' | 'genderDescription' | 'dateOfBirth'> }> {
  return request('/auth/profile', { method: 'PATCH', body: input })
}
