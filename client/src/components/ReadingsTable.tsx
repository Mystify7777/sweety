import { useState } from 'react'
import type { Reading } from '../api/types.ts'
import { formatDisplayDate } from '../lib/dates.ts'
import { SLOT_LABELS } from '../lib/readings.ts'

interface ReadingsTableProps {
  readings: Reading[]
  busyId: string | null
  onEdit: (reading: Reading) => void
  onDelete: (reading: Reading) => void
}

export default function ReadingsTable({ readings, busyId, onEdit, onDelete }: ReadingsTableProps) {
  // Deleting is destructive, so it takes a second click on the same row.
  const [confirmingId, setConfirmingId] = useState<string | null>(null)

  return (
    <table className="readings-table">
      <thead>
        <tr>
          <th scope="col">Date</th>
          <th scope="col">Time of day</th>
          <th scope="col">Glucose</th>
          <th scope="col">
            <span className="visually-hidden">Actions</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {readings.map((reading) => {
          const confirming = confirmingId === reading.id
          const busy = busyId === reading.id

          return (
            <tr key={reading.id}>
              <td data-label="Date" className="mono">
                {formatDisplayDate(reading.date)}
              </td>
              <td data-label="Time of day">{SLOT_LABELS[reading.slot]}</td>
              <td data-label="Glucose" className="mono">
                <span>
                  <strong>{reading.value}</strong> <span className="unit">mg/dL</span>
                </span>
              </td>
              <td className="row-actions">
                {confirming ? (
                  <>
                    <button
                      type="button"
                      className="danger"
                      disabled={busy}
                      onClick={() => {
                        setConfirmingId(null)
                        onDelete(reading)
                      }}
                    >
                      Confirm delete
                    </button>
                    <button type="button" onClick={() => setConfirmingId(null)}>
                      Keep
                    </button>
                  </>
                ) : (
                  <>
                    <button type="button" disabled={busy} onClick={() => onEdit(reading)}>
                      Edit
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setConfirmingId(reading.id)}
                    >
                      Delete
                    </button>
                  </>
                )}
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}
