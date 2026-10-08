# Infra Agent Platform — spoken-сценарий (~25 мин)

Спираль: главное в первые 7 минут, потом два круга шире, потом сравнения и gaps.  
Русские связки, термины как в коде. В квадратных скобках — не произносить: смена экрана / пауза.

---

## Круг 1 — headline (~7 мин)

### Текст

Я начну с сути, не с меню portal.

У нас машины на arenas и в AWS. Они крутят live camera video. Иногда это broadcast, иногда bench test — host сам не отличает. Часть машин за чужим firewall: inbound нет, SSH нет, WinRM нет. Можно только outbound HTTPS, и часто не «в интернет», а на наш domain.

Долгое время ответ был Installator.exe: он умеет ставить Injecto locally. Но это per-machine. Нет одной картины флота. Нет нормального audit, какой driver на каком box.

Нам нужен remote ops без remote login.

Infra Agent Platform делает две вещи.

Первая — видеть: какие hosts живы, какие services крутятся, logs, host facts.

Вторая — ставить: services и drivers через jobs, не через RDP.

Как это физически устроено — вот схема. Это самое важное в архитектуре.

[схема 1]

На PC крутятся наши services. Рядом один процесс — `agent-service`. Он их видит и через него мы ими управляем. Он сам открывает HTTPS на наш domain: `enroll`, потом `heartbeat`. В heartbeat он приносит inventory. В том же response забирает jobs. Мы не звоним на машину. Труба открывается изнутри. Команды едут обратно по этой трубе.

Рядом на Windows — `agent-ui`. С control-plane он не разговаривает. Только с local agent: Approve, Defer, Reject.

Слово agent путает. Это не LLM. Это host daemon, как SSM agent.

[portal: Hosts → знакомый host → expand]

Вот это «видеть». Одна машина, которую все знают. Services на ней. Для Injecto — version, GPU, Bluefish, Medialook. То, что раньше смотрели в Installator status, только теперь это флот, не один box.

[portal: Jobs → один уже прошедший job]

Вот это «ставить». Job доехал outbound, stdout здесь, не в SSH сессии. Если рядом lab Windows — лучше живой smoke и Defer. Если нет — вот success, который уже случился. Не будем в эту минуту ставить driver на arena.

Всё. Это продукт: outbound канал, картина флота, очередь установок, человек на месте. Дальше я разверну каждую половину.

### Схема 1 — соединение изнутри наружу

```mermaid
flowchart TB
  subgraph arenaPc [Arena_PC]
    services[Injecto_and_other_services]
    agent[agent-service]
    agentUi[agent-ui]
    services -->|"localhost heartbeat"| agent
    agentUi -->|"Approve Defer Reject"| agent
  end

  internet["outbound HTTPS only"]

  subgraph ourDomain [our_AWS_domain]
    cp[control-plane]
    portal[Operations_Portal]
    portal --> cp
  end

  agent -->|"1 enroll and heartbeat"| internet
  internet --> cp
  cp -->|"2 jobs in the same response"| internet
  internet --> agent
```

На словах, если схему не видно: *агент заходит к нам, мы в ответе отдаём команды. Inbound на PC нет.*

### Схема 1b — две половины продукта

```mermaid
flowchart LR
  agent[agent-service]
  see[See: inventory logs metrics]
  do[Do: jobs recipes packages]
  agent --> see
  agent --> do
```

---

## Круг 2 — шире про «видеть» (~7 мин)

### Текст

Вернёмся к глазам. Inventory вы уже видели. Что ещё можно смотреть сегодня.

[portal: Logs / log-viewer, та же машина]

Logs. Agent tail'ит то, что приложение или discovery rule объявили. Upload либо в S3, либо через control-plane — тот же outbound. В portal можно tail. Это не Datadog APM. Это файл, который лежит на box, и нам не надо на box заходить.

[portal: тот же host — CPU/mem; service counters если есть]

Performance. На host — CPU, memory. Если приложение встроило `app-agent-client` и шлёт counters — для Injecto это FPS, temps, drop frames. Если client ещё не в процессе — FPS может идти старым sendState. Не обещаю live FPS на каждой машине. Host facts при этом уже наши.

[portal: Alerts]

Alerts. Есть экран по CPU и memory episodes. Нет Slack, нет webhook, нет pager. Это чтобы DevOps глянул перед тем как queue'нуть install, не чтобы телефон зазвонил. Если нужен paging — его ещё нет.

[portal: Hosts sidebar — переключить saved view]

Custom views. Таблицу вы поняли. Дальше каждый режет флот под себя: только Injecto, только prod, только эта арена. Saved view — именованный filter плюс колонки. Seed views общие, свои — личные. Это не архитектура платформы. Это чтобы не настраивать одни и те же фильтры каждое утро.

Discovery, откуда строки вообще берутся, коротко. Три способа, и это нормально: приложения у нас разные.

Одно встраивает `@tgitech/app-agent-client` и само говорит: `service_type`, `instance_key`, version, где logs, какие counters.

Второе крутится под PM2 — agent его видит из process manager.

Третье — C++ или чужой exe. Тогда `process discovery`: JSON rules, вот имя процесса, вот path, вот log glob. Код приложения не трогаем.

[если нужно: Services page на 10 секунд]

Services — тот же inventory, нарезанный не по host, а по процессу. `live`, `missing`, `dead`. Tags: environment, product, role, client.

Глаза закончили. Дальше руки.

---

## Круг 3 — шире про «ставить» (~8 мин)

### Текст

[схема 2]

Job живёт так. DevOps в portal queue'ит работу на host. Ничего сразу на PC не происходит. Ждём, пока `agent-service` придёт с heartbeat. В response — pending job. Один in-flight на host: два драйвера сразу не ставим.

Если job disruptive на Windows — сначала `agent-ui`. Approve — поехали. Defer — snooze, job не умирает, `retry_after`, потом Run now или сам вернётся. Reject — не ставим. Если на box никто не сидит — auto-accept. Это policy: unattended машина не должна вечно висеть. Safety — оператор, когда он есть.

[portal: Script Maker]

Для Injecto руки — Script Maker. Это замена Installator UI. Steps: download version, download model, install, patch, rename, registry. Versions и models не летят с host прямо в S3. Bytes идут через control-plane. Тот же firewall constraint: одна дырка наружу.

Prepare — скачать сейчас, execute потом. Так отделяем «не скачалось» от «exe упал». На live match download можно, execute — когда оператор скажет.

Есть ещё простой путь без recipe: Deploy Package. Catalog — zip. Целый package materialize'ится, потом один `command_ref`: `.exe`, `.bat`, `.ps1`. Working directory — корень zip, sibling files находятся.

[portal: catalog / Deploy Package]

Это не закрытые кнопки под Injecto. `restart-host`, `disk-cleanup`, `pm2-windows`, даже сам `agent-service` ставится таким же job. Новый продукт — новый zip с `commands.json`, не новый агент.

Открытость системы — вот здесь, не в абстракции.

Три места, куда можно руками без нашего релиза `agent-service`:

1. Встроить client в приложение.
2. Написать process discovery rule.
3. Положить package в catalog или собрать steps в Script Maker.

Installator был закрытый UI под один продукт. Здесь канал общий.

Как отлаживать script — не SSH, а этот же portal.

Первое: Jobs page. Status, какой step, exit code.

Второе: stdout/stderr. Это главный debugger.

Третье: Windows prompt. Висит Approve? Человек сделал Defer? Job ещё `awaiting_user`?

Четвёртое: Prepare, если неясно — сеть или installer.

Пятое: job не берётся. Host не `live`, heartbeat не доходит, или уже что-то running.

[lab only: smoke или Prepare, не prod driver]

Если есть lab host — сейчас маленький безопасный job. Smoke. Или Prepare без Install. Prod arena в этой комнате не трогаем.

### Схема 2 — job по outbound трубе

```mermaid
sequenceDiagram
  participant Portal
  participant CP as control-plane
  participant Agent as agent-service
  participant UI as agent-ui
  participant Svc as our_services

  Portal->>CP: queue job
  Agent->>CP: heartbeat outbound
  CP-->>Agent: pending job in response
  alt Windows disruptive
    UI->>Agent: Approve or Defer
  end
  Agent->>Agent: download via control-plane
  Agent->>Svc: run install or command
  Agent->>CP: stdout and result
  Portal->>CP: watch Jobs page
```

### Схема 3 — куда можно расширять без нового агента

```mermaid
flowchart LR
  subgraph withoutAgentRelease [no_new_agent_release]
    client[app-agent-client]
    rules[process_discovery_rules]
    zip[package_zip_commands_json]
    maker[Script_Maker_steps]
  end

  agent[agent-service]
  client --> agent
  rules --> agent
  zip --> agent
  maker --> agent
```

---

## Круг 4 — почему не X, gaps, закрытие (~6 мин)

### Текст

Теперь, когда картинка есть — почему не взяли готовое.

Ansible и Chef предполагают, что ты зайдёшь по SSH. Зайти нельзя. Playbook не доедет до NBA PC.

SSM отлично работает на *наших* EC2. Мы сами так деплоим agent. Arena PC — чужой firewall, один egress на наш domain. SSM endpoints туда часто нельзя. И SSM не знает Injecto recipe, Bluefish, наши versions.

Datadog смотрит. Не ставит driver. И шлёт данные к ним, не к нам.

TeamViewer — руки на одной машине. Нет catalog, нет fleet job history, на customer site ещё и compliance.

Installator — главная точка. Он *умеет* ставить locally. Платформа забирает ту же работу и добавляет флот, jobs, stdout, Windows gate, и тот же канал для не-Injecto.

Другие инструменты предполагают: либо ты достучишься, либо тебе надо только смотреть. Нам нужно и смотреть, и ставить — через одну дырку, с человеком у клавиатуры.

Из этого законы, не фичи. Все bytes через control-plane, не pre-signed S3. Один job на host. FPS — telemetry, не lock: host не отличит игру от теста. Defer — snooze, не cancel.

Честно, чего нет. Approval state в RAM: restart агента во время prompt может wedge'нуть host. Cancel из DevOps, пока не running, ещё слабый. Staging vs execute на все jobs — не daily. Artifacts местами overwrite-in-place, «какой точно binary стоит» не всегда доказуемо. Persistence — `state.json`, scale 50–200 ещё не доказан. Dual-run с Installator ещё нормален. Cutover — процесс.

Репозиторий иногда притворяется generic multi-tenant platform. По факту это TGI fleet tool, Injecto — flagship. Это ок.

Закрою тем же, с чего начал.

Один outbound канал. Одна картина флота. Одна очередь установок. Человек на месте говорит «сейчас нельзя».

Не ещё одна monitoring platform. Remote ops без remote login.

Вопросы.

---

## Шпаргалка по экранам

| Минута | Круг | Экран |
|--------|------|--------|
| 0–2 | 1 | Голос + схема 1 |
| 2–7 | 1 | Hosts expand + Jobs history (или lab smoke) |
| 7–14 | 2 | Logs → metrics → Alerts → custom view |
| 14–22 | 3 | Схема 2 + Script Maker + catalog + lab job |
| 22–28 | 4 | Без экрана, можно вернуть схему 1 |

Fallback если portal мёртв: схема 1, скрин host, скрин Jobs. Круг 1 всё равно живой.

Custom views только в круге 2, после того как таблица уже понятна. Не в headline.
