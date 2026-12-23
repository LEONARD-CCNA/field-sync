/** What the app and the server agree on. */

export const FIELDS = ['title', 'place', 'date', 'status', 'notes'] as const
export type Field = (typeof FIELDS)[number]
export type Values = Record<Field, string>

const LONGEST: Record<Field, number> = { title: 120, place: 120, date: 10, status: 10, notes: 5000 }
export const STATUSES = ['planned', 'done', 'follow up'] as const

export const EMPTY: Values = { title: '', place: '', date: '', status: 'planned', notes: '' }

/** What is wrong with a value, in words, or null. */
export function problem(field: Field, value: unknown): string | null {
  if (typeof value !== 'string') return `The ${field} has to be text.`
  if (value.length > LONGEST[field]) return `Keep the ${field} to ${LONGEST[field]} characters.`
  if (field === 'title' && !value.trim()) return 'Give the visit a title.'
  if (field === 'date' && value && !/^\d{4}-\d{2}-\d{2}$/.test(value)) return 'The date has to be like 2027-01-31.'
  if (field === 'status' && !STATUSES.includes(value as never)) return `The status has to be ${STATUSES.join(', ')}.`
  return null
}

/**
 * A visit as the server has it. Every change to anything gets the next number, and each field remembers the number of
 * its last change. Clocks are only for showing: a phone's clock can be wrong by hours, so nothing is decided by them.
 */
export interface Visit {
  id: string
  number: number
  values: Values
  changed: Record<Field, number>
  /** Who wrote each field last, so that a conflict names the right person. */
  wrote: Record<Field, { by: string; at: number }>
  deleted: boolean
  by: string
  at: number
}

/** What someone did to one visit on their own device. */
export interface Change {
  /** Made on the device. A change that is sent twice, because the answer got lost, is only carried out once. */
  id: string
  visit: string
  set: Partial<Values>
  /** For each field in `set`, the number it had when the person changed it. 0 for a new visit. */
  seen: Partial<Record<Field, number>>
  /** true to delete, false to bring a deleted visit back. */
  delete?: boolean
  /** The number of the whole visit when the person deleted it. */
  seenVisit?: number
}

export interface Outcome {
  change: string
  /** Fields that someone else had changed in the meantime. They were left as they are, and the rest was carried out. */
  conflicts: Field[]
  /** The visit was deleted by someone while this person changed it, or changed while this person deleted it. */
  clash?: 'deleted' | 'changed'
  /** The change made no sense, and never will. */
  refused?: string
  /**
   * What someone has seen who typed on after this change: the number of each field in it as it stood when the change was
   * carried out, and of the whole visit just before and just after.
   */
  seen: Partial<Record<Field, number>>
  before: number
  after: number
  /** As it is now, which can be later than this change if the first answer got lost. */
  visit: Visit | null
}

export interface SyncRequest {
  since: number
  changes: Change[]
}

export interface SyncAnswer {
  outcomes: Outcome[]
  /** Visits that changed after `since`, oldest change first. */
  visits: Visit[]
  upTo: number
  /** There are more to fetch. */
  more: boolean
}
