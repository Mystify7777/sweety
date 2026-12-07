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
