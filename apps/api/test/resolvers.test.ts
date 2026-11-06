import { describe, expect, it } from 'vitest'
import { calculateStandings } from '../src/domain/standings.js'
import type { CsvMatchInput, Match, Team } from '../src/domain/types.js'
import { createResolvers, type GraphContext } from '../src/graphql/resolvers.js'
import type { FootballRepository } from '../src/repositories/football-repository.js'
import { FootballDataProvider, type ProviderSeasonSnapshot } from '../src/providers/football-data.js'
import { MongoService } from '../src/services/mongo-service.js'
import { ProviderCacheRepository } from '../src/repositories/provider-cache-repository.js'
import { OracleRepository } from '../src/repositories/oracle-repository.js'
import type { Document } from 'mongodb'

const teams: Team[] = [
  { id: 'test-united', name: 'Test United', crest: null },
  { id: 'example-city', name: 'Example City', crest: null },
]
const matches: Match[] = [1, 2, 3].map((matchday) => ({
  id: `test-${matchday}`,
  matchday,
  date: `2025-08-${String(matchday * 7 + 2).padStart(2, '0')}T15:00:00.000Z`,
  homeTeam: teams[0]!,
  awayTeam: teams[1]!,
  homeGoals: 2,
  awayGoals: 0,
  status: 'FINISHED',
}))

function seasonSnapshot(): ProviderSeasonSnapshot {
  const teams = Array.from({ length: 20 }, (_, index) => ({
    id: index + 1, name: `Premier Club ${index + 1}`, crest: null,
  }))
  return {
    competition: { id: 2021, name: 'Premier League', code: 'PL' },
    season: { id: 2026, startDate: '2026-08-01', endDate: '2027-05-31', currentMatchday: 1 },
    currentSeasonYear: 2026,
    teams,
    standings: teams.map((team, index) => ({
      position: index + 1, team, playedGames: 0, won: 0, draw: 0, lost: 0,
      goalsFor: 0, goalsAgainst: 0, goalDifference: 0, points: 0, form: null,
    })),
    matches: [],
    scorers: [],
    warnings: [],
    syncedAt: '2026-08-01T12:00:00.000Z',
  }
}

class ConnectedMongoService extends MongoService {
  clearedSeason: number | null = null
  csvMatches: CsvMatchInput[] = []
  savedSimulations: Document[] = []

  constructor() { super('', 'pitchiq', 60) }
  override get status() { return 'connected' }
  override async saveImportedMatches(_seasonYear: number, inputs: Array<{ date: string; homeTeam: string; awayTeam: string }>) { return inputs.length }
  override async saveSeasonSnapshot() { return true }
  override async saveSimulation(payload: Document) { this.savedSimulations.push(payload); return true }
  override async getImportedMatches() { return this.csvMatches }
  override async clearImportedMatches(seasonYear: number) {
    this.clearedSeason = seasonYear
    const count = this.csvMatches.length
    this.csvMatches = []
    return count
  }
}

class SnapshotProvider extends FootballDataProvider {
  constructor(private readonly snapshot: ProviderSeasonSnapshot) { super('', 1000) }
  override async getSeasonSnapshot(_season?: number) { return this.snapshot }
}

class SyncOracleRepository extends OracleRepository {
  removedMatches: CsvMatchInput[] = []
  override async removeImportedMatches(matches: CsvMatchInput[]) { this.removedMatches = matches; return matches.length }
  override async syncTeams() {}
  override async syncMatches(matches: CsvMatchInput[]) { return matches.length }
}

function createTestRepository(): FootballRepository {
  return {
    mode: 'provider-cache',
    getTeams: async () => teams,
    getMatches: async () => matches,
    getStandings: async () => calculateStandings(teams, matches),
    getScorers: async () => [],
    importMatches: async () => 0,
    syncMatches: async () => 0,
    close: async () => {},
  }
}

function createContext(repository = createTestRepository()): GraphContext {
  return {
    repository,
    providerRepository: new ProviderCacheRepository(),
    mongo: new MongoService('', 'pitchiq', 60),
    provider: new FootballDataProvider('', 1000),
    oracle: null,
    lastSyncedAt: null,
    dataSource: 'Test fixture',
    syncError: null,
    activeSnapshot: null,
    benchmarkIterations: 10,
  }
}

describe('GraphQL resolvers', () => {
  it('returns computed standings and source health from the configured provider repository', async () => {
    const context = createContext()
    const resolvers = createResolvers()
    const table = await resolvers.Query.standings(undefined, undefined, context)
    expect(table[0]).toMatchObject({ position: 1, team: { name: 'Test United' }, played: 3, points: 9 })
    await expect(resolvers.Query.dataHealth(undefined, undefined, context)).resolves.toMatchObject({
      storageMode: 'provider-cache', source: 'football-data.org v4', apiConfigured: false,
    })
    await expect(resolvers.Query.matches(undefined, { status: 'FINISHED' }, context)).resolves.toHaveLength(3)
  })

  it('reports live provider source after provider data has been synchronized to Oracle', async () => {
    const repository: FootballRepository = {
      ...createTestRepository(),
      mode: 'oracle',
    }
    const context = createContext(repository)
    context.providerRepository.source = 'football-data.org v4 · live'
    context.providerRepository.lastSyncedAt = '2026-10-22T17:42:31.152Z'
    const resolvers = createResolvers()
    await expect(resolvers.Query.dataHealth(undefined, undefined, context)).resolves.toMatchObject({
      storageMode: 'oracle',
      source: 'football-data.org v4 · live',
    })
  })

  it('rejects same-team and invalid-status query arguments', async () => {
    const context = createContext()
    const resolvers = createResolvers()
    await expect(resolvers.Query.matches(undefined, { status: 'bogus' }, context)).rejects.toThrow('Unsupported match status')
    await expect(resolvers.Query.compareTeams(undefined, { teamA: 'test-united', teamB: 'test-united' }, context)).rejects.toThrow('different teams')
  })

  it('returns a visible fixture and standings before/after report for CSV imports', async () => {
    const snapshot = seasonSnapshot()
    const repository = new ProviderCacheRepository()
    repository.loadSnapshot(snapshot)
    const context = createContext(repository)
    context.providerRepository = repository
    context.activeSnapshot = snapshot
    context.mongo = new ConnectedMongoService()
    const csv = [
      'matchday,date,homeTeam,awayTeam,homeGoals,awayGoals,status',
      '11,2026-11-03T20:00:00Z,Premier Club 1,Premier Club 2,3,0,FINISHED',
    ].join('\n')

    const report = await createResolvers().Mutation.importCsv(undefined, { csv }, context)

    expect(report.imported).toBe(1)
    expect(report.addedFixtures).toHaveLength(1)
    expect(report.standingChanges).toHaveLength(2)
    expect(report.standingChanges).toEqual(expect.arrayContaining([
      expect.objectContaining({ before: expect.objectContaining({ played: 0, points: 0 }), after: expect.objectContaining({ played: 1, points: 3 }) }),
      expect.objectContaining({ before: expect.objectContaining({ played: 0, points: 0 }), after: expect.objectContaining({ played: 1, points: 0 }) }),
    ]))
  })

  it('rejects CSV names outside the active provider clubs instead of inventing teams', async () => {
    const snapshot = seasonSnapshot()
    const repository = new ProviderCacheRepository()
    repository.loadSnapshot(snapshot)
    const context = createContext(repository)
    context.providerRepository = repository
    context.activeSnapshot = snapshot
    context.mongo = new ConnectedMongoService()
    const csv = [
      'matchday,date,homeTeam,awayTeam,homeGoals,awayGoals,status',
      '11,2026-11-03T20:00:00Z,Demo Town FC,Premier Club 2,3,0,FINISHED',
    ].join('\n')

    await expect(createResolvers().Mutation.importCsv(undefined, { csv }, context))
      .rejects.toThrow('not match the active provider season')
    await expect(repository.getTeams()).resolves.toHaveLength(20)
  })

  it('saves what-if scores and their recalculated table to simulation history', async () => {
    const snapshot = seasonSnapshot()
    snapshot.matches.push({
      id: 90001, utcDate: '2026-11-03T20:00:00Z', matchday: 11, status: 'SCHEDULED',
      homeTeam: { id: 1, name: 'Premier Club 1' },
      awayTeam: { id: 2, name: 'Premier Club 2' },
      score: { fullTime: { home: null, away: null } },
    })
    const repository = new ProviderCacheRepository()
    repository.loadSnapshot(snapshot)
    const context = createContext(repository)
    const mongo = new ConnectedMongoService()
    context.mongo = mongo
    context.providerRepository = repository

    const result = await createResolvers().Mutation.whatIf(undefined, {
      outcomes: [{ matchId: '90001', homeGoals: 2, awayGoals: 0 }],
    }, context)

    expect(result.saved).toBe(true)
    expect(result.persistenceError).toBeNull()
    expect(mongo.savedSimulations[0]).toMatchObject({
      kind: 'what-if',
      outcomes: [{ homeTeam: 'Premier Club 1', awayTeam: 'Premier Club 2', homeGoals: 2, awayGoals: 0 }],
      changes: expect.any(Array),
      table: expect.any(Array),
    })
  })

  it('clears persisted CSV supplements and reloads the provider snapshot on sync', async () => {
    const snapshot = seasonSnapshot()
    const repository = new ProviderCacheRepository()
    repository.loadSnapshot(snapshot)
    await repository.importMatches([{
      matchday: 11, date: '2026-11-03T20:00:00.000Z',
      homeTeam: 'Premier Club 1', awayTeam: 'Premier Club 2',
      homeGoals: 3, awayGoals: 0, status: 'FINISHED',
    }])
    const context = createContext(repository)
    const mongo = new ConnectedMongoService()
    mongo.csvMatches = [{
      matchday: 11, date: '2026-11-03T20:00:00.000Z',
      homeTeam: 'Premier Club 1', awayTeam: 'Premier Club 2',
      homeGoals: 3, awayGoals: 0, status: 'FINISHED',
    }]
    context.mongo = mongo
    context.provider = new SnapshotProvider(snapshot)
    context.providerRepository = repository

    const report = await createResolvers().Mutation.syncFootballData(undefined, {}, context)

    expect(report.clearedCsvImports).toBe(1)
    expect(report.csvSupplementsReset).toBe(true)
    expect(mongo.clearedSeason).toBe(2026)
    expect(await repository.getMatches()).toHaveLength(0)
    expect(await repository.getTeams()).toHaveLength(20)
  })

  it('removes journaled CSV fixtures from Oracle during provider sync', async () => {
    const snapshot = seasonSnapshot()
    const oracle = new SyncOracleRepository()
    const context = createContext(oracle)
    const mongo = new ConnectedMongoService()
    const journaled = [{
      matchday: 11, date: '2026-11-03T20:00:00.000Z',
      homeTeam: 'Premier Club 1', awayTeam: 'Premier Club 2',
      homeGoals: 3, awayGoals: 0, status: 'FINISHED',
    }]
    mongo.csvMatches = journaled
    context.mongo = mongo
    context.oracle = oracle
    context.provider = new SnapshotProvider(snapshot)
    context.providerRepository.loadSnapshot(snapshot)

    const report = await createResolvers().Mutation.syncFootballData(undefined, {}, context)

    expect(oracle.removedMatches).toEqual(journaled)
    expect(mongo.csvMatches).toEqual([])
    expect(report.csvSupplementsReset).toBe(true)
    expect(report.clearedCsvImports).toBe(1)
  })
})
