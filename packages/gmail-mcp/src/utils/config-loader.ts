/**
 * Configuration Loader Utility.
 *
 * Provides functions to safely load local user configurations with fallback
 * to version-controlled example templates, ensuring sensitive rules and whitelists
 * are not tracked in git.
 *
 * @packageDocumentation
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '../../');

/**
 * Structure of the automated filter rule configuration.
 */
export interface AutomatedRuleConfig {
  /**
   * Descriptive name for the rule.
   */
  name: string;

  /**
   * Gmail query filter criteria.
   */
  criteria: {
    from?: string;
    to?: string;
    subject?: string;
    query?: string;
  };

  /**
   * Name of the target label in the hierarchy.
   */
  targetLabelName: string;

  /**
   * Array of label IDs to remove (e.g. `['INBOX']`).
   */
  removeLabelIds?: string[];
}

/**
 * Sender triage mapping definition.
 */
export interface SenderTriageMapping {
  /**
   * Substring to match against sender address or header.
   */
  match: string;

  /**
   * Target taxonomy label name.
   */
  targetLabel: string;

  /**
   * Optional additional labels to apply.
   */
  additionalLabels?: string[];
}

/**
 * Structure of the rules configuration file.
 */
export interface RulesConfig {
  /**
   * Label renaming map (e.g. `DEV` -> `Dev`).
   */
  labelRenameMap: Record<string, string>;

  /**
   * Automated persistent filter rules.
   */
  automatedRules: AutomatedRuleConfig[];

  /**
   * Sender substring mappings for quick triage.
   */
  senderTriageMappings?: SenderTriageMapping[];
}

/**
 * Structure of the purge configuration file.
 */
export interface PurgeConfig {
  /**
   * Whitelist substrings to protect from deletion.
   */
  protectionPatterns: string[];

  /**
   * Gmail query to search for purge candidates (e.g. `older_than:5y`).
   */
  candidateQuery?: string;

  /**
   * Explicit message IDs to evaluate for purging.
   */
  candidateIds?: string[];
}

/**
 * Optional directory overrides for configuration resolution (used primarily by unit tests).
 */
export interface ConfigLoaderOptions {
  /** Override package root directory (defaults to `packages/gmail-mcp`). */
  packageRoot?: string;
  /** Override legacy monorepo root directory (defaults to `../../` from `packageRoot`). */
  legacyRoot?: string;
}

/**
 * Resolves the first existing configuration file following priority order:
 * 1. `<packageRoot>/config/<localName>`
 * 2. `<legacyRoot>/config/<localName>` (legacy monorepo root `../../config/`)
 * 3. `<packageRoot>/config/<exampleName>`
 *
 * @param localName - Local override filename (e.g. `rules.local.json`).
 * @param exampleName - Tracked fallback template filename (e.g. `rules.example.json`).
 * @param options - Optional directory overrides for testing.
 * @returns Resolved absolute file path, or null if none exist.
 */
function resolveConfigPath(
  localName: string,
  exampleName: string,
  options: ConfigLoaderOptions = {}
): string | null {
  const packageRoot = options.packageRoot ?? PROJECT_ROOT;
  const legacyRoot = options.legacyRoot ?? path.resolve(packageRoot, '../../');

  const candidates = [
    path.join(packageRoot, 'config', localName),
    path.join(legacyRoot, 'config', localName),
    path.join(packageRoot, 'config', exampleName),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

/**
 * Loads rules configuration from `config/rules.local.json` (package-local first,
 * then legacy monorepo root `../../config/rules.local.json`), falling back to
 * `config/rules.example.json`.
 *
 * @param options - Optional directory overrides for offline unit tests.
 * @returns Parsed RulesConfig object.
 */
export function loadRulesConfig(options: ConfigLoaderOptions = {}): RulesConfig {
  const resolved = resolveConfigPath('rules.local.json', 'rules.example.json', options);
  if (resolved) {
    const raw = fs.readFileSync(resolved, 'utf-8');
    return JSON.parse(raw) as RulesConfig;
  }

  return {
    labelRenameMap: {},
    automatedRules: [],
    senderTriageMappings: [],
  };
}

/**
 * Loads purge configuration from `config/purge.local.json` (package-local first,
 * then legacy monorepo root `../../config/purge.local.json`), falling back to
 * `config/purge.example.json`.
 *
 * @param options - Optional directory overrides for offline unit tests.
 * @returns Parsed PurgeConfig object.
 */
export function loadPurgeConfig(options: ConfigLoaderOptions = {}): PurgeConfig {
  const resolved = resolveConfigPath('purge.local.json', 'purge.example.json', options);
  if (resolved) {
    const raw = fs.readFileSync(resolved, 'utf-8');
    return JSON.parse(raw) as PurgeConfig;
  }

  return {
    protectionPatterns: [],
    candidateQuery: 'older_than:5y',
    candidateIds: [],
  };
}
