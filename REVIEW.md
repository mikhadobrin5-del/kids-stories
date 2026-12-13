# REVIEW

Результаты тестов и независимого ревью по этапам. Новые записи сверху.
Для каждого изменения: файлы, тест, фактический результат, способ отката.

## Как проверять

| Что | Команда или место |
| --- | --- |
| Линтер, типы, автотесты | `npm run check` |
| Только автотесты | `npm test` |
| Сборка | `npx next build` |
| Preview | `https://kids-stories-git-<ветка>-<владелец>.vercel.app` |
| Независимое ревью | Codex на pull request (автоматически при открытии, затем комментарий `@codex review`) |

Автотесты не ходят в сеть: ключи провайдеров в `vitest.config.ts` пустые, платные вызовы замоканы.

## Этап 1 — P0 01–03 (13.12.2026)

**Статус:** IMPLEMENTED, ждёт ревью Codex.

| Задача | Файлы | Тест | Фактический результат | Откат |
| --- | --- | --- | --- | --- |
| 01 Закрытая продажа не создаёт платёж | `src/lib/sales.ts`, `src/app/api/checkout/route.ts` | `tests/routes/checkout.test.ts`, `tests/unit/sales.test.ts` | Без ключа, без адреса и при паузе — 503, `stripe.checkout.sessions.create` не вызывается | `git revert` коммита этапа 1 |
| 01 Статус виден до ввода данных | `src/app/page.tsx`, `src/app/create/[story]/page.tsx`, `src/components/Wizard.tsx` | Скриншоты 390×844 локально (закрыто и открыто) | Плашка у цены, в шапке истории и на карточке заказа; кнопка «Ordering opens soon» неактивна | то же |
| 01 Дневной потолок расходов | `src/lib/budget.ts`, `src/lib/kv.ts`, `src/lib/guard.ts`, 6 платных маршрутов | `tests/unit/budget.test.ts`, `tests/unit/kv.test.ts`, `tests/routes/spend.test.ts` | Отказ 503 `daily_limit` до вызова fal; резерв возвращается при сбое отправки; горшки free и studio раздельны; при падении Redis работает локальный счётчик | то же; либо поднять `DAILY_BUDGET_USD` |
| 01 / R1 Ключ студии | `src/lib/studio.ts`, `src/app/api/studio/login`, `src/app/studio`, `src/components/StudioLogin.tsx` | `tests/routes/spend.test.ts` | С `STUDIO_KEY` без куки — 401 `studio_locked`; неверный ключ — 401; верный — httpOnly-кука на 30 дней, после неё запрос проходит; бесплатный тизер открыт | Удалить `STUDIO_KEY` из env |
| 02 Нет placeholder-контактов | `src/lib/offers.ts`, `src/components/SupportEmail.tsx`, `layout.tsx`, `terms`, `privacy`, `success` | `tests/unit/offers.test.ts` | `example.com/org/net` и пустое значение → `null`; Contact скрыт | то же |
| 03 Состав заказа и пакет | `src/lib/offers.ts`, `src/components/DueBy.tsx`, `Wizard.tsx`, `page.tsx`, `terms` | `tests/unit/offers.test.ts`, `tests/unit/due.test.ts`, `tests/routes/checkout.test.ts` | Длительность, формат, срок, возврат у каждой цены; дедлайн «Tue, Dec 15, 8:41 PM GMT+7»; пакет не продаётся и не принимается кассой | `NEXT_PUBLIC_PACK_ENABLED=1` вернёт пакет |

### Прогон

```
npm run lint       → 0 ошибок
npm run typecheck  → 0 ошибок
npm test           → Test Files 12 passed (12), Tests 51 passed (51)
npx next build     → успешно (новые маршруты /studio, /api/studio/login)
```

### Ревью Codex

Ожидается.

## Этап 0 — ревизия, документы, автотесты (13.12.2026)

**Статус:** VERIFIED.

| Изменение | Файлы | Тест | Фактический результат | Откат |
| --- | --- | --- | --- | --- |
| Документы проекта | `TASKS.md`, `ARCHITECTURE.md`, `CHANGELOG.md`, `REVIEW.md`, `AGENTS.md` | Сверка с кодом вручную (ревизия ниже) | Статусы задач 01–15 и Q01–Q08 проставлены | `git revert` коммита этапа 0 |
| Автотесты Vitest | `vitest.config.ts`, `tests/**`, `package.json` | `npm test` | 6 файлов, 20 тестов, все зелёные, 1,2 с | Удалить `tests/`, `vitest.config.ts`, скрипты и зависимость `vitest` |
| `@types/node` 20 → 22 | `package.json`, `package-lock.json` | `npm run typecheck`, `npx next build` | Без ошибок | Вернуть `^20` |

### Прогон

```
npm run lint       → 0 ошибок, 0 предупреждений
npm run typecheck  → 0 ошибок
npm test           → Test Files 6 passed (6), Tests 20 passed (20)
npx next build     → сборка успешна, все страницы собраны
```

### Ревью Codex

| Раунд | Коммит | Триггер | Итог |
| --- | --- | --- | --- |
| 1 | `33a2733` | открытие PR #8 | Code review completed 13:49Z, замечаний нет |

### Ревизия кода: главное

- Продажа сейчас физически закрыта: без ключа Stripe касса отвечает 503 и платёж не создаётся (тест
  `tests/routes/payments-off.test.ts`). Но интерфейс обещает переход к оплате — задача 01.
- Деньги тратятся без общего потолка: почасовые лимиты на IP в памяти одного инстанса, студийные эндпоинты открыты — 01.
- Контакт поддержки по умолчанию `hello@example.com` — 02.
- Имя ребёнка и ссылки на фото уходят в Stripe; нет `order_id`, базы заказов, дедупликации и статусов — 04.
- B2 не включён, поэтому фото и результаты лежат на публичных адресах fal.media — 06.
- Писем, кроме двух из webhook, нет; возвратов нет; аналитики нет — 07, 08.

Полная таблица — в [TASKS.md](TASKS.md).
