---
title: Track subscriptions, token usage, and API-equivalent costs
nav: Costs & subscriptions
summary: Monitor provider subscription quotas, compare API-equivalent token spend against flat subscriptions, inspect daily charts, and export CSV reports.
who: Every user sees their own usage overview; admins see cross-user breakdowns and per-project totals.
where: ["{{ui:common.settings > settings.section.costs}} | #/settings/costs", "{{ui:common.settings > settings.section.subscription}} | #/settings/subscription"]
keywords: [costs, tokens, subscriptions, quota, savings, chart, csv, export, billing, budget]
related: [engines-and-models, cross-cli-relay, conversations]
---

Because Teleharness drives your local CLIs over flat-rate subscriptions, **{{ui:settings.section.costs}}** shows both raw token consumption and the equivalent metered API cost you saved.

## Cost overview and CSV export

Open {{ui:common.settings > settings.section.costs}} (`#/settings/costs`):

- **Summary cards:** total input, output, reasoning, and cache tokens alongside API-equivalent spend and subscription value comparison.
- **{{ui:costs.chart.title}} chart:** daily activity breakdown by engine family and model.
- **Per-chat and per-run drilldown:** inspect **{{ui:costs.chat.title}}** and **{{ui:costs.run.title}}** to spot heavy threads or expensive pipeline steps.
- **{{ui:costs.export.title}}:** download your usage ledger as CSV for spreadsheets or internal accounting.

![Costs dashboard showing token usage, daily chart, and subscription comparison](screenshot:desktop-light-costs)

## Subscription quotas

Open {{ui:common.settings > settings.section.subscription}} (`#/settings/subscription`) to view remaining quota windows and reset timers for connected providers that expose usage APIs. For providers that do not publish live quota balances over API (such as Claude subscriptions), Teleharness detects limit responses in real time and can hand off automatically via [Cross-CLI Relay](cross-cli-relay.md).

![Subscriptions view showing provider quotas and reset windows](screenshot:phone-light-subscriptions)
