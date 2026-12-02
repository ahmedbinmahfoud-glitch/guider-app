## What changes

## Bot behaviour gate

Does this PR change what the bot says or does (prompt, playbook, store_config, tools, catalog logic, dialect filter, model, widget replies)?

- [ ] No — gate not needed.
- [ ] Yes — regression run on this PR's preview, for every affected store:
  - `node scripts/regression.js <preview-url> --set=<store>` → report: `tests/regression/reports/...`
  - `node scripts/regression-check.js <report.json> --store=<store_id>` → all automatic checks passed
  - Differences vs. baseline reviewed and approved by Ahmed (link the comment)

## Preview

