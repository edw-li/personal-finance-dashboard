import type { ConnectionOut, CoverageRowOut } from '../../../api/connections'
import { GROUP_LABELS } from '../../../charts/theme'
import type { AccountGroup, AccountOut } from '../../../types/api'
import { rosterGroups } from '../accountsRoster'

// Which dashboard accounts an external account may fill (2026-12-17 spec §10.3, §11.2), and the
// coverage table's walk (§11.4) — both in the Settings roster's order and grouping (accountsRoster).
// The select offers only what the server would accept, so a refusal is the exception, not the lesson.

export interface TargetGroup {
  group: AccountGroup
  label: string
  accounts: AccountOut[]
}

/** Active accounts that are not derived parents: `coverage` lists the active ones and names the
 *  derived ones. */
function fillable(coverage: readonly CoverageRowOut[]): Set<number> {
  return new Set(coverage.filter((row) => row.mechanism !== 'derived').map((row) => row.account_id))
}

function grouped(accounts: readonly AccountOut[], allowed: ReadonlySet<number>): TargetGroup[] {
  return rosterGroups(accounts.filter((account) => allowed.has(account.id))).map(({ group, units }) => ({
    group,
    label: GROUP_LABELS[group],
    accounts: units.flatMap((unit) => [unit.account, ...unit.components]),
  }))
}

/** Every external account but `externalId`, across every login. */
function others(logins: readonly ConnectionOut[], externalId: number) {
  return logins.flatMap((login) => login.accounts).filter((entry) => entry.id !== externalId)
}

/** The targets of "Fills": never a derived parent, never a member of another account's split.
 *  Several external accounts may fill one dashboard account (their readings are summed). */
export function directTargets(
  accounts: readonly AccountOut[],
  coverage: readonly CoverageRowOut[],
  logins: readonly ConnectionOut[],
  externalId: number,
): TargetGroup[] {
  const allowed = fillable(coverage)
  for (const entry of others(logins, externalId)) {
    if (entry.mapping.mode === 'split') entry.mapping.members.forEach((member) => allowed.delete(member.account_id))
  }
  return grouped(accounts, allowed)
}

/** The accounts a split may name: never a derived parent, another account's direct target, or a
 *  member of another split. */
export function splitTargets(
  accounts: readonly AccountOut[],
  coverage: readonly CoverageRowOut[],
  logins: readonly ConnectionOut[],
  externalId: number,
): TargetGroup[] {
  const allowed = fillable(coverage)
  for (const entry of others(logins, externalId)) {
    if (entry.mapping.mode === 'direct' && entry.mapping.account_id !== null) allowed.delete(entry.mapping.account_id)
    if (entry.mapping.mode === 'split') entry.mapping.members.forEach((member) => allowed.delete(member.account_id))
  }
  return grouped(accounts, allowed)
}

export interface CoverageGroup {
  group: AccountGroup
  label: string
  rows: { account: AccountOut; coverage: CoverageRowOut; nested: boolean }[]
}

/** Every covered account, grouped and ordered as the roster is, its components nested under it. */
export function coverageGroups(accounts: readonly AccountOut[], coverage: readonly CoverageRowOut[]): CoverageGroup[] {
  const byId = new Map(coverage.map((row) => [row.account_id, row]))
  return rosterGroups(accounts.filter((account) => byId.has(account.id))).map(({ group, units }) => ({
    group,
    label: GROUP_LABELS[group],
    rows: units.flatMap(({ account, components }) => [
      { account, coverage: byId.get(account.id) as CoverageRowOut, nested: false },
      ...components.map((component) => ({
        account: component,
        coverage: byId.get(component.id) as CoverageRowOut,
        nested: true,
      })),
    ]),
  }))
}
