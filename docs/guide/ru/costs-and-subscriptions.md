---
title: Учёт подписок, токенов и экономии относительно API
nav: Расходы и подписки
summary: Следите за квотами подписок, сравнивайте API-эквивалент потраченных токенов с фиксированной подпиской, смотрите графики по дням и выгружайте CSV.
who: Каждый пользователь видит свой обзор расходов; администратор видит разбивку по всем пользователям и проектам.
where: ["{{ui:common.settings > settings.section.costs}} | #/settings/costs", "{{ui:common.settings > settings.section.subscription}} | #/settings/subscription"]
keywords: [расходы, токены, подписки, квоты, экономия, графики, csv, экспорт, бюджет]
related: [engines-and-models, cross-cli-relay, conversations]
source: eff47f54c650
---

Поскольку Teleharness использует локальные CLI по фиксированным подпискам, раздел **{{ui:settings.section.costs}}** показывает и фактический расход токенов, и их эквивалент по тарифам API.

## Обзор расходов и выгрузка CSV

Откройте {{ui:common.settings > settings.section.costs}} (`#/settings/costs`):

- **Сводка:** входные, выходные, reasoning- и cache-токены рядом с API-эквивалентом и экономией на подписке.
- **График «{{ui:costs.chart.title}}»:** динамика расхода по семействам движков и моделям.
- **Детализация по чатам и запускам:** проверяйте **{{ui:costs.chat.title}}** и **{{ui:costs.run.title}}**, чтобы находить самые тяжёлые диалоги и шаги пайплайнов.
- **{{ui:costs.export.title}}:** выгружайте таблицу расхода в CSV для отчётности и анализа.

![Экран расходов с разбивкой токенов, дневным графиком и сравнением с подписками](screenshot:desktop-light-costs)

## Квоты подписок

Откройте {{ui:common.settings > settings.section.subscription}} (`#/settings/subscription`), чтобы следить за остатком квот и временем сброса у провайдеров, отдающих статистику по API. Для провайдеров без API остатка (например подписки Claude) Teleharness ловит лимит в реальном времени и умеет автоматически переводить чат через [Cross-CLI Relay](cross-cli-relay.md).

![Экран подписок с остатком квот и окнами сброса](screenshot:phone-light-subscriptions)
