# CI/CD

Pipeline-centric CI/CD plugin for AGH: design stages and nodes visually, compose them into a pipeline, trigger runs from the page or from Agent chat, and follow progress on the live node status graph.

## Install

1. Open AGH Web and go to **Plugins → Plugin Marketplace**.
2. Search for **CI/CD** (package `@zhifangcloud/agh-cicd-plugin`), open the details and pick the version.
3. Review the source, version and declared capabilities (UI, services, tools, storage, network), then confirm **Install and enable**.
4. Confirm the plugin is enabled under **Plugins → Installed**; a **CI/CD** entry appears in the left navigation.

If the package is not in the marketplace yet, install the local archive (`.zip` / `.tgz`) or repository URL from **Plugins → Installed → Install or create → Install a plugin from a file or link**, or run `agh plugins add <source>` from the CLI.

## Page overview

The **CI/CD** page shows the current plugin version next to the title and has three tabs:

- **Pipelines**: pipeline list, create/edit/delete, run now.
- **Runs**: filterable run history, run status graph and node logs.
- **Configuration**: manage SSH Runner machines and plugin-wide Notification channels.

## Quick start

1. On **Pipelines**, click **New pipeline**.
2. In **Basic info**, set the name, optional code source (none / local directory snapshot / GitHub repository) and max parallel nodes.
3. In **Variables**, add pipeline variables (mark sensitive ones as secret).
4. In **Flow**, click **Add stage**, then **Add node**: pick a group, pick a capability, fill the inline node inspector panel on the right of the canvas and click **Done**.
5. In **Notifications** (optional), select plugin-level notification channels (configured under **Configuration**) and customize per-lifecycle alert titles and message templates (`{{pipelineName}}`, `{{status}}`, `{{duration}}`, `{{error}}`, `{{vars.<name>}}`, etc.) for pipeline start, run progress, success and failure.
6. Click **Validate** and then **Save**.
7. Click **Run** in the editor or **Run now** in the list, fill runtime variables if any, and open the run status graph.

## Model

- **Pipeline**: name, description, source, variables, max parallel nodes, stages, notifications.
- **Stage**: groups nodes. Nodes inside a stage run sequentially in list order by default (each node depends on the previous one); the first node of a stage depends on every node of the previous stage. Explicit `dependsOn` overrides the default dependencies.
- **Node**: type, params, name, dependsOn, when, timeoutSeconds, retry, continueOnError.
- **Source**: none uses an empty run workspace; local snapshots a local directory into the run workspace; github clones the given repository and ref. Pipeline definitions live only in the platform.

## Node capabilities

Node picker groups: Commands, File operations, Deploy, Flow control, Other, Notifications. Each item shows a capability icon and a `?` help hint.

| Group | Type | Purpose | Key params |
| --- | --- | --- | --- |
| Commands | `script` | Run a command/script on the AGH host | `shell` (`auto`/`powershell`/`cmd`/`bash`), `script`, `cwd` (`.` by default = run workspace, absolute paths allowed) |
| Commands | `runner` | Run a shell script directly on an SSH runner without uploading the local workspace | `runnerId`, `script`, `workdir` (relative to the runner workdir or an absolute Linux path) |
| Commands | `docker` | Use local Docker Desktop in a project directory | `projectDir` (required, `.` by default), `mode`: `commands` (`commands`), `build` (`context`, `dockerfile`, `imageName`, `tag`), `push` (`sourceImage`, `targetImage`) |
| File operations | `file_write` | Write text content to a target file under the project directory | `filePath`, `content`, `projectDir` (`.` by default) |
| File operations | `file_read` | Read a file from the host machine or an HTTP/HTTPS URL into the project directory | `filePath`, `sourceType` (`local`/`url`), `sourcePath` / `sourceUrl`, `projectDir` |
| File operations | `cos` | Upload a project file to Tencent Cloud COS or download a COS object into the project directory | `action` (`upload`/`download`), `region`, `bucket`, `secretId`, `secretKey`, `objectKey`, `localPath`, `projectDir` |
| Deploy | `deploy` | Deploy an image to a container configured directly in the node | `host` (`local` or runner id), `name`, `image`, `bind`, `port`, `containerPort`, `url`, `healthPath` |
| Flow control | `approval` | Pause the run for manual approval | `message`, `timeoutSeconds`, `timeoutAction` |
| Other | `http` | Send an HTTP request | `method`, `url`, `headers` (`Key: Value` lines), `body` |
| Notifications | `feishu` | Send a message to a Feishu group custom bot webhook | `webhook`, `msgType` (`text`/`post`), `title`, `message`, `signSecret` |
| Notifications | `wecom` | Send a message to a WeCom (Enterprise WeChat) group bot webhook | `webhook`, `msgType` (`text`/`markdown`), `message` |
| Notifications | `dingtalk` | Send a message to a DingTalk group custom bot webhook | `webhook`, `msgType` (`text`/`markdown`), `title`, `message`, `signSecret` |

Node outputs: `docker` build/push expose `outputs.image`; `file_write` exposes `outputs.path` and `outputs.bytes`; `file_read` exposes `outputs.path`, `outputs.bytes` and text `outputs.content`; `cos` exposes `outputs.ok`, `outputs.action`, `outputs.url`, `outputs.objectKey`, `outputs.path` and `outputs.bytes`; `deploy` exposes `outputs.container` and `outputs.url`; `http` exposes `outputs.status` and `outputs.body`; `feishu`/`wecom`/`dingtalk` expose `outputs.ok` and `outputs.status`; `script`/`runner` expose `outputs.stdout`.

Common node options: upstream dependency checkboxes, `when` condition (`== != > < >= <= && || !` and parentheses), timeout (max 7200s), retry attempts/interval, and continue on error.

## Variables and expressions

- `${{ vars.name }}` interpolates pipeline or runtime variables; variables are also injected as environment variables; secret variables are masked in logs and outputs.
- `${{ needs.<node name>.outputs.image }}` references upstream node outputs.
- `when` supports `== != > < >= <= && || !` and parentheses, for example `vars.env == 'prod'`.

## Runs

- Trigger from the pipeline list (**Run now**), from the editor (**Run** saves the draft first), or from Agent chat (approval required).
- After triggering, the run status graph lays out all nodes left to right by dependency with connecting edges; states are distinguished by color and style (pending, running, waiting approval, succeeded, failed, skipped, cancelled); edges carrying data show animated particles. Click a node to focus and expand its log below.
- Approve or reject pending approval nodes, and cancel active runs, from the graph page.
- The **Runs** tab keeps a filterable history list (keyword, pipeline, state, time range); clicking a record opens its status graph. The latest run in the pipeline list is also clickable.

## Configuration

Manage SSH runners under **Configuration**: name, host, port, username, key or password, workdir, optional jump host, fingerprint verification, connection and Docker availability test. Credentials stay in local storage and are never shown again after saving.

## Agent tools

`cicd_pipeline_{list,get,validate,save,delete,run}`, `cicd_run_{status,wait,logs,cancel,approve}`, `cicd_runner_list`, `cicd_environment_list`, `cicd_deployment_{list,history,health,rollback,stop,start}`.

Page operations (validate, save, run, delete, configuration) execute directly without host approval. Agent tool calls that trigger runs, modify/delete pipelines, cancel runs, approve nodes or read run logs require approval.

## Limits and safety

- One pipeline allows at most 50 stages, 100 nodes and 32 variables; definition JSON up to 256 KiB; per-node timeout up to 7200 seconds.
- `script` and `docker` nodes run user commands on the AGH host, `runner` executes scripts on the Runner host, and `http`/`feishu` nodes make external network requests; verify targets and environments before running.
- Local workspace snapshots exclude `.git`, `node_modules`, `.agh`, `.agh-local`, `.env`, `.ssh` and other sensitive or large directories.
- `docker` requires Docker Desktop to be running on the local context; project directory, build context and Dockerfile resolve relative to the project directory.
- `feishu` fails the node when the bot returns a non-zero business code (for example signature or keyword validation failure).

See [the Chinese guide](src/docs/zh-CN.md) for full details; the marketplace shows that guide for `zh-CN`.
