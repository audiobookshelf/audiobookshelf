const { expect } = require('chai')

const { parseTags } = require('../../../server/utils/prober')

describe('prober parseTags', () => {
  it('reads exact comment and description tags', () => {
    const tags = parseTags({
      tags: {
        comment: 'Exact comment',
        description: 'Exact description'
      }
    })
    expect(tags.file_tag_comment).to.equal('Exact comment')
    expect(tags.file_tag_description).to.equal('Exact description')
  })

  it('reads language-suffixed comment and description tags (ffprobe 9+)', () => {
    const tags = parseTags({
      tags: {
        'comment-eng': 'Episode description from COMM',
        'description-deu': 'Deutsche Beschreibung'
      }
    })
    expect(tags.file_tag_comment).to.equal('Episode description from COMM')
    expect(tags.file_tag_description).to.equal('Deutsche Beschreibung')
  })

  it('prefers unsuffixed comment tag over language-suffixed tag', () => {
    const tags = parseTags({
      tags: {
        comment: 'Unsuffixed comment',
        'comment-eng': 'Language-suffixed comment'
      }
    })
    expect(tags.file_tag_comment).to.equal('Unsuffixed comment')
  })

  it('falls back to language-suffixed tag when unsuffixed tag is empty', () => {
    const tags = parseTags({
      tags: {
        comment: '   ',
        'comment-eng': 'Fallback comment'
      }
    })
    expect(tags.file_tag_comment).to.equal('Fallback comment')
  })

  it('matches language-suffixed tags case-insensitively and ignores invalid suffixes', () => {
    const tags = parseTags({
      tags: {
        'COMMENT-FRA': 'Commentaire'
      }
    })
    expect(tags.file_tag_comment).to.equal('Commentaire')

    const ignored = parseTags({
      tags: {
        'comment-extra': 'Should not match'
      }
    })
    expect(ignored.file_tag_comment).to.equal(undefined)
  })
})
