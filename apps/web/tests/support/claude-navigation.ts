import { fileURLToPath } from 'node:url'
import type { Page } from 'playwright'
import { expect } from 'vitest'
import { launchWebScaffold, type LaunchOptions } from '../scaffold.ts'

/** Attach test-only navigation without changing the shipped sidebar. */
export async function launchClaudeScaffold(options: LaunchOptions = {}) {
  const scaffold = await launchWebScaffold({
    ...options,
    extraInstallAnchors: [...(options.extraInstallAnchors ?? []), fileURLToPath(new URL(
      '../fixtures/plugins/fixture-claude-navigation/package.json', import.meta.url,
    ))],
  })
  try {
    await scaffold.ctx.loader.create({ name: '@fixture/claude-navigation' })
    return scaffold
  } catch (error) {
    await scaffold.close()
    throw error
  }
}

/** Verify the sidebar entry is absent, then select the registered Claude panel. */
export async function openClaudeTestPanel(page: Page): Promise<void> {
  const navigation = page.getByRole('navigation', { name: '全局面板' })
  await navigation.waitFor()
  expect(await navigation.getByRole('button', { name: 'Claude', exact: true }).count()).toBe(0)
  await page.waitForFunction(() => (
    (window as Window & { __selectClaudeTestPanel?: () => boolean }).__selectClaudeTestPanel?.() === true
  ))
}
