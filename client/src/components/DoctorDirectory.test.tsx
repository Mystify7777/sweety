// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as doctorApi from '../api/doctor.ts'
import { ApiError } from '../api/http.ts'
import DoctorDirectory from './DoctorDirectory.tsx'

type SearchResult = Awaited<ReturnType<typeof doctorApi.searchDoctors>>

function makeDoctor(id: string, professionalName: string): doctorApi.DoctorSummary {
  return {
    id,
    professionalName,
    qualification: 'MBBS, MD',
    issuingCouncil: 'National Medical Commission',
    registrationNumber: `REG-${id}`,
  }
}

function makeAssignment(doctorId: string, status: doctorApi.Assignment['status']): doctorApi.Assignment {
  return {
    id: `assignment-${doctorId}-${status}`,
    status,
    requestedAt: '2026-12-01T00:00:00.000Z',
    respondedAt: null,
    endedAt: null,
    canRespond: false,
    canCancel: false,
    canEnd: false,
    doctor: makeDoctor(doctorId, 'Existing relationship'),
    patientDetailsAvailable: false,
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const noRefresh = async () => true

function searchInput() {
  return screen.getByLabelText('Doctor professional name') as HTMLInputElement
}

/** Types into the box and submits, without waiting on any pending request. */
function submitSearch(text: string) {
  fireEvent.change(searchInput(), { target: { value: text } })
  fireEvent.submit(searchInput().closest('form') as HTMLFormElement)
}

function requestButton(name: string) {
  return screen.getByRole('button', { name: `Request relationship with ${name}` }) as HTMLButtonElement
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('DoctorDirectory: initial loading', () => {
  it('shows skeletons, then lists approved doctors without any search', async () => {
    const pending = deferred<SearchResult>()
    const search = vi.spyOn(doctorApi, 'searchDoctors').mockReturnValue(pending.promise)

    render(<DoctorDirectory assignments={[]} onRequested={noRefresh} />)

    expect(search).toHaveBeenCalledTimes(1)
    expect(search).toHaveBeenCalledWith('', expect.any(AbortSignal))
    expect(screen.getByText('Loading doctors…')).toBeTruthy()
    expect(document.querySelectorAll('.doctor-card-skeleton')).toHaveLength(6)

    await act(async () => pending.resolve({ doctors: [makeDoctor('1', 'Dr. Asha Rao')] }))

    expect(await screen.findByText('Dr. Asha Rao')).toBeTruthy()
    expect(screen.getByText('MBBS, MD')).toBeTruthy()
    expect(screen.getByText('National Medical Commission')).toBeTruthy()
    expect(screen.getByText('REG-1')).toBeTruthy()
    expect(requestButton('Dr. Asha Rao').textContent).toBe('Request relationship')
    expect(document.querySelectorAll('.doctor-card-skeleton')).toHaveLength(0)
  })

  it('keeps Search available while a load is in flight and lets the newer search win', async () => {
    const initial = deferred<SearchResult>()
    const typed = deferred<SearchResult>()
    const search = vi
      .spyOn(doctorApi, 'searchDoctors')
      .mockReturnValueOnce(initial.promise)
      .mockReturnValueOnce(typed.promise)

    render(<DoctorDirectory assignments={[]} onRequested={noRefresh} />)

    const searchButton = screen.getByRole('button', { name: 'Search' }) as HTMLButtonElement
    expect(searchButton.disabled).toBe(false)

    submitSearch('rao')
    expect(search).toHaveBeenCalledTimes(2)
    expect((search.mock.calls[0][1] as AbortSignal).aborted).toBe(true)

    await act(async () => typed.resolve({ doctors: [makeDoctor('2', 'Dr. Rao')] }))
    await act(async () => initial.resolve({ doctors: [makeDoctor('1', 'Dr. Everyone')] }))

    expect(await screen.findByText('Dr. Rao')).toBeTruthy()
    expect(screen.queryByText('Dr. Everyone')).toBeNull()
  })
})

describe('DoctorDirectory: empty and failed states', () => {
  it('distinguishes "no approved doctors" from "no matching doctors"', async () => {
    const search = vi.spyOn(doctorApi, 'searchDoctors').mockResolvedValueOnce({ doctors: [] })
    render(<DoctorDirectory assignments={[]} onRequested={noRefresh} />)

    expect(await screen.findByText('No approved doctors available')).toBeTruthy()
    expect(screen.queryByText('No matching doctors')).toBeNull()

    search.mockResolvedValueOnce({ doctors: [] })
    await userEvent.type(searchInput(), 'nobody')
    await userEvent.click(screen.getByRole('button', { name: 'Search' }))

    expect(await screen.findByText('No matching doctors')).toBeTruthy()
    expect(screen.getByText(/nobody/)).toBeTruthy()
    expect(screen.queryByText('No approved doctors available')).toBeNull()
  })

  it('shows "Search failed" with the server message when the request fails', async () => {
    vi.spyOn(doctorApi, 'searchDoctors').mockRejectedValueOnce(new ApiError(500, 'The server had a problem. Please try again.'))
    render(<DoctorDirectory assignments={[]} onRequested={noRefresh} />)

    expect(await screen.findByText('Search failed')).toBeTruthy()
    expect(screen.getByText('The server had a problem. Please try again.')).toBeTruthy()
    expect(screen.queryByText('No approved doctors available')).toBeNull()
  })

  it.each([
    ['an object without doctors', {}],
    ['doctors that is not an array', { doctors: 'nope' }],
    ['a null doctors list', { doctors: null }],
    ['a null body', null],
  ])('treats %s as a failed search instead of crashing', async (_label, body) => {
    vi.spyOn(doctorApi, 'searchDoctors').mockResolvedValueOnce(body as unknown as SearchResult)
    render(<DoctorDirectory assignments={[]} onRequested={noRefresh} />)

    expect(await screen.findByText('Search failed')).toBeTruthy()
    expect(screen.getByText('The server returned an unexpected response. Please try again.')).toBeTruthy()
  })

  it('rejects a one-character search locally without calling the API', async () => {
    const search = vi.spyOn(doctorApi, 'searchDoctors').mockResolvedValue({ doctors: [] })
    render(<DoctorDirectory assignments={[]} onRequested={noRefresh} />)
    await screen.findByText('No approved doctors available')

    await userEvent.type(searchInput(), 'a')
    await userEvent.click(screen.getByRole('button', { name: 'Search' }))

    expect(screen.getByRole('alert').textContent).toMatch(/at least 2 characters/)
    expect(search).toHaveBeenCalledTimes(1)
  })
})

describe('DoctorDirectory: retry', () => {
  it('retries the same query after a failure and recovers', async () => {
    const search = vi
      .spyOn(doctorApi, 'searchDoctors')
      .mockResolvedValueOnce({ doctors: [makeDoctor('1', 'Dr. Asha Rao')] })
      .mockRejectedValueOnce(new ApiError(0, 'Unable to reach the server. Check your connection and try again.'))
      .mockResolvedValueOnce({ doctors: [makeDoctor('2', 'Dr. Rao Kumar')] })
    render(<DoctorDirectory assignments={[]} onRequested={noRefresh} />)
    await screen.findByText('Dr. Asha Rao')

    await userEvent.type(searchInput(), 'rao')
    await userEvent.click(screen.getByRole('button', { name: 'Search' }))
    expect(await screen.findByText('Search failed')).toBeTruthy()

    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))

    expect(await screen.findByText('Dr. Rao Kumar')).toBeTruthy()
    expect(screen.queryByText('Search failed')).toBeNull()
    expect(search).toHaveBeenCalledTimes(3)
    expect(search.mock.calls[2][0]).toBe('rao')
  })
})

describe('DoctorDirectory: out-of-order responses', () => {
  it('ignores an older success that arrives after a newer one', async () => {
    const older = deferred<SearchResult>()
    const newer = deferred<SearchResult>()
    vi.spyOn(doctorApi, 'searchDoctors')
      .mockResolvedValueOnce({ doctors: [] })
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise)
    render(<DoctorDirectory assignments={[]} onRequested={noRefresh} />)
    await screen.findByText('No approved doctors available')

    submitSearch('old')
    submitSearch('new')
    await act(async () => newer.resolve({ doctors: [makeDoctor('2', 'Dr. New')] }))
    await act(async () => older.resolve({ doctors: [makeDoctor('1', 'Dr. Old')] }))

    expect(await screen.findByText('Dr. New')).toBeTruthy()
    expect(screen.queryByText('Dr. Old')).toBeNull()
  })

  it('ignores an older failure that arrives after a newer success', async () => {
    const older = deferred<SearchResult>()
    const newer = deferred<SearchResult>()
    vi.spyOn(doctorApi, 'searchDoctors')
      .mockResolvedValueOnce({ doctors: [] })
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise)
    render(<DoctorDirectory assignments={[]} onRequested={noRefresh} />)
    await screen.findByText('No approved doctors available')

    submitSearch('old')
    submitSearch('new')
    await act(async () => newer.resolve({ doctors: [makeDoctor('2', 'Dr. New')] }))
    await act(async () => older.reject(new ApiError(500, 'late failure')))

    expect(await screen.findByText('Dr. New')).toBeTruthy()
    expect(screen.queryByText('Search failed')).toBeNull()
  })

  it('aborts the superseded request and does not treat the abort as a failure', async () => {
    const older = deferred<SearchResult>()
    const newer = deferred<SearchResult>()
    const search = vi
      .spyOn(doctorApi, 'searchDoctors')
      .mockResolvedValueOnce({ doctors: [] })
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise)
    render(<DoctorDirectory assignments={[]} onRequested={noRefresh} />)
    await screen.findByText('No approved doctors available')

    submitSearch('old')
    submitSearch('new')
    expect((search.mock.calls[1][1] as AbortSignal).aborted).toBe(true)
    expect((search.mock.calls[2][1] as AbortSignal).aborted).toBe(false)

    await act(async () => older.reject(new DOMException('Aborted', 'AbortError')))
    await act(async () => newer.resolve({ doctors: [makeDoctor('2', 'Dr. New')] }))

    expect(await screen.findByText('Dr. New')).toBeTruthy()
    expect(screen.queryByText('Search failed')).toBeNull()
  })
})

describe('DoctorDirectory: relationship requests', () => {
  async function renderWithDoctor(onRequested: () => Promise<boolean> = noRefresh) {
    vi.spyOn(doctorApi, 'searchDoctors').mockResolvedValue({ doctors: [makeDoctor('1', 'Dr. Asha Rao')] })
    render(<DoctorDirectory assignments={[]} onRequested={onRequested} />)
    await screen.findByText('Dr. Asha Rao')
  }

  it('sends one request for repeated clicks, then refreshes relationship status', async () => {
    const posted = deferred<{ assignment: { id: string } }>()
    const create = vi.spyOn(doctorApi, 'createPatientRequest').mockReturnValue(posted.promise)
    const onRequested = vi.fn(async () => true)
    await renderWithDoctor(onRequested)
    const button = requestButton('Dr. Asha Rao')

    fireEvent.click(button)
    fireEvent.click(button)
    fireEvent.click(button)

    expect(create).toHaveBeenCalledTimes(1)
    expect(create).toHaveBeenCalledWith('1')
    await waitFor(() => expect(button.disabled).toBe(true))
    expect(button.textContent).toBe('Sending…')
    expect(onRequested).not.toHaveBeenCalled()

    await act(async () => posted.resolve({ assignment: { id: 'a1' } }))

    await waitFor(() => expect(onRequested).toHaveBeenCalledTimes(1))
    expect(await screen.findByText('Request sent to Dr. Asha Rao.')).toBeTruthy()
    expect(create).toHaveBeenCalledTimes(1)
  })

  it('guards against clicks that land before the button re-renders as disabled', async () => {
    const posted = deferred<{ assignment: { id: string } }>()
    const create = vi.spyOn(doctorApi, 'createPatientRequest').mockReturnValue(posted.promise)
    await renderWithDoctor()
    const button = requestButton('Dr. Asha Rao')

    // One batch: React cannot re-render (and disable the button) between clicks.
    act(() => {
      button.click()
      button.click()
      button.click()
    })

    expect(create).toHaveBeenCalledTimes(1)
    await act(async () => posted.resolve({ assignment: { id: 'a1' } }))
    expect(await screen.findByText('Request sent to Dr. Asha Rao.')).toBeTruthy()
  })

  it('re-enables the button and shows the error when a request fails', async () => {
    const create = vi
      .spyOn(doctorApi, 'createPatientRequest')
      .mockRejectedValueOnce(new ApiError(409, 'A request for this doctor and patient is already pending.'))
    const onRequested = vi.fn(async () => true)
    await renderWithDoctor(onRequested)
    const button = requestButton('Dr. Asha Rao')

    await userEvent.click(button)

    expect((await screen.findByRole('alert')).textContent).toMatch(/already pending/)
    expect(button.disabled).toBe(false)
    expect(onRequested).not.toHaveBeenCalled()

    create.mockResolvedValueOnce({ assignment: { id: 'a1' } })
    await userEvent.click(button)

    expect(await screen.findByText('Request sent to Dr. Asha Rao.')).toBeTruthy()
    expect(create).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('keeps reporting success when the follow-up refresh fails', async () => {
    vi.spyOn(doctorApi, 'createPatientRequest').mockResolvedValue({ assignment: { id: 'a1' } })
    const onRequested = vi.fn(async () => false)
    await renderWithDoctor(onRequested)

    await userEvent.click(requestButton('Dr. Asha Rao'))

    const status = await screen.findByRole('status')
    expect(status.textContent).toMatch(/Request sent to Dr\. Asha Rao\./)
    expect(status.textContent).toMatch(/could not be refreshed/)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(onRequested).toHaveBeenCalledTimes(1)
    const pendingButton = screen.getByRole('button', { name: 'Request pending' }) as HTMLButtonElement
    expect(pendingButton.disabled).toBe(true)

    await userEvent.click(pendingButton)
    expect(doctorApi.createPatientRequest).toHaveBeenCalledTimes(1)
  })
})

describe('DoctorDirectory: existing relationships', () => {
  it('disables the button for pending and active doctors only', async () => {
    vi.spyOn(doctorApi, 'searchDoctors').mockResolvedValue({
      doctors: [
        makeDoctor('1', 'Dr. Pending'),
        makeDoctor('2', 'Dr. Active'),
        makeDoctor('3', 'Dr. Rejected'),
        makeDoctor('4', 'Dr. Ended'),
        makeDoctor('5', 'Dr. New'),
      ],
    })
    const assignments = [
      makeAssignment('1', 'PENDING'),
      makeAssignment('2', 'ACTIVE'),
      makeAssignment('3', 'REJECTED'),
      makeAssignment('4', 'ENDED'),
    ]
    render(<DoctorDirectory assignments={assignments} onRequested={noRefresh} />)
    await screen.findByText('Dr. Pending')

    const pending = screen.getByRole('button', { name: 'Request pending' }) as HTMLButtonElement
    const active = screen.getByRole('button', { name: 'Relationship active' }) as HTMLButtonElement
    expect(pending.disabled).toBe(true)
    expect(active.disabled).toBe(true)
    expect(requestButton('Dr. Rejected').disabled).toBe(false)
    expect(requestButton('Dr. Ended').disabled).toBe(false)
    expect(requestButton('Dr. New').disabled).toBe(false)
  })

  it('updates a card when the parent supplies refreshed assignments', async () => {
    vi.spyOn(doctorApi, 'searchDoctors').mockResolvedValue({ doctors: [makeDoctor('1', 'Dr. Asha Rao')] })
    const { rerender } = render(<DoctorDirectory assignments={[]} onRequested={noRefresh} />)
    await screen.findByText('Dr. Asha Rao')
    expect(requestButton('Dr. Asha Rao').disabled).toBe(false)

    rerender(<DoctorDirectory assignments={[makeAssignment('1', 'PENDING')]} onRequested={noRefresh} />)

    expect((screen.getByRole('button', { name: 'Request pending' }) as HTMLButtonElement).disabled).toBe(true)
  })
})
