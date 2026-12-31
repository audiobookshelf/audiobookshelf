const { expect } = require('chai')
const prober = require('../../../server/utils/prober')

describe('prober.parseChapters', () => {
  it('preserves leading em spaces in chapter titles', () => {
    const chapters = prober.parseChapters([
      {
        start_time: '0.000000',
        end_time: '10.000000',
        tags: { title: '\u2003\u2003Prologue\r' }
      }
    ])

    expect(chapters).to.have.lengthOf(1)
    expect(chapters[0].title).to.equal('\u2003\u2003Prologue')
  })

  it('removes trailing carriage return from chapter titles', () => {
    const chapters = prober.parseChapters([
      {
        start_time: '0.000000',
        end_time: '10.000000',
        title: 'Chapter 1\r'
      }
    ])

    expect(chapters).to.have.lengthOf(1)
    expect(chapters[0].title).to.equal('Chapter 1')
  })
})
