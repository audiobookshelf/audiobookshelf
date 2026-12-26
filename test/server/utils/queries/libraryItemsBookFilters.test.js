const { expect } = require('chai')
const Database = require('../../../../server/Database')
const libraryItemsBookFilters = require('../../../../server/utils/queries/libraryItemsBookFilters')

describe('libraryItemsBookFilters', () => {
  describe('findAndCountAll', () => {
    afterEach(() => {
      // Remove the stubbed own property so the prototype getter is restored
      delete Database.bookModel
    })

    it('keeps the count when the count cache is cleared during the row query', async () => {
      // Unique where clause so no other test shares this count cache entry
      const findOptions = { where: { title: 'count-cache-cleared-during-row-query' } }
      const fakeBookModel = {
        count: async () => 5,
        findAll: async () => {
          // Simulates a book being added during a scan, which clears the count cache while rows are loading
          libraryItemsBookFilters.clearCountCache('create')
          return [{ id: 'book-1' }]
        }
      }
      Object.defineProperty(Database, 'bookModel', {
        configurable: true,
        get: () => fakeBookModel
      })

      const result = await libraryItemsBookFilters.findAndCountAll(findOptions, 1, 0, true)

      expect(result.count).to.equal(5)
      expect(result.rows).to.deep.equal([{ id: 'book-1' }])
    })
  })
})
