import type { MarkdownlintCli2ConfigurationSchema as MarkdownlintCli2ConfigSchema } from '@mnaoumov/typescript-dev-toolkit/linters/markdownlint-types/@types/markdownlint-cli2-config-schema';

import { commandNameAsCodeRule } from '@mnaoumov/obsidian-dev-toolkit/linters/markdownlint-rules/command-name-as-code';
import relativeLinksRule from 'markdownlint-rule-relative-links';

export const config: MarkdownlintCli2ConfigSchema = {
  config: {
    // The docs name Obsidian commands, which are written as one code span over the whole name.
    'command-name-as-code': true,
    'MD013': false,
    'MD024': {
      // eslint-disable-next-line camelcase -- That's how it is defined in the schema.
      siblings_only: true
    },
    'MD052': {
      // eslint-disable-next-line camelcase -- That's how it is defined in the schema.
      ignored_labels: [
        '!note',
        '!warning'
      ],
      // eslint-disable-next-line camelcase -- That's how it is defined in the schema.
      shortcut_syntax: true
    },
    'relative-links': true
  },
  customRules: [
    commandNameAsCodeRule,
    relativeLinksRule
  ],
  globs: [
    '**/*.md'
  ],
  // The `docs/` Astro + Starlight sub-project follows Starlight's frontmatter-driven conventions
  // (title in frontmatter, no body H1) and holds generated API markdown; it is validated by its own
  // `astro build` plus the link check in `docs:build`, not by this repo's markdownlint. `docs/agents/`
  // is no part of the site: it holds the rules `AGENTS.md` names, so it is linted.
  ignores: [
    'node_modules/**',
    '.git/**',
    'dist/**',
    'docs/dist/**',
    'docs/public/**',
    'docs/src/**'
  ]
};
