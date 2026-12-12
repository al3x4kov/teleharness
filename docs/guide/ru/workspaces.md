---
title: Мульти-репозиторные проекты и радар сервисов
nav: Проекты и сервисы
summary: Автообнаружение Git- и OpenSpec-репозиториев разных стеков, управление корнями сканирования и радар локальных серверов и дебаггеров.
who: Доступные проекты видны всем пользователям; управление корнями и радар Dev Services доступны только администратору.
where: ["{{ui:common.projects}} | #/projects", "{{ui:common.settings > settings.section.workspaces}} | #/settings/workspaces"]
keywords: [проекты, workspaces, мультирепо, корни, dev services, радар, отладка, порты, ssh-туннель, docker]
related: [git-and-worktrees, openspec-workbench, skills-and-right-panel, getting-started]
source: 853c2979fea6
---

Серверный реестр рабочих пространств автоматически находит репозитории на вашей машине, чтобы запускать чаты, переключать ветки, следить за OpenSpec и видеть запущенные локальные сервисы из одного окна.

## Настройка корней рабочих пространств

1. Откройте {{ui:common.settings > settings.section.workspaces}} (`#/settings/workspaces`).
2. Добавьте один или несколько корневых каталогов с вашими проектами (или задайте `TELEHARNESS_FILE_ROOTS`).
3. Teleharness автоматически распознаёт `.git`, `openspec/`, `package.json`, `pyproject.toml`, `go.mod`, `pom.xml`, `Cargo.toml` и Docker, определяет стек и различает одноимённые папки по родительскому пути.

![Экран мульти-репозиторных проектов Teleharness](screenshot:desktop-light-workspaces)

## Работа с несколькими репозиториями

На экране {{ui:common.projects}} (`#/projects`) карточка каждого репозитория показывает стек, активную ветку Git, счётчики изменений, статус OpenSpec и быстрые переходы в новый чат, **{{ui:chatMenu.git}}**, **{{ui:worktree.view.title}}** и **OpenSpec**.

## Радар Dev Services и дебаггеров

Для администраторов Teleharness автоматически обнаруживает запущенные локальные dev-серверы, контейнеры Docker и отладчики (Node inspector, Python `debugpy`, Go `dlv`, LLDB/GDB), привязанные к репозиторию, а также сервисы из `.teleharness/services.json`.

- Живые порты и эндпоинты отладчиков отображаются на странице проекта и в правой панели чата (**{{ui:rightPanel.servicesTitle}}**).
- В один клик копируются готовые команды SSH-туннеля (`ssh -L`) и сниппеты подключения для VS Code / JetBrains.

![Радар локальных сервисов и дебаггеров с портами и SSH-туннелями](screenshot:desktop-light-dev-services)
