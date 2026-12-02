# git-changes Specification

## Purpose
Изменения хода и git в интерфейсе: строка «Изменения» под ответом с диффом каждого файла, экран Git папки чата или проекта (статус, коммит выбранных файлов, сообщение от модели чата, отправка для администратора) и раздел «Git» в Настройках. Обычный пользователь — только в своих папках, без отправки и смены веток.

## Requirements

### Requirement: Изменения хода

Система SHALL показывать под ответом, в котором агент правил файлы, строку «Изменения» с числом файлов и строк, а по нажатию — список файлов хода и дифф каждого файла (на телефоне — один столбец с переносом строк, без горизонтальной прокрутки) для всех трёх движков. (трекер: FEAT-18.8)

#### Scenario: Ход с правками

- **GIVEN** агент в ходе изменил два файла и создал один
- **WHEN** пользователь нажимает «Изменения · 3 файла» и выбирает файл
- **THEN** открывается дифф этого файла: добавленные строки со знаком «+», удалённые — со знаком «−»

#### Scenario: Ход без правок

- **GIVEN** ход только читал файлы
- **WHEN** ответ показан
- **THEN** строки «Изменения» нет

### Requirement: Git проекта

Система SHALL показывать для папки чата или проекта под git ветку, расхождение с upstream и изменённые файлы с диффом против последнего коммита и позволять закоммитить выбранные файлы с сообщением; автор коммита — из настроек пользователя. (трекер: FEAT-18.8)

#### Scenario: Коммит выбранных файлов

- **GIVEN** в репозитории изменены три файла
- **WHEN** пользователь отмечает два, пишет сообщение и нажимает «Коммит»
- **THEN** создаётся коммит ровно с этими двумя файлами и автором из Настроек → Git, третий файл остаётся изменённым

#### Scenario: Папка не под git

- **GIVEN** папка чата не является репозиторием
- **WHEN** пользователь открывает «Git»
- **THEN** экран говорит «Папка не под git», действий коммита нет

### Requirement: Предложение сообщения коммита

Система SHALL по кнопке «Предложить сообщение» отправлять отдельный короткий запрос к модели этого чата с диффом выбранных файлов и подставлять ответ в поле сообщения; запрос не попадает в историю чата. (трекер: FEAT-18.8)

#### Scenario: Сообщение от модели чата

- **GIVEN** Codex-чат и отмеченные файлы
- **WHEN** пользователь нажимает «Предложить сообщение»
- **THEN** в поле появляется сообщение от модели Codex этого чата, а в ленте чата нового хода нет

### Requirement: Отправка и права

Система SHALL разрешать отправку в удалённый репозиторий только администратору, когда в его Настройках → Git отправка разрешена, и показывать ошибки отправки понятным текстом; обычный пользователь работает с git только в папках своих чатов, без отправки и смены веток. (трекер: FEAT-18.8)

#### Scenario: Тенант пытается отправить

- **GIVEN** обычный пользователь в своём репозитории
- **WHEN** он вызывает отправку через API
- **THEN** сервер отвечает 403, а в интерфейсе кнопки «Отправить» нет

#### Scenario: Тенант и чужая папка

- **GIVEN** обычный пользователь
- **WHEN** он запрашивает статус git для папки вне своих чатов
- **THEN** сервер отвечает 403

#### Scenario: Нет доступа к удалённому репозиторию

- **GIVEN** у сервера нет доступа к origin
- **WHEN** администратор нажимает «Отправить»
- **THEN** показано «Отправка не прошла» с объяснением, коммиты остаются локально

### Requirement: Настройки Git

Система SHALL держать в Настройках раздел «Git» со значениями по умолчанию у каждого пользователя: автор коммитов (имя и почта), язык предлагаемого сообщения, отметка файлов по умолчанию; у администратора — разрешение отправки с сервера. (трекер: FEAT-18.8)

#### Scenario: Свой автор

- **GIVEN** пользователь задал в Настройках → Git имя и почту
- **WHEN** он делает коммит из портала
- **THEN** автор коммита — эти имя и почта

### Requirement: Multibranch Git Inspection and Safe Branch Switching
The portal SHALL expose repository branches and existing git worktrees (`GET /teleharness/api/git/branches`) and allow administrators to safely fetch remotes (`POST /teleharness/api/git/fetch`) and switch or create branches (`POST /teleharness/api/git/switch`) without destructive `--force` overrides.

#### Scenario: Admin inspects branches and manual worktrees
- **GIVEN** an administrator opens a multibranch git repository that has local branches, remote tracking branches, and an additional manual `git worktree`
- **WHEN** `GET /teleharness/api/git/branches?directory=<repo>` is requested
- **THEN** the response returns local branches, remote branches, ahead/behind counts, and all registered git worktrees with their checked-out branches and paths

#### Scenario: Safe refusal on dirty working tree or branch checked out elsewhere
- **GIVEN** an administrator attempts `POST /teleharness/api/git/switch` while tracked changes are uncommitted or when the target branch is already checked out in another worktree
- **WHEN** the server validates the repository state
- **THEN** the switch is refused with HTTP `409` (`kind: "dirty"` or `kind: "checked_out_elsewhere"`), leaving working tree files untouched

#### Scenario: Tenant RBAC isolation on branch mutations and worktree paths
- **GIVEN** a non-admin tenant user calls `POST /teleharness/api/git/fetch`, `POST /teleharness/api/git/switch`, or `GET /teleharness/api/git/branches`
- **WHEN** the server evaluates permissions
- **THEN** `fetch` and `switch` return HTTP `403`, and `GET /api/git/branches` omits absolute host paths (`path: null`) and sets `canSwitch: false, canFetch: false`
