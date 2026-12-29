import { describe, expect, it } from 'vitest'
import { placeValues } from './place'
import { reportOf } from './report'

describe('placing on the page', () => {
  it('turns a drag in any direction into a box, and keeps a line’s direction', () => {
    const drag = { page: 2, points: [[100, 80], [40.04, 20.06]] as Array<[number, number]> }
    expect(placeValues('box', { text: 'a' }, drag)).toEqual({ text: 'a', page: '2', x: '40', y: '20.1', w: '60', h: '59.9' })
    expect(placeValues('line', {}, drag)).toEqual({ page: '2', x: '100', y: '80', x2: '40', y2: '20.1' })
  })

  it('collects areas from any page, and strokes from one', () => {
    const at = (page: number) => ({ page, points: [[1, 2], [3, 5]] as Array<[number, number]> })
    expect(placeValues('areas', placeValues('areas', {}, at(1)), at(2)).areas).toBe('1:1,2,2,3\n2:1,2,2,3')
    const two = placeValues('strokes', placeValues('strokes', {}, at(1)), at(1))
    expect(two.strokes).toBe('1,2;3,5\n1,2;3,5')
    expect(placeValues('strokes', two, at(2))).toEqual({ page: '2', strokes: '1,2;3,5' })
  })
})

describe('redacting areas', () => {
  const doc = (matches: number, glyphs: number) => [{ details: { matches, removed: { glyphs_removed: glyphs }, verification: { verified: true } } }]
  it('needs something to have been removed, and every text asked for to have matched', () => {
    expect(reportOf('redact', doc(0, 5), { areas: '1:1,1,9,9' })[0]).toMatch(/Cleared the areas/)
    expect(() => reportOf('redact', doc(0, 0), { areas: '1:1,1,9,9' })).toThrow('nothing to remove')
    expect(() => reportOf('redact', doc(0, 5), { areas: '1:1,1,9,9', text: 'x' })).toThrow('Nothing matched')
  })
})
