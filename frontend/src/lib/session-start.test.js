import { describe, it, expect } from 'vitest'
import { buildSessionEntries, plannedConfigOf, builtOutOfProgression } from './session-start.js'
import { readSession } from './progression.js'
import { isWarmupRow } from './workout-model.js'

// The session builder used by the live start and by "log a past workout".
describe('buildSessionEntries', () => {
  const st = { unit: 'kg', workouts: [], exWeights: {}, routines: [] }

  it('ramps the warm-ups on the exercise’s own increment, not the unit default', () => {
    const r = { id: 'r', prog: 'off', ex: [{ id: '0025', sets: 3, reps: 5, weight: 60, inc: 1.25, warmupSets: 2 }] }
    const entries = buildSessionEntries(st, r)
    const warm = entries[0].sets.filter(isWarmupRow).map(s => s.w)
    expect(warm).toHaveLength(2)
    for (const w of warm) expect(Math.round(w / 1.25 * 1000) / 1000 % 1).toBe(0)   // a multiple of 1.25
    expect(entries[0].sets.filter(s => !isWarmupRow(s)).every(s => s.w === 60)).toBe(true)
  })

  it('keeps the unit default for timed exercises, whose inc is seconds', () => {
    const r = { id: 'r', prog: 'off', ex: [{ id: '0025', mode: 'time', sets: 2, sec: 30, inc: 10, weight: 0 }] }
    const entries = buildSessionEntries(st, r)
    expect(entries[0].sets.every(s => s.sec === 30)).toBe(true)
  })

  it('persists the effective deload target so completing the opened rows reads as a hit', () => {
    const cfg = { id: '0025', sets: 3, reps: 8, weight: 60, prog: 'linear' }
    const st = {
      unit: 'kg', exWeights: {}, routines: [],
      workouts: [1, 2, 3].map((n) => ({
        d: `2026-01-0${n}`, routineIds: ['r'],
        entries: [{
          id: cfg.id,
          target: { sets: 3, reps: 8, weight: 60 },
          sets: [6, 6, 6].map(r => ({ w: 60, r, done: true }))
        }]
      }))
    }
    const r = { id: 'r', prog: 'linear', ex: [cfg] }
    const entries = buildSessionEntries(st, r)
    const entry = entries[0]
    const work = entry.sets.filter(s => !isWarmupRow(s))

    expect(entry.plan.kind).toBe('deload')
    expect(entry.target).toMatchObject({ reps: entry.plan.reps, weight: entry.plan.weight })
    expect(readSession({ ...entry, sets: entry.sets.map(s => ({ ...s, done: true })) }, cfg).ok).toBe(true)
    expect(work.every(s => s.r === entry.target.reps && s.w === entry.target.weight)).toBe(true)
  })

  // The same invariant for every other way a loaded rep policy opens a session: what the rows
  // say is the target the session is judged by, so doing exactly what is on the screen is a hit.
  // Linear and Greyskull used to open at last session's reps while the stamped target kept the
  // plan's, so a routine edited from 15 to 10 opened at 15 and read 15 ≥ 10 as a hit forever.
  const history = (reps, extra = {}) => ({
    unit: 'kg', exWeights: {}, routines: [],
    workouts: [{ d: '2026-01-01', routineIds: ['r'], entries: [{ id: '0025', target: { sets: 2, reps: 15, weight: 40 }, sets: reps.map(r => ({ w: 40, r, done: true })) }] }],
    ...extra,
  })
  // Greyskull has no hold: one failure resets it, so its miss case is a (non-Epley) deload.
  for (const [prog, kind, reps] of [['linear', 'up', [15, 15]], ['linear', 'hold', [15, 9]], ['greyskull', 'up', [15, 15]], ['greyskull', 'deload', [15, 9]]]) {
    it(`opens ${prog} ${kind} at the plan's reps, and completing the rows reads as a hit`, () => {
      const cfg = { id: '0025', sets: 2, reps: 10, weight: 40, prog }
      const [entry] = buildSessionEntries(history(reps), { id: 'r', prog, ex: [cfg] })
      const work = entry.sets.filter(s => !isWarmupRow(s))
      expect(entry.plan.kind).toBe(kind)
      expect(entry.target.reps).toBe(10)
      expect(work.map(s => s.r)).toEqual([10, 10])
      expect(work.every(s => s.r === entry.target.reps && s.w === entry.target.weight)).toBe(true)
      expect(readSession({ ...entry, sets: entry.sets.map(s => ({ ...s, done: true })) }, cfg).ok).toBe(true)
    })
  }

  it('carries last session\'s reps instead when the profile starts from the last session', () => {
    const cfg = { id: '0025', sets: 2, reps: 10, weight: 40, prog: 'linear' }
    const [entry] = buildSessionEntries(history([15, 15], { startFrom: 'last' }), { id: 'r', prog: 'linear', ex: [cfg] })
    expect(entry.sets.map(s => [s.w, s.r])).toEqual([[42.5, 15], [42.5, 15]])
    expect(entry.target.reps).toBe(10)
    // …and marks the entry, so the workout card can say where the 15 came from.
    expect(entry.carried).toBe(true)
    expect(buildSessionEntries(history([15, 15]), { id: 'r', prog: 'linear', ex: [cfg] })[0].carried).toBeUndefined()
    expect(buildSessionEntries(history([10, 10], { startFrom: 'last' }), { id: 'r', prog: 'linear', ex: [cfg] })[0].carried).toBeUndefined()
  })

  it('warms up at the plan\'s reps, not at last session\'s', () => {
    const cfg = { id: '0025', sets: 2, reps: 10, weight: 40, warmupSets: 1 }
    const [entry] = buildSessionEntries(history([15, 15]), { id: 'r', prog: 'linear', ex: [cfg] })
    expect(entry.sets.map(s => [isWarmupRow(s) ? 'warm' : 'work', s.r])).toEqual([['warm', 10], ['work', 10], ['work', 10]])
  })

  it('re-ramps a progressed barbell lift\'s warm-up from the bar, not from half the weight', () => {
    const lb = { unit: 'lb', exWeights: {}, routines: [], workouts: [{ d: '2026-01-01', routineIds: ['r'], entries: [{ id: '0025', target: { sets: 2, reps: 10, weight: 50 }, sets: [10, 10].map(r => ({ w: 50, r, done: true })) }] }] }
    const cfg = { id: '0025', sets: 2, reps: 10, weight: 50, prog: 'linear', warmupSets: 1 }
    const [entry] = buildSessionEntries(lb, { id: 'r', prog: 'linear', ex: [cfg] })
    expect(entry.plan.weight).toBe(55)
    expect(entry.sets.map(s => s.w)).toEqual([45, 55, 55])
    const [noBar] = buildSessionEntries({ ...lb, barWeights: { '0025': 0 } }, { id: 'r', prog: 'linear', ex: [cfg] })
    expect(noBar.sets.map(s => s.w)).toEqual([25, 55, 55])
  })

  it('splits the plan\'s reps evenly per side', () => {
    const cfg = { id: '0025', sets: 1, reps: 16, weight: 20, side: true, prog: 'linear' }
    const side = (w, r) => ({ w, r, done: true })
    const st = {
      unit: 'kg', exWeights: {}, routines: [],
      workouts: [{ d: '2026-01-01', routineIds: ['r'], entries: [{ id: '0025', target: { sets: 1, reps: 10, weight: 20, side: true }, sets: [
        { w: 22.5, r: 10, done: true, sides: { L: side(22.5, 5), R: side(20, 5) } },
      ] }] }],
    }
    const [entry] = buildSessionEntries(st, { id: 'r', ex: [cfg] })
    const row = entry.sets[0]
    expect(entry.plan.kind).toBe('up')
    expect([row.sides.L.r, row.sides.R.r]).toEqual([8, 8])
    expect(row.r).toBe(entry.target.reps)
  })

  it('stamps what the routine asked for on every entry, apart from the target it progressed', () => {
    const cfg = { id: '0025', sets: 2, reps: 10, weight: 40, prog: 'linear' }
    const [entry] = buildSessionEntries(history([15, 15]), { id: 'r', prog: 'linear', ex: [cfg] })
    expect(entry.planned).toEqual({ sets: 2, reps: 10, weight: 40 })
    expect(entry.target.weight).toBe(42.5)
  })

  it('opens an edited plan at its new numbers, and completing them reads as a hit', () => {
    const st = history([15, 15])
    st.workouts[0].entries[0].planned = { sets: 2, reps: 15, weight: 40 }
    const cfg = { id: '0025', sets: 3, reps: 10, weight: 40, prog: 'linear' }
    const [entry] = buildSessionEntries(st, { id: 'r', prog: 'linear', ex: [cfg] })
    const work = entry.sets.filter(s => !isWarmupRow(s))
    expect(entry.plan.kind).toBe('hold')
    expect(work.map(s => [s.w, s.r])).toEqual([[40, 10], [40, 10], [40, 10]])
    expect(entry.target).toMatchObject({ sets: 3, reps: 10, weight: 40 })
    expect(readSession({ ...entry, sets: entry.sets.map(s => ({ ...s, done: true })) }, cfg).ok).toBe(true)
  })

  // A session trained at a different weight in each set (a top set and lighter ones after it) is
  // the shape the lifter chose. Progression used to stamp one number on every row, so 60/55/50
  // came back as 60/60/60 and the lighter sets had to be typed in again every session.
  // Settings → "Weights start from: Your last session, set by set" (weightsFrom 'last'). The
  // lifter picks every load by hand and wants exactly those numbers back next time: a clean
  // session must not be raised, and a ramp must not flatten into its heaviest set.
  describe('weights from the last session, set by set', () => {
    const last = (weights, reps, extra = {}) => ({
      unit: 'lb', exWeights: {}, routines: [], weightsFrom: 'last', ...extra,
      workouts: [{ d: '2026-11-29', routineIds: ['r'], entries: [{ id: '0043', target: { sets: weights.length, reps: 5, weight: Math.max(...weights) }, sets: weights.map((w, i) => ({ w, r: reps[i], done: true })) }] }],
    })
    const cfg = { id: '0043', sets: 5, reps: 5 }
    const work = entry => entry.sets.filter(s => !isWarmupRow(s))

    it('reopens a hit session at the very same per-set weights, not raised', () => {
      const [entry] = buildSessionEntries(last([85, 95, 95, 115, 115], [5, 5, 5, 5, 5]), { id: 'r', ex: [cfg] })
      expect(work(entry).map(s => s.w)).toEqual([85, 95, 95, 115, 115])
      expect(entry.target.weight).toBeUndefined()   // no prescription moved the routine's target
    })

    it('takes the reps from the plan, not from last time', () => {
      const [entry] = buildSessionEntries(last([80, 80], [15, 15]), { id: 'r', ex: [{ id: '0043', sets: 2, reps: 12 }] })
      expect(work(entry).map(s => [s.w, s.r])).toEqual([[80, 12], [80, 12]])
    })

    it('progresses as before when the profile never chose', () => {
      const st = last([115, 115, 115, 115, 115], [5, 5, 5, 5, 5], { weightsFrom: undefined })
      const [entry] = buildSessionEntries(st, { id: 'r', prog: 'linear', ex: [cfg] })
      expect(entry.plan.kind).toBe('up')
      expect(work(entry).every(s => s.w > 115)).toBe(true)
    })

    it('still opens an excluded (deload) routine at its own numbers', () => {
      const [entry] = buildSessionEntries(last([115, 115], [5, 5]), { id: 'r', excludeFromProgression: true, ex: [{ id: '0043', sets: 2, reps: 5, weight: 60 }] })
      expect(work(entry).map(s => s.w)).toEqual([60, 60])
    })
  })

  describe('keeps each set\'s own weight from last time', () => {
    const shaped = (weights, reps, id = '0025', sets = weights.length) => ({
      unit: 'kg', exWeights: {}, routines: [],
      workouts: [{ d: '2026-01-01', routineIds: ['r'], entries: [{ id, target: { sets, reps: 10, weight: weights[0] }, sets: weights.map((w, i) => ({ w, r: reps[i], done: true })) }] }],
    })
    const work = entry => entry.sets.filter(s => !isWarmupRow(s))

    it('holds every set at its own weight after a missed rep', () => {
      const cfg = { id: '0025', sets: 3, reps: 10, weight: 60, prog: 'linear' }
      const [entry] = buildSessionEntries(shaped([60, 55, 50], [10, 10, 8]), { id: 'r', prog: 'linear', ex: [cfg] })
      expect(entry.plan.kind).toBe('hold')
      expect(work(entry).map(s => s.w)).toEqual([60, 55, 50])
    })

    it('moves every set by the same step when the lift progresses', () => {
      const cfg = { id: '0025', sets: 3, reps: 10, weight: 60, prog: 'linear' }
      const [entry] = buildSessionEntries(shaped([60, 55, 50], [10, 10, 10]), { id: 'r', prog: 'linear', ex: [cfg] })
      expect(entry.plan.kind).toBe('up')
      expect(work(entry).map(s => s.w)).toEqual([62.5, 57.5, 52.5])
      // The heaviest set is still the target, so doing what is on the screen reads as a hit.
      expect(Math.max(...work(entry).map(s => s.w))).toBe(entry.target.weight)
      expect(readSession({ ...entry, sets: entry.sets.map(s => ({ ...s, done: true })) }, cfg).ok).toBe(true)
    })

    it('keeps the order the sets were in, whichever set was heaviest', () => {
      const cfg = { id: '0025', sets: 3, reps: 10, weight: 50, prog: 'linear' }
      const [entry] = buildSessionEntries(shaped([50, 55, 60], [10, 10, 8]), { id: 'r', prog: 'linear', ex: [cfg] })
      expect(work(entry).map(s => s.w)).toEqual([50, 55, 60])
    })

    it('reads an assisted exercise from its lightest assistance, the load progression tracks', () => {
      const cfg = { id: '0017', sets: 2, reps: 10, weight: 30, prog: 'linear' }
      const [entry] = buildSessionEntries(shaped([30, 40], [10, 8], '0017'), { id: 'r', prog: 'linear', ex: [cfg] })
      expect(entry.plan.kind).toBe('hold')
      expect(work(entry).map(s => s.w)).toEqual([30, 40])
    })

    it('cuts every set to the deload weight: a lighter set cut by the same amount could land under the bar', () => {
      const cfg = { id: '0025', sets: 3, reps: 10, weight: 60, prog: 'greyskull' }
      const [entry] = buildSessionEntries(shaped([60, 40, 20], [10, 10, 5]), { id: 'r', prog: 'greyskull', ex: [cfg] })
      expect(entry.plan.kind).toBe('deload')
      expect(new Set(work(entry).map(s => s.w))).toEqual(new Set([entry.plan.weight]))
    })

    it('raises onto the dumbbells you own: one bell for every set rather than one nobody has', () => {
      const cfg = { id: '0294', sets: 2, reps: 10, weight: 15, prog: 'linear' }
      const st = { ...shaped([15, 12.5], [10, 10], '0294'), dumbbells: { kg: { weights: [10, 12.5, 15, 20, 25], _ts: 1 } } }
      const [up] = buildSessionEntries(st, { id: 'r', prog: 'linear', ex: [cfg] })
      expect(up.plan.weight).toBe(20)
      expect(work(up).map(s => s.w)).toEqual([20, 20])
      // Held, both bells are ones you own already.
      const held = { ...shaped([15, 12.5], [10, 8], '0294'), dumbbells: st.dumbbells }
      expect(work(buildSessionEntries(held, { id: 'r', prog: 'linear', ex: [cfg] })[0]).map(s => s.w)).toEqual([15, 12.5])
    })

    it('builds back-off sets from the prescribed top set, not from last session\'s first set', () => {
      const cfg = { id: '0025', sets: 3, reps: 10, weight: 50, prog: 'linear', backoff: true }
      const [entry] = buildSessionEntries(shaped([50, 55, 60], [10, 10, 8]), { id: 'r', prog: 'linear', ex: [cfg] })
      expect(work(entry)[0].w).toBe(entry.plan.weight)
    })

    it('a set with no load keeps none, and an extra set beyond the plan does not move the rest', () => {
      const cfg = { id: '0025', sets: 2, reps: 10, weight: 20, prog: 'linear' }
      expect(work(buildSessionEntries(shaped([20, 0], [10, 10]), { id: 'r', prog: 'linear', ex: [cfg] })[0]).map(s => s.w)).toEqual([22.5, 0])
      // Planned 3: an unticked 60 makes 55 the load progression reads; the done rows the session
      // seeds from (55/50 and a bonus 70) do not end at it, so it is one weight as before.
      const st = shaped([60, 55, 50, 70], [10, 10, 10, 10], '0025', 3)
      st.workouts[0].entries[0].sets[0].done = false
      const [entry] = buildSessionEntries(st, { id: 'r', prog: 'linear', ex: [{ id: '0025', sets: 3, reps: 10, weight: 60, prog: 'linear' }] })
      expect(new Set(work(entry).map(s => s.w)).size).toBe(1)
    })

    it('keeps a per-side asymmetry as logged', () => {
      const cfg = { id: '0025', sets: 1, reps: 10, weight: 20, side: true, prog: 'linear' }
      const side = (w, r) => ({ w, r, done: true })
      const st = {
        unit: 'kg', exWeights: {}, routines: [],
        workouts: [{ d: '2026-01-01', routineIds: ['r'], entries: [{ id: '0025', target: { sets: 1, reps: 10, weight: 22.5, side: true }, sets: [
          { w: 22.5, r: 10, done: true, sides: { L: side(22.5, 5), R: side(20, 5) } },
        ] }] }],
      }
      const [entry] = buildSessionEntries(st, { id: 'r', ex: [cfg] })
      expect(entry.plan.kind).toBe('up')
      expect([entry.sets[0].sides.L.w, entry.sets[0].sides.R.w]).toEqual([25, 22.5])
    })
  })

  it('returns a bare array — no { entries, excluded } wrapper', () => {
    const r = { id: 'r', prog: 'off', ex: [{ id: '0025', sets: 3, reps: 5, weight: 60 }] }
    const out = buildSessionEntries(st, r)
    expect(Array.isArray(out)).toBe(true)
    expect(out).toHaveLength(1)
  })

  it('stamps noProg + plan.kind "off" on every entry of an excluded routine, and neither on a normal one', () => {
    const ex = [{ id: '0025', sets: 3, reps: 5, weight: 60 }, { id: '0031', sets: 3, reps: 8, weight: 40 }]
    const excluded = buildSessionEntries(st, { id: 'rehab', excludeFromProgression: true, ex })
    expect(excluded.every(e => e.noProg === true)).toBe(true)
    expect(excluded.every(e => e.plan.kind === 'off')).toBe(true)

    const normal = buildSessionEntries(st, { id: 'r', prog: 'off', ex })
    expect(normal.every(e => e.noProg === undefined)).toBe(true)
  })

  it('does not stamp rid — that is the merge helper’s job', () => {
    const r = { id: 'r', prog: 'off', ex: [{ id: '0025', sets: 3, reps: 5, weight: 60 }] }
    expect(buildSessionEntries(st, r)[0].rid).toBeUndefined()
  })
})

// The mid-session settings sheet edits the plan, so it opens at the plan's sets and reps and at
// today's weight — never at a prescription's aim, climb or added set (#275).
describe('plannedConfigOf', () => {
  it('puts the plan\'s sets, reps and range back in place of today\'s', () => {
    const entry = {
      target: { id: '0025', mode: 'reps', sets: 3, reps: 9, repsMin: 8, weight: 42.5, prog: 'double' },
      planned: { sets: 3, reps: 12, repsMin: 8, weight: 40 },
    }
    expect(plannedConfigOf(entry)).toEqual({ id: '0025', mode: 'reps', sets: 3, reps: 12, repsMin: 8, weight: 42.5, prog: 'double' })
  })

  it('drops a bottom the plan does not have, and takes a hold\'s seconds', () => {
    expect(plannedConfigOf({ target: { sets: 3, reps: 13, repsMin: 10, weight: 0 }, planned: { sets: 2, reps: 10, weight: 0 } }))
      .toEqual({ sets: 2, reps: 10, weight: 0 })
    expect(plannedConfigOf({ target: { mode: 'time', sets: 2, sec: 50, weight: 0 }, planned: { sets: 2, sec: 45, weight: 0 } }).sec).toBe(45)
  })

  it('opens an entry built before plans were stamped at its target', () => {
    const target = { sets: 2, reps: 8, weight: 60 }
    expect(plannedConfigOf({ target })).toEqual(target)
    expect(plannedConfigOf({ target })).not.toBe(target)
  })
})

// An exercise's ⋯ menu sets `noProg` by hand; a deload or rehab routine freezes it onto its
// exercises. Only the second is rebuilt without a prescription.
describe('builtOutOfProgression', () => {
  const deload = { id: 'd', excludeFromProgression: true }
  const main = { id: 'm' }

  it('is an exercise of a routine kept out of progression', () => {
    expect(builtOutOfProgression({ noProg: true, rid: 'd' }, deload)).toBe(true)
  })

  it('is not an exercise kept out by hand in a routine that counts', () => {
    expect(builtOutOfProgression({ noProg: true, rid: 'm' }, main)).toBe(false)
  })

  it('is not an exercise with no routine, nor one that was never kept out', () => {
    expect(builtOutOfProgression({ noProg: true }, null)).toBe(false)
    expect(builtOutOfProgression({ rid: 'd' }, deload)).toBe(false)
    expect(builtOutOfProgression(null, deload)).toBe(false)
  })
})
